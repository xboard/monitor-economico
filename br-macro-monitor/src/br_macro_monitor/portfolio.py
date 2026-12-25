"""Otimização de portfólio via Target Semi-MAD e Black-Litterman com calibração de Idzorek."""

from __future__ import annotations

import math
import sqlite3
from dataclasses import dataclass
from typing import Any, Literal

import numpy as np
import pandas as pd
from scipy.optimize import linprog, minimize

ScenarioMode = Literal["combinado", "regra", "ml_bvar"]
TargetMode = Literal["selic", "ipca", "nominal_0"]
ConfidenceMode = Literal["calibrada", "baixa", "alta"]
CapMode = Literal["diversificado", "flexivel"]


@dataclass(frozen=True)
class AssetSpec:
    ticker: str
    label_pt: str
    asset_class: str
    mkt_weight: float
    default_vol: float
    duration_mod: float
    convexity: float
    annual_fee: float
    market_col: str | None
    proxy_note: str


PORTFOLIO_ASSETS: tuple[AssetSpec, ...] = (
    AssetSpec(
        ticker="LFTB11",
        label_pt="ETF Tesouro Selic + NTN-B longa",
        asset_class="Pós-fixado",
        mkt_weight=0.16,
        default_vol=0.018,
        duration_mod=0.85,
        convexity=20.0,
        annual_fee=0.0019,
        market_col="lftb11",
        proxy_note="Série histórica LFTB11.SA; retorno modelado como ~90% Selic + ~10% NTN-B longa.",
    ),
    AssetSpec(
        ticker="B5P211",
        label_pt="ETF IMA-B 5 P2 (IPCA+ curto)",
        asset_class="Inflação Curta",
        mkt_weight=0.15,
        default_vol=0.038,
        duration_mod=2.2,
        convexity=7.0,
        annual_fee=0.0020,
        market_col="b5p211",
        proxy_note="Série histórica B5P211.SA; duration real curta (~2,2 anos).",
    ),
    AssetSpec(
        ticker="IMAB11",
        label_pt="ETF IMA-B (IPCA+ completo)",
        asset_class="Inflação Longa",
        mkt_weight=0.14,
        default_vol=0.095,
        duration_mod=6.5,
        convexity=60.0,
        annual_fee=0.0025,
        market_col="imab11",
        proxy_note="Série histórica IMAB11.SA; duration real intermediária/longa (~6,5 anos).",
    ),
    AssetSpec(
        ticker="BOVA11",
        label_pt="ETF Ibovespa",
        asset_class="Renda Variável",
        mkt_weight=0.12,
        default_vol=0.215,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0010,
        market_col="bova11",
        proxy_note="Série histórica BOVA11.SA; acompanha projeção do Ibovespa (^BVSP).",
    ),
    AssetSpec(
        ticker="SELIC",
        label_pt="Caixa / Tesouro Selic",
        asset_class="Pós-fixado",
        mkt_weight=0.18,
        default_vol=0.008,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0,
        market_col=None,
        proxy_note="Taxa Selic média anualizada (sem risco de marcação a mercado).",
    ),
    AssetSpec(
        ticker="USD",
        label_pt="Dólar Spot (BRL/USD)",
        asset_class="Câmbio",
        mkt_weight=0.08,
        default_vol=0.155,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0,
        market_col="usdbrl_spot",
        proxy_note="Série USDBRL=X / PTAX; retorno = variação cambial (sem carrego em T-Bill).",
    ),
    AssetSpec(
        ticker="NTNF11",
        label_pt="Proxy Prefixado Longo (NTN-F)",
        asset_class="Prefixado",
        mkt_weight=0.10,
        default_vol=0.098,
        duration_mod=4.5,
        convexity=28.0,
        annual_fee=0.0020,
        market_col="irfm11",
        proxy_note="Proxy via duration/convexidade (~4,5a) sobre curva Prefixada; covariância via IRFM11 escalado.",
    ),
    AssetSpec(
        ticker="NTFB11",
        label_pt="Proxy NTN-B Longa (IPCA+)",
        asset_class="Inflação Longa",
        mkt_weight=0.07,
        default_vol=0.145,
        duration_mod=10.5,
        convexity=140.0,
        annual_fee=0.0025,
        market_col="imab11",
        proxy_note="Proxy de Tesouro IPCA+ longo (~10,5a) para NTFB11; covariância via IMAB11 ajustado por duration.",
    ),
)

ASSET_TICKERS: tuple[str, ...] = tuple(a.ticker for a in PORTFOLIO_ASSETS)
N_ASSETS = len(PORTFOLIO_ASSETS)

RISK_AVERSION_DELTA = 2.5
BL_TAU = 0.05

# Correlação fallback (usada somente se a base local não tiver histórico suficiente de preços).
_FALLBACK_CORR = np.array(
    [
        # LFTB  B5P2  IMAB  BOVA  SELC  USD   NTNF  NTFB
        [1.00, 0.55, 0.45, 0.25, 0.30, -0.15, 0.40, 0.48],  # LFTB11
        [0.55, 1.00, 0.86, 0.42, 0.15, -0.25, 0.72, 0.80],  # B5P211
        [0.45, 0.86, 1.00, 0.52, 0.08, -0.32, 0.80, 0.96],  # IMAB11
        [0.25, 0.42, 0.52, 1.00, 0.02, -0.42, 0.48, 0.49],  # BOVA11
        [0.30, 0.15, 0.08, 0.02, 1.00, 0.00, 0.05, 0.06],  # SELIC
        [-0.15, -0.25, -0.32, -0.42, 0.00, 1.00, -0.35, -0.32],  # USD
        [0.40, 0.72, 0.80, 0.48, 0.05, -0.35, 1.00, 0.78],  # NTNF11
        [0.48, 0.80, 0.96, 0.49, 0.06, -0.32, 0.78, 1.00],  # NTFB11
    ],
    dtype=float,
)

HIGHER_IS_PESSIMISTIC: dict[str, bool] = {
    "ipca_12m": True,
    "selic_meta": True,
    "ptax_venda": True,
    "dbgg_pib": True,
    "ibcbr_sa": False,
    "bvsp": False,
}

CAP_VALUES: dict[CapMode, float] = {
    "diversificado": 0.35,
    "flexivel": 0.60,
}

SCENARIO_MODE_LABELS: dict[ScenarioMode, str] = {
    "combinado": "Combinado (Regra 50% + ML 25% + BVAR 25%)",
    "regra": "Apenas Regra (Pessimista / Base / Otimista)",
    "ml_bvar": "Apenas ML (Ridge) + BVAR (Minnesota)",
}

TARGET_MODE_LABELS: dict[TargetMode, str] = {
    "selic": "Bater Selic/CDI esperada",
    "ipca": "Bater IPCA esperado (real ≥ 0%)",
    "nominal_0": "Preservação nominal (≥ 0%)",
}

CONF_MODE_LABELS: dict[ConfidenceMode, str] = {
    "calibrada": "Calibrada (acordo entre modelos)",
    "baixa": "Baixa (~25% · ancorada no mercado)",
    "alta": "Alta (~85% · forte peso às projeções)",
}

