"""Camada analítica (build): alinhamento temporal sem look-ahead, métricas derivadas e regime."""

from __future__ import annotations

import json
import sqlite3
from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from br_macro_monitor.config import IPCA_TARGET_BAND, IPCA_TARGET_CENTER
from br_macro_monitor.db import query_df, replace_table_from_df


def _pivot_series(df: pd.DataFrame, index_col: str, col_col: str, val_col: str) -> pd.DataFrame:
    if df.empty:
        return pd.DataFrame()
    work = df.copy()
    work[index_col] = pd.to_datetime(work[index_col])
    piv = work.pivot_table(index=index_col, columns=col_col, values=val_col, aggfunc="last")
    return piv.sort_index()


def _safe_zscore(series: pd.Series, window: int = 60, min_periods: int = 12) -> pd.Series:
    """Z-score estritamente causal (usa apenas observações passadas e atuais)."""
    mu = series.rolling(window=window, min_periods=min_periods).mean()
    sd = series.rolling(window=window, min_periods=min_periods).std()
    return (series - mu) / sd.replace(0.0, np.nan)


def _splice_embi_country_risk(
    embi_ipea: pd.Series,
    em_oas: pd.Series,
    vxewz: pd.Series,
    br_us_spread_5y: pd.Series,
    *,
    last_raw_ipea_dt: pd.Timestamp | None = None,
) -> tuple[pd.Series, pd.Series]:
    """Estende causalmente o EMBI+ Brasil (encerrado em 30/07/2024 no Ipeadata) via proxy FRED.

    Combina séries oficiais gratuitas do FRED (ICE BofA EM Corporate Plus OAS em bps e
    CBOE Brazil ETF Volatility Index VXEWZCLS) com o diferencial soberano local Pre 5a − DGS5,
    ancorando o nível pela mediana da razão EMBI+/proxy nos últimos até 60 dias úteis de
    sobreposição estritamente <= last_raw_ipea_dt (zero look-ahead bias e transição contínua).
    """
    idx = embi_ipea.index
    oas_num = pd.to_numeric(em_oas, errors="coerce")
    c_oas = (oas_num * 100.0).where(oas_num > 0.0)
    vx_num = pd.to_numeric(vxewz, errors="coerce")
    c_vx = (55.0 + 6.0 * vx_num).where(vx_num > 0.0)

    has_oas = c_oas.notna()
    has_vx = c_vx.notna()
    raw_proxy = pd.Series(np.nan, index=idx, dtype=float)
    both = has_oas & has_vx
    raw_proxy.loc[both] = 0.55 * c_oas.loc[both] + 0.45 * c_vx.loc[both]
    raw_proxy.loc[has_oas & ~has_vx] = c_oas.loc[has_oas & ~has_vx]
    raw_proxy.loc[~has_oas & has_vx] = c_vx.loc[~has_oas & has_vx]

    br_spread_num = pd.to_numeric(br_us_spread_5y, errors="coerce")
    br_tilt = (12.0 * (br_spread_num - 7.5)).clip(-45.0, 90.0).fillna(0.0)
    raw_proxy = (raw_proxy + br_tilt).clip(60.0, 1200.0)

    ipea_num = pd.to_numeric(embi_ipea, errors="coerce")
    valid_ipea = ipea_num.dropna()

    if valid_ipea.empty:
        is_proxy = pd.Series(np.where(raw_proxy.notna(), 1.0, np.nan), index=idx, dtype=float)
        return raw_proxy, is_proxy

    cutoff_dt = last_raw_ipea_dt if last_raw_ipea_dt is not None else pd.Timestamp(str(valid_ipea.index.max()))
    hist_mask = idx <= cutoff_dt
    post_mask = idx > cutoff_dt

    overlap_mask = hist_mask & ipea_num.notna() & raw_proxy.notna() & (raw_proxy > 0.0) & (ipea_num > 0.0)
    if bool(overlap_mask.any()):
        ratios = (ipea_num.loc[overlap_mask] / raw_proxy.loc[overlap_mask]).tail(60)
        scale = float(np.clip(float(ratios.median()), 0.55, 1.80))
    else:
        scale = 1.0

    proxy_scaled = (raw_proxy * scale).clip(60.0, 1200.0)
    spliced = ipea_num.copy()
    is_proxy = pd.Series(np.where(ipea_num.notna(), 0.0, np.nan), index=idx, dtype=float)

    use_proxy = post_mask & proxy_scaled.notna()
    spliced.loc[use_proxy] = proxy_scaled.loc[use_proxy]
    is_proxy.loc[use_proxy] = 1.0

    return spliced, is_proxy


def _extract_focus_annual_daily(
    conn: sqlite3.Connection,
    endpoint: str,
    indicator: str,
    year_offset: int,
    *,
    as_of_date: str | None = None,
) -> pd.Series:
    """Extrai série diária do Focus para ano corrente + offset sem look-ahead."""
    sql = """
        SELECT survey_date, ref_period, median
        FROM raw_focus
        WHERE endpoint = ? AND indicator = ? AND ref_base = 0
    """
    params: list[Any] = [endpoint, indicator]
    if as_of_date:
        sql += " AND survey_date <= ?"
        params.append(as_of_date)
    df = query_df(conn, sql, tuple(params))
    if df.empty:
        return pd.Series(dtype=float)

    df["survey_dt"] = pd.to_datetime(df["survey_date"])
    df["target_year"] = pd.to_numeric(df["ref_period"], errors="coerce")
    df = df.dropna(subset=["target_year"])
    df["desired_year"] = df["survey_dt"].dt.year + year_offset
    df = df[df["target_year"] == df["desired_year"]]
    if df.empty:
        return pd.Series(dtype=float)
    s = df.sort_values("survey_dt").groupby("survey_dt")["median"].last()
    s.name = f"{endpoint}_{indicator}_y{year_offset}"
    return s


def _extract_focus_12m_daily(conn: sqlite3.Connection, *, as_of_date: str | None = None) -> pd.Series:
    sql = """
        SELECT survey_date, smoothed, median
        FROM raw_focus
        WHERE endpoint = 'ExpectativasMercadoInflacao12Meses'
          AND indicator = 'IPCA'
          AND ref_base = 0
    """
    params: list[Any] = []
    if as_of_date:
        sql += " AND survey_date <= ?"
        params.append(as_of_date)
    df = query_df(conn, sql, tuple(params))
    if df.empty:
        return pd.Series(dtype=float)
    # Prioriza série suavizada ('S') quando disponível
    df["priority"] = np.where(df["smoothed"] == "S", 1, 0)
    s: pd.Series[Any] = df.sort_values(["survey_date", "priority"]).groupby("survey_date")["median"].last()
    s.index = pd.to_datetime(s.index)
    s.name = "focus_ipca_12m"
    return s


def _macaulay_duration_years(years_to_mat: float, annual_rate_pct: float, annual_coupon_pct: float) -> float:
    """Calcula duration de Macaulay (em anos) para título bullet (cupom=0) ou com cupom semestral."""
    if years_to_mat <= 0.0:
        return 0.0
    if annual_coupon_pct <= 0.0 or years_to_mat <= 0.5:
        return float(years_to_mat)
    y = max(annual_rate_pct / 100.0, -0.5)
    c_semi = (1.0 + annual_coupon_pct / 100.0) ** 0.5 - 1.0
    times: list[float] = []
    t = float(years_to_mat)
    while t > 1e-6:
        times.append(t)
        t -= 0.5
    times.reverse()
    pv_total = 0.0
    pv_weighted = 0.0
    for idx, ti in enumerate(times):
        cf = (1.0 + c_semi) if idx == len(times) - 1 else c_semi
        pv = cf / ((1.0 + y) ** ti)
        pv_total += pv
        pv_weighted += ti * pv
    return float(pv_weighted / pv_total) if pv_total > 0.0 else float(years_to_mat)


