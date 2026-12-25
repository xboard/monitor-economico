"""Inferências macroeconômicas globais: recessão EUA (12m), regime global e ativos externos."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pandas as pd

# Pesos transparentes dos 5 sinais causais para probabilidade de recessão EUA (12 meses)
RECESSION_WEIGHTS: dict[str, float] = {
    "curve": 0.32,
    "sahm": 0.25,
    "credit": 0.18,
    "activity": 0.15,
    "fci": 0.10,
}

# Cenários de retorno 252 DU parametrizados em desvios-padrão (sigma) e sensibilidades macro
GLOBAL_ASSET_SPECS: tuple[dict[str, Any], ...] = (
    {
        "id": "gold",
        "label": "Ouro (GLD / GC=F)",
        "ticker_ref": "GLD",
        "daily_col": "gld",
        "fallback_col": "gold_fut",
        "asset_class": "Proteção Real",
        "default_vol": 0.15,
    },
    {
        "id": "oil",
        "label": "Petróleo Brent (BZ=F)",
        "ticker_ref": "BZ=F",
        "daily_col": "brent_fut",
        "fallback_col": "brent_spot",
        "asset_class": "Energia",
        "default_vol": 0.32,
    },
    {
        "id": "us_eq",
        "label": "Ações EUA (S&P 500)",
        "ticker_ref": "^GSPC",
        "daily_col": "sp500",
        "fallback_col": None,
        "asset_class": "Renda Variável EUA",
        "default_vol": 0.17,
    },
    {
        "id": "eu_eq",
        "label": "Ações Europa (EZU)",
        "ticker_ref": "EZU",
        "daily_col": "ezu",
        "fallback_col": None,
        "asset_class": "Renda Variável Global",
        "default_vol": 0.19,
    },
    {
        "id": "cn_eq",
        "label": "Ações China (FXI)",
        "ticker_ref": "FXI",
        "daily_col": "fxi",
        "fallback_col": None,
        "asset_class": "Renda Variável Global",
        "default_vol": 0.27,
    },
    {
        "id": "em_eq",
        "label": "Emergentes (EEM)",
        "ticker_ref": "EEM",
        "daily_col": "eem",
        "fallback_col": None,
        "asset_class": "Renda Variável EM",
        "default_vol": 0.21,
    },
    {
        "id": "agri",
        "label": "Commodities Agrárias (DBA)",
        "ticker_ref": "DBA",
        "daily_col": "dba",
        "fallback_col": None,
        "asset_class": "Agrárias",
        "default_vol": 0.14,
    },
    {
        "id": "tips",
        "label": "Juro Real EUA (TIPS 10Y)",
        "ticker_ref": "DFII10",
        "daily_col": None,
        "fallback_col": None,
        "asset_class": "Renda Fixa Real EUA",
        "default_vol": 0.08,
    },
)

CORR_SERIES_SPECS: tuple[tuple[str, str], ...] = (
    ("sp500", "S&P 500"),
    ("ezu", "Europa (EZU)"),
    ("fxi", "China (FXI)"),
    ("eem", "Emergentes (EEM)"),
    ("gld", "Ouro (GLD)"),
    ("brent_fut", "Petróleo"),
    ("dba", "Agrárias (DBA)"),
    ("bvsp", "Ibovespa"),
    ("usdbrl_spot", "USD/BRL"),
)


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def _sigmoid(x: float) -> float:
    xc = max(-12.0, min(12.0, x))
    return 1.0 / (1.0 + math.exp(-xc))


def _clip(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def _safe_float(val: Any) -> float | None:
    if val is None:
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _last_valid(df: pd.DataFrame, col: str) -> float | None:
    if df.empty or col not in df.columns:
        return None
    s = pd.to_numeric(df[col], errors="coerce").dropna()
    return float(s.iloc[-1]) if not s.empty else None


def _daily_stats(
    daily_df: pd.DataFrame,
    primary_col: str | None,
    fallback_col: str | None,
    default_vol: float,
) -> tuple[float | None, float]:
    """Calcula retorno 12m realizado (%) e volatilidade anualizada (decimal) de série diária."""
    if daily_df.empty:
        return None, default_vol
    s = pd.Series(dtype=float)
    for col in (primary_col, fallback_col):
        if col and col in daily_df.columns:
            cand = pd.to_numeric(daily_df[col], errors="coerce").dropna()
            if len(cand) >= 20:
                s = cand
                break
    if len(s) < 20:
        return None, default_vol
    rets = s.pct_change(fill_method=None).dropna()
    vol = float(rets.tail(252).std() * math.sqrt(252.0)) if len(rets) >= 20 else default_vol
    if not math.isfinite(vol) or vol < 0.02:
        vol = default_vol
    ret_12m: float | None = None
    if len(s) >= 252 and float(s.iloc[-252]) > 0:
        ret_12m = (float(s.iloc[-1]) / float(s.iloc[-252]) - 1.0) * 100.0
    elif len(s) >= 60 and float(s.iloc[0]) > 0:
        years = max(len(s) / 252.0, 0.25)
        ret_12m = ((float(s.iloc[-1]) / float(s.iloc[0])) ** (1.0 / years) - 1.0) * 100.0
    return (round(ret_12m, 2) if ret_12m is not None else None), round(vol, 4)


def _classify_recession_risk(prob_pct: float) -> tuple[str, str]:
    if prob_pct < 20.0:
        return "Baixo", "sig-ok"
    if prob_pct < 35.0:
        return "Moderado", "sig-warn"
    if prob_pct < 55.0:
        return "Elevado", "sig-warn"
    return "Alto", "sig-err"


def _compute_recession_point(
    t10y2y_3m: float | None,
    t10y2y_min_12m: float | None,
    t10y2y_cur: float | None,
    sahm_val: float | None,
    hy_level: float | None,
    hy_chg_6m: float | None,
    us_growth_score: float | None,
    global_fci: float | None,
) -> dict[str, Any]:
    raw_signals: dict[str, float] = {}
    if t10y2y_3m is not None:
        raw_signals["curve"] = _norm_cdf(-0.65 - 0.72 * t10y2y_3m)
    if sahm_val is not None:
        raw_signals["sahm"] = _sigmoid((sahm_val - 0.38) / 0.14)
    if hy_level is not None:
        chg = _clip(hy_chg_6m or 0.0, -2.0, 3.0)
        raw_signals["credit"] = _sigmoid((hy_level - 4.80) / 0.85 + 0.35 * chg)
    if us_growth_score is not None:
        raw_signals["activity"] = _sigmoid((-us_growth_score - 0.35) / 0.75)
    if global_fci is not None:
        raw_signals["fci"] = _sigmoid((global_fci - 0.45) / 0.80)

    if not raw_signals:
        return {"available": False, "prob_pct": None, "signals": {}, "disinversion_bonus_pp": 0.0}

    weight_sum = sum(RECESSION_WEIGHTS[k] for k in raw_signals)
    base_prob = sum(raw_signals[k] * RECESSION_WEIGHTS[k] for k in raw_signals) / weight_sum

    # Alerta clássico de ciclo tardio: desinversão após inversão relevante nos últimos 12m
    disinversion = (
        t10y2y_min_12m is not None
        and t10y2y_cur is not None
        and t10y2y_min_12m < -0.15
        and t10y2y_cur > 0.0
    )
    bonus = 0.05 if disinversion else 0.0
    prob = _clip(base_prob + bonus, 0.03, 0.85)
    return {
        "available": True,
        "prob_pct": round(prob * 100.0, 1),
        "signals": {k: round(v * 100.0, 1) for k, v in raw_signals.items()},
        "disinversion_bonus_pp": round(bonus * 100.0, 1),
        "weight_coverage_pct": round(weight_sum * 100.0, 0),
    }


def compute_us_recession_model(monthly_df: pd.DataFrame) -> dict[str, Any]:
    """Calcula probabilidade causal de recessão nos EUA em 12m e sua série histórica."""
    if monthly_df.empty:
        return {
            "available": False,
            "prob_pct": None,
            "risk_level": "Sem dados",
            "signal_class": "",
            "ref_month": None,
            "summary": "Colete as séries do FRED (skip_ingest: false) para estimar o risco de recessão nos EUA.",
            "components": [],
            "metrics": {},
            "history": [],
            "sparkline": [],
        }

    work = monthly_df.sort_values("ref_month").copy().reset_index(drop=True)

    def _col(name: str) -> pd.Series[Any]:
        if name in work.columns:
            return pd.to_numeric(work[name], errors="coerce")
        return pd.Series(np.nan, index=work.index, dtype=float)

    t10y2y = _col("t10y2y")
    t10y2y_3m = t10y2y.rolling(3, min_periods=1).mean()
    t10y2y_min12 = t10y2y.rolling(12, min_periods=3).min()

    unrate = _col("us_unrate")
    unrate_3m = unrate.rolling(3, min_periods=1).mean()
    # Regra de Sahm causal: média móvel 3m menos mínima dos 12 meses anteriores (shifted 1)
    unrate_prev12_min = unrate_3m.rolling(12, min_periods=6).min().shift(1)
    sahm_series = unrate_3m - unrate_prev12_min

    hy = _col("hy_spread")
    hy_chg6 = hy.diff(6)
    us_growth = _col("us_growth_score")
    fci = _col("global_fci")

    history: list[dict[str, Any]] = []
    start_idx = max(0, len(work) - 60)
    for idx in range(start_idx, len(work)):
        pt = _compute_recession_point(
            _safe_float(t10y2y_3m.iloc[idx]),
            _safe_float(t10y2y_min12.iloc[idx]),
            _safe_float(t10y2y.iloc[idx]),
            _safe_float(sahm_series.iloc[idx]),
            _safe_float(hy.iloc[idx]),
            _safe_float(hy_chg6.iloc[idx]),
            _safe_float(us_growth.iloc[idx]),
            _safe_float(fci.iloc[idx]),
        )
        if not pt["available"]:
            continue
        history.append(
            {
                "ref_month": str(work.loc[idx, "ref_month"]),
                "prob_pct": pt["prob_pct"],
                "t10y2y": round(float(t10y2y.iloc[idx]), 2) if pd.notna(t10y2y.iloc[idx]) else None,
                "sahm": round(float(sahm_series.iloc[idx]), 2) if pd.notna(sahm_series.iloc[idx]) else None,
                "hy_spread": round(float(hy.iloc[idx]), 2) if pd.notna(hy.iloc[idx]) else None,
            }
        )

    if not history:
        return {
            "available": False,
            "prob_pct": None,
            "risk_level": "Sem dados",
            "signal_class": "",
            "ref_month": None,
            "summary": "Sinais insuficientes (curva 10Y-2Y, desemprego, HY ou atividade) para estimar recessão nos EUA.",
            "components": [],
            "metrics": {},
            "history": [],
            "sparkline": [],
        }

    # Último ponto válido
    last_i = len(work) - 1
    cur_pt: dict[str, Any] | None = None
    while last_i >= 0:
        cand_pt = _compute_recession_point(
            _safe_float(t10y2y_3m.iloc[last_i]),
            _safe_float(t10y2y_min12.iloc[last_i]),
            _safe_float(t10y2y.iloc[last_i]),
            _safe_float(sahm_series.iloc[last_i]),
            _safe_float(hy.iloc[last_i]),
            _safe_float(hy_chg6.iloc[last_i]),
            _safe_float(us_growth.iloc[last_i]),
            _safe_float(fci.iloc[last_i]),
        )
        if cand_pt["available"]:
            cur_pt = cand_pt
            break
        last_i -= 1

    if cur_pt is None:
        return {
            "available": False,
            "prob_pct": None,
            "risk_level": "Sem dados",
            "signal_class": "",
            "ref_month": None,
            "summary": "Sinais insuficientes para estimar recessão nos EUA.",
            "components": [],
            "metrics": {},
            "history": [],
            "sparkline": [],
        }

    prob_pct = float(cur_pt["prob_pct"])
    risk_level, signal_class = _classify_recession_risk(prob_pct)
    ref_m = str(work.loc[last_i, "ref_month"])
    t10_cur = _safe_float(t10y2y.iloc[last_i])
    sahm_cur = _safe_float(sahm_series.iloc[last_i])
    hy_cur = _safe_float(hy.iloc[last_i])
    hy_c6_cur = _safe_float(hy_chg6.iloc[last_i])
    usg_cur = _safe_float(us_growth.iloc[last_i])
    fci_cur = _safe_float(fci.iloc[last_i])
    disinv_pp = float(cur_pt["disinversion_bonus_pp"])

    comp_meta = [
        ("curve", "Curva 10Y−2Y (Probit)", t10_cur, "p.p."),
        ("sahm", "Regra de Sahm (Desemprego)", sahm_cur, "p.p."),
        ("credit", "Spread High Yield (EUA)", hy_cur, "p.p."),
        ("activity", "Atividade & Emprego EUA", usg_cur, "z-score"),
        ("fci", "Condições Globais (FCI)", fci_cur, "z-score"),
    ]
    components: list[dict[str, Any]] = []
    for key, label, raw_v, unit in comp_meta:
        sig_pct = cur_pt["signals"].get(key)
        components.append(
            {
                "id": key,
                "label": label,
                "weight_pct": round(RECESSION_WEIGHTS[key] * 100.0, 0),
                "raw_value": round(raw_v, 2) if raw_v is not None else None,
                "unit": unit,
                "signal_prob_pct": sig_pct,
                "active": sig_pct is not None,
            }
        )

    drivers_txt: list[str] = []
    if t10_cur is not None:
        if t10_cur < 0:
            drivers_txt.append(f"curva 10Y−2Y invertida ({t10_cur:+.2f} p.p.)")
        elif disinv_pp > 0:
            drivers_txt.append(f"desinversão recente da curva ({t10_cur:+.2f} p.p.; +{disinv_pp:.0f} p.p. alerta)")
        else:
            drivers_txt.append(f"curva positiva ({t10_cur:+.2f} p.p.)")
    if sahm_cur is not None:
        drivers_txt.append(
            f"Sahm em {sahm_cur:+.2f} p.p." + (" (gatilho ≥ 0,50)" if sahm_cur >= 0.50 else "")
        )
    if hy_cur is not None:
        drivers_txt.append(f"HY em {hy_cur:.2f} p.p.")

    summary = (
        f"Risco {risk_level.lower()} ({prob_pct:.1f}% em 12 meses, ref. {ref_m})"
        + (f": {', '.join(drivers_txt)}." if drivers_txt else ".")
    )

    return {
        "available": True,
        "prob_pct": prob_pct,
        "risk_level": risk_level,
        "signal_class": signal_class,
        "ref_month": ref_m,
        "disinversion_bonus_pp": disinv_pp,
        "weight_coverage_pct": cur_pt["weight_coverage_pct"],
        "summary": summary,
        "components": components,
        "metrics": {
            "t10y2y_pp": round(t10_cur, 2) if t10_cur is not None else None,
            "sahm_pp": round(sahm_cur, 2) if sahm_cur is not None else None,
            "hy_spread_pp": round(hy_cur, 2) if hy_cur is not None else None,
            "hy_chg_6m_pp": round(hy_c6_cur, 2) if hy_c6_cur is not None else None,
            "us_growth_z": round(usg_cur, 2) if usg_cur is not None else None,
            "global_fci_z": round(fci_cur, 2) if fci_cur is not None else None,
        },
        "history": history,
        "sparkline": [float(h["prob_pct"]) for h in history[-24:]],
    }


def _classify_us_regime(us_g: float | None, us_i: float | None) -> tuple[str, str]:
    if us_g is None or us_i is None:
        return "Indefinido", "Amostra insuficiente para classificar o quadrante EUA."
    if us_g >= 0 and us_i < 0:
        return (
            "Goldilocks / Desinflação EUA",
            "Atividade norte-americana resiliente com inflação cedendo — ambiente historicamente construtivo para risco global.",
        )
    if us_g >= 0 and us_i >= 0:
        return (
            "Superaquecimento / Higher-for-Longer",
            "Crescimento firme acompanhado de inflação pressionada nos EUA, sustentando juros reais altos e dólar firme.",
        )
    if us_g < 0 and us_i >= 0:
        return (
            "Estagflação EUA",
            "Desaceleração econômica com inflação persistente nos EUA — cenário desafiador para ações e favorável a proteção real.",
        )
    return (
        "Desaceleração / Risco Recessivo",
        "Perda de tração da atividade com alívio inflacionário nos EUA, elevando expectativa de cortes do Fed e busca por proteção.",
    )


def _bias_label(score: float) -> tuple[str, str]:
    if score >= 0.45:
        return "Construtivo", "sig-ok"
    if score <= -0.45:
        return "Cauteloso", "sig-err"
    return "Neutro", "sig-warn"


def _compute_global_correlation(daily_df: pd.DataFrame) -> dict[str, Any]:
    """Correlação mensal (até 36 meses) entre ativos globais, commodities e Brasil."""
    if daily_df.empty or "ref_date" not in daily_df.columns:
        return {"labels": [], "matrix": [], "n_months": 0}
    work = daily_df.copy()
    work["ref_dt"] = pd.to_datetime(work["ref_date"], errors="coerce")
    work = work.dropna(subset=["ref_dt"]).set_index("ref_dt").sort_index()
    available: list[tuple[str, str]] = []
    cols_df = pd.DataFrame(index=work.index)
    for col, label in CORR_SERIES_SPECS:
        if col in work.columns:
            s = pd.to_numeric(work[col], errors="coerce")
            if s.dropna().shape[0] >= 60:
                cols_df[col] = s
                available.append((col, label))
    if len(available) < 3:
        return {"labels": [], "matrix": [], "n_months": 0}
    m_rets = cols_df.resample("ME").last().pct_change(fill_method=None).dropna(how="all").tail(36)
    if len(m_rets) < 6:
        return {"labels": [], "matrix": [], "n_months": 0}
    corr = m_rets.corr(min_periods=6)
    labels = [lbl for _, lbl in available]
    keys = [k for k, _ in available]
    matrix: list[list[float | None]] = []
    for k1 in keys:
        row_vals: list[float | None] = []
        for k2 in keys:
            v = corr.loc[k1, k2] if k1 in corr.index and k2 in corr.columns else np.nan
            fv = _safe_float(v)
            row_vals.append(round(fv, 2) if fv is not None else None)
        matrix.append(row_vals)
    return {"labels": labels, "matrix": matrix, "n_months": int(len(m_rets))}


def build_global_scenarios(daily_df: pd.DataFrame, monthly_df: pd.DataFrame) -> dict[str, Any]:
    """Consolida recessão EUA, regime global, 3 cenários globais e inferências por classe de ativo."""
    recession = compute_us_recession_model(monthly_df)
    p_rec = (float(recession["prob_pct"]) / 100.0) if recession.get("available") and recession.get("prob_pct") is not None else 0.25

    us_g = _last_valid(monthly_df, "us_growth_score")
    us_i = _last_valid(monthly_df, "us_inflation_score")
    g_dem = _last_valid(monthly_df, "global_demand_score")
    gold_dem = _last_valid(monthly_df, "gold_demand_score")
    agri_dem = _last_valid(monthly_df, "agri_demand_score")
    fci = _last_valid(monthly_df, "global_fci")
    dfii10 = _last_valid(monthly_df, "dfii10")
    t5yie = _last_valid(monthly_df, "t5yie")
    t10y2y = _last_valid(monthly_df, "t10y2y")
    hy = _last_valid(monthly_df, "hy_spread")
    vix = _last_valid(monthly_df, "vix")
    pce = _last_valid(monthly_df, "us_core_pce_yoy")
    cpi_us = _last_valid(monthly_df, "us_cpi_yoy")
    ez_hicp = _last_valid(monthly_df, "ez_hicp_yoy")
    cn_cpi = _last_valid(monthly_df, "cn_cpi_yoy")
    dtwex = _last_valid(monthly_df, "dtwexbgs")
    fedfunds = _last_valid(daily_df, "fedfunds")

    regime_label, regime_summary = _classify_us_regime(us_g, us_i)

    # Juro real curto ex-post dos EUA (aproximação simples da restritividade do Fed)
    us_real_policy = round(fedfunds - pce, 2) if (fedfunds is not None and pce is not None) else None
    fed_reading = "—"
    if us_real_policy is not None:
        if us_real_policy >= 1.75:
            fed_reading = "Política restritiva (espaço para cortes se atividade ceder)"
        elif us_real_policy <= 0.0:
            fed_reading = "Política estimulativa"
        else:
            fed_reading = "Política próxima do neutro"

    # Trajetória do quadrante EUA (últimos 18 meses)
    us_trajectory: list[dict[str, Any]] = []
    if not monthly_df.empty and "us_growth_score" in monthly_df.columns and "us_inflation_score" in monthly_df.columns:
        m_sorted = monthly_df.sort_values("ref_month").tail(18)
        for row in m_sorted[["ref_month", "us_growth_score", "us_inflation_score"]].to_dict(orient="records"):
            gv = _safe_float(row["us_growth_score"])
            iv = _safe_float(row["us_inflation_score"])
            if gv is not None and iv is not None:
                lbl, _ = _classify_us_regime(gv, iv)
                us_trajectory.append(
                    {
                        "ref_month": str(row["ref_month"]),
                        "growth_score": round(gv, 3),
                        "inflation_score": round(iv, 3),
                        "regime_label": lbl,
                    }
                )

    # Probabilidades dos 3 cenários globais (soma exata = 100%, ancorada em P(Recessão EUA))
    g_risk = (
        0.35 * _clip(us_i or 0.0, -2.0, 2.0)
        + 0.30 * _clip(fci or 0.0, -2.0, 2.0)
        - 0.35 * _clip(g_dem or 0.0, -2.0, 2.0)
    )
    p_soft = round(_clip((1.0 - p_rec) * (0.44 - 0.14 * g_risk), 0.10, 0.65), 4)
    p_rec_r = round(p_rec, 4)
    p_base = round(max(0.05, 1.0 - p_soft - p_rec_r), 4)
    # Fecha exatamente em 1.0
    diff_p = round(1.0 - (p_soft + p_base + p_rec_r), 4)
    p_base = round(p_base + diff_p, 4)

    global_scenarios = [
        {
            "id": "pouso_suave",
            "label": "Pouso Suave / Construtivo",
            "probability_pct": round(p_soft * 100.0, 1),
            "description": "Desinflação EUA sem recessão, Fed flexível, dólar mais moderado e demanda global estável.",
        },
        {
            "id": "base_moderacao",
            "label": "Base / Moderação ou Aperto",
            "probability_pct": round(p_base * 100.0, 1),
            "description": "Crescimento morno com juros reais elevados por mais tempo; seletividade entre commodities e bolsa.",
        },
        {
            "id": "recessao_eua",
            "label": "Recessão EUA / Risk-Off",
            "probability_pct": round(p_rec_r * 100.0, 1),
            "description": "Contração da atividade nos EUA com abertura de crédito HY, queda de energia/ações e busca por ouro e TIPS.",
        },
    ]

    # Sinais normalizados (fallback 0.0 apenas na composição interna se ausente)
    sg = _clip(us_g or 0.0, -2.0, 2.0)
    si = _clip(us_i or 0.0, -2.0, 2.0)
    sd = _clip(g_dem or 0.0, -2.0, 2.0)
    so = _clip(gold_dem or 0.0, -2.0, 2.0)
    sa = _clip(agri_dem or 0.0, -2.0, 2.0)
    sf = _clip(fci or 0.0, -2.0, 2.0)
    tips_sig = _clip(((dfii10 if dfii10 is not None else 1.5) - 1.2) / 0.9, -2.0, 2.0)
    dxy_chg_12m = None
    if not daily_df.empty and "dtwexbgs" in daily_df.columns:
        sdxy = pd.to_numeric(daily_df["dtwexbgs"], errors="coerce").dropna()
        if len(sdxy) >= 252 and float(sdxy.iloc[-252]) > 0:
            dxy_chg_12m = (float(sdxy.iloc[-1]) / float(sdxy.iloc[-252]) - 1.0) * 100.0
    dxy_sig = _clip((dxy_chg_12m or 0.0) / 6.0, -2.0, 2.0)

    # Inferências e retornos indicativos por cenário (252 DU) para futuro portfólio global
    # Baseado em sinais causais × volatilidade empírica (não é recomendação)
    asset_models: dict[str, tuple[float, float, float, float, str]] = {
        # id: (score [-2,2], ret_soft_sigma, ret_base_sigma, ret_rec_sigma, driver_text)
        "gold": (
            _clip(0.55 * so + 0.35 * (p_rec - 0.25) * 3.0 - 0.20 * sf + 0.15 * si, -2.0, 2.0),
            0.35,
            0.15 + 0.25 * so,
            0.85,
            "TIPS 10Y real, dólar global, inflação implícita e hedge de recessão",
        ),
        "oil": (
            _clip(0.50 * sd + 0.35 * sg - 0.55 * (p_rec - 0.25) * 3.0 + 0.15 * si, -2.0, 2.0),
            0.45,
            0.05 + 0.25 * sd,
            -0.85,
            "Demanda industrial global/China, ciclo EUA e sensibilidade a recessão",
        ),
        "us_eq": (
            _clip(0.45 * sg - 0.30 * si - 0.35 * sf - 0.55 * (p_rec - 0.25) * 3.0, -2.0, 2.0),
            0.75,
            0.30 + 0.18 * sg - 0.18 * si,
            -0.95,
            "Crescimento EUA, inflação/juros reais (desconto), crédito HY e VIX",
        ),
        "eu_eq": (
            _clip(0.45 * sd - 0.25 * dxy_sig - 0.30 * si - 0.45 * (p_rec - 0.25) * 3.0, -2.0, 2.0),
            0.65,
            0.22 + 0.22 * sd - 0.15 * dxy_sig,
            -0.90,
            "Demanda global, HICP Zona do Euro e direção do dólar",
        ),
        "cn_eq": (
            _clip(0.65 * sd - 0.25 * dxy_sig - 0.35 * (p_rec - 0.25) * 3.0, -2.0, 2.0),
            0.70,
            0.15 + 0.35 * sd - 0.18 * dxy_sig,
            -0.75,
            "Metais industriais (cobre/minério), CPI China e dólar global",
        ),
        "em_eq": (
            _clip(0.55 * sd + 0.20 * sa - 0.35 * dxy_sig - 0.45 * (p_rec - 0.25) * 3.0, -2.0, 2.0),
            0.75,
            0.25 + 0.25 * sd - 0.20 * dxy_sig,
            -0.95,
            "Commodities, fluxo global, dólar fraco e risco de recessão EUA",
        ),
        "agri": (
            _clip(0.60 * sa + 0.20 * si - 0.20 * dxy_sig - 0.15 * (p_rec - 0.25) * 2.0, -2.0, 2.0),
            0.30,
            0.10 + 0.30 * sa,
            -0.30,
            "Índice alimentos FMI, futuros (soja/milho/café/açúcar) e inflação global",
        ),
        "tips": (
            _clip(0.50 * tips_sig + 0.35 * (p_rec - 0.25) * 3.0 - 0.15 * si, -2.0, 2.0),
            0.35,
            0.25 + 0.15 * tips_sig,
            0.85,
            "Nível do juro real TIPS 10Y (carrego real + ganho de marcação em recessão)",
        ),
    }

    asset_inferences: list[dict[str, Any]] = []
    for spec in GLOBAL_ASSET_SPECS:
        aid = str(spec["id"])
        ret_12m, vol = _daily_stats(daily_df, spec["daily_col"], spec["fallback_col"], float(spec["default_vol"]))
        score, s_soft, s_base, s_rec, drivers = asset_models[aid]
        bias, bias_cls = _bias_label(score)
        exp_soft = round(s_soft * vol * 100.0, 1)
        exp_base = round(s_base * vol * 100.0, 1)
        exp_rec = round(s_rec * vol * 100.0, 1)
        exp_prob = round(p_soft * exp_soft + p_base * exp_base + p_rec_r * exp_rec, 1)
        asset_inferences.append(
            {
                "id": aid,
                "label": spec["label"],
                "ticker_ref": spec["ticker_ref"],
                "asset_class": spec["asset_class"],
                "score": round(score, 2),
                "bias": bias,
                "bias_class": bias_cls,
                "ret_12m_pct": ret_12m,
                "vol_ann_pct": round(vol * 100.0, 1),
                "exp_soft_pct": exp_soft,
                "exp_base_pct": exp_base,
                "exp_rec_pct": exp_rec,
                "exp_weighted_pct": exp_prob,
                "drivers": drivers,
            }
        )

    # Gatilhos quantitativos globais
    triggers = [
        {
            "title": "Risco de Recessão EUA",
            "items": [
                "Alerta elevado se Regra de Sahm atingir ≥ 0,50 p.p. ou Spread High Yield romper acima de 5,0 p.p.",
                "Desinversão rápida da curva 10Y−2Y após período invertido costuma anteceder desaceleração em 6–12 meses.",
            ],
        },
        {
            "title": "Ouro & Juros Reais (TIPS)",
            "items": [
                "Fechamento do TIPS 10Y abaixo de 1,50% ou dólar mais fraco tendem a ampliar o suporte ao ouro (GLD).",
                "Alta persistente do juro real acima de 2,25% com desinflação controlada reduz o apelo defensivo no curto prazo.",
            ],
        },
        {
            "title": "Petróleo, China & Termos de Troca BR",
            "items": [
                "Recuperação simultânea de Cobre (FMI/HG=F), Minério e FXI favorece energia, emergentes e real brasileiro.",
                "Queda do ratio Cobre/Ouro acompanhada de abertura de HY sinaliza contração de demanda global.",
            ],
        },
        {
            "title": "Commodities Agrárias & Inflação BR",
            "items": [
                "Aceleração sustentada do índice FMI Alimentos e DBA favorece a balança comercial brasileira, porém pressiona o IPCA.",
                "Arrefecimento agrário abre espaço para queda de inflação de alimentos e menor prêmio na curva doméstica.",
            ],
        },
    ]

    snapshot = {
        "us_cpi_yoy": round(cpi_us, 2) if cpi_us is not None else None,
        "us_core_pce_yoy": round(pce, 2) if pce is not None else None,
        "fedfunds": round(fedfunds, 2) if fedfunds is not None else None,
        "us_real_policy": us_real_policy,
        "fed_reading": fed_reading,
        "dfii10": round(dfii10, 2) if dfii10 is not None else None,
        "t5yie": round(t5yie, 2) if t5yie is not None else None,
        "t10y2y": round(t10y2y, 2) if t10y2y is not None else None,
        "hy_spread": round(hy, 2) if hy is not None else None,
        "vix": round(vix, 1) if vix is not None else None,
        "dtwexbgs": round(dtwex, 2) if dtwex is not None else None,
        "dxy_chg_12m_pct": round(dxy_chg_12m, 1) if dxy_chg_12m is not None else None,
        "ez_hicp_yoy": round(ez_hicp, 2) if ez_hicp is not None else None,
        "cn_cpi_yoy": round(cn_cpi, 2) if cn_cpi is not None else None,
        "us_growth_score": round(us_g, 2) if us_g is not None else None,
        "us_inflation_score": round(us_i, 2) if us_i is not None else None,
        "global_demand_score": round(g_dem, 2) if g_dem is not None else None,
        "gold_demand_score": round(gold_dem, 2) if gold_dem is not None else None,
        "agri_demand_score": round(agri_dem, 2) if agri_dem is not None else None,
    }

    return {
        "us_recession": recession,
        "global_regime": {
            "label": regime_label,
            "summary": regime_summary,
            "trajectory": us_trajectory,
        },
        "global_scenarios": global_scenarios,
        "snapshot": snapshot,
        "asset_inferences": asset_inferences,
        "correlation": _compute_global_correlation(daily_df),
        "triggers": triggers,
    }