SCENARIO_LABELS_PT: dict[str, str] = {
    "regra_pess": "Regra — Pessimista",
    "regra_base": "Regra — Base",
    "regra_opt": "Regra — Otimista",
    "ml_pess": "ML Ridge — Estresse (IC 80%)",
    "ml_mid": "ML Ridge — Central",
    "ml_opt": "ML Ridge — Favorável (IC 80%)",
    "bvar_pess": "BVAR — Estresse (IC 80%)",
    "bvar_mid": "BVAR — Central",
    "bvar_opt": "BVAR — Favorável (IC 80%)",
}

SCENARIO_SOURCE_PT: dict[str, str] = {
    "regra_pess": "Regra",
    "regra_base": "Regra",
    "regra_opt": "Regra",
    "ml_pess": "ML (Ridge)",
    "ml_mid": "ML (Ridge)",
    "ml_opt": "ML (Ridge)",
    "bvar_pess": "BVAR (Minnesota)",
    "bvar_mid": "BVAR (Minnesota)",
    "bvar_opt": "BVAR (Minnesota)",
}


def _safe_float(val: Any, default: float) -> float:
    try:
        f = float(val)
    except (TypeError, ValueError):
        return default
    return f if math.isfinite(f) else default


def _fallback_covariance() -> np.ndarray:
    vols = np.array([a.default_vol for a in PORTFOLIO_ASSETS], dtype=float)
    cov = np.outer(vols, vols) * _FALLBACK_CORR
    cov = 0.5 * (cov + cov.T) + 1e-6 * np.eye(N_ASSETS, dtype=float)
    return np.asarray(cov, dtype=float)


def estimate_asset_covariance(daily_df: pd.DataFrame) -> tuple[np.ndarray, int, str]:
    """Estima matriz de covariância anualizada (Ledoit-Wolf shrinkage leve para estabilidade)."""
    if daily_df.empty or len(daily_df) < 40:
        return _fallback_covariance(), 0, "fallback_estrutural"

    work = daily_df.sort_values("ref_date").tail(756).copy()
    if "ref_date" not in work.columns:
        return _fallback_covariance(), 0, "fallback_estrutural"
    work["ref_dt"] = pd.to_datetime(work["ref_date"], errors="coerce")
    work = work.dropna(subset=["ref_dt"]).set_index("ref_dt")

    # Retornos mensais reduzem assincronia de fechamento entre ETFs, FX e Tesouro.
    monthly = work.resample("ME").last()
    if len(monthly) < 10:
        return _fallback_covariance(), 0, "fallback_estrutural"

    def _ret_col(col: str) -> pd.Series[Any]:
        if col not in monthly.columns:
            return pd.Series(np.nan, index=monthly.index, dtype=float)
        s = pd.to_numeric(monthly[col], errors="coerce")
        return s.pct_change(fill_method=None)

    ret_dict: dict[str, pd.Series[Any]] = {}
    ret_dict["LFTB11"] = _ret_col("lftb11")
    ret_dict["B5P211"] = _ret_col("b5p211")
    ret_dict["IMAB11"] = _ret_col("imab11")
    bova_ret = _ret_col("bova11")
    if bova_ret.notna().sum() < 6 and "bvsp" in monthly.columns:
        bova_ret = _ret_col("bvsp")
    ret_dict["BOVA11"] = bova_ret
    if "selic_meta" in monthly.columns:
        sel = pd.to_numeric(monthly["selic_meta"], errors="coerce").ffill()
        ret_dict["SELIC"] = ((1.0 + sel / 100.0) ** (1.0 / 12.0)) - 1.0
    else:
        ret_dict["SELIC"] = pd.Series(np.nan, index=monthly.index, dtype=float)
    usd_ret = _ret_col("usdbrl_spot")
    if usd_ret.notna().sum() < 6 and "ptax_venda" in monthly.columns:
        usd_ret = _ret_col("ptax_venda")
    ret_dict["USD"] = usd_ret

    # Proxies de renda fixa escalados por duration quando não há ETF idêntico.
    irfm_ret = _ret_col("irfm11")
    imab_ret = ret_dict["IMAB11"]
    if irfm_ret.notna().sum() >= 8:
        ret_dict["NTNF11"] = irfm_ret * 1.45
    elif imab_ret.notna().sum() >= 8:
        ret_dict["NTNF11"] = imab_ret * 0.85
    else:
        ret_dict["NTNF11"] = pd.Series(np.nan, index=monthly.index, dtype=float)
    ret_dict["NTFB11"] = imab_ret * 1.55 if imab_ret.notna().sum() >= 8 else pd.Series(np.nan, index=monthly.index, dtype=float)

    ret_df = pd.DataFrame(ret_dict, columns=list(ASSET_TICKERS))
    obs_counts = ret_df.notna().sum()
    if int(obs_counts.min()) < 8 or len(ret_df.dropna(how="all")) < 12:
        # Combina correlação empírica parcial com fallback estrutural
        base_cov = _fallback_covariance()
        return base_cov, int(len(ret_df.dropna(how="all"))), "hibrido_fallback"

    # Covariância pairwise mensal -> anualizada (×12)
    cov_emp = ret_df.cov(min_periods=6).to_numpy(dtype=float) * 12.0
    fb_cov = _fallback_covariance()
    n_obs = int(obs_counts.median())

    # Substitui pares sem histórico pela matriz estrutural
    cov_merged = np.where(np.isfinite(cov_emp), cov_emp, fb_cov)
    # Garante diagonal realista
    diag_min = (np.array([a.default_vol for a in PORTFOLIO_ASSETS], dtype=float) * 0.5) ** 2
    diag_vals = np.maximum(np.diag(cov_merged), diag_min)
    np.fill_diagonal(cov_merged, diag_vals)

    # Shrinkage convexo em direção ao alvo estrutural + diagonal (estabilidade + PSD)
    shrink_alpha = float(np.clip(18.0 / (n_obs + 18.0), 0.15, 0.55))
    cov_shrunk = (1.0 - shrink_alpha) * cov_merged + shrink_alpha * fb_cov
    cov_sym = 0.5 * (cov_shrunk + cov_shrunk.T)

    # Projeção espectral PSD (evita autovalores negativos após preenchimento pairwise)
    eigvals, eigvecs = np.linalg.eigh(cov_sym)
    eigvals_clipped = np.maximum(eigvals, 1e-6)
    cov_psd = eigvecs @ np.diag(eigvals_clipped) @ eigvecs.T
    cov_psd = 0.5 * (cov_psd + cov_psd.T)
    return np.asarray(cov_psd, dtype=float), n_obs, "empirica_shrinkage"