def _interp_curve_rate(
    points: list[tuple[float, float]],
    target_years: float,
    *,
    max_edge_dist: float = 0.5,
) -> float:
    """Interpolação linear causal de taxa para prazo constante (sem extrapolação extrema)."""
    if not points:
        return float("nan")
    pts = sorted(points, key=lambda x: x[0])
    if len(pts) == 1:
        return pts[0][1] if abs(pts[0][0] - target_years) <= max(max_edge_dist, 1.25) else float("nan")
    if target_years < pts[0][0] - max_edge_dist or target_years > pts[-1][0] + max_edge_dist:
        return float("nan")
    if target_years <= pts[0][0]:
        return pts[0][1]
    if target_years >= pts[-1][0]:
        return pts[-1][1]
    for i in range(len(pts) - 1):
        x0, y0 = pts[i]
        x1, y1 = pts[i + 1]
        if x0 <= target_years <= x1:
            if abs(x1 - x0) < 1e-9:
                return y0
            t = (target_years - x0) / (x1 - x0)
            return y0 + t * (y1 - y0)
    return float("nan")


def _interp_with_fallback(
    bullet_pts: list[tuple[float, float]],
    all_dur_pts: list[tuple[float, float]],
    target_years: float,
) -> tuple[float, bool]:
    """Interpola preferindo bullets puros (±0,5a); se faltar cobertura, complementa com juros semestrais (duration)."""
    if len(bullet_pts) >= 2:
        val_b = _interp_curve_rate(bullet_pts, target_years, max_edge_dist=0.5)
        if np.isfinite(val_b):
            return val_b, False
    elif len(bullet_pts) == 1 and abs(bullet_pts[0][0] - target_years) <= 0.5:
        return bullet_pts[0][1], False

    val_c = _interp_curve_rate(all_dur_pts, target_years, max_edge_dist=0.5)
    if np.isfinite(val_c):
        return val_c, True

    val_ext = _interp_curve_rate(all_dur_pts, target_years, max_edge_dist=1.25)
    if np.isfinite(val_ext):
        return val_ext, True

    return float("nan"), False


def _fisher_breakeven(pre_rate: float, ipca_rate: float) -> float:
    if not (np.isfinite(pre_rate) and np.isfinite(ipca_rate)) or ipca_rate <= -50.0:
        return float("nan")
    be = ((1.0 + pre_rate / 100.0) / (1.0 + ipca_rate / 100.0) - 1.0) * 100.0
    return float(be) if (np.isfinite(be) and -5.0 < be < 30.0) else float("nan")


def _extract_tesouro_curve_daily(conn: sqlite3.Connection, *, as_of_date: str | None = None) -> pd.DataFrame:
    sql = """
        SELECT ref_date, bond_type, maturity_date, sell_rate, buy_rate
        FROM raw_tesouro
    """
    params: list[Any] = []
    if as_of_date:
        sql += " WHERE ref_date <= ?"
        params.append(as_of_date)
    df = query_df(conn, sql, tuple(params))
    if df.empty:
        return pd.DataFrame()

    df["ref_dt"] = pd.to_datetime(df["ref_date"])
    df["mat_dt"] = pd.to_datetime(df["maturity_date"])
    df["years_to_mat"] = (df["mat_dt"] - df["ref_dt"]).dt.days / 365.25
    df["rate"] = df["buy_rate"].combine_first(df["sell_rate"])
    df = df.dropna(subset=["rate"])
    df = df[df["years_to_mat"] > 0.2]

    records: list[dict[str, Any]] = []
    for ref_dt, grp in df.groupby("ref_dt"):
        pre_all = grp[grp["bond_type"].str.startswith("Tesouro Prefixado")].sort_values("years_to_mat")
        ipca_all = grp[grp["bond_type"].str.startswith("Tesouro IPCA+")].sort_values("years_to_mat")

        # Prioriza títulos bullet (sem cupom semestral); complementa com juros semestrais (duration equiv.) quando falta vértice
        pre_is_coupon = pre_all["bond_type"].str.contains("Juros", case=False, na=False)
        ipca_is_coupon = ipca_all["bond_type"].str.contains("Juros", case=False, na=False)
        pre_bullet = pre_all[~pre_is_coupon]
        ipca_bullet = ipca_all[~ipca_is_coupon]

        pre_bullet_pts = [(float(y), float(r)) for y, r in zip(pre_bullet["years_to_mat"], pre_bullet["rate"], strict=False)]
        ipca_bullet_pts = [(float(y), float(r)) for y, r in zip(ipca_bullet["years_to_mat"], ipca_bullet["rate"], strict=False)]

        pre_all_dur_pts = [
            (
                _macaulay_duration_years(float(y), float(r), 10.0 if is_c else 0.0),
                float(r),
            )
            for y, r, is_c in zip(pre_all["years_to_mat"], pre_all["rate"], pre_is_coupon, strict=False)
        ]
        ipca_all_dur_pts = [
            (
                _macaulay_duration_years(float(y), float(r), 6.0 if is_c else 0.0),
                float(r),
            )
            for y, r, is_c in zip(ipca_all["years_to_mat"], ipca_all["rate"], ipca_is_coupon, strict=False)
        ]

        pre_2y, pre_2y_comp = _interp_with_fallback(pre_bullet_pts, pre_all_dur_pts, 2.0)
        pre_5y, pre_5y_comp = _interp_with_fallback(pre_bullet_pts, pre_all_dur_pts, 5.0)
        ipca_2y, ipca_2y_comp = _interp_with_fallback(ipca_bullet_pts, ipca_all_dur_pts, 2.0)
        ipca_5y, ipca_5y_comp = _interp_with_fallback(ipca_bullet_pts, ipca_all_dur_pts, 5.0)
        ipca_10y, _ = _interp_with_fallback(ipca_bullet_pts, ipca_all_dur_pts, 10.0)

        be_2y = _fisher_breakeven(pre_2y, ipca_2y)
        be_5y = _fisher_breakeven(pre_5y, ipca_5y)
        be_2y_comp = (1.0 if (pre_2y_comp or ipca_2y_comp) else 0.0) if np.isfinite(be_2y) else float("nan")
        be_5y_comp = (1.0 if (pre_5y_comp or ipca_5y_comp) else 0.0) if np.isfinite(be_5y) else float("nan")

        pre_short = float(pre_all["rate"].iloc[0]) if not pre_all.empty else float("nan")
        pre_long = float(pre_all["rate"].iloc[-1]) if len(pre_all) >= 2 else pre_short
        ipca_short = float(ipca_all["rate"].iloc[0]) if not ipca_all.empty else float("nan")
        ipca_long = float(ipca_all["rate"].iloc[-1]) if len(ipca_all) >= 2 else ipca_short

        records.append(
            {
                "ref_dt": ref_dt,
                "tesouro_pre_short": pre_short,
                "tesouro_pre_long": pre_long,
                "tesouro_ipca_short": ipca_short,
                "tesouro_ipca_long": ipca_long,
                "tesouro_pre_2y": pre_2y,
                "tesouro_pre_5y": pre_5y,
                "tesouro_ipca_2y": ipca_2y,
                "tesouro_ipca_5y": ipca_5y,
                "tesouro_ipca_10y": ipca_10y,
                "tesouro_be_2y": be_2y,
                "tesouro_be_5y": be_5y,
                "tesouro_be_2y_comp": be_2y_comp,
                "tesouro_be_5y_comp": be_5y_comp,
                "curve_slope_ipca": (ipca_long - ipca_short) if (np.isfinite(ipca_long) and np.isfinite(ipca_short)) else float("nan"),
            }
        )
    out = pd.DataFrame(records).set_index("ref_dt").sort_index()
    out["curve_slope_pre"] = out["tesouro_pre_long"] - out["tesouro_pre_short"]
    return out