def _extract_current_state(
    conn: sqlite3.Connection,
    monthly_df: pd.DataFrame,
    daily_df: pd.DataFrame,
) -> dict[str, float]:
    """Lê níveis atuais de mercado e taxas de referência do Tesouro Direto."""
    state: dict[str, float] = {
        "selic_0": 13.0,
        "ipca_0": 4.5,
        "ptax_0": 5.5,
        "bvsp_0": 125000.0,
        "dbgg_0": 78.0,
        "y_pre_long_0": 0.132,
        "y_real_short_0": 0.068,
        "y_real_mid_0": 0.066,
        "y_real_long_0": 0.065,
    }
    if not monthly_df.empty:
        last_m = monthly_df.sort_values("ref_month").iloc[-1]
        state["selic_0"] = _safe_float(last_m.get("selic_meta"), state["selic_0"])
        state["ipca_0"] = _safe_float(last_m.get("ipca_12m"), state["ipca_0"])
        state["ptax_0"] = _safe_float(last_m.get("ptax_venda"), state["ptax_0"])
        state["bvsp_0"] = _safe_float(last_m.get("bvsp"), state["bvsp_0"])
        state["dbgg_0"] = _safe_float(last_m.get("dbgg_pib"), state["dbgg_0"])

    if not daily_df.empty:
        last_d = daily_df.sort_values("ref_date").iloc[-1]
        state["selic_0"] = _safe_float(last_d.get("selic_meta"), state["selic_0"])
        state["ptax_0"] = _safe_float(last_d.get("ptax_venda"), state["ptax_0"])
        state["bvsp_0"] = _safe_float(last_d.get("bvsp"), state["bvsp_0"])
        tp_long = last_d.get("tesouro_pre_long")
        ti_short = last_d.get("tesouro_ipca_short")
        ti_long = last_d.get("tesouro_ipca_long")
        if tp_long is not None and math.isfinite(_safe_float(tp_long, float("nan"))):
            state["y_pre_long_0"] = _safe_float(tp_long, 13.2) / 100.0
        else:
            state["y_pre_long_0"] = (state["selic_0"] + 0.5) / 100.0
        if ti_short is not None and math.isfinite(_safe_float(ti_short, float("nan"))):
            state["y_real_short_0"] = _safe_float(ti_short, 6.8) / 100.0
        if ti_long is not None and math.isfinite(_safe_float(ti_long, float("nan"))):
            yl = _safe_float(ti_long, 6.5) / 100.0
            state["y_real_long_0"] = yl
            state["y_real_mid_0"] = 0.45 * state["y_real_short_0"] + 0.55 * yl
    else:
        # Tenta ler último registro de raw_tesouro se painel diário estiver vazio
        row = conn.execute(
            "SELECT MAX(ref_date) FROM raw_tesouro"
        ).fetchone()
        if row and row[0]:
            td_df = pd.read_sql_query(
                "SELECT bond_type, maturity_date, sell_rate FROM raw_tesouro WHERE ref_date = ?",
                conn,
                params=(str(row[0]),),
            )
            if not td_df.empty:
                pre = td_df[td_df["bond_type"].str.startswith("Tesouro Prefixado")]
                ipca_b = td_df[td_df["bond_type"].str.startswith("Tesouro IPCA+")]
                if not pre.empty:
                    state["y_pre_long_0"] = _safe_float(pre["sell_rate"].max(), 13.2) / 100.0
                if not ipca_b.empty:
                    state["y_real_short_0"] = _safe_float(ipca_b["sell_rate"].min(), 6.8) / 100.0
                    state["y_real_long_0"] = _safe_float(ipca_b["sell_rate"].max(), 6.5) / 100.0
                    state["y_real_mid_0"] = 0.45 * state["y_real_short_0"] + 0.55 * state["y_real_long_0"]
    return state


def _duration_bond_return(
    carry_rate: float,
    delta_yield: float,
    duration_mod: float,
    convexity: float,
    inflation_pass: float = 0.0,
    annual_fee: float = 0.0,
) -> float:
    mtm = 1.0 - duration_mod * delta_yield + 0.5 * convexity * (delta_yield**2)
    mtm = float(np.clip(mtm, 0.45, 1.85))
    gross = (1.0 + inflation_pass) * (1.0 + carry_rate) * mtm - 1.0
    return float(np.clip(gross - annual_fee, -0.55, 0.85))


def project_asset_returns(
    macro_target: dict[str, float],
    cur: dict[str, float],
) -> dict[str, float]:
    """Projeta retorno total em 252 DU para os 8 ativos a partir de um cenário macro."""
    selic_0 = cur["selic_0"]
    ipca_0 = cur["ipca_0"]
    ptax_0 = max(cur["ptax_0"], 0.1)
    bvsp_0 = max(cur["bvsp_0"], 1.0)
    dbgg_0 = cur["dbgg_0"]

    selic_t = _safe_float(macro_target.get("selic_meta"), selic_0)
    ipca_t = _safe_float(macro_target.get("ipca_12m"), ipca_0)
    ptax_t = max(_safe_float(macro_target.get("ptax_venda"), ptax_0), 0.1)
    bvsp_t = max(_safe_float(macro_target.get("bvsp"), bvsp_0), 1.0)
    dbgg_t = _safe_float(macro_target.get("dbgg_pib"), dbgg_0)

    selic_avg = 0.5 * (selic_0 + selic_t) / 100.0
    ipca_exp = ipca_t / 100.0
    d_selic = (selic_t - selic_0) / 100.0
    d_ipca = (ipca_t - ipca_0) / 100.0
    d_dbgg_clipped = float(np.clip(dbgg_t - dbgg_0, -5.0, 6.0))

    # Choques na curva de juros (nominal e real) com impulso de prêmio fiscal
    dy_pre = 0.55 * d_selic + 0.25 * d_ipca + 0.0008 * d_dbgg_clipped
    dy_real_s = 0.30 * (d_selic - 0.50 * d_ipca) + 0.0005 * d_dbgg_clipped
    dy_real_m = 0.40 * (d_selic - 0.50 * d_ipca) + 0.0008 * d_dbgg_clipped
    dy_real_l = 0.45 * (d_selic - 0.50 * d_ipca) + 0.0010 * d_dbgg_clipped

    r_selic = float(np.clip(selic_avg, 0.0, 0.35))
    r_usd = float(np.clip((ptax_t / ptax_0) - 1.0, -0.55, 0.85))
    r_bova = float(np.clip((bvsp_t / bvsp_0) - 1.0 - 0.0010, -0.60, 0.85))

    r_b5p2 = _duration_bond_return(cur["y_real_short_0"], dy_real_s, 2.2, 7.0, ipca_exp, 0.0020)
    r_imab = _duration_bond_return(cur["y_real_mid_0"], dy_real_m, 6.5, 60.0, ipca_exp, 0.0025)
    r_ntfb = _duration_bond_return(cur["y_real_long_0"], dy_real_l, 10.5, 140.0, ipca_exp, 0.0025)
    r_ntnf = _duration_bond_return(cur["y_pre_long_0"], dy_pre, 4.5, 28.0, 0.0, 0.0020)
    ntnb_ultra = _duration_bond_return(cur["y_real_long_0"], dy_real_l, 8.5, 95.0, ipca_exp, 0.0)
    r_lftb = float(np.clip(0.90 * r_selic + 0.10 * ntnb_ultra - 0.0019, -0.15, 0.45))

    return {
        "LFTB11": r_lftb,
        "B5P211": r_b5p2,
        "IMAB11": r_imab,
        "BOVA11": r_bova,
        "SELIC": r_selic,
        "USD": r_usd,
        "NTNF11": r_ntnf,
        "NTFB11": r_ntfb,
    }


def _extract_macro_scenarios(
    latest_scenarios: list[dict[str, Any]],
    latest_ml: list[dict[str, Any]],
    latest_bvar: list[dict[str, Any]],
    cur: dict[str, float],
) -> tuple[dict[str, dict[str, float]], dict[str, float]]:
    """Constrói os vetores macro 252 DU (Regra 3 cenários, ML central/caudas, BVAR central/caudas)."""
    base_macro: dict[str, float] = {
        "ipca_12m": cur["ipca_0"],
        "selic_meta": cur["selic_0"],
        "ptax_venda": cur["ptax_0"],
        "dbgg_pib": cur["dbgg_0"],
        "bvsp": cur["bvsp_0"],
    }
    pess_macro = dict(base_macro)
    opt_macro = dict(base_macro)
    probs = {"pessimista": 0.24, "base": 0.55, "otimista": 0.21}

    for row in latest_scenarios:
        if row.get("horizon_du") != 252:
            continue
        var = str(row.get("target_variable", ""))
        sc = str(row.get("scenario", ""))
        val = row.get("point_forecast")
        if val is None or not math.isfinite(_safe_float(val, float("nan"))):
            continue
        if sc == "base":
            base_macro[var] = float(val)
            probs["base"] = _safe_float(row.get("probability"), probs["base"])
        elif sc == "pessimista":
            pess_macro[var] = float(val)
            probs["pessimista"] = _safe_float(row.get("probability"), probs["pessimista"])
        elif sc == "otimista":
            opt_macro[var] = float(val)
            probs["otimista"] = _safe_float(row.get("probability"), probs["otimista"])

    p_sum = probs["pessimista"] + probs["base"] + probs["otimista"]
    if p_sum > 0:
        probs = {k: v / p_sum for k, v in probs.items()}

    def _model_triplet(rows: list[dict[str, Any]], fallback: dict[str, float]) -> tuple[dict[str, float], dict[str, float], dict[str, float]]:
        center = dict(fallback)
        adverse = dict(fallback)
        favor = dict(fallback)
        for r in rows:
            if r.get("horizon_du") != 252:
                continue
            var = str(r.get("target_variable", ""))
            pf = r.get("point_forecast")
            lo = r.get("lower_80")
            hi = r.get("upper_80")
            if pf is not None and math.isfinite(_safe_float(pf, float("nan"))):
                center[var] = float(pf)
            if lo is not None and hi is not None:
                lo_f = _safe_float(lo, center.get(var, 0.0))
                hi_f = _safe_float(hi, center.get(var, 0.0))
                if HIGHER_IS_PESSIMISTIC.get(var, True):
                    adverse[var] = hi_f
                    favor[var] = lo_f
                else:
                    adverse[var] = lo_f
                    favor[var] = hi_f
        return adverse, center, favor

    ml_pess, ml_mid, ml_opt = _model_triplet(latest_ml, base_macro)
    bv_pess, bv_mid, bv_opt = _model_triplet(latest_bvar, base_macro)

    scenarios = {
        "regra_pess": pess_macro,
        "regra_base": base_macro,
        "regra_opt": opt_macro,
        "ml_pess": ml_pess,
        "ml_mid": ml_mid,
        "ml_opt": ml_opt,
        "bvar_pess": bv_pess,
        "bvar_mid": bv_mid,
        "bvar_opt": bv_opt,
    }
    return scenarios, probs


def _scenario_weights_for_mode(mode: ScenarioMode, reg_probs: dict[str, float]) -> dict[str, float]:
    if mode == "regra":
        return {
            "regra_pess": reg_probs["pessimista"],
            "regra_base": reg_probs["base"],
            "regra_opt": reg_probs["otimista"],
        }
    if mode == "ml_bvar":
        return {
            "ml_pess": 0.10,
            "ml_mid": 0.30,
            "ml_opt": 0.10,
            "bvar_pess": 0.10,
            "bvar_mid": 0.30,
            "bvar_opt": 0.10,
        }
    return {
        "regra_pess": 0.50 * reg_probs["pessimista"],
        "regra_base": 0.50 * reg_probs["base"],
        "regra_opt": 0.50 * reg_probs["otimista"],
        "ml_pess": 0.05,
        "ml_mid": 0.15,
        "ml_opt": 0.05,
        "bvar_pess": 0.05,
        "bvar_mid": 0.15,
        "bvar_opt": 0.05,
    }


def solve_target_semi_mad(
    ret_matrix: np.ndarray,
    probs: np.ndarray,
    target_tau: float,
    w_max: float = 0.35,
    min_return: float | None = None,
) -> tuple[np.ndarray, float, float]:
    """Resolve Target Semi-MAD via Programação Linear exata (HiGHS).

    Variáveis: [w_0 .. w_{N-1}, d_0 .. d_{S-1}]
    Objetivo: min  sum_s pi_s * d_s - eps * mu^T w
    Restrições:
      d_s + R_s w >= tau   <=>   -R_s w - d_s <= -tau
      sum_i w_i = 1
      mu^T w >= min_return (opcional, para traçar a fronteira eficiente)
      0 <= w_i <= w_max,  d_s >= 0
    """
    n_scen, n_assets = ret_matrix.shape
    pi = np.asarray(probs, dtype=float)
    pi = pi / np.sum(pi)
    mu = pi @ ret_matrix

    # Pequeno termo de desempate favorece maior retorno quando Semi-MAD é idêntico (ex.: 0)
    tie_eps = 1e-4
    c = np.concatenate([-tie_eps * mu, pi])

    a_ub_rows = [np.hstack([-ret_matrix, -np.eye(n_scen, dtype=float)])]
    b_ub_rows = [np.full(n_scen, -target_tau, dtype=float)]
    if min_return is not None:
        a_ub_rows.append(np.concatenate([-mu, np.zeros(n_scen, dtype=float)])[None, :])
        b_ub_rows.append(np.array([-min_return], dtype=float))

    a_ub = np.vstack(a_ub_rows)
    b_ub = np.concatenate(b_ub_rows)

    a_eq = np.concatenate([np.ones(n_assets, dtype=float), np.zeros(n_scen, dtype=float)])[None, :]
    b_eq = np.array([1.0], dtype=float)

    eff_cap = max(w_max, 1.0 / n_assets + 1e-4)
    bounds = [(0.0, eff_cap)] * n_assets + [(0.0, None)] * n_scen

    res = linprog(c, A_ub=a_ub, b_ub=b_ub, A_eq=a_eq, b_eq=b_eq, bounds=bounds, method="highs")
    if not res.success or res.x is None:
        # Fallback uniforme seguro
        w_fb = np.full(n_assets, 1.0 / n_assets, dtype=float)
        port_r = ret_matrix @ w_fb
        tsmad = float(pi @ np.maximum(0.0, target_tau - port_r))
        return w_fb, float(mu @ w_fb), tsmad

    w = np.clip(np.asarray(res.x[:n_assets], dtype=float), 0.0, eff_cap)
    w = w / np.sum(w)
    port_r = ret_matrix @ w
    tsmad = float(pi @ np.maximum(0.0, target_tau - port_r))
    exp_ret = float(mu @ w)
    return w, exp_ret, tsmad