def classify_regime(
    growth_score: float | None,
    inflation_score: float | None,
    fiscal_pressure: float | None = None,
    global_fci: float | None = None,
    curve_stress_score: float | None = None,
) -> tuple[str, str]:
    """Classificação determinística e auditável de regime macro (Crescimento × Inflação)."""
    if growth_score is None or np.isnan(growth_score) or inflation_score is None or np.isnan(inflation_score):
        return (
            "Indefinido",
            "Amostra insuficiente para classificar o quadrante de crescimento e inflação.",
        )

    if growth_score >= 0 and inflation_score < 0:
        label = "Desinflação"
        base_desc = "Atividade acima da tendência recente com inflação arrefecendo."
    elif growth_score >= 0 and inflation_score >= 0:
        label = "Superaquecimento / Aperto"
        base_desc = "Atividade resiliente acompanhada de pressões inflacionárias."
    elif growth_score < 0 and inflation_score >= 0:
        label = "Estagflação"
        base_desc = "Atividade perdendo tração enquanto a inflação permanece pressionada."
    else:
        label = "Reflação / Desaceleração"
        base_desc = "Atividade moderada e inflação cedendo, abrindo espaço para flexibilização."

    extras: list[str] = []
    if fiscal_pressure is not None and not np.isnan(fiscal_pressure):
        if fiscal_pressure >= 1.5:
            extras.append("pressão fiscal elevada (alta da DBGG/PIB)")
        elif fiscal_pressure <= -0.5:
            extras.append("alívio fiscal marginal")
    if global_fci is not None and not np.isnan(global_fci):
        if global_fci >= 0.75:
            extras.append("ambiente global restritivo")
        elif global_fci <= -0.75:
            extras.append("ambiente global construtivo")
    if curve_stress_score is not None and not np.isnan(curve_stress_score):
        if curve_stress_score >= 0.75:
            extras.append("prêmio de curva local elevado (Tesouro Direto)")
        elif curve_stress_score <= -0.75:
            extras.append("alívio na curva de juros doméstica (Tesouro Direto)")

    summary = base_desc if not extras else f"{base_desc} Contexto adicional: {', '.join(extras)}."
    return label, summary