def _build_tsmad_frontier_and_best(
    ret_matrix: np.ndarray,
    probs: np.ndarray,
    target_tau: float,
    w_max: float,
) -> tuple[np.ndarray, list[dict[str, float]]]:
    """Traça fronteira eficiente Retorno × Target Semi-MAD e escolhe o melhor índice risco-retorno."""
    pi = probs / np.sum(probs)
    mu = pi @ ret_matrix

    # Retorno mínimo (min Semi-MAD irrestrito) e máximo factível com w <= w_max
    w_min, r_min, sm_min = solve_target_semi_mad(ret_matrix, pi, target_tau, w_max=w_max, min_return=None)
    # Máximo retorno factível via LP simples
    c_max = -mu
    eff_cap = max(w_max, 1.0 / len(mu) + 1e-4)
    res_max = linprog(
        c_max,
        A_eq=np.ones((1, len(mu)), dtype=float),
        b_eq=np.array([1.0], dtype=float),
        bounds=[(0.0, eff_cap)] * len(mu),
        method="highs",
    )
    r_max = float(-res_max.fun) if (res_max.success and res_max.fun is not None) else float(np.max(mu))

    frontier: list[dict[str, float]] = []
    candidates: list[tuple[float, np.ndarray]] = [( (r_min - target_tau) / max(sm_min, 0.0025), w_min )]
    frontier.append({"exp_return_pct": round(r_min * 100.0, 2), "tsmad_pct": round(sm_min * 100.0, 2)})

    if r_max > r_min + 1e-4:
        grid = np.linspace(r_min, r_max, 14)[1:]
        for r_req in grid:
            w_g, er_g, sm_g = solve_target_semi_mad(ret_matrix, pi, target_tau, w_max=w_max, min_return=float(r_req))
            score = (er_g - target_tau) / max(sm_g, 0.0025)
            candidates.append((score, w_g))
            frontier.append({"exp_return_pct": round(er_g * 100.0, 2), "tsmad_pct": round(sm_g * 100.0, 2)})

    # Quando o retorno mínimo já maximiza a razão (retorno - tau) / Semi-MAD, escolhe o melhor ponto
    best_w = max(candidates, key=lambda pair: pair[0])[1]
    return best_w, frontier


def solve_black_litterman_idzorek(
    cov: np.ndarray,
    w_mkt: np.ndarray,
    q_total_views: np.ndarray,
    confidences: np.ndarray,
    risk_free: float,
    *,
    delta: float = RISK_AVERSION_DELTA,
    tau_bl: float = BL_TAU,
    w_max: float = 0.35,
) -> dict[str, Any]:
    """Black-Litterman exato com calibração diagonal de Omega via Idzorek (2004).

    Para views absolutas (P = I_N):
      Pi = delta * Sigma * w_mkt   (excesso de retorno de equilíbrio)
      alpha_k = (1 - c_k) / c_k    (fórmula de Idzorek)
      omega_k = alpha_k * p_k (tau * Sigma) p_k^T
      mu_BL = [(tau*Sigma)^-1 + P^T Omega^-1 P]^-1 [(tau*Sigma)^-1 Pi + P^T Omega^-1 Q]
      Sigma_BL = Sigma + [(tau*Sigma)^-1 + P^T Omega^-1 P]^-1
    """
    n = cov.shape[0]
    w_mkt_n = w_mkt / np.sum(w_mkt)
    pi_eq = delta * (cov @ w_mkt_n)  # excesso sobre r_f
    q_excess = q_total_views - risk_free

    c_safe = np.clip(np.asarray(confidences, dtype=float), 0.001, 0.999)
    p_mat = np.eye(n, dtype=float)
    tau_sigma = tau_bl * cov + 1e-10 * np.eye(n, dtype=float)

    # Calibração de Idzorek: omega_k = ((1 - c_k) / c_k) * p_k^T (tau * Sigma) p_k
    omega_diag = np.empty(n, dtype=float)
    for k in range(n):
        p_k = p_mat[k, :]
        view_var = float(p_k @ tau_sigma @ p_k)
        omega_diag[k] = max(1e-10, ((1.0 - c_safe[k]) / c_safe[k]) * view_var)
    omega_inv_diag = 1.0 / omega_diag

    # Evita inversão direta mal-condicionada
    tau_sigma_inv = np.linalg.solve(tau_sigma, np.eye(n, dtype=float))
    precision = tau_sigma_inv + p_mat.T @ (omega_inv_diag[:, None] * p_mat)
    rhs = tau_sigma_inv @ pi_eq + p_mat.T @ (omega_inv_diag * q_excess)
    mu_bl_excess = np.linalg.solve(precision, rhs)
    post_var_mu = np.linalg.solve(precision, np.eye(n, dtype=float))
    sigma_bl = cov + post_var_mu
    sigma_bl = 0.5 * (sigma_bl + sigma_bl.T)

    # Otimização restrita long-only (SLSQP com gradiente analítico)
    eff_cap = max(w_max, 1.0 / n + 1e-4)

    def _obj(w: np.ndarray) -> float:
        return float(-mu_bl_excess @ w + 0.5 * delta * (w @ sigma_bl @ w))

    def _grad(w: np.ndarray) -> np.ndarray:
        return np.asarray(-mu_bl_excess + delta * (sigma_bl @ w), dtype=float)

    res = minimize(
        _obj,
        x0=w_mkt_n.copy(),
        jac=_grad,
        method="SLSQP",
        bounds=[(0.0, eff_cap)] * n,
        constraints=[{"type": "eq", "fun": lambda w: float(np.sum(w) - 1.0)}],
        options={"ftol": 1e-12, "maxiter": 300},
    )
    if res.success and res.x is not None:
        w_bl = np.clip(np.asarray(res.x, dtype=float), 0.0, eff_cap)
        w_bl = w_bl / np.sum(w_bl)
    else:
        w_bl = w_mkt_n.copy()

    return {
        "weights": w_bl,
        "pi_total": risk_free + pi_eq,
        "q_total": q_total_views,
        "mu_bl_total": risk_free + mu_bl_excess,
        "mu_bl_excess": mu_bl_excess,
        "sigma_bl": sigma_bl,
        "omega_std": np.sqrt(omega_diag),
        "confidences": c_safe,
    }


def _portfolio_stats(
    weights: np.ndarray,
    ret_matrix: np.ndarray,
    probs: np.ndarray,
    cov: np.ndarray,
    mu_total: np.ndarray,
    risk_free: float,
    target_tau: float,
) -> dict[str, float]:
    pi = probs / np.sum(probs)
    port_scen = ret_matrix @ weights
    exp_ret_scen = float(pi @ port_scen)
    exp_ret_mu = float(mu_total @ weights)
    vol = float(math.sqrt(max(1e-10, float(weights @ cov @ weights))))
    tsmad = float(pi @ np.maximum(0.0, target_tau - port_scen))
    sharpe = (exp_ret_mu - risk_free) / vol if vol > 1e-6 else 0.0
    prob_beat = float(pi @ (port_scen >= target_tau).astype(float))
    return {
        "exp_return_pct": round(exp_ret_scen * 100.0, 2),
        "exp_return_bl_pct": round(exp_ret_mu * 100.0, 2),
        "volatility_pct": round(vol * 100.0, 2),
        "sharpe": round(sharpe, 2),
        "target_semi_mad_pct": round(tsmad * 100.0, 2),
        "worst_scenario_pct": round(float(np.min(port_scen)) * 100.0, 2),
        "best_scenario_pct": round(float(np.max(port_scen)) * 100.0, 2),
        "prob_beat_target_pct": round(prob_beat * 100.0, 1),
    }


def build_six_month_backtest_data(daily_df: pd.DataFrame) -> dict[str, Any]:
    """Extrai série diária e retornos mensais (últimos 6 meses) dos 8 ativos + benchmark CDI/SELIC."""
    if daily_df.empty or "ref_date" not in daily_df.columns:
        return {"available": False, "reason": "Sem histórico diário suficiente."}

    work = daily_df.sort_values("ref_date").copy()
    work["ref_dt"] = pd.to_datetime(work["ref_date"], errors="coerce")
    work = work.dropna(subset=["ref_dt"]).drop_duplicates(subset=["ref_dt"]).set_index("ref_dt")
    if len(work) < 15:
        return {"available": False, "reason": "Menos de 15 pregões disponíveis."}

    # Mantém janela dos últimos ~185 dias corridos (6 meses cheios) com folga para o 1º pct_change
    last_dt = work.index.max()
    cutoff_6m = last_dt - pd.DateOffset(months=6)
    warm_start = cutoff_6m - pd.Timedelta(days=15)
    sub = work.loc[work.index >= warm_start].copy()
    if len(sub) < 12:
        return {"available": False, "reason": "Janela de 6 meses com dados insuficientes."}

    def _pct(col: str) -> tuple[pd.Series[Any], int]:
        if col not in sub.columns:
            return pd.Series(np.nan, index=sub.index, dtype=float), 0
        s = pd.to_numeric(sub[col], errors="coerce").ffill()
        r = s.pct_change(fill_method=None)
        return r, int(r.notna().sum())

    def _rate_to_daily(col: str) -> tuple[pd.Series[Any], int]:
        if col not in sub.columns:
            return pd.Series(np.nan, index=sub.index, dtype=float), 0
        s = pd.to_numeric(sub[col], errors="coerce").ffill()
        # Converte taxa anual (% a.a.) em fator diário composto em base 252 DU
        r = ((1.0 + np.maximum(s, 0.0) / 100.0) ** (1.0 / 252.0)) - 1.0
        return r, int(r.notna().sum())

    r_cdi, n_cdi = _rate_to_daily("cdi_anual")
    r_selic_rate, n_selic_rate = _rate_to_daily("selic_meta")
    if n_cdi >= 10:
        bench_series = r_cdi.combine_first(r_selic_rate).fillna(0.0)
        bench_label = "CDI"
    elif n_selic_rate >= 10:
        bench_series = r_selic_rate.fillna(0.0)
        bench_label = "SELIC"
    else:
        # Fallback estrutural suave caso banco local não tenha taxas diárias
        bench_series = pd.Series(1.12 ** (1.0 / 252.0) - 1.0, index=sub.index, dtype=float)
        bench_label = "SELIC (est.)"

    selic_daily = r_selic_rate.combine_first(r_cdi).fillna(bench_series)

    asset_returns: dict[str, pd.Series[Any]] = {}
    asset_sources: dict[str, str] = {}

    r_imab, n_imab = _pct("imab11")
    r_b5p2, n_b5p2 = _pct("b5p211")
    r_lftb, n_lftb = _pct("lftb11")
    r_bova, n_bova = _pct("bova11")
    r_bvsp, n_bvsp = _pct("bvsp")
    r_usd, n_usd = _pct("usdbrl_spot")
    r_ptax, n_ptax = _pct("ptax_venda")
    r_irfm, n_irfm = _pct("irfm11")

    if n_lftb >= 10:
        asset_returns["LFTB11"] = r_lftb.fillna(selic_daily)
        asset_sources["LFTB11"] = "real (LFTB11.SA)"
    else:
        imab_fb = r_imab.fillna(0.0) if n_imab >= 10 else pd.Series(0.0, index=sub.index)
        asset_returns["LFTB11"] = 0.90 * selic_daily + 0.10 * imab_fb
        asset_sources["LFTB11"] = "proxy (90% Selic + 10% IMA-B)"

    if n_b5p2 >= 10:
        asset_returns["B5P211"] = r_b5p2.fillna(0.0)
        asset_sources["B5P211"] = "real (B5P211.SA)"
    elif n_imab >= 10:
        asset_returns["B5P211"] = 0.35 * r_imab.fillna(0.0) + 0.65 * selic_daily
        asset_sources["B5P211"] = "proxy (IMA-B duration curta)"
    else:
        asset_returns["B5P211"] = selic_daily
        asset_sources["B5P211"] = "fallback (Selic)"

    if n_imab >= 10:
        asset_returns["IMAB11"] = r_imab.fillna(0.0)
        asset_sources["IMAB11"] = "real (IMAB11.SA)"
    else:
        asset_returns["IMAB11"] = selic_daily
        asset_sources["IMAB11"] = "fallback (Selic)"

    if n_bova >= 10:
        asset_returns["BOVA11"] = r_bova.fillna(0.0)
        asset_sources["BOVA11"] = "real (BOVA11.SA)"
    elif n_bvsp >= 10:
        asset_returns["BOVA11"] = r_bvsp.fillna(0.0)
        asset_sources["BOVA11"] = "proxy (^BVSP)"
    else:
        asset_returns["BOVA11"] = pd.Series(0.0, index=sub.index, dtype=float)
        asset_sources["BOVA11"] = "indisponível"

    asset_returns["SELIC"] = selic_daily
    asset_sources["SELIC"] = "real (Selic Meta)" if n_selic_rate >= 10 else "fallback (taxa ref.)"

    if n_usd >= 10:
        asset_returns["USD"] = r_usd.fillna(0.0)
        asset_sources["USD"] = "real (USDBRL=X)"
    elif n_ptax >= 10:
        asset_returns["USD"] = r_ptax.fillna(0.0)
        asset_sources["USD"] = "proxy (PTAX)"
    else:
        asset_returns["USD"] = pd.Series(0.0, index=sub.index, dtype=float)
        asset_sources["USD"] = "indisponível"

    if n_irfm >= 10:
        asset_returns["NTNF11"] = r_irfm.fillna(0.0) * 1.45
        asset_sources["NTNF11"] = "proxy (IRFM11 × 1,45)"
    elif n_imab >= 10:
        asset_returns["NTNF11"] = r_imab.fillna(0.0) * 0.85
        asset_sources["NTNF11"] = "proxy (IMA-B × 0,85)"
    else:
        asset_returns["NTNF11"] = selic_daily
        asset_sources["NTNF11"] = "fallback (Selic)"

    if n_imab >= 10:
        asset_returns["NTFB11"] = r_imab.fillna(0.0) * 1.55
        asset_sources["NTFB11"] = "proxy (IMA-B × 1,55)"
    else:
        asset_returns["NTFB11"] = selic_daily
        asset_sources["NTFB11"] = "fallback (Selic)"

    ret_df = pd.DataFrame(asset_returns, index=sub.index)
    ret_df["__BENCH__"] = bench_series
    ret_df = ret_df.loc[ret_df.index >= cutoff_6m].copy()
    # Clipa apenas spikes absurdos de dados corrompidos
    for col in ret_df.columns:
        ret_df[col] = ret_df[col].clip(-0.25, 0.25).fillna(0.0)

    if len(ret_df) < 5:
        return {"available": False, "reason": "Menos de 5 pregões na janela de 6 meses."}

    dates_iso = [d.date().isoformat() for d in ret_df.index]
    months = [d.strftime("%Y-%m") for d in ret_df.index]
    unique_months = list(dict.fromkeys(months))
    if len(unique_months) > 6:
        keep_months = set(unique_months[-6:])
        mask = [m in keep_months for m in months]
        ret_df = ret_df.iloc[mask]
        dates_iso = [d for d, keep in zip(dates_iso, mask, strict=True) if keep]
        months = [m for m, keep in zip(months, mask, strict=True) if keep]
        unique_months = unique_months[-6:]

    return {
        "available": True,
        "start_date": dates_iso[0],
        "end_date": dates_iso[-1],
        "trading_days": len(dates_iso),
        "months": unique_months,
        "dates": dates_iso,
        "date_months": months,
        "benchmark_label": bench_label,
        "tickers": list(ASSET_TICKERS),
        "asset_sources": asset_sources,
        # Retornos diários em decimal (arredondados a 6 casas para JSON compacto ~10 KB)
        "daily_returns": {
            tk: [round(float(v), 6) for v in ret_df[tk].tolist()]
            for tk in ASSET_TICKERS
        },
        "benchmark_daily": [round(float(v), 6) for v in ret_df["__BENCH__"].tolist()],
    }