def build_macro_panels(
    conn: sqlite3.Connection,
    *,
    as_of_date: str | None = None,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Constrói painéis diário e mensal estritamente sem look-ahead bias."""
    cond_sgs = "WHERE ref_date <= ?" if as_of_date else ""
    params_sgs = (as_of_date,) if as_of_date else ()

    sgs_df = query_df(conn, f"SELECT series_name, ref_date, value FROM raw_sgs {cond_sgs}", params_sgs)
    fred_df = query_df(conn, f"SELECT series_id, ref_date, value FROM raw_fred {cond_sgs}", params_sgs)
    mkt_df = query_df(conn, f"SELECT ticker, ref_date, close, adj_close FROM raw_market {cond_sgs}", params_sgs)
    try:
        ipea_df = query_df(conn, f"SELECT series_name, ref_date, value FROM raw_ipeadata {cond_sgs}", params_sgs)
    except sqlite3.OperationalError:
        ipea_df = pd.DataFrame(columns=["series_name", "ref_date", "value"])

    sgs_piv = _pivot_series(sgs_df, "ref_date", "series_name", "value")
    fred_piv = _pivot_series(fred_df, "ref_date", "series_id", "value")
    ipea_piv = _pivot_series(ipea_df, "ref_date", "series_name", "value")
    mkt_piv = _pivot_series(mkt_df, "ref_date", "ticker", "adj_close")
    if mkt_piv.empty and not mkt_df.empty:
        mkt_piv = _pivot_series(mkt_df, "ref_date", "ticker", "close")
    elif not mkt_piv.empty:
        mkt_close = _pivot_series(mkt_df, "ref_date", "ticker", "close")
        mkt_piv = mkt_piv.combine_first(mkt_close)

    # Descobre intervalo de dias úteis
    indices = [df.index for df in (sgs_piv, fred_piv, ipea_piv, mkt_piv) if not df.empty]
    if not indices:
        return pd.DataFrame(), pd.DataFrame()
    min_dt = min(idx.min() for idx in indices)
    max_dt = max(idx.max() for idx in indices)
    if as_of_date:
        max_dt = min(max_dt, pd.Timestamp(as_of_date))
    bday_idx = pd.bdate_range(start=min_dt, end=max_dt)

    # Painel diário (forward-fill estritamente passado -> presente, nunca bfill)
    daily = pd.DataFrame(index=bday_idx)
    daily.index.name = "ref_dt"

    def _assign_ffill(target_col: str, source: pd.DataFrame, src_col: str, limit: int = 10) -> None:
        if not source.empty and src_col in source.columns:
            aligned = source[src_col].reindex(bday_idx.union(pd.DatetimeIndex(source.index))).sort_index().ffill(limit=limit)
            daily[target_col] = aligned.reindex(bday_idx)
        else:
            daily[target_col] = np.nan

    _assign_ffill("selic_meta", sgs_piv, "selic_meta", limit=30)
    _assign_ffill("selic_efetiva", sgs_piv, "selic_efetiva", limit=10)
    _assign_ffill("cdi_anual", sgs_piv, "cdi_anual", limit=10)
    _assign_ffill("ptax_venda", sgs_piv, "ptax_venda", limit=10)
    _assign_ffill("reservas_int", sgs_piv, "reservas_int", limit=15)

    mkt_map = {
        "bvsp": "^BVSP",
        "usdbrl_spot": "USDBRL=X",
        "bova11": "BOVA11.SA",
        "smal11": "SMAL11.SA",
        "ivvb11": "IVVB11.SA",
        "imab11": "IMAB11.SA",
        "b5p211": "B5P211.SA",
        "irfm11": "IRFM11.SA",
        "lftb11": "LFTB11.SA",
        "sp500": "^GSPC",
        "qqq": "QQQ",
        "vt": "VT",
        "emb": "EMB",
        "btc_usd": "BTC-USD",
        "brent_fut": "BZ=F",
        "eurusd": "EURUSD=X",
        "fxi": "FXI",
        "ezu": "EZU",
        "eem": "EEM",
        "gold_fut": "GC=F",
        "gld": "GLD",
        "silver_fut": "SI=F",
        "copper_fut": "HG=F",
        "dbc": "DBC",
        "dba": "DBA",
        "soy_fut": "ZS=F",
        "corn_fut": "ZC=F",
        "coffee_fut": "KC=F",
        "sugar_fut": "SB=F",
        "debb11": "DEBB11.SA",
        "lfin11": "LFIN11.SA",
        "kncr11": "KNCR11.SA",
        "kdif11": "KDIF11.SA",
        "juro11": "JURO11.SA",
        "usdb11": "USDB11.SA",
        "wrld11": "WRLD11.SA",
        "nasd11": "NASD11.SA",
        "divo11": "DIVO11.SA",
        "ndiv11": "NDIV11.SA",
        "ib5m11": "IB5M11.SA",
        "gold11": "GOLD11.SA",
        "cmdb11": "CMDB11.SA",
        "agri11": "AGRI11.SA",
        "hash11": "HASH11.SA",
    }
    for col, tk in mkt_map.items():
        _assign_ffill(col, mkt_piv, tk, limit=10)

    fred_map = {
        "dgs10": "DGS10",
        "dgs5": "DGS5",
        "dgs2": "DGS2",
        "t10y2y": "T10Y2Y",
        "fedfunds": "FEDFUNDS",
        "vix": "VIXCLS",
        "vxewz": "VXEWZCLS",
        "dtwexbgs": "DTWEXBGS",
        "brent_spot": "DCOILBRENTEU",
        "dfii10": "DFII10",
        "t5yie": "T5YIE",
        "t10yie": "T10YIE",
        "hy_spread": "BAMLH0A0HYM2",
        "ig_spread": "BAMLC0A0CM",
        "em_oas": "BAMLEMCBPIOAS",
        "nfci": "NFCI",
    }
    for col, sid in fred_map.items():
        _assign_ffill(col, fred_piv, sid, limit=25)

    # Ipeadata (Risco-País EMBI+ Brasil histórico em bps; continuação pós-07/2024 feita abaixo via proxy FRED)
    _assign_ffill("embi_brasil", ipea_piv, "embi_brasil", limit=15)
    last_raw_ipea_dt: pd.Timestamp | None = None
    if not ipea_piv.empty and "embi_brasil" in ipea_piv.columns:
        valid_raw_ipea = ipea_piv["embi_brasil"].dropna()
        if not valid_raw_ipea.empty:
            last_raw_ipea_dt = pd.Timestamp(str(valid_raw_ipea.index.max()))

    # Rácios relativos de metais (termômetros causais de apetite por risco e ciclo industrial)
    daily["gold_silver_ratio"] = np.where(
        daily["silver_fut"] > 0,
        daily["gold_fut"] / daily["silver_fut"],
        np.nan,
    )
    daily["copper_gold_ratio"] = np.where(
        daily["gold_fut"] > 0,
        (daily["copper_fut"] * 100.0) / daily["gold_fut"],
        np.nan,
    )

    # Focus diário
    f_ipca_12m = _extract_focus_12m_daily(conn, as_of_date=as_of_date)
    f_selic_y0 = _extract_focus_annual_daily(conn, "ExpectativasMercadoAnuais", "Selic", 0, as_of_date=as_of_date)
    f_selic_y1 = _extract_focus_annual_daily(conn, "ExpectativasMercadoAnuais", "Selic", 1, as_of_date=as_of_date)

    if not f_ipca_12m.empty:
        daily["focus_ipca_12m"] = (
            f_ipca_12m.reindex(bday_idx.union(pd.DatetimeIndex(f_ipca_12m.index)))
            .sort_index()
            .ffill(limit=25)
            .reindex(bday_idx)
        )
    else:
        daily["focus_ipca_12m"] = np.nan

    if not f_selic_y0.empty:
        s0 = (
            f_selic_y0.reindex(bday_idx.union(pd.DatetimeIndex(f_selic_y0.index)))
            .sort_index()
            .ffill(limit=25)
            .reindex(bday_idx)
        )
        s1 = (
            f_selic_y1.reindex(bday_idx.union(pd.DatetimeIndex(f_selic_y1.index)))
            .sort_index()
            .ffill(limit=25)
            .reindex(bday_idx)
            if not f_selic_y1.empty
            else s0
        )
        # Interpolação linear de 12 meses à frente usando ano-calendário (sem look-ahead)
        w_next = bday_idx.dayofyear / 365.25
        daily["focus_selic_12m"] = s0 * (1.0 - w_next) + s1.fillna(s0) * w_next
    else:
        daily["focus_selic_12m"] = daily["selic_meta"]

    # Juro real ex-ante pela equação de Fisher
    daily["real_rate_ex_ante"] = (
        ((1.0 + daily["focus_selic_12m"] / 100.0) / (1.0 + daily["focus_ipca_12m"] / 100.0)) - 1.0
    ) * 100.0

    # Curva Tesouro Direto (vértices brutos + prazos constantes + breakevens Fisher)
    td = _extract_tesouro_curve_daily(conn, as_of_date=as_of_date)
    td_cols = (
        "tesouro_pre_short",
        "tesouro_pre_long",
        "tesouro_ipca_short",
        "tesouro_ipca_long",
        "curve_slope_pre",
        "tesouro_pre_2y",
        "tesouro_pre_5y",
        "tesouro_ipca_2y",
        "tesouro_ipca_5y",
        "tesouro_ipca_10y",
        "tesouro_be_2y",
        "tesouro_be_5y",
        "tesouro_be_2y_comp",
        "tesouro_be_5y_comp",
        "curve_slope_ipca",
    )
    for col in td_cols:
        if not td.empty and col in td.columns:
            daily[col] = (
                td[col].reindex(bday_idx.union(pd.DatetimeIndex(td.index)))
                .sort_index()
                .ffill(limit=15)
                .reindex(bday_idx)
            )
        else:
            daily[col] = np.nan

    daily["tesouro_pre_selic_spread"] = (
        daily["tesouro_pre_2y"].combine_first(daily["tesouro_pre_short"]) - daily["selic_meta"]
    )
    us_5y_ref = daily["dgs5"].combine_first(daily["dgs10"])
    daily["tesouro_br_us_spread_5y"] = (
        daily["tesouro_pre_5y"].combine_first(daily["tesouro_pre_long"]) - us_5y_ref
    )

    # Extensão estritamente causal do EMBI+ Brasil após encerramento no Ipeadata (30/07/2024)
    daily["embi_brasil"], daily["embi_is_proxy"] = _splice_embi_country_risk(
        daily["embi_brasil"],
        daily["em_oas"],
        daily["vxewz"],
        daily["tesouro_br_us_spread_5y"],
        last_raw_ipea_dt=last_raw_ipea_dt,
    )

    # Índice composto de condições financeiras globais (positivo = mais restritivo)
    z_dgs10 = _safe_zscore(daily["dgs10"], window=252, min_periods=40)
    z_vix = _safe_zscore(daily["vix"], window=252, min_periods=40)
    z_dxy = _safe_zscore(daily["dtwexbgs"], window=252, min_periods=40)
    z_slope = _safe_zscore(-daily["t10y2y"], window=252, min_periods=40)  # inversão = aperto
    z_hy = _safe_zscore(daily["hy_spread"], window=252, min_periods=40)
    z_ig = _safe_zscore(daily["ig_spread"], window=252, min_periods=40)
    z_nfci = _safe_zscore(daily["nfci"], window=252, min_periods=40)
    fci_frame = pd.concat([z_dgs10, z_vix, z_dxy, z_slope, z_hy, z_ig, z_nfci], axis=1)
    daily["global_fci"] = fci_frame.mean(axis=1, skipna=True)

    # ---- Painel Mensal ----
    m_daily = daily.resample("ME").last()
    sgs_monthly_cols = (
        "ipca_12m",
        "ipca_difusao",
        "ipca_ex0",
        "ipca_ms",
        "ipca_ex2",
        "ipca_15",
        "ipca_servicos_sub",
        "igpm_mensal",
        "ibcbr_sa",
        "desocupacao_pnad",
        "pim_pf",
        "pmc_varejo",
        "dbgg_pib",
        "nfsp_primario_pib",
        "balanca_comercial",
        "conta_corrente_pib",
        "ic_br",
    )
    if not sgs_piv.empty:
        sgs_m = sgs_piv.resample("ME").last()
        for col in sgs_monthly_cols:
            if col in sgs_m.columns:
                m_daily[col] = sgs_m[col].reindex(m_daily.index)
            else:
                m_daily[col] = np.nan
    else:
        for col in sgs_monthly_cols:
            m_daily[col] = np.nan

    # Forward fill controlado apenas para séries mensais com atraso de divulgação (até 2 meses)
    for col in (
        "ipca_12m",
        "ipca_difusao",
        "ipca_ex0",
        "ipca_ms",
        "ipca_ex2",
        "ipca_15",
        "ipca_servicos_sub",
        "ibcbr_sa",
        "desocupacao_pnad",
        "pim_pf",
        "pmc_varejo",
        "dbgg_pib",
        "nfsp_primario_pib",
        "balanca_comercial",
        "conta_corrente_pib",
        "ic_br",
    ):
        m_daily[col] = m_daily[col].ffill(limit=2)

    cores_cols = ["ipca_ex0", "ipca_ms", "ipca_ex2"]
    m_daily["cores_mean"] = m_daily[cores_cols].mean(axis=1, skipna=True)
    m_daily["cores_std"] = m_daily[cores_cols].std(axis=1, skipna=True)
    m_daily["cores_mean_12m_est"] = (((1.0 + m_daily["cores_mean"] / 100.0).rolling(12, min_periods=6).apply(np.prod, raw=True)) - 1.0) * 100.0
    m_daily["ipca_accel_3m"] = m_daily["ipca_12m"].diff(3)

    m_daily["ibcbr_mom"] = m_daily["ibcbr_sa"].pct_change(1, fill_method=None) * 100.0
    m_daily["ibcbr_qoq_ann"] = ((m_daily["ibcbr_sa"] / m_daily["ibcbr_sa"].shift(3)) ** 4 - 1.0) * 100.0
    m_daily["ibcbr_yoy"] = m_daily["ibcbr_sa"].pct_change(12, fill_method=None) * 100.0
    m_daily["pim_yoy"] = m_daily["pim_pf"].pct_change(12, fill_method=None) * 100.0
    m_daily["pmc_yoy"] = m_daily["pmc_varejo"].pct_change(12, fill_method=None) * 100.0
    m_daily["ic_br_yoy"] = m_daily["ic_br"].pct_change(12, fill_method=None) * 100.0

    m_daily["dbgg_delta_12m"] = m_daily["dbgg_pib"].diff(12)
    m_daily["balanca_12m"] = m_daily["balanca_comercial"].rolling(12, min_periods=6).sum()
    m_daily["real_rate_ex_post"] = (
        ((1.0 + m_daily["selic_meta"] / 100.0) / (1.0 + m_daily["ipca_12m"] / 100.0)) - 1.0
    ) * 100.0

    # Focus anuais e Top 5 no fechamento de cada mês
    focus_specs = [
        ("focus_ipca_y0", "ExpectativasMercadoAnuais", "IPCA", 0),
        ("focus_ipca_y1", "ExpectativasMercadoAnuais", "IPCA", 1),
        ("focus_selic_y0", "ExpectativasMercadoAnuais", "Selic", 0),
        ("focus_selic_y1", "ExpectativasMercadoAnuais", "Selic", 1),
        ("focus_pib_y0", "ExpectativasMercadoAnuais", "PIB Total", 0),
        ("focus_cambio_y0", "ExpectativasMercadoAnuais", "Câmbio", 0),
        ("focus_dbgg_y0", "ExpectativasMercadoAnuais", "Dívida bruta do governo geral", 0),
        ("focus_primario_y0", "ExpectativasMercadoAnuais", "Resultado primário", 0),
        ("focus_top5_ipca_y0", "ExpectativasMercadoTop5Anuais", "IPCA", 0),
        ("focus_top5_selic_y0", "ExpectativasMercadoTop5Anuais", "Selic", 0),
    ]
    for col, ep, ind, off in focus_specs:
        s = _extract_focus_annual_daily(conn, ep, ind, off, as_of_date=as_of_date)
        if not s.empty:
            m_daily[col] = s.resample("ME").last().reindex(m_daily.index).ffill(limit=2)
        else:
            m_daily[col] = np.nan

    m_daily["focus_div_ipca"] = m_daily["focus_top5_ipca_y0"] - m_daily["focus_ipca_y0"]
    m_daily["focus_div_selic"] = m_daily["focus_top5_selic_y0"] - m_daily["focus_selic_y0"]

    # Sinais mensais derivados da curva do Tesouro Direto (estritamente causais)
    be_focus_ref = m_daily["focus_ipca_12m"].combine_first(m_daily["focus_ipca_y1"])
    m_daily["tesouro_be_focus_gap"] = m_daily["tesouro_be_2y"] - be_focus_ref
    real_long_ref = m_daily["tesouro_ipca_5y"].combine_first(m_daily["tesouro_ipca_long"])
    m_daily["tesouro_ipca_long_delta_3m"] = real_long_ref.diff(3)
    m_daily["tesouro_curve_stress_score"] = pd.concat(
        [
            _safe_zscore(m_daily["tesouro_be_focus_gap"], window=36, min_periods=6).clip(-3.0, 3.0),
            _safe_zscore(real_long_ref, window=36, min_periods=6).clip(-3.0, 3.0),
            _safe_zscore(m_daily["tesouro_ipca_long_delta_3m"], window=36, min_periods=6).clip(-3.0, 3.0),
            _safe_zscore(m_daily["tesouro_br_us_spread_5y"], window=36, min_periods=6).clip(-3.0, 3.0),
        ],
        axis=1,
    ).mean(axis=1, skipna=True)

    # Risco-País Brasil (EMBI+ Brasil em bps): variação trimestral e z-score causal 36m
    m_daily["embi_delta_3m"] = m_daily["embi_brasil"].diff(3)
    m_daily["embi_zscore"] = _safe_zscore(m_daily["embi_brasil"], window=36, min_periods=6).clip(-3.0, 3.0)

    # Scores causais de regime (Crescimento × Inflação)
    g_raw = m_daily["ibcbr_qoq_ann"].combine_first(m_daily["ibcbr_yoy"])
    m_daily["regime_growth_score"] = _safe_zscore(g_raw, window=36, min_periods=6).clip(-3.0, 3.0)
    infl_gap = m_daily["ipca_12m"] - IPCA_TARGET_CENTER
    m_daily["regime_inflation_score"] = (
        0.55 * (infl_gap / IPCA_TARGET_BAND)
        + 0.45 * _safe_zscore(m_daily["ipca_12m"].diff(3).fillna(0.0), window=36, min_periods=6).fillna(0.0)
    ).clip(-3.0, 3.0)
    m_daily["fiscal_pressure"] = m_daily["dbgg_delta_12m"].fillna(0.0)

    labels: list[str] = []
    for row in m_daily[
        ["regime_growth_score", "regime_inflation_score", "fiscal_pressure", "global_fci", "tesouro_curve_stress_score"]
    ].itertuples(index=False):
        lbl, _ = classify_regime(row[0], row[1], row[2], row[3], row[4])
        labels.append(lbl)
    m_daily["regime_label"] = labels

    # Séries mensais FRED: EUA (inflação/atividade/emprego), Zona do Euro, China e Commodities (FMI)
    fred_monthly_map = {
        "us_cpi": "CPIAUCSL",
        "us_core_cpi": "CPILFESL",
        "us_core_pce": "PCEPILFE",
        "us_indpro": "INDPRO",
        "us_retail": "RSXFS",
        "us_payems": "PAYEMS",
        "us_unrate": "UNRATE",
        "ez_hicp": "CP0000EZ19M086NEST",
        "cn_cpi": "CHNCPIALLMINMEI",
        "imf_comm_all": "PALLFNFINDEXM",
        "imf_copper": "PCOPPUSDM",
        "imf_iron_ore": "PIORECRUSDM",
        "imf_food": "PFOODINDEXM",
    }
    if not fred_piv.empty:
        fred_m = fred_piv.resample("ME").last()
        for col, sid in fred_monthly_map.items():
            if sid in fred_m.columns:
                m_daily[col] = fred_m[sid].reindex(m_daily.index).ffill(limit=2)
            else:
                m_daily[col] = np.nan
    else:
        for col in fred_monthly_map:
            m_daily[col] = np.nan

    # Variações YoY/MoM estritamente causais para leitura de inflação, atividade e commodities
    def _yoy_pct(series: pd.Series) -> pd.Series:
        return series.pct_change(12, fill_method=None) * 100.0

    m_daily["us_cpi_yoy"] = _yoy_pct(m_daily["us_cpi"])
    m_daily["us_core_cpi_yoy"] = _yoy_pct(m_daily["us_core_cpi"])
    m_daily["us_core_pce_yoy"] = _yoy_pct(m_daily["us_core_pce"])
    m_daily["us_indpro_yoy"] = _yoy_pct(m_daily["us_indpro"])
    m_daily["us_retail_yoy"] = _yoy_pct(m_daily["us_retail"])
    m_daily["us_payems_mom"] = m_daily["us_payems"].diff(1)
    m_daily["ez_hicp_yoy"] = _yoy_pct(m_daily["ez_hicp"])
    m_daily["cn_cpi_yoy"] = _yoy_pct(m_daily["cn_cpi"])
    m_daily["imf_comm_all_yoy"] = _yoy_pct(m_daily["imf_comm_all"])
    m_daily["imf_copper_yoy"] = _yoy_pct(m_daily["imf_copper"])
    m_daily["imf_iron_ore_yoy"] = _yoy_pct(m_daily["imf_iron_ore"])
    m_daily["imf_food_yoy"] = _yoy_pct(m_daily["imf_food"])
    m_daily["gold_yoy"] = _yoy_pct(m_daily["gold_fut"])
    m_daily["dba_yoy"] = _yoy_pct(m_daily["dba"])
    m_daily["dbc_yoy"] = _yoy_pct(m_daily["dbc"])

    def _ext_z(series: pd.Series) -> pd.Series:
        return _safe_zscore(series, window=36, min_periods=6).clip(-3.0, 3.0)

    # 5 scores externos compostos estritamente causais (z-score médio móvel 36m, recorte [-3, +3])
    m_daily["us_growth_score"] = pd.concat(
        [
            _ext_z(m_daily["us_indpro_yoy"]),
            _ext_z(m_daily["us_retail_yoy"]),
            _ext_z(m_daily["us_payems_mom"]),
            _ext_z(-m_daily["us_unrate"]),
        ],
        axis=1,
    ).mean(axis=1, skipna=True)

    m_daily["us_inflation_score"] = pd.concat(
        [
            _ext_z(m_daily["us_core_pce_yoy"]),
            _ext_z(m_daily["us_core_cpi_yoy"]),
            _ext_z(m_daily["us_cpi_yoy"]),
            _ext_z(m_daily["t5yie"]),
        ],
        axis=1,
    ).mean(axis=1, skipna=True)

    copper_sig = m_daily["imf_copper_yoy"].combine_first(_yoy_pct(m_daily["copper_fut"]))
    m_daily["global_demand_score"] = pd.concat(
        [
            _ext_z(copper_sig),
            _ext_z(m_daily["imf_iron_ore_yoy"]),
            _ext_z(m_daily["copper_gold_ratio"]),
            _ext_z(_yoy_pct(m_daily["fxi"])),
            _ext_z(_yoy_pct(m_daily["eem"])),
        ],
        axis=1,
    ).mean(axis=1, skipna=True)

    m_daily["gold_demand_score"] = pd.concat(
        [
            _ext_z(-m_daily["dfii10"]),
            _ext_z(-m_daily["dtwexbgs"]),
            _ext_z(m_daily["t5yie"]),
            _ext_z(m_daily["vix"]),
            _ext_z(m_daily["hy_spread"]),
            _ext_z(m_daily["gold_silver_ratio"]),
            _ext_z(_yoy_pct(m_daily["gld"])),
        ],
        axis=1,
    ).mean(axis=1, skipna=True)

    m_daily["agri_demand_score"] = pd.concat(
        [
            _ext_z(m_daily["imf_food_yoy"]),
            _ext_z(m_daily["dba_yoy"]),
            _ext_z(_yoy_pct(m_daily["soy_fut"])),
            _ext_z(_yoy_pct(m_daily["corn_fut"])),
            _ext_z(_yoy_pct(m_daily["coffee_fut"])),
            _ext_z(_yoy_pct(m_daily["sugar_fut"])),
        ],
        axis=1,
    ).mean(axis=1, skipna=True)

    # Prepara DataFrames para gravação SQLite
    daily_out = daily.reset_index()
    daily_out["ref_date"] = daily_out["ref_dt"].dt.date.astype(str)
    daily_cols = [
        "ref_date", "selic_meta", "selic_efetiva", "cdi_anual", "ptax_venda", "bvsp", "usdbrl_spot",
        "bova11", "smal11", "ivvb11", "imab11", "b5p211", "irfm11", "lftb11", "sp500", "brent_fut",
        "dgs10", "dgs2", "t10y2y", "fedfunds", "vix", "dtwexbgs", "brent_spot",
        "focus_ipca_12m", "focus_selic_12m", "real_rate_ex_ante",
        "tesouro_pre_short", "tesouro_pre_long", "tesouro_ipca_short", "tesouro_ipca_long",
        "curve_slope_pre", "global_fci",
        "dfii10", "t5yie", "t10yie", "hy_spread", "eurusd", "fxi", "ezu", "eem",
        "gold_fut", "gld", "silver_fut", "copper_fut", "dbc", "dba",
        "soy_fut", "corn_fut", "coffee_fut", "sugar_fut",
        "gold_silver_ratio", "copper_gold_ratio",
        "debb11", "lfin11", "kncr11", "kdif11", "juro11",
        "usdb11", "wrld11", "nasd11", "divo11", "ndiv11",
        "ib5m11", "gold11", "cmdb11", "agri11", "hash11",
        "tesouro_pre_2y", "tesouro_pre_5y", "tesouro_ipca_2y", "tesouro_ipca_5y", "tesouro_ipca_10y",
        "tesouro_be_2y", "tesouro_be_5y", "tesouro_be_2y_comp", "tesouro_be_5y_comp", "curve_slope_ipca",
        "tesouro_pre_selic_spread", "tesouro_br_us_spread_5y",
        "nfci", "ig_spread", "reservas_int", "btc_usd", "qqq", "vt", "emb",
        "embi_brasil", "embi_is_proxy", "dgs5", "vxewz", "em_oas",
    ]
    daily_out = daily_out[daily_cols]

    monthly_out = m_daily.reset_index().rename(columns={"ref_dt": "month_end"})
    monthly_out["ref_month"] = monthly_out["month_end"].dt.strftime("%Y-%m")
    monthly_out["ref_date"] = monthly_out["month_end"].dt.date.astype(str)
    monthly_cols = [
        "ref_month", "ref_date", "selic_meta", "cdi_anual", "ptax_venda", "ipca_12m", "ipca_difusao",
        "ipca_ex0", "ipca_ms", "ipca_ex2", "cores_mean", "cores_std", "cores_mean_12m_est",
        "ipca_accel_3m", "igpm_mensal", "ibcbr_sa", "ibcbr_mom", "ibcbr_qoq_ann", "ibcbr_yoy",
        "dbgg_pib", "dbgg_delta_12m", "balanca_comercial", "balanca_12m", "real_rate_ex_post",
        "real_rate_ex_ante", "focus_ipca_y0", "focus_ipca_y1", "focus_selic_y0", "focus_selic_y1",
        "focus_pib_y0", "focus_cambio_y0", "focus_ipca_12m", "focus_top5_ipca_y0",
        "focus_top5_selic_y0", "focus_div_ipca", "focus_div_selic", "dgs10", "t10y2y", "vix",
        "dtwexbgs", "brent_spot", "global_fci", "bvsp", "regime_label", "regime_growth_score",
        "regime_inflation_score", "fiscal_pressure",
        "dfii10", "t5yie", "t10yie", "hy_spread",
        "us_cpi", "us_core_cpi", "us_core_pce", "us_indpro", "us_retail", "us_payems", "us_unrate",
        "ez_hicp", "cn_cpi", "imf_comm_all", "imf_copper", "imf_iron_ore", "imf_food",
        "gold_fut", "gld", "silver_fut", "copper_fut", "dbc", "dba",
        "soy_fut", "corn_fut", "coffee_fut", "sugar_fut", "fxi", "ezu", "eem",
        "gold_silver_ratio", "copper_gold_ratio",
        "us_cpi_yoy", "us_core_cpi_yoy", "us_core_pce_yoy", "us_indpro_yoy", "us_retail_yoy",
        "us_payems_mom", "ez_hicp_yoy", "cn_cpi_yoy",
        "imf_comm_all_yoy", "imf_copper_yoy", "imf_iron_ore_yoy", "imf_food_yoy",
        "gold_yoy", "dba_yoy", "dbc_yoy",
        "us_growth_score", "us_inflation_score", "global_demand_score",
        "gold_demand_score", "agri_demand_score",
        "tesouro_pre_short", "tesouro_pre_long", "tesouro_ipca_short", "tesouro_ipca_long",
        "curve_slope_pre",
        "tesouro_pre_2y", "tesouro_pre_5y", "tesouro_ipca_2y", "tesouro_ipca_5y", "tesouro_ipca_10y",
        "tesouro_be_2y", "tesouro_be_5y", "tesouro_be_2y_comp", "tesouro_be_5y_comp", "curve_slope_ipca",
        "tesouro_pre_selic_spread", "tesouro_be_focus_gap", "tesouro_ipca_long_delta_3m",
        "tesouro_br_us_spread_5y", "tesouro_curve_stress_score",
        "dgs2", "nfci", "ig_spread",
        "ipca_15", "ipca_servicos_sub", "desocupacao_pnad",
        "pim_pf", "pim_yoy", "pmc_varejo", "pmc_yoy",
        "nfsp_primario_pib", "conta_corrente_pib", "reservas_int",
        "ic_br", "ic_br_yoy", "focus_dbgg_y0", "focus_primario_y0", "emb",
        "embi_brasil", "embi_is_proxy", "embi_delta_3m", "embi_zscore",
        "dgs5", "vxewz", "em_oas",
    ]
    monthly_out = monthly_out[monthly_cols]

    return daily_out, monthly_out


def _pct_rank(series: pd.Series, current: float, window: int) -> float | None:
    s = series.dropna().tail(window)
    if len(s) < 6:
        return None
    return float((s <= current).mean() * 100.0)


def _semantic_signal(indicator_id: str, current: float, delta_3m: float | None, z_score: float | None) -> str:
    if z_score is None:
        return "neutro"
    if indicator_id in {
        "ipca_12m", "cores_mean_12m_est", "ipca_difusao", "ipca_15", "ipca_servicos_sub",
        "dbgg_pib", "nfsp_primario_pib", "desocupacao_pnad", "embi_brasil", "vxewz", "em_oas",
        "vix", "dgs10", "dgs5", "ptax_venda",
        "us_cpi_yoy", "us_core_pce_yoy", "hy_spread", "ig_spread", "nfci",
        "us_unrate", "us_inflation_score", "gold_demand_score",
        "tesouro_be_2y", "tesouro_be_5y", "tesouro_ipca_5y", "tesouro_curve_stress_score",
    }:
        if z_score >= 1.0 or (delta_3m is not None and delta_3m > 0.6 and indicator_id in {"ipca_12m", "dbgg_pib"}):
            return "alerta"
        if z_score <= -0.5:
            return "favoravel"
        return "atencao" if z_score > 0.35 else "neutro"
    if indicator_id in {
        "ibcbr_sa", "pim_yoy", "pmc_yoy", "bvsp", "balanca_12m", "conta_corrente_pib", "reservas_int",
        "ic_br_yoy", "us_growth_score", "global_demand_score", "agri_demand_score",
        "imf_copper_yoy", "imf_iron_ore_yoy",
    }:
        if z_score >= 0.5:
            return "favoravel"
        if z_score <= -0.8:
            return "alerta"
        return "neutro"
    return "neutro"


def compute_indicators_summary(monthly_df: pd.DataFrame) -> pd.DataFrame:
    """Consolida KPIs atuais, deltas, percentis 5a/10a, z-score e sparklines."""
    if monthly_df.empty:
        return pd.DataFrame()

    specs = [
        ("selic_meta", "Selic Meta", "Juros", "% a.a."),
        ("real_rate_ex_ante", "Juro Real ex-ante", "Juros", "% a.a."),
        ("real_rate_ex_post", "Juro Real ex-post", "Juros", "% a.a."),
        ("tesouro_pre_selic_spread", "Spread Pre 2a − Selic", "Juros", "p.p."),
        ("curve_slope_pre", "Inclinação Pre (Longo−Curto)", "Juros", "p.p."),
        ("tesouro_ipca_5y", "Juro Real 5a (IPCA+)", "Juros", "% a.a."),
        ("tesouro_curve_stress_score", "Score Stress da Curva TD", "Juros", "z-score"),
        ("embi_brasil", "Risco-País (EMBI+ / Proxy)", "Fiscal", "bps"),
        ("vxewz", "Volatilidade ETF Brasil (VXEWZ)", "Fiscal", "pts"),
        ("em_oas", "Spread Crédito EM (OAS)", "Global", "p.p."),
        ("ipca_12m", "IPCA 12m", "Inflação", "%"),
        ("cores_mean_12m_est", "Média dos Núcleos (12m est.)", "Inflação", "%"),
        ("ipca_15", "IPCA-15 mensal", "Inflação", "% m/m"),
        ("ipca_servicos_sub", "IPCA Serviços Subjacentes", "Inflação", "% m/m"),
        ("tesouro_be_2y", "Inflação Implícita 2a (Tesouro)", "Inflação", "% a.a."),
        ("tesouro_be_5y", "Inflação Implícita 5a (Tesouro)", "Inflação", "% a.a."),
        ("ipca_difusao", "Difusão do IPCA", "Inflação", "%"),
        ("igpm_mensal", "IGP-M mensal", "Inflação", "% m/m"),
        ("ptax_venda", "Câmbio PTAX", "Câmbio", "R$/US$"),
        ("ibcbr_sa", "IBC-Br (dessaz.)", "Atividade", "pts"),
        ("ibcbr_yoy", "IBC-Br YoY", "Atividade", "%"),
        ("desocupacao_pnad", "Desocupação (PNAD)", "Atividade", "%"),
        ("pim_yoy", "Prod. Industrial PIM-PF (YoY)", "Atividade", "%"),
        ("pmc_yoy", "Vendas no Varejo PMC (YoY)", "Atividade", "%"),
        ("dbgg_pib", "DBGG / PIB", "Fiscal", "% PIB"),
        ("nfsp_primario_pib", "NFSP Primário 12m (% PIB)", "Fiscal", "% PIB"),
        ("balanca_12m", "Balança Comercial 12m", "Externo", "US$ mi"),
        ("conta_corrente_pib", "Conta Corrente 12m (% PIB)", "Externo", "% PIB"),
        ("reservas_int", "Reservas Internacionais", "Externo", "US$ mi"),
        ("ic_br_yoy", "IC-Br Commodities (YoY)", "Externo", "%"),
        ("bvsp", "Ibovespa", "Mercado", "pts"),
        ("dgs10", "Treasury 10Y (EUA)", "Global", "% a.a."),
        ("dfii10", "TIPS Real 10Y (EUA)", "EUA", "% a.a."),
        ("t5yie", "Breakeven 5Y (EUA)", "EUA", "% a.a."),
        ("hy_spread", "Spread High Yield (EUA)", "EUA", "p.p."),
        ("ig_spread", "Spread Crédito IG (EUA)", "EUA", "p.p."),
        ("nfci", "Condições Financeiras EUA (NFCI)", "EUA", "z-score"),
        ("us_cpi_yoy", "CPI EUA (YoY)", "EUA", "%"),
        ("us_core_pce_yoy", "Core PCE EUA (YoY)", "EUA", "%"),
        ("us_indpro_yoy", "Prod. Industrial EUA (YoY)", "EUA", "%"),
        ("us_unrate", "Desemprego EUA", "EUA", "%"),
        ("ez_hicp_yoy", "HICP Zona do Euro (YoY)", "Global", "%"),
        ("cn_cpi_yoy", "CPI China (YoY)", "Global", "%"),
        ("vix", "VIX", "Global", "pts"),
        ("global_fci", "Condições Globais (FCI)", "Global", "z-score"),
        ("gold_fut", "Ouro Futuros", "Ouro & Commodities", "US$/oz"),
        ("copper_gold_ratio", "Razão Cobre/Ouro", "Ouro & Commodities", "×100"),
        ("imf_comm_all_yoy", "Commodities FMI (YoY)", "Ouro & Commodities", "%"),
        ("imf_copper_yoy", "Cobre FMI (YoY)", "Ouro & Commodities", "%"),
        ("imf_iron_ore_yoy", "Minério de Ferro FMI (YoY)", "Ouro & Commodities", "%"),
        ("imf_food_yoy", "Alimentos/Agro FMI (YoY)", "Ouro & Commodities", "%"),
        ("dba_yoy", "ETF Agrárias DBA (YoY)", "Ouro & Commodities", "%"),
        ("us_growth_score", "Score Crescimento EUA", "Scores Externos", "z-score"),
        ("us_inflation_score", "Score Inflação EUA", "Scores Externos", "z-score"),
        ("global_demand_score", "Score Demanda Global", "Scores Externos", "z-score"),
        ("gold_demand_score", "Score Demanda Ouro", "Scores Externos", "z-score"),
        ("agri_demand_score", "Score Demanda Agrária", "Scores Externos", "z-score"),
    ]

    work = monthly_df.copy().sort_values("ref_month")
    work["year"] = work["ref_month"].str.slice(0, 4)
    cur_year = str(work["year"].iloc[-1])
    prev_year_rows = work[work["year"] < cur_year]

    rows: list[dict[str, Any]] = []
    for ind_id, label, cat, unit in specs:
        if ind_id not in work.columns:
            continue
        s = pd.to_numeric(work[ind_id], errors="coerce").dropna()
        if s.empty:
            continue
        idx_last = s.index[-1]
        as_of = str(work.loc[idx_last, "ref_date"])
        cur = float(s.iloc[-1])
        d1 = float(cur - s.iloc[-2]) if len(s) >= 2 else None
        d3 = float(cur - s.iloc[-4]) if len(s) >= 4 else None
        d12 = float(cur - s.iloc[-13]) if len(s) >= 13 else None

        ytd: float | None = None
        if not prev_year_rows.empty and ind_id in prev_year_rows.columns:
            prev_vals = pd.to_numeric(prev_year_rows[ind_id], errors="coerce").dropna()
            if not prev_vals.empty:
                ytd = float(cur - float(prev_vals.iloc[-1]))

        p5 = _pct_rank(s, cur, 60)
        p10 = _pct_rank(s, cur, 120)
        tail = s.tail(60)
        z = float((cur - tail.mean()) / tail.std()) if len(tail) >= 12 and float(tail.std()) > 0 else 0.0
        direction = "alta" if (d1 is not None and d1 > 1e-6) else ("queda" if (d1 is not None and d1 < -1e-6) else "estavel")
        signal = _semantic_signal(ind_id, cur, d3, z)
        spark = [round(float(v), 4) for v in s.tail(18).tolist()]

        rows.append(
            {
                "indicator_id": ind_id,
                "label_pt": label,
                "category": cat,
                "unit": unit,
                "as_of_date": as_of,
                "current_value": round(cur, 4),
                "delta_1m": round(d1, 4) if d1 is not None else None,
                "delta_3m": round(d3, 4) if d3 is not None else None,
                "delta_12m": round(d12, 4) if d12 is not None else None,
                "delta_ytd": round(ytd, 4) if ytd is not None else None,
                "pct_rank_5y": round(p5, 1) if p5 is not None else None,
                "pct_rank_10y": round(p10, 1) if p10 is not None else None,
                "z_score": round(z, 3),
                "direction": direction,
                "signal": signal,
                "sparkline_json": json.dumps(spark),
            }
        )
    return pd.DataFrame(rows)


def build_all(conn: sqlite3.Connection) -> dict[str, int]:
    """Executa o comando build e grava as tabelas analíticas no SQLite."""
    daily_df, monthly_df = build_macro_panels(conn)
    summary_df = compute_indicators_summary(monthly_df)
    replace_table_from_df(conn, "macro_panel_daily", daily_df)
    replace_table_from_df(conn, "macro_panel_monthly", monthly_df)
    replace_table_from_df(conn, "indicators_summary", summary_df)
    conn.commit()
    return {
        "macro_panel_daily": len(daily_df),
        "macro_panel_monthly": len(monthly_df),
        "indicators_summary": len(summary_df),
    }


def compute_focus_revisions(conn: sqlite3.Connection, endpoint: str = "ExpectativasMercadoAnuais") -> list[dict[str, Any]]:
    """Calcula revisões do Focus em 1s, 4s e 13s + comparação com Top 5."""
    df = query_df(
        conn,
        """
        SELECT indicator, survey_date, ref_period, median, std, min_val, max_val, respondents
        FROM raw_focus
        WHERE endpoint = ? AND ref_base = 0
        ORDER BY survey_date ASC
        """,
        (endpoint,),
    )
    if df.empty:
        return []
    df["survey_dt"] = pd.to_datetime(df["survey_date"])
    cur_year = date.today().year
    df = df[df["ref_period"].isin([str(cur_year), str(cur_year + 1), str(cur_year + 2)])]
    if df.empty:
        return []

    top5_df = query_df(
        conn,
        """
        SELECT indicator, survey_date, ref_period, median
        FROM raw_focus
        WHERE endpoint = 'ExpectativasMercadoTop5Anuais' AND ref_base = 0
        ORDER BY survey_date ASC
        """,
    )
    top5_latest: dict[tuple[str, str], float] = {}
    if not top5_df.empty:
        last_t5 = top5_df.sort_values("survey_date").groupby(["indicator", "ref_period"]).last().reset_index()
        for r in last_t5.to_dict(orient="records"):
            if pd.notna(r["median"]):
                top5_latest[(str(r["indicator"]), str(r["ref_period"]))] = float(r["median"])

    out: list[dict[str, Any]] = []
    for (ind, ref_p), grp in df.groupby(["indicator", "ref_period"]):
        grp = grp.sort_values("survey_dt")
        last = grp.iloc[-1]
        last_dt = last["survey_dt"]
        val_now = float(last["median"]) if pd.notna(last["median"]) else None
        if val_now is None:
            continue

        def _val_at_lag(
            days: int,
            _last_dt: pd.Timestamp = last_dt,
            _grp: pd.DataFrame = grp,
        ) -> float | None:
            cutoff = _last_dt - pd.Timedelta(days=days)
            sub = _grp[_grp["survey_dt"] <= cutoff]
            if sub.empty or pd.isna(sub.iloc[-1]["median"]):
                return None
            return float(sub.iloc[-1]["median"])

        v1 = _val_at_lag(7)
        v4 = _val_at_lag(28)
        v13 = _val_at_lag(91)
        t5 = top5_latest.get((str(ind), str(ref_p)))
        out.append(
            {
                "indicator": str(ind),
                "ref_period": str(ref_p),
                "survey_date": last_dt.date().isoformat(),
                "median": round(val_now, 4),
                "std": round(float(last["std"]), 4) if pd.notna(last["std"]) else None,
                "min_val": round(float(last["min_val"]), 4) if pd.notna(last["min_val"]) else None,
                "max_val": round(float(last["max_val"]), 4) if pd.notna(last["max_val"]) else None,
                "respondents": int(last["respondents"]) if pd.notna(last["respondents"]) else None,
                "rev_1w": round(val_now - v1, 4) if v1 is not None else None,
                "rev_4w": round(val_now - v4, 4) if v4 is not None else None,
                "rev_13w": round(val_now - v13, 4) if v13 is not None else None,
                "top5_median": round(t5, 4) if t5 is not None else None,
                "div_top5": round(t5 - val_now, 4) if t5 is not None else None,
            }
        )
    return sorted(out, key=lambda x: (x["indicator"], x["ref_period"]))