def build_portfolio_analysis(
    conn: sqlite3.Connection,
    latest_run: dict[str, Any] | None,
    latest_scenarios: list[dict[str, Any]],
    latest_ml: list[dict[str, Any]],
    latest_bvar: list[dict[str, Any]],
    monthly_df: pd.DataFrame,
    daily_df: pd.DataFrame,
) -> dict[str, Any]:
    """Calcula cenários de retorno dos 8 ativos e otimizações pré-computadas para o site estático."""
    cur = _extract_current_state(conn, monthly_df, daily_df)
    cov, cov_n_obs, cov_method = estimate_asset_covariance(daily_df)
    vols = np.sqrt(np.maximum(np.diag(cov), 1e-8))
    w_mkt = np.array([a.mkt_weight for a in PORTFOLIO_ASSETS], dtype=float)
    w_mkt = w_mkt / np.sum(w_mkt)
    risk_free = max(0.02, cur["selic_0"] / 100.0)

    macro_scens, reg_probs = _extract_macro_scenarios(latest_scenarios, latest_ml, latest_bvar, cur)
    asset_scen_map: dict[str, dict[str, float]] = {
        k: project_asset_returns(m, cur) for k, m in macro_scens.items()
    }

    scen_order = [
        "regra_pess",
        "regra_base",
        "regra_opt",
        "ml_pess",
        "ml_mid",
        "ml_opt",
        "bvar_pess",
        "bvar_mid",
        "bvar_opt",
    ]
    full_ret_matrix = np.array(
        [[asset_scen_map[sc][t] for t in ASSET_TICKERS] for sc in scen_order],
        dtype=float,
    )

    ipca_target = max(0.005, macro_scens["regra_base"].get("ipca_12m", cur["ipca_0"]) / 100.0)
    selic_target = max(0.02, macro_scens["regra_base"].get("selic_meta", cur["selic_0"]) / 100.0)
    target_values: dict[TargetMode, float] = {
        "selic": selic_target,
        "ipca": ipca_target,
        "nominal_0": 0.0,
    }

    # Matriz legível de retornos esperados por cenário para exibição tabular/gráfica
    asset_scenarios_table: list[dict[str, Any]] = []
    for i, spec in enumerate(PORTFOLIO_ASSETS):
        asset_scenarios_table.append(
            {
                "ticker": spec.ticker,
                "label_pt": spec.label_pt,
                "asset_class": spec.asset_class,
                "vol_pct": round(float(vols[i]) * 100.0, 2),
                "mkt_weight_pct": round(float(w_mkt[i]) * 100.0, 2),
                "duration_mod": spec.duration_mod,
                "proxy_note": spec.proxy_note,
                "regra_pess": round(asset_scen_map["regra_pess"][spec.ticker] * 100.0, 2),
                "regra_base": round(asset_scen_map["regra_base"][spec.ticker] * 100.0, 2),
                "regra_opt": round(asset_scen_map["regra_opt"][spec.ticker] * 100.0, 2),
                "ml_pess": round(asset_scen_map["ml_pess"][spec.ticker] * 100.0, 2),
                "ml_mid": round(asset_scen_map["ml_mid"][spec.ticker] * 100.0, 2),
                "ml_opt": round(asset_scen_map["ml_opt"][spec.ticker] * 100.0, 2),
                "bvar_pess": round(asset_scen_map["bvar_pess"][spec.ticker] * 100.0, 2),
                "bvar_mid": round(asset_scen_map["bvar_mid"][spec.ticker] * 100.0, 2),
                "bvar_opt": round(asset_scen_map["bvar_opt"][spec.ticker] * 100.0, 2),
            }
        )

    # Pré-computa todas as combinações de controles (100% client-side instantâneo no GitHub Pages)
    configs: dict[str, Any] = {}
    scenario_matrices: dict[str, Any] = {}
    sc_modes: tuple[ScenarioMode, ...] = ("combinado", "regra", "ml_bvar")
    tgt_modes: tuple[TargetMode, ...] = ("selic", "ipca", "nominal_0")
    conf_modes: tuple[ConfidenceMode, ...] = ("calibrada", "baixa", "alta")
    cap_modes: tuple[CapMode, ...] = ("diversificado", "flexivel")

    for sm in sc_modes:
        w_dict = _scenario_weights_for_mode(sm, reg_probs)
        active_scens = [sc for sc in scen_order if w_dict.get(sc, 0.0) > 0]
        r_mat = np.array([[asset_scen_map[sc][t] for t in ASSET_TICKERS] for sc in active_scens], dtype=float)
        p_vec = np.array([w_dict[sc] for sc in active_scens], dtype=float)
        p_vec = p_vec / np.sum(p_vec)

        q_views = p_vec @ r_mat
        scenario_matrices[sm] = {
            "tickers": list(ASSET_TICKERS),
            "rows": [
                {
                    "scenario_id": sc,
                    "label": SCENARIO_LABELS_PT.get(sc, sc),
                    "source": SCENARIO_SOURCE_PT.get(sc, sc),
                    "prob_pct": round(float(p_vec[idx]) * 100.0, 2),
                    "returns_pct": {
                        tk: round(float(r_mat[idx, j]) * 100.0, 2)
                        for j, tk in enumerate(ASSET_TICKERS)
                    },
                }
                for idx, sc in enumerate(active_scens)
            ],
            "expected_pct": {
                tk: round(float(q_views[j]) * 100.0, 2)
                for j, tk in enumerate(ASSET_TICKERS)
            },
        }
        # Dispersão entre os centros de cada fonte de modelo calibra a confiança de Idzorek
        if sm == "regra":
            model_centers = np.array(
                [[asset_scen_map[sc][t] for t in ASSET_TICKERS] for sc in ("regra_pess", "regra_base", "regra_opt")],
                dtype=float,
            )
            base_c = 0.65
        elif sm == "ml_bvar":
            model_centers = np.array(
                [[asset_scen_map[sc][t] for t in ASSET_TICKERS] for sc in ("ml_mid", "bvar_mid")],
                dtype=float,
            )
            base_c = 0.68
        else:
            reg_mean = (
                reg_probs["pessimista"] * full_ret_matrix[0]
                + reg_probs["base"] * full_ret_matrix[1]
                + reg_probs["otimista"] * full_ret_matrix[2]
            )
            model_centers = np.vstack([reg_mean, full_ret_matrix[4], full_ret_matrix[7]])
            base_c = 0.72

        disagree = np.std(model_centers, axis=0)
        auto_conf = np.clip(base_c / (1.0 + disagree / np.maximum(0.45 * vols, 0.01)), 0.12, 0.88)

        conf_vectors: dict[ConfidenceMode, np.ndarray] = {
            "calibrada": auto_conf,
            "baixa": np.full(N_ASSETS, 0.25, dtype=float),
            "alta": np.full(N_ASSETS, 0.85, dtype=float),
        }

        for tm in tgt_modes:
            tau_val = target_values[tm]
            asset_points = [
                {
                    "ticker": spec.ticker,
                    "exp_return_pct": round(float(q_views[i]) * 100.0, 2),
                    "tsmad_pct": round(float(p_vec @ np.maximum(0.0, tau_val - r_mat[:, i])) * 100.0, 2),
                }
                for i, spec in enumerate(PORTFOLIO_ASSETS)
            ]
            for cp in cap_modes:
                w_max = CAP_VALUES[cp]
                w_tsmad, frontier = _build_tsmad_frontier_and_best(r_mat, p_vec, tau_val, w_max=w_max)
                unique_pts = {(pt["tsmad_pct"], pt["exp_return_pct"]) for pt in frontier}
                frontier_degenerate = len(unique_pts) <= 1

                for cm in conf_modes:
                    bl = solve_black_litterman_idzorek(
                        cov=cov,
                        w_mkt=w_mkt,
                        q_total_views=q_views,
                        confidences=conf_vectors[cm],
                        risk_free=risk_free,
                        delta=RISK_AVERSION_DELTA,
                        tau_bl=BL_TAU,
                        w_max=w_max,
                    )
                    w_bl = bl["weights"]
                    w_cons = 0.5 * w_tsmad + 0.5 * w_bl
                    w_cons = w_cons / np.sum(w_cons)

                    mu_bl = bl["mu_bl_total"]
                    stats_tsmad = _portfolio_stats(w_tsmad, r_mat, p_vec, cov, mu_bl, risk_free, tau_val)
                    stats_bl = _portfolio_stats(w_bl, r_mat, p_vec, cov, mu_bl, risk_free, tau_val)
                    stats_cons = _portfolio_stats(w_cons, r_mat, p_vec, cov, mu_bl, risk_free, tau_val)
                    stats_mkt = _portfolio_stats(w_mkt, r_mat, p_vec, cov, mu_bl, risk_free, tau_val)

                    # Posição dos portfólios para sobrepor na fronteira Semi-MAD
                    key = f"{sm}|{tm}|{cm}|{cp}"
                    configs[key] = {
                        "target_pct": round(tau_val * 100.0, 2),
                        "w_max_pct": round(w_max * 100.0, 0),
                        "avg_confidence_pct": round(float(np.mean(bl["confidences"])) * 100.0, 1),
                        "frontier": frontier,
                        "frontier_degenerate": frontier_degenerate,
                        "asset_points": asset_points,
                        "portfolios": {
                            "tsmad": stats_tsmad,
                            "bl": stats_bl,
                            "consenso": stats_cons,
                            "mercado": stats_mkt,
                        },
                        "allocations": [
                            {
                                "ticker": spec.ticker,
                                "asset_class": spec.asset_class,
                                "tsmad_pct": round(float(w_tsmad[i]) * 100.0, 2),
                                "bl_pct": round(float(w_bl[i]) * 100.0, 2),
                                "consenso_pct": round(float(w_cons[i]) * 100.0, 2),
                                "mercado_pct": round(float(w_mkt[i]) * 100.0, 2),
                                "pi_pct": round(float(bl["pi_total"][i]) * 100.0, 2),
                                "q_pct": round(float(bl["q_total"][i]) * 100.0, 2),
                                "mu_bl_pct": round(float(bl["mu_bl_total"][i]) * 100.0, 2),
                                "conf_pct": round(float(bl["confidences"][i]) * 100.0, 1),
                                "omega_std_pct": round(float(bl["omega_std"][i]) * 100.0, 2),
                                "vol_pct": round(float(vols[i]) * 100.0, 2),
                                "proxy_note": spec.proxy_note,
                            }
                            for i, spec in enumerate(PORTFOLIO_ASSETS)
                        ],
                    }

    # Matriz de correlação para exibição diagnóstica
    corr = cov / np.outer(vols, vols)
    corr_matrix = [[round(float(corr[i, j]), 2) for j in range(N_ASSETS)] for i in range(N_ASSETS)]

    return {
        "meta": {
            "run_id": latest_run["run_id"] if latest_run else None,
            "as_of_date": latest_run["as_of_date"] if latest_run else None,
            "regime_label": latest_run["regime_label"] if latest_run else "Indefinido",
            "risk_free_pct": round(risk_free * 100.0, 2),
            "selic_0_pct": round(cur["selic_0"], 2),
            "ipca_0_pct": round(cur["ipca_0"], 2),
            "ptax_0": round(cur["ptax_0"], 2),
            "bvsp_0": round(cur["bvsp_0"], 0),
            "dbgg_0_pct": round(cur["dbgg_0"], 2),
            "y_pre_long_0_pct": round(cur["y_pre_long_0"] * 100.0, 2),
            "y_real_short_0_pct": round(cur["y_real_short_0"] * 100.0, 2),
            "y_real_mid_0_pct": round(cur["y_real_mid_0"] * 100.0, 2),
            "y_real_long_0_pct": round(cur["y_real_long_0"] * 100.0, 2),
            "delta_risk_aversion": RISK_AVERSION_DELTA,
            "tau_bl": BL_TAU,
            "cov_method": cov_method,
            "cov_obs_months": cov_n_obs,
            "regra_probs": {k: round(v * 100.0, 1) for k, v in reg_probs.items()},
            "has_ml": any(m.get("horizon_du") == 252 for m in latest_ml),
            "has_bvar": any(b.get("horizon_du") == 252 for b in latest_bvar),
        },
        "options": {
            "scenario_modes": [{"id": k, "label": v} for k, v in SCENARIO_MODE_LABELS.items()],
            "target_modes": [{"id": k, "label": v} for k, v in TARGET_MODE_LABELS.items()],
            "confidence_modes": [{"id": k, "label": v} for k, v in CONF_MODE_LABELS.items()],
            "cap_modes": [
                {"id": "diversificado", "label": "Diversificado (teto 35% por ativo)"},
                {"id": "flexivel", "label": "Flexível (teto 60% por ativo)"},
            ],
        },
        "assets": [
            {
                "ticker": a.ticker,
                "label_pt": a.label_pt,
                "asset_class": a.asset_class,
                "mkt_weight_pct": round(float(w_mkt[i]) * 100.0, 2),
                "duration_mod": a.duration_mod,
                "annual_fee_pct": round(a.annual_fee * 100.0, 2),
                "proxy_note": a.proxy_note,
            }
            for i, a in enumerate(PORTFOLIO_ASSETS)
        ],
        "asset_scenarios": asset_scenarios_table,
        "scenario_matrices": scenario_matrices,
        "correlation": {"tickers": list(ASSET_TICKERS), "matrix": corr_matrix},
        "backtest_6m": build_six_month_backtest_data(daily_df),
        "configs": configs,
    }
