"""Otimização de portfólio via Target Semi-MAD e Black-Litterman com calibração de Idzorek."""

from __future__ import annotations

import json
import math
import sqlite3
from dataclasses import dataclass
from typing import Any, Literal

import numpy as np
import pandas as pd
from scipy.optimize import linprog, minimize

from br_macro_monitor.global_outlook import compute_us_recession_model

ScenarioMode = Literal["combinado", "regra", "regra_pess", "regra_base", "regra_opt", "ml_bvar"]
TargetMode = Literal["selic", "ipca", "nominal_0"]
ConfidenceMode = Literal["calibrada", "baixa", "alta"]
CapMode = Literal["diversificado", "flexivel"]
TaxMode = Literal["bruto", "liquido_ir"]

# Alíquota regressiva de IR PF para Renda Fixa tradicional em 252 DU (~365 dias corridos: faixa 361–720d)
RF_TAX_RATE_1Y = 0.175

_TAX_NOTE_ETF_RF = "15% IR na fonte sobre ganho (ETF RF PMRC > 720d, sem come-cotas)."
_TAX_NOTE_ETF_RV = "15% IR sobre ganho líquido na venda (ETF B3 sem isenção de R$ 20 mil)."
_TAX_NOTE_FII = "Isento de IR PF nos rendimentos (FII); eventual ganho de capital na venda tributado em 20%."
_TAX_NOTE_FI_INFRA = "Isento de IR PF (FI-Infra Lei 12.431 — rendimentos e ganho de capital)."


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
    tax_rate_ir: float = 0.15
    tax_note_pt: str = _TAX_NOTE_ETF_RV


PORTFOLIO_ASSETS: tuple[AssetSpec, ...] = (
    # Pós-fixado / Caixa
    AssetSpec(
        ticker="LFTB11",
        label_pt="ETF Tesouro Selic + NTN-B longa",
        asset_class="Pós-fixado",
        mkt_weight=0.08,
        default_vol=0.018,
        duration_mod=0.85,
        convexity=20.0,
        annual_fee=0.0019,
        market_col="lftb11",
        proxy_note="Série LFTB11.SA; retorno modelado como ~90% Selic + ~10% NTN-B longa.",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RF,
    ),
    AssetSpec(
        ticker="LFIN11",
        label_pt="ETF Tesouro Selic + Letras Financeiras",
        asset_class="Pós-fixado",
        mkt_weight=0.07,
        default_vol=0.010,
        duration_mod=0.15,
        convexity=0.5,
        annual_fee=0.0020,
        market_col="lfin11",
        proxy_note="Série LFIN11.SA (fallback Selic); carrego CDI + spread LF bancário.",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RF,
    ),
    AssetSpec(
        ticker="DEBB11",
        label_pt="ETF Debêntures DI (crédito privado)",
        asset_class="Pós-fixado",
        mkt_weight=0.05,
        default_vol=0.025,
        duration_mod=0.35,
        convexity=2.0,
        annual_fee=0.0060,
        market_col="debb11",
        proxy_note="Série DEBB11.SA (fallback LFTB11/Selic); carrego CDI + spread crédito.",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RF,
    ),
    # Crédito / FII & FI-Infra
    AssetSpec(
        ticker="KNCR11",
        label_pt="FII Kinea Rendimentos (CRI CDI+)",
        asset_class="Crédito / FII",
        mkt_weight=0.03,
        default_vol=0.085,
        duration_mod=0.40,
        convexity=2.5,
        annual_fee=0.0100,
        market_col="kncr11",
        proxy_note="Série KNCR11.SA (fallback LFTB11/Selic); CRI CDI+ com volatilidade de FII.",
        tax_rate_ir=0.0,
        tax_note_pt=_TAX_NOTE_FII,
    ),
    AssetSpec(
        ticker="KDIF11",
        label_pt="FI-Infra Kinea (Deb. incentivadas IPCA+)",
        asset_class="Crédito / FII",
        mkt_weight=0.03,
        default_vol=0.105,
        duration_mod=4.50,
        convexity=26.0,
        annual_fee=0.0100,
        market_col="kdif11",
        proxy_note="Série KDIF11.SA (fallback B5P211/IMA-B); IPCA+ com spread de infraestrutura.",
        tax_rate_ir=0.0,
        tax_note_pt=_TAX_NOTE_FI_INFRA,
    ),
    AssetSpec(
        ticker="JURO11",
        label_pt="FI-Infra Sparta (Deb. incentivadas IPCA+)",
        asset_class="Crédito / FII",
        mkt_weight=0.03,
        default_vol=0.110,
        duration_mod=4.20,
        convexity=24.0,
        annual_fee=0.0100,
        market_col="juro11",
        proxy_note="Série JURO11.SA (fallback B5P211/IMA-B); IPCA+ com spread de infraestrutura.",
        tax_rate_ir=0.0,
        tax_note_pt=_TAX_NOTE_FI_INFRA,
    ),
    # Prefixado & Inflação Soberana
    AssetSpec(
        ticker="IRFM11",
        label_pt="ETF IRF-M (Prefixados Tesouro)",
        asset_class="Prefixado",
        mkt_weight=0.06,
        default_vol=0.065,
        duration_mod=2.80,
        convexity=12.0,
        annual_fee=0.0020,
        market_col="irfm11",
        proxy_note="Série IRFM11.SA (fallback 0,30×IB5M11 + 0,70×CDI em janelas congeladas/sem dado); duration nominal intermediária (~2,8 anos).",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RF,
    ),
    AssetSpec(
        ticker="B5P211",
        label_pt="ETF IMA-B 5 P2 (IPCA+ curto)",
        asset_class="Inflação Curta",
        mkt_weight=0.09,
        default_vol=0.038,
        duration_mod=2.20,
        convexity=7.0,
        annual_fee=0.0020,
        market_col="b5p211",
        proxy_note="Série B5P211.SA (fallback 0,24×IB5M11 + 0,76×CDI em janelas congeladas/sem dado); duration real curta (~2,2 anos).",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RF,
    ),
    AssetSpec(
        ticker="IMAB11",
        label_pt="ETF IMA-B (IPCA+ completo)",
        asset_class="Inflação Longa",
        mkt_weight=0.08,
        default_vol=0.095,
        duration_mod=6.50,
        convexity=60.0,
        annual_fee=0.0025,
        market_col="imab11",
        proxy_note="Série IMAB11.SA (fallback 0,71×IB5M11 + 0,29×CDI em janelas congeladas/sem dado); duration real intermediária/longa (~6,5 anos).",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RF,
    ),
    AssetSpec(
        ticker="IB5M11",
        label_pt="ETF IMA-B 5+ (IPCA+ longo)",
        asset_class="Inflação Longa",
        mkt_weight=0.04,
        default_vol=0.130,
        duration_mod=9.20,
        convexity=115.0,
        annual_fee=0.0025,
        market_col="ib5m11",
        proxy_note="Série IB5M11.SA (fallback IMAB11×1,42); duration real longa (~9,2 anos).",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RF,
    ),
    # Renda Variável Brasil
    AssetSpec(
        ticker="BOVA11",
        label_pt="ETF Ibovespa (BOVA11)",
        asset_class="RV Brasil",
        mkt_weight=0.05,
        default_vol=0.215,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0010,
        market_col="bova11",
        proxy_note="Série BOVA11.SA (fallback ^BVSP); réplica direta do Ibovespa.",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RV,
    ),
    AssetSpec(
        ticker="SMAL11",
        label_pt="ETF Small Caps Brasil (SMLL)",
        asset_class="RV Brasil",
        mkt_weight=0.02,
        default_vol=0.265,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0050,
        market_col="smal11",
        proxy_note="Série SMAL11.SA (fallback BOVA11×1,15 / ^BVSP×1,15); maior beta e sensibilidade a juros.",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RV,
    ),
    AssetSpec(
        ticker="DIVO11",
        label_pt="ETF IDIV Dividendos Brasil",
        asset_class="RV Brasil",
        mkt_weight=0.04,
        default_vol=0.185,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0050,
        market_col="divo11",
        proxy_note="Série DIVO11.SA (fallback BOVA11×0,90); menor beta e viés dividendos.",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RV,
    ),
    AssetSpec(
        ticker="NDIV11",
        label_pt="ETF Nu IDIV Dividendos",
        asset_class="RV Brasil",
        mkt_weight=0.03,
        default_vol=0.185,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0050,
        market_col="ndiv11",
        proxy_note="Série NDIV11.SA (fallback DIVO11/BOVA11×0,88); réplica IDIV.",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RV,
    ),
    # Câmbio & Renda Variável Global (BRL)
    AssetSpec(
        ticker="USDB11",
        label_pt="ETF Dólar (USDB11)",
        asset_class="Câmbio",
        mkt_weight=0.04,
        default_vol=0.155,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0020,
        market_col="usdb11",
        proxy_note="Série USDB11.SA (fallback USDBRL=X/PTAX); variação cambial + juro curto EUA (Fed Funds / Treasury 2Y).",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RV,
    ),
    AssetSpec(
        ticker="WRLD11",
        label_pt="ETF Ações Globais (VT em BRL)",
        asset_class="RV Global",
        mkt_weight=0.06,
        default_vol=0.180,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0038,
        market_col="wrld11",
        proxy_note="Série WRLD11.SA (fallback VT em BRL / IVVB11×0,92 / S&P+EZU em BRL).",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RV,
    ),
    AssetSpec(
        ticker="IVVB11",
        label_pt="ETF S&P 500 (BRL)",
        asset_class="RV Global",
        mkt_weight=0.06,
        default_vol=0.185,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0023,
        market_col="ivvb11",
        proxy_note="Série IVVB11.SA (fallback S&P 500 em BRL); exposição EUA + câmbio.",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RV,
    ),
    AssetSpec(
        ticker="NASD11",
        label_pt="ETF Nasdaq-100 (BRL)",
        asset_class="RV Global",
        mkt_weight=0.03,
        default_vol=0.245,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0030,
        market_col="nasd11",
        proxy_note="Série NASD11.SA (fallback QQQ em BRL / IVVB11×1,25); growth/tech EUA + câmbio.",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RV,
    ),
    # Alternativos (BRL)
    AssetSpec(
        ticker="GOLD11",
        label_pt="ETF Ouro (BRL)",
        asset_class="Alternativos",
        mkt_weight=0.04,
        default_vol=0.195,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0030,
        market_col="gold11",
        proxy_note="Série GOLD11.SA (fallback GLD/GC=F em BRL); proteção real e câmbio.",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RV,
    ),
    AssetSpec(
        ticker="CMDB11",
        label_pt="ETF Commodities Globais (BRL)",
        asset_class="Alternativos",
        mkt_weight=0.03,
        default_vol=0.210,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0040,
        market_col="cmdb11",
        proxy_note="Série CMDB11.SA (fallback DBC em BRL); cesta diversificada de commodities.",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RV,
    ),
    AssetSpec(
        ticker="AGRI11",
        label_pt="ETF Agronegócio (IAGRO em BRL)",
        asset_class="Alternativos",
        mkt_weight=0.02,
        default_vol=0.200,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0050,
        market_col="agri11",
        proxy_note="Série AGRI11.SA (fallback DBA em BRL); agronegócio e commodities agrícolas.",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RV,
    ),
    AssetSpec(
        ticker="HASH11",
        label_pt="ETF Cripto NCI (BRL)",
        asset_class="Alternativos",
        mkt_weight=0.02,
        default_vol=0.580,
        duration_mod=0.0,
        convexity=0.0,
        annual_fee=0.0130,
        market_col="hash11",
        proxy_note="Série HASH11.SA (fallback BTC-USD em BRL); cesta cripto global em BRL (alta volatilidade).",
        tax_rate_ir=0.15,
        tax_note_pt=_TAX_NOTE_ETF_RV,
    ),
)

ASSET_TICKERS: tuple[str, ...] = tuple(a.ticker for a in PORTFOLIO_ASSETS)
ASSET_TAX_BY_TICKER: dict[str, float] = {a.ticker: a.tax_rate_ir for a in PORTFOLIO_ASSETS}
N_ASSETS = len(PORTFOLIO_ASSETS)

RISK_AVERSION_DELTA = 2.5
BL_TAU = 0.05


def _build_fallback_corr() -> np.ndarray:
    """Matriz de correlação 22×22 garantidamente simétrica e PSD via modelo fatorial."""
    # Fatores: [juros_br, credito_br, rv_br, fx_usd, rv_global, ouro, cripto, commodities]
    loadings = np.array(
        [
            [0.50, 0.25, 0.10, -0.10, 0.05, 0.00, 0.00, 0.00],  # LFTB11
            [0.20, 0.45, 0.05, -0.05, 0.00, 0.00, 0.00, 0.00],  # LFIN11
            [0.22, 0.65, 0.10, -0.05, 0.05, 0.00, 0.00, 0.00],  # DEBB11
            [0.25, 0.60, 0.35, -0.15, 0.10, 0.00, 0.00, 0.00],  # KNCR11
            [0.72, 0.48, 0.30, -0.22, 0.10, 0.00, 0.00, 0.00],  # KDIF11
            [0.70, 0.50, 0.30, -0.22, 0.10, 0.00, 0.00, 0.00],  # JURO11
            [0.82, 0.15, 0.32, -0.28, 0.05, 0.00, 0.00, 0.00],  # IRFM11
            [0.82, 0.15, 0.25, -0.20, 0.05, 0.00, 0.00, 0.00],  # B5P211
            [0.92, 0.12, 0.34, -0.26, 0.08, 0.00, 0.00, 0.00],  # IMAB11
            [0.94, 0.10, 0.35, -0.28, 0.08, 0.00, 0.00, 0.00],  # IB5M11
            [0.35, 0.12, 0.96, -0.32, 0.28, 0.00, 0.06, 0.18],  # BOVA11
            [0.48, 0.18, 0.88, -0.28, 0.20, 0.00, 0.05, 0.05],  # SMAL11
            [0.35, 0.15, 0.88, -0.30, 0.25, 0.00, 0.05, 0.10],  # DIVO11
            [0.35, 0.15, 0.88, -0.30, 0.25, 0.00, 0.05, 0.10],  # NDIV11
            [-0.20, -0.05, -0.28, 0.90, -0.12, 0.10, 0.00, 0.10],  # USDB11
            [-0.10, 0.00, 0.15, 0.52, 0.80, 0.05, 0.20, 0.08],  # WRLD11
            [-0.10, 0.00, 0.14, 0.50, 0.82, 0.03, 0.22, 0.06],  # IVVB11
            [-0.08, 0.00, 0.12, 0.45, 0.84, 0.02, 0.28, 0.04],  # NASD11
            [0.02, 0.00, -0.08, 0.55, 0.05, 0.78, 0.10, 0.28],  # GOLD11
            [0.02, 0.00, 0.14, 0.58, 0.12, 0.28, 0.05, 0.78],  # CMDB11
            [0.05, 0.05, 0.35, 0.42, 0.10, 0.12, 0.00, 0.70],  # AGRI11
            [0.00, 0.00, 0.08, 0.20, 0.38, 0.12, 0.82, 0.05],  # HASH11
        ],
        dtype=float,
    )
    gram = loadings @ loadings.T
    norms = np.sqrt(np.maximum(np.diag(gram), 1e-8))
    corr_raw = gram / np.outer(norms, norms)
    # Mistura convexa garante diagonal = 1 e matriz estritamente positiva definida
    corr = 0.88 * corr_raw + 0.12 * np.eye(len(loadings), dtype=float)
    np.fill_diagonal(corr, 1.0)
    return np.asarray(corr, dtype=float)


# Correlação fallback (usada somente se a base local não tiver histórico suficiente de preços).
_FALLBACK_CORR = _build_fallback_corr()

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
    "regra_pess": "Apenas Cenário Pessimista (Regra 100%)",
    "regra_base": "Apenas Cenário Base (Regra 100%)",
    "regra_opt": "Apenas Cenário Otimista (Regra 100%)",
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

TAX_MODE_LABELS: dict[TaxMode, str] = {
    "bruto": "Bruto (antes de IR)",
    "liquido_ir": "Líquido de IR (PF · 252 DU)",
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


def apply_pf_tax(ret: float, tax_rate: float) -> float:
    """Aplica alíquota de IR Pessoa Física somente sobre ganho positivo (prejuízo não paga IR)."""
    if ret > 0.0 and tax_rate > 0.0:
        return float(ret * (1.0 - tax_rate))
    return float(ret)


def _safe_float(val: Any, default: float) -> float:
    try:
        f = float(val)
    except (TypeError, ValueError):
        return default
    return f if math.isfinite(f) else default


def _clean_stale_price_series(
    s: pd.Series[Any],
    *,
    min_run: int = 3,
    tol: float = 1e-8,
) -> tuple[pd.Series[Any], pd.Series[Any]]:
    """Mascara sequências de preços idênticos (congelados) para evitar saltos artificiais no retorno."""
    num = pd.to_numeric(s, errors="coerce").astype(float)
    if min_run < 2 or num.empty:
        return num, pd.Series(False, index=num.index, dtype=bool)

    vals = num.to_numpy(dtype=float, copy=True)
    stale = np.zeros(len(vals), dtype=bool)
    run_pos: list[int] = []
    prev_val = float("nan")

    def _flush() -> None:
        if len(run_pos) >= min_run:
            for pos in run_pos:
                stale[pos] = True
                vals[pos] = np.nan

    for i in range(len(vals)):
        v = float(vals[i])
        if not math.isfinite(v):
            continue
        if run_pos and abs(v - prev_val) <= tol * max(1.0, abs(prev_val)):
            run_pos.append(i)
        else:
            _flush()
            run_pos = [i]
            prev_val = v
    _flush()
    return (
        pd.Series(vals, index=num.index, dtype=float),
        pd.Series(stale, index=num.index, dtype=bool),
    )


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

    empty_s = pd.Series(np.nan, index=monthly.index, dtype=float)

    def _ret_col(col: str) -> pd.Series[Any]:
        if col not in monthly.columns:
            return empty_s.copy()
        cleaned, _ = _clean_stale_price_series(monthly[col], min_run=3)
        return cleaned.pct_change(fill_method=None)

    def _mrate_cov(col: str) -> pd.Series[Any]:
        if col not in monthly.columns:
            return empty_s.copy()
        s = pd.to_numeric(monthly[col], errors="coerce").ffill()
        return ((1.0 + s.clip(lower=0.0) / 100.0) ** (1.0 / 12.0)) - 1.0

    sel_m = _mrate_cov("selic_meta").combine_first(_mrate_cov("cdi_anual"))
    imab_ret = _ret_col("imab11")
    ib5m_ret = _ret_col("ib5m11")
    b5p2_ret = _ret_col("b5p211")
    lftb_ret = _ret_col("lftb11")
    irfm_ret = _ret_col("irfm11")
    bova_ret = _ret_col("bova11")
    if bova_ret.notna().sum() < 6 and "bvsp" in monthly.columns:
        bova_ret = _ret_col("bvsp")
    usd_ret = _ret_col("usdbrl_spot")
    if usd_ret.notna().sum() < 6 and "ptax_venda" in monthly.columns:
        usd_ret = _ret_col("ptax_venda")
    ivvb_ret = _ret_col("ivvb11")
    sp500_ret = _ret_col("sp500")
    ezu_ret = _ret_col("ezu")
    vt_ret = _ret_col("vt")
    qqq_ret = _ret_col("qqq")
    btc_ret = _ret_col("btc_usd")
    gld_ret = _ret_col("gld")
    if gld_ret.notna().sum() < 6:
        gld_ret = _ret_col("gold_fut")
    dbc_ret = _ret_col("dbc")
    dba_ret = _ret_col("dba")

    def _pick(col: str, fallback: pd.Series[Any]) -> pd.Series[Any]:
        s = _ret_col(col)
        return s if s.notna().sum() >= 8 else fallback

    def _brl_fx(r_usd: pd.Series[Any]) -> pd.Series[Any]:
        if r_usd.notna().sum() >= 8 and usd_ret.notna().sum() >= 8:
            return (1.0 + r_usd) * (1.0 + usd_ret) - 1.0
        return empty_s

    has_ib5m = int(ib5m_ret.notna().sum()) >= 8
    has_imab = int(imab_ret.notna().sum()) >= 8
    has_sel = int(sel_m.notna().sum()) >= 8

    # Proxies de duration via IB5M11 + Selic/CDI (sem circularidade com o fallback de IB5M11 via imab_ret)
    imab_fb = (
        (0.71 * ib5m_ret + 0.29 * sel_m).where(ib5m_ret.notna() & sel_m.notna(), np.nan)
        if (has_ib5m and has_sel)
        else empty_s
    )
    imab_comb = imab_ret.combine_first(imab_fb)
    has_imab_comb = int(imab_comb.notna().sum()) >= 8

    b5p2_fb = (
        (0.24 * ib5m_ret + 0.76 * sel_m).where(ib5m_ret.notna() & sel_m.notna(), np.nan)
        if (has_ib5m and has_sel)
        else (
            (0.35 * imab_ret + 0.65 * sel_m).where(imab_ret.notna() & sel_m.notna(), np.nan)
            if (has_imab and has_sel)
            else empty_s
        )
    )
    b5p2_comb = b5p2_ret.combine_first(b5p2_fb)
    has_b5p2_comb = int(b5p2_comb.notna().sum()) >= 8

    irfm_fb = (
        (0.30 * ib5m_ret + 0.70 * sel_m).where(ib5m_ret.notna() & sel_m.notna(), np.nan)
        if (has_ib5m and has_sel)
        else (imab_ret * 0.65 if has_imab else empty_s)
    )
    irfm_comb = irfm_ret.combine_first(irfm_fb)

    lftb_fb = (0.90 * sel_m + 0.10 * imab_comb.fillna(0.0)).where(sel_m.notna(), np.nan) if has_sel else empty_s
    lftb_comb = lftb_ret.combine_first(lftb_fb)

    ivvb_fb = _brl_fx(sp500_ret)
    wrld_usd = (
        0.70 * sp500_ret + 0.30 * ezu_ret
        if (sp500_ret.notna().sum() >= 8 and ezu_ret.notna().sum() >= 8)
        else sp500_ret
    )
    divo_fb = bova_ret * 0.90 if bova_ret.notna().sum() >= 8 else empty_s
    smal_fb = bova_ret * 1.15 if bova_ret.notna().sum() >= 8 else empty_s
    infra_fb = (
        (b5p2_comb * 1.15).combine_first(imab_comb * 0.72)
        if (has_b5p2_comb or has_imab_comb)
        else empty_s
    )

    ret_dict: dict[str, pd.Series[Any]] = {
        "LFTB11": lftb_comb if int(lftb_comb.notna().sum()) >= 8 else sel_m,
        "LFIN11": _pick("lfin11", sel_m),
        "DEBB11": _pick("debb11", lftb_comb if int(lftb_comb.notna().sum()) >= 8 else sel_m),
        "KNCR11": _pick("kncr11", lftb_comb if int(lftb_comb.notna().sum()) >= 8 else sel_m),
        "KDIF11": _pick("kdif11", infra_fb),
        "JURO11": _pick("juro11", infra_fb),
        "IRFM11": irfm_comb if int(irfm_comb.notna().sum()) >= 8 else (imab_comb * 0.65 if has_imab_comb else empty_s),
        "B5P211": b5p2_comb if has_b5p2_comb else (imab_comb * 0.45 if has_imab_comb else empty_s),
        "IMAB11": imab_comb,
        "IB5M11": _pick("ib5m11", imab_ret * 1.42 if has_imab else empty_s),
        "BOVA11": _pick("bova11", bova_ret),
        "SMAL11": _pick("smal11", smal_fb),
        "DIVO11": _pick("divo11", divo_fb),
        "NDIV11": _pick("ndiv11", _pick("divo11", divo_fb)),
        "USDB11": _pick("usdb11", usd_ret),
        "WRLD11": _pick(
            "wrld11",
            _brl_fx(vt_ret)
            if vt_ret.notna().sum() >= 8
            else (ivvb_ret * 0.92 if ivvb_ret.notna().sum() >= 8 else _brl_fx(wrld_usd)),
        ),
        "IVVB11": ivvb_ret if ivvb_ret.notna().sum() >= 8 else ivvb_fb,
        "NASD11": _pick(
            "nasd11",
            _brl_fx(qqq_ret)
            if qqq_ret.notna().sum() >= 8
            else (ivvb_ret * 1.25 if ivvb_ret.notna().sum() >= 8 else ivvb_fb * 1.25),
        ),
        "GOLD11": _pick("gold11", _brl_fx(gld_ret)),
        "CMDB11": _pick("cmdb11", _brl_fx(dbc_ret)),
        "AGRI11": _pick("agri11", _brl_fx(dba_ret)),
        "HASH11": _pick("hash11", _brl_fx(btc_ret) if btc_ret.notna().sum() >= 8 else empty_s),
    }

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


def _last_valid_col(df: pd.DataFrame, col: str) -> float | None:
    if df.empty or col not in df.columns:
        return None
    s = pd.to_numeric(df[col], errors="coerce").dropna()
    if s.empty:
        return None
    v = float(s.iloc[-1])
    return v if math.isfinite(v) else None


def _extract_current_state(
    conn: sqlite3.Connection,
    monthly_df: pd.DataFrame,
    daily_df: pd.DataFrame,
    global_outlook: dict[str, Any] | None = None,
) -> dict[str, float]:
    """Lê níveis atuais de mercado, vértices constantes do Tesouro Direto e estado externo."""
    state: dict[str, float] = {
        "selic_0": 13.0,
        "ipca_0": 4.5,
        "ptax_0": 5.5,
        "bvsp_0": 125000.0,
        "dbgg_0": 78.0,
        "ibcbr_0": 100.0,
        "us_rf_0": 0.04,
        "y_pre_short_0": 0.130,
        "y_pre_mid_0": 0.131,
        "y_pre_long_0": 0.132,
        "y_real_short_0": 0.068,
        "y_real_mid_0": 0.066,
        "y_real_long_0": 0.065,
        "be_2y_0": 4.5,
        "curve_pre_implied_d_selic_0": 0.0,
        "us_growth_0": 0.0,
        "us_infl_0": 0.0,
        "global_dem_0": 0.0,
        "gold_dem_0": 0.0,
        "agri_dem_0": 0.0,
        "global_fci_0": 0.0,
        "us_rec_prob_0": 0.25,
        "embi_0": 220.0,
        "embi_z_0": 0.0,
    }
    m_sorted = monthly_df.sort_values("ref_month") if (not monthly_df.empty and "ref_month" in monthly_df.columns) else monthly_df
    d_sorted = daily_df.sort_values("ref_date") if (not daily_df.empty and "ref_date" in daily_df.columns) else daily_df

    if not m_sorted.empty:
        last_m = m_sorted.iloc[-1]
        state["selic_0"] = _safe_float(last_m.get("selic_meta"), state["selic_0"])
        state["ipca_0"] = _safe_float(last_m.get("ipca_12m"), state["ipca_0"])
        state["ptax_0"] = _safe_float(last_m.get("ptax_venda"), state["ptax_0"])
        state["bvsp_0"] = _safe_float(last_m.get("bvsp"), state["bvsp_0"])
        state["dbgg_0"] = _safe_float(last_m.get("dbgg_pib"), state["dbgg_0"])
        ibc_v = _last_valid_col(m_sorted, "ibcbr_sa")
        if ibc_v is not None and ibc_v > 0:
            state["ibcbr_0"] = ibc_v
        for dst, col in (
            ("us_growth_0", "us_growth_score"),
            ("us_infl_0", "us_inflation_score"),
            ("global_dem_0", "global_demand_score"),
            ("gold_dem_0", "gold_demand_score"),
            ("agri_dem_0", "agri_demand_score"),
            ("global_fci_0", "global_fci"),
            ("embi_z_0", "embi_zscore"),
        ):
            ext_v = _last_valid_col(m_sorted, col)
            if ext_v is not None:
                state[dst] = float(np.clip(ext_v, -2.5, 2.5))

    if not d_sorted.empty:
        last_d = d_sorted.iloc[-1]
        state["selic_0"] = _safe_float(last_d.get("selic_meta"), state["selic_0"])
        state["ptax_0"] = _safe_float(last_d.get("ptax_venda"), state["ptax_0"])
        state["bvsp_0"] = _safe_float(last_d.get("bvsp"), state["bvsp_0"])

    # Risco-país direto (EMBI+ Brasil em bps via Ipeadata)
    embi_v = _last_valid_col(d_sorted, "embi_brasil")
    if embi_v is None:
        embi_v = _last_valid_col(m_sorted, "embi_brasil")
    if embi_v is not None and embi_v > 0:
        state["embi_0"] = float(np.clip(embi_v, 50.0, 1500.0))

    # Carrego livre de risco em USD: média de Fed Funds + Treasury 2Y (captura expectativa 12m do Fed)
    ff_raw = _last_valid_col(d_sorted, "fedfunds")
    if ff_raw is None:
        ff_raw = _last_valid_col(m_sorted, "fedfunds")
    dgs2_raw = _last_valid_col(d_sorted, "dgs2")
    if dgs2_raw is None:
        dgs2_raw = _last_valid_col(m_sorted, "dgs2")
    if ff_raw is not None and dgs2_raw is not None:
        state["us_rf_0"] = float(np.clip(0.5 * (ff_raw + dgs2_raw) / 100.0, 0.005, 0.08))
    elif ff_raw is not None:
        state["us_rf_0"] = float(np.clip(ff_raw / 100.0, 0.005, 0.08))
    elif dgs2_raw is not None:
        state["us_rf_0"] = float(np.clip(dgs2_raw / 100.0, 0.005, 0.08))

    # Probabilidade causal de recessão nos EUA (para risco global e ativos em USD)
    rec_prob_set = False
    if global_outlook and isinstance(global_outlook.get("us_recession"), dict):
        p_rec = _safe_float(global_outlook["us_recession"].get("prob_pct"), float("nan"))
        if math.isfinite(p_rec):
            state["us_rec_prob_0"] = float(np.clip(p_rec / 100.0, 0.02, 0.95))
            rec_prob_set = True
    if not rec_prob_set and not m_sorted.empty and len(m_sorted) >= 12:
        try:
            rec_mod = compute_us_recession_model(m_sorted)
            if rec_mod.get("available") and rec_mod.get("prob_pct") is not None:
                state["us_rec_prob_0"] = float(np.clip(float(rec_mod["prob_pct"]) / 100.0, 0.02, 0.95))
        except Exception:
            pass

    # Vértices de maturidade constante do Tesouro Direto (preferencial) com fallback para short/long e raw_tesouro
    def _pick_td(col_const: str, col_legacy: str) -> float | None:
        for df_src in (d_sorted, m_sorted):
            v = _last_valid_col(df_src, col_const)
            if v is not None:
                return v
        for df_src in (d_sorted, m_sorted):
            v = _last_valid_col(df_src, col_legacy)
            if v is not None:
                return v
        return None

    tp_2y = _pick_td("tesouro_pre_2y", "tesouro_pre_short")
    tp_5y = _pick_td("tesouro_pre_5y", "tesouro_pre_long")
    ti_2y = _pick_td("tesouro_ipca_2y", "tesouro_ipca_short")
    ti_5y = _last_valid_col(d_sorted, "tesouro_ipca_5y") or _last_valid_col(m_sorted, "tesouro_ipca_5y")
    ti_10y = _pick_td("tesouro_ipca_10y", "tesouro_ipca_long")

    if tp_2y is not None or tp_5y is not None or ti_2y is not None or ti_10y is not None:
        state["y_pre_short_0"] = (tp_2y / 100.0) if tp_2y is not None else (state["selic_0"] + 0.15) / 100.0
        state["y_pre_long_0"] = (tp_5y / 100.0) if tp_5y is not None else (state["selic_0"] + 0.50) / 100.0
        # IRFM11 tem duration ~2,8a (próxima ao vértice 3a = 67% Pre 2a + 33% Pre 5a)
        state["y_pre_mid_0"] = 0.67 * state["y_pre_short_0"] + 0.33 * state["y_pre_long_0"]
        if ti_2y is not None:
            state["y_real_short_0"] = ti_2y / 100.0
        if ti_10y is not None:
            state["y_real_long_0"] = ti_10y / 100.0
        if ti_5y is not None:
            state["y_real_mid_0"] = ti_5y / 100.0
        elif ti_10y is not None:
            state["y_real_mid_0"] = 0.45 * state["y_real_short_0"] + 0.55 * state["y_real_long_0"]
    else:
        row = conn.execute("SELECT MAX(ref_date) FROM raw_tesouro").fetchone()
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
                    state["y_pre_short_0"] = _safe_float(pre["sell_rate"].min(), 13.0) / 100.0
                    state["y_pre_long_0"] = _safe_float(pre["sell_rate"].max(), 13.2) / 100.0
                    state["y_pre_mid_0"] = 0.67 * state["y_pre_short_0"] + 0.33 * state["y_pre_long_0"]
                if not ipca_b.empty:
                    state["y_real_short_0"] = _safe_float(ipca_b["sell_rate"].min(), 6.8) / 100.0
                    state["y_real_long_0"] = _safe_float(ipca_b["sell_rate"].max(), 6.5) / 100.0
                    state["y_real_mid_0"] = 0.45 * state["y_real_short_0"] + 0.55 * state["y_real_long_0"]

    # Inflação implícita 2a e inclinação curta já embutida na curva (evita dupla contagem de choques de juros)
    be_2y = _last_valid_col(d_sorted, "tesouro_be_2y")
    if be_2y is None:
        be_2y = _last_valid_col(m_sorted, "tesouro_be_2y")
    if be_2y is not None:
        state["be_2y_0"] = float(np.clip(be_2y, 1.5, 14.0))
    else:
        be_fisher = ((1.0 + state["y_pre_short_0"]) / max(1.0 + state["y_real_short_0"], 0.5) - 1.0) * 100.0
        state["be_2y_0"] = float(np.clip(be_fisher, 1.5, 14.0)) if math.isfinite(be_fisher) else state["ipca_0"]

    state["curve_pre_implied_d_selic_0"] = float(
        np.clip((state["y_pre_short_0"] * 100.0 - state["selic_0"] - 0.60), -4.0, 4.0) / 100.0
    )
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
    """Projeta retorno total em 252 DU para os 22 ativos a partir de um cenário macro e estado externo."""
    selic_0 = cur["selic_0"]
    ipca_0 = cur["ipca_0"]
    ptax_0 = max(cur["ptax_0"], 0.1)
    bvsp_0 = max(cur["bvsp_0"], 1.0)
    dbgg_0 = cur["dbgg_0"]
    ibcbr_0 = max(cur.get("ibcbr_0", 100.0), 1.0)
    us_rf = float(np.clip(cur.get("us_rf_0", 0.04), 0.005, 0.08))
    be_2y_0 = _safe_float(cur.get("be_2y_0"), ipca_0)
    curve_implied_d_selic = float(np.clip(cur.get("curve_pre_implied_d_selic_0", 0.0), -0.04, 0.04))

    us_growth_0 = float(np.clip(cur.get("us_growth_0", 0.0), -2.5, 2.5))
    us_infl_0 = float(np.clip(cur.get("us_infl_0", 0.0), -2.5, 2.5))
    global_dem_0 = float(np.clip(cur.get("global_dem_0", 0.0), -2.5, 2.5))
    gold_dem_0 = float(np.clip(cur.get("gold_dem_0", 0.0), -2.5, 2.5))
    agri_dem_0 = float(np.clip(cur.get("agri_dem_0", 0.0), -2.5, 2.5))
    global_fci_0 = float(np.clip(cur.get("global_fci_0", 0.0), -2.5, 2.5))
    us_rec_prob_0 = float(np.clip(cur.get("us_rec_prob_0", 0.25), 0.02, 0.95))
    embi_z_0 = float(np.clip(cur.get("embi_z_0", 0.0), -2.5, 2.5))

    selic_t = _safe_float(macro_target.get("selic_meta"), selic_0)
    ipca_t = _safe_float(macro_target.get("ipca_12m"), ipca_0)
    ptax_t = max(_safe_float(macro_target.get("ptax_venda"), ptax_0), 0.1)
    bvsp_t = max(_safe_float(macro_target.get("bvsp"), bvsp_0), 1.0)
    dbgg_t = _safe_float(macro_target.get("dbgg_pib"), dbgg_0)
    ibcbr_t = max(_safe_float(macro_target.get("ibcbr_sa"), ibcbr_0), 1.0)
    ext_shock = float(np.clip(_safe_float(macro_target.get("ext_shock"), 0.0), -1.5, 1.5))

    selic_avg = 0.5 * (selic_0 + selic_t) / 100.0
    ipca_exp = ipca_t / 100.0
    d_selic = (selic_t - selic_0) / 100.0
    d_dbgg_clipped = float(np.clip(dbgg_t - dbgg_0, -5.0, 6.0))
    g_ibc = float(np.clip((ibcbr_t / ibcbr_0) - 1.0, -0.12, 0.12))
    ibc_gap = g_ibc - 0.02

    # Surpresas frente ao que a curva do Tesouro Direto já precifica hoje (evita dupla contagem)
    d_selic_surp = float(np.clip(d_selic - 0.55 * curve_implied_d_selic, -0.06, 0.06))
    d_ipca_surp = float(np.clip((ipca_t - (0.50 * ipca_0 + 0.50 * be_2y_0)) / 100.0, -0.05, 0.06))

    r_selic = float(np.clip(selic_avg, 0.0, 0.35))
    r_fx = float(np.clip((ptax_t / ptax_0) - 1.0, -0.55, 0.85))
    r_bvsp = float(np.clip((bvsp_t / bvsp_0) - 1.0, -0.60, 0.85))

    # Spread de crédito doméstico: prêmio fiscal + juro + bolsa + atividade real (IBC-Br) + risco-país (EMBI+)
    d_credit = float(
        np.clip(
            0.35 * d_dbgg_clipped
            + 0.25 * (d_selic * 100.0)
            - 0.10 * (r_bvsp * 10.0)
            - 0.18 * (ibc_gap * 100.0)
            + 0.18 * embi_z_0,
            -1.8,
            3.0,
        )
    )

    # Aversão a risco GLOBAL estritamente externa (FCI/EUA/recessão + choque externo do cenário)
    us_rec_exc = float(np.clip((us_rec_prob_0 - 0.25) * 3.0, -0.75, 1.80))
    d_risk_global_base = float(
        np.clip(
            0.35 * global_fci_0
            + 0.30 * us_infl_0
            - 0.35 * us_growth_0
            + 0.45 * us_rec_exc,
            -1.5,
            2.0,
        )
    )
    d_risk_global = float(np.clip(0.55 * d_risk_global_base + 1.80 * ext_shock, -2.0, 3.0))

    # Choques na curva de juros (nominal e real) guiados por surpresas vs. curva + prêmio fiscal
    dy_pre_m = 0.50 * d_selic_surp + 0.22 * d_ipca_surp + 0.0006 * d_dbgg_clipped
    dy_real_s = 0.32 * (d_selic_surp - 0.50 * d_ipca_surp) + 0.0005 * d_dbgg_clipped
    dy_real_m = 0.42 * (d_selic_surp - 0.50 * d_ipca_surp) + 0.0008 * d_dbgg_clipped
    dy_real_l = 0.48 * (d_selic_surp - 0.50 * d_ipca_surp) + 0.0010 * d_dbgg_clipped

    # Pós-fixado e crédito privado CDI+
    ntnb_ultra = _duration_bond_return(cur["y_real_long_0"], dy_real_l, 8.5, 95.0, ipca_exp, 0.0)
    r_lftb = float(np.clip(0.90 * r_selic + 0.10 * ntnb_ultra - 0.0019, -0.15, 0.45))
    r_lfin = float(np.clip(r_selic + 0.0055 - 0.0030 * d_credit - 0.0020, -0.10, 0.40))
    r_debb = float(np.clip(r_selic + 0.0110 - 0.0075 * d_credit - 0.0060, -0.18, 0.45))
    r_kncr = float(np.clip(r_selic + 0.0200 - 0.0160 * d_credit - 0.0100, -0.25, 0.45))

    # Prefixado, inflação soberana e FI-Infra IPCA+
    y_pre_m = cur.get("y_pre_mid_0", cur["y_pre_long_0"])
    r_irfm = _duration_bond_return(y_pre_m, dy_pre_m, 2.8, 12.0, 0.0, 0.0020)
    r_b5p2 = _duration_bond_return(cur["y_real_short_0"], dy_real_s, 2.2, 7.0, ipca_exp, 0.0020)
    r_imab = _duration_bond_return(cur["y_real_mid_0"], dy_real_m, 6.5, 60.0, ipca_exp, 0.0025)
    r_ib5m = _duration_bond_return(cur["y_real_long_0"], dy_real_l, 9.2, 115.0, ipca_exp, 0.0025)
    r_kdif = _duration_bond_return(cur["y_real_mid_0"] + 0.012, dy_real_m + 0.0035 * d_credit, 4.5, 26.0, ipca_exp, 0.0100)
    r_juro = _duration_bond_return(cur["y_real_mid_0"] + 0.013, dy_real_m + 0.0040 * d_credit, 4.2, 24.0, ipca_exp, 0.0100)

    # Renda variável Brasil (Ibovespa, Small Caps e dividendos com sensibilidade a juro real e atividade)
    r_bova = float(np.clip(r_bvsp - 0.0010, -0.60, 0.85))
    r_smal = float(np.clip(1.18 * r_bvsp - 1.80 * dy_real_m + 0.65 * ibc_gap - 0.0050, -0.65, 1.00))
    r_divo = float(np.clip(0.88 * r_bvsp + 0.012 + 0.20 * ibc_gap - 0.0050, -0.55, 0.85))
    r_ndiv = float(np.clip(0.86 * r_bvsp + 0.010 + 0.20 * ibc_gap - 0.0050, -0.55, 0.85))

    # Câmbio, renda variável global e alternativos: retornos em USD guiados apenas por fatores externos,
    # e impacto doméstico do Brasil entra exclusivamente pela conversão cambial (1 + r_fx)
    r_usdb = float(np.clip((1.0 + r_fx) * (1.0 + us_rf) - 1.0 - 0.0020, -0.55, 0.85))
    r_us_eq_usd = float(np.clip(0.080 + 0.018 * us_growth_0 - 0.012 * us_infl_0 - 0.075 * d_risk_global, -0.35, 0.45))
    r_wrld_usd = float(np.clip(0.075 + 0.014 * us_growth_0 + 0.012 * global_dem_0 - 0.010 * us_infl_0 - 0.068 * d_risk_global, -0.35, 0.42))
    r_nasd_usd = float(np.clip(0.100 + 0.022 * us_growth_0 - 0.020 * us_infl_0 - 0.100 * d_risk_global, -0.45, 0.60))
    r_gold_usd = float(np.clip(0.055 + 0.018 * gold_dem_0 + 0.014 * us_infl_0 + 0.030 * max(0.0, d_risk_global), -0.25, 0.45))
    r_cmdb_usd = float(np.clip(0.055 + 0.024 * global_dem_0 + 0.016 * us_infl_0 - 0.042 * d_risk_global, -0.35, 0.55))
    r_agri_usd = float(np.clip(0.060 + 0.028 * agri_dem_0 + 0.012 * us_infl_0 - 0.032 * d_risk_global, -0.35, 0.55))
    r_hash_usd = float(np.clip(0.140 - 0.045 * global_fci_0 - 0.180 * d_risk_global, -0.65, 0.95))

    r_wrld = float(np.clip((1.0 + r_fx) * (1.0 + r_wrld_usd) - 1.0 - 0.0038, -0.55, 0.85))
    r_ivvb = float(np.clip((1.0 + r_fx) * (1.0 + r_us_eq_usd) - 1.0 - 0.0023, -0.55, 0.85))
    r_nasd = float(np.clip((1.0 + r_fx) * (1.0 + r_nasd_usd) - 1.0 - 0.0030, -0.60, 0.95))
    r_gold = float(np.clip((1.0 + r_fx) * (1.0 + r_gold_usd) - 1.0 - 0.0030, -0.45, 0.85))
    r_cmdb = float(np.clip((1.0 + r_fx) * (1.0 + r_cmdb_usd) - 1.0 - 0.0040, -0.50, 0.90))
    r_agri = float(np.clip((1.0 + r_fx) * (1.0 + r_agri_usd) - 1.0 - 0.0050, -0.50, 0.90))
    r_hash = float(np.clip((1.0 + r_fx) * (1.0 + r_hash_usd) - 1.0 - 0.0130, -0.75, 1.35))

    return {
        "LFTB11": r_lftb,
        "LFIN11": r_lfin,
        "DEBB11": r_debb,
        "KNCR11": r_kncr,
        "KDIF11": r_kdif,
        "JURO11": r_juro,
        "IRFM11": r_irfm,
        "B5P211": r_b5p2,
        "IMAB11": r_imab,
        "IB5M11": r_ib5m,
        "BOVA11": r_bova,
        "SMAL11": r_smal,
        "DIVO11": r_divo,
        "NDIV11": r_ndiv,
        "USDB11": r_usdb,
        "WRLD11": r_wrld,
        "IVVB11": r_ivvb,
        "NASD11": r_nasd,
        "GOLD11": r_gold,
        "CMDB11": r_cmdb,
        "AGRI11": r_agri,
        "HASH11": r_hash,
    }


def _extract_macro_scenarios(
    latest_scenarios: list[dict[str, Any]],
    latest_ml: list[dict[str, Any]],
    latest_bvar: list[dict[str, Any]],
    cur: dict[str, float],
) -> tuple[dict[str, dict[str, float]], dict[str, float], bool]:
    """Constrói os vetores macro 252 DU (Regra 3 cenários, ML central/caudas, BVAR central/caudas conjuntas)."""
    base_macro: dict[str, float] = {
        "ipca_12m": cur["ipca_0"],
        "selic_meta": cur["selic_0"],
        "ptax_venda": cur["ptax_0"],
        "dbgg_pib": cur["dbgg_0"],
        "ibcbr_sa": cur.get("ibcbr_0", 100.0),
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

    # Usa draws conjuntos da posteriori do BVAR (coerência multivariada nas caudas) quando disponíveis
    bvar_joint_used = False
    for r in latest_bvar:
        if r.get("horizon_du") != 252:
            continue
        raw_j = r.get("joint_scenarios")
        if raw_j is None and r.get("joint_scenarios_json"):
            try:
                raw_j = json.loads(str(r["joint_scenarios_json"]))
            except (TypeError, ValueError):
                raw_j = None
        if isinstance(raw_j, dict) and isinstance(raw_j.get("pessimista"), dict) and isinstance(raw_j.get("otimista"), dict):
            for k, v in raw_j["pessimista"].items():
                vf = _safe_float(v, float("nan"))
                if math.isfinite(vf):
                    bv_pess[str(k)] = vf
            for k, v in raw_j["otimista"].items():
                vf = _safe_float(v, float("nan"))
                if math.isfinite(vf):
                    bv_opt[str(k)] = vf
            bvar_joint_used = True
            break

    # Choque externo coerente por cenário (desacopla ativos em USD de choques puramente domésticos)
    pess_macro["ext_shock"] = 1.0
    base_macro["ext_shock"] = 0.0
    opt_macro["ext_shock"] = -0.85
    ml_pess["ext_shock"] = 1.0
    ml_mid["ext_shock"] = 0.0
    ml_opt["ext_shock"] = -0.85
    bv_pess["ext_shock"] = 1.0
    bv_mid["ext_shock"] = 0.0
    bv_opt["ext_shock"] = -0.85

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
    return scenarios, probs, bvar_joint_used


def _scenario_weights_for_mode(mode: ScenarioMode, reg_probs: dict[str, float]) -> dict[str, float]:
    if mode in ("regra_pess", "regra_base", "regra_opt"):
        return {mode: 1.0}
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
    """Extrai série diária e retornos mensais (últimos 6 meses) dos 22 ativos + benchmark CDI/SELIC."""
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

    stale_counts: dict[str, int] = {}

    def _pct(col: str) -> tuple[pd.Series[Any], int]:
        if col not in sub.columns:
            return pd.Series(np.nan, index=sub.index, dtype=float), 0
        s = pd.to_numeric(sub[col], errors="coerce").ffill()
        cleaned, stale_mask = _clean_stale_price_series(s, min_run=15)
        stale_counts[col] = int(stale_mask.sum())
        r = cleaned.pct_change(fill_method=None)
        return r, int(r.notna().sum())

    def _rate_to_daily(col: str) -> tuple[pd.Series[Any], int]:
        if col not in sub.columns:
            return pd.Series(np.nan, index=sub.index, dtype=float), 0
        s = pd.to_numeric(sub[col], errors="coerce").ffill()
        # Converte taxa anual (% a.a.) em fator diário composto em base 252 DU
        r = ((1.0 + s.clip(lower=0.0) / 100.0) ** (1.0 / 252.0)) - 1.0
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
    r_ib5m, n_ib5m = _pct("ib5m11")
    r_b5p2, n_b5p2 = _pct("b5p211")
    r_lftb, n_lftb = _pct("lftb11")
    r_bova, n_bova = _pct("bova11")
    r_bvsp, n_bvsp = _pct("bvsp")
    r_usd, n_usd = _pct("usdbrl_spot")
    r_ptax, n_ptax = _pct("ptax_venda")
    _, n_ivvb = _pct("ivvb11")
    r_sp500, n_sp500 = _pct("sp500")
    r_ezu, n_ezu = _pct("ezu")
    r_vt, n_vt = _pct("vt")
    r_qqq, n_qqq = _pct("qqq")
    r_btc, n_btc = _pct("btc_usd")
    r_gld, n_gld = _pct("gld")
    r_gcf, n_gcf = _pct("gold_fut")
    r_dbc, n_dbc = _pct("dbc")
    r_dba, n_dba = _pct("dba")

    zeros = pd.Series(0.0, index=sub.index, dtype=float)
    fx_daily = r_usd.fillna(0.0) if n_usd >= 10 else (r_ptax.fillna(0.0) if n_ptax >= 10 else zeros)
    eq_br_fb = r_bova.fillna(0.0) if n_bova >= 10 else (r_bvsp.fillna(0.0) if n_bvsp >= 10 else zeros)
    eq_br_lbl = "BOVA11×0,90" if n_bova >= 10 else ("^BVSP×0,90" if n_bvsp >= 10 else "indisponível")

    def _assign(tk: str, col: str, fb: pd.Series[Any], fb_lbl: str) -> None:
        r_s, n_s = _pct(col)
        stale_n = stale_counts.get(col, 0)
        if n_s >= 10 and stale_n == 0:
            asset_returns[tk] = r_s.fillna(0.0)
            asset_sources[tk] = f"real ({tk}.SA)"
        elif n_s >= 10 and stale_n > 0:
            asset_returns[tk] = r_s.combine_first(fb).fillna(0.0)
            asset_sources[tk] = f"real ({tk}.SA) + {fb_lbl} (saneado)"
        else:
            asset_returns[tk] = fb.fillna(0.0)
            asset_sources[tk] = fb_lbl

    # Proxies de duration via IB5M11 + Selic/CDI (sem circularidade com IB5M11)
    imab_fb_bt = 0.71 * r_ib5m.fillna(0.0) + 0.29 * selic_daily if n_ib5m >= 10 else selic_daily
    imab_fb_lbl = "proxy (0,71×IB5M11 + 0,29×CDI)" if n_ib5m >= 10 else "fallback (Selic)"
    imab_eff = r_imab.combine_first(imab_fb_bt) if (n_imab >= 10 or n_ib5m >= 10) else zeros

    b5p2_fb_bt = (
        0.24 * r_ib5m.fillna(0.0) + 0.76 * selic_daily
        if n_ib5m >= 10
        else (0.35 * r_imab.fillna(0.0) + 0.65 * selic_daily if n_imab >= 10 else selic_daily)
    )
    b5p2_fb_lbl = (
        "proxy (0,24×IB5M11 + 0,76×CDI)"
        if n_ib5m >= 10
        else ("proxy (IMA-B duration curta)" if n_imab >= 10 else "fallback (Selic)")
    )
    b5p2_eff = r_b5p2.combine_first(b5p2_fb_bt) if (n_b5p2 >= 10 or n_ib5m >= 10 or n_imab >= 10) else selic_daily

    irfm_fb_bt = (
        0.30 * r_ib5m.fillna(0.0) + 0.70 * selic_daily
        if n_ib5m >= 10
        else (r_imab.fillna(0.0) * 0.65 if n_imab >= 10 else selic_daily)
    )
    irfm_fb_lbl = (
        "proxy (0,30×IB5M11 + 0,70×CDI)"
        if n_ib5m >= 10
        else ("proxy (IMA-B×0,65)" if n_imab >= 10 else "fallback (Selic)")
    )

    if n_lftb >= 10:
        asset_returns["LFTB11"] = r_lftb.fillna(selic_daily)
        asset_sources["LFTB11"] = "real (LFTB11.SA)"
    else:
        asset_returns["LFTB11"] = 0.90 * selic_daily + 0.10 * imab_eff.fillna(0.0)
        asset_sources["LFTB11"] = "proxy (90% Selic + 10% IMA-B)"

    _assign("LFIN11", "lfin11", selic_daily, "fallback (Selic)")
    _assign(
        "DEBB11",
        "debb11",
        asset_returns["LFTB11"] if n_lftb >= 10 else selic_daily,
        "proxy (LFTB11)" if n_lftb >= 10 else "fallback (Selic)",
    )
    _assign(
        "KNCR11",
        "kncr11",
        asset_returns["LFTB11"] if n_lftb >= 10 else selic_daily,
        "proxy (LFTB11)" if n_lftb >= 10 else "fallback (Selic)",
    )

    infra_fb = (
        b5p2_eff.fillna(0.0) * 1.15 if (n_b5p2 >= 10 or n_ib5m >= 10)
        else (imab_eff.fillna(0.0) * 0.72 if n_imab >= 10 else selic_daily)
    )
    infra_lbl = (
        "proxy (B5P211×1,15)" if (n_b5p2 >= 10 or n_ib5m >= 10)
        else ("proxy (IMA-B×0,72)" if n_imab >= 10 else "fallback (Selic)")
    )
    _assign("KDIF11", "kdif11", infra_fb, infra_lbl)
    _assign("JURO11", "juro11", infra_fb, infra_lbl)

    _assign("IRFM11", "irfm11", irfm_fb_bt, irfm_fb_lbl)
    _assign("B5P211", "b5p211", b5p2_fb_bt, b5p2_fb_lbl)
    _assign("IMAB11", "imab11", imab_fb_bt, imab_fb_lbl)
    _assign(
        "IB5M11",
        "ib5m11",
        r_imab.fillna(0.0) * 1.42 if n_imab >= 10 else selic_daily,
        "proxy (IMA-B×1,42)" if n_imab >= 10 else "fallback (Selic)",
    )

    _assign(
        "BOVA11",
        "bova11",
        r_bvsp.fillna(0.0) if n_bvsp >= 10 else zeros,
        "proxy (^BVSP)" if n_bvsp >= 10 else "indisponível",
    )
    _assign(
        "SMAL11",
        "smal11",
        eq_br_fb * 1.15,
        "proxy (BOVA11×1,15)" if n_bova >= 10 else ("proxy (^BVSP×1,15)" if n_bvsp >= 10 else "indisponível"),
    )
    _assign("DIVO11", "divo11", eq_br_fb * 0.90, f"proxy ({eq_br_lbl})" if eq_br_lbl != "indisponível" else "indisponível")
    _assign("NDIV11", "ndiv11", asset_returns["DIVO11"], "proxy (DIVO11/BR)" if eq_br_lbl != "indisponível" else "indisponível")

    _assign(
        "USDB11",
        "usdb11",
        fx_daily,
        "proxy (USDBRL=X)" if n_usd >= 10 else ("proxy (PTAX)" if n_ptax >= 10 else "indisponível"),
    )

    ivvb_fb = (
        (1.0 + r_sp500.fillna(0.0)) * (1.0 + fx_daily) - 1.0 if n_sp500 >= 10
        else zeros
    )
    _assign("IVVB11", "ivvb11", ivvb_fb, "proxy (^GSPC em BRL)" if n_sp500 >= 10 else "indisponível")

    wrld_fb = (
        (1.0 + r_vt.fillna(0.0)) * (1.0 + fx_daily) - 1.0
        if n_vt >= 10
        else (
            asset_returns["IVVB11"] * 0.92 if n_ivvb >= 10
            else (
                (1.0 + 0.70 * r_sp500.fillna(0.0) + 0.30 * r_ezu.fillna(0.0)) * (1.0 + fx_daily) - 1.0
                if (n_sp500 >= 10 and n_ezu >= 10)
                else ivvb_fb
            )
        )
    )
    _assign(
        "WRLD11",
        "wrld11",
        wrld_fb,
        "proxy (VT em BRL)" if n_vt >= 10 else ("proxy (IVVB11×0,92)" if n_ivvb >= 10 else ("proxy (S&P+EZU BRL)" if n_sp500 >= 10 else "indisponível")),
    )
    nasd_fb_bt = (
        (1.0 + r_qqq.fillna(0.0)) * (1.0 + fx_daily) - 1.0
        if n_qqq >= 10
        else asset_returns["IVVB11"] * 1.25
    )
    _assign(
        "NASD11",
        "nasd11",
        nasd_fb_bt,
        "proxy (QQQ em BRL)" if n_qqq >= 10 else ("proxy (IVVB11×1,25)" if (n_ivvb >= 10 or n_sp500 >= 10) else "indisponível"),
    )

    gold_brl_fb = (
        (1.0 + r_gld.fillna(0.0)) * (1.0 + fx_daily) - 1.0 if n_gld >= 10
        else ((1.0 + r_gcf.fillna(0.0)) * (1.0 + fx_daily) - 1.0 if n_gcf >= 10 else zeros)
    )
    _assign(
        "GOLD11",
        "gold11",
        gold_brl_fb,
        "proxy (GLD em BRL)" if n_gld >= 10 else ("proxy (GC=F em BRL)" if n_gcf >= 10 else "indisponível"),
    )
    cmdb_brl_fb = (1.0 + r_dbc.fillna(0.0)) * (1.0 + fx_daily) - 1.0 if n_dbc >= 10 else zeros
    _assign("CMDB11", "cmdb11", cmdb_brl_fb, "proxy (DBC em BRL)" if n_dbc >= 10 else "indisponível")
    agri_brl_fb = (1.0 + r_dba.fillna(0.0)) * (1.0 + fx_daily) - 1.0 if n_dba >= 10 else zeros
    _assign("AGRI11", "agri11", agri_brl_fb, "proxy (DBA em BRL)" if n_dba >= 10 else "indisponível")
    hash_brl_fb = (1.0 + r_btc.fillna(0.0)) * (1.0 + fx_daily) - 1.0 if n_btc >= 10 else zeros
    _assign("HASH11", "hash11", hash_brl_fb, "proxy (BTC-USD em BRL)" if n_btc >= 10 else "indisponível (aguarda coleta)")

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


def build_calculator_data(
    daily_df: pd.DataFrame,
    monthly_df: pd.DataFrame | None = None,
) -> dict[str, Any]:
    """Exporta histórico mensal (até 120 meses / 10 anos) dos 22 ativos para a Calculadora client-side."""
    w_mkt_raw = np.array([a.mkt_weight for a in PORTFOLIO_ASSETS], dtype=float)
    w_mkt_norm = w_mkt_raw / np.sum(w_mkt_raw)
    assets_meta: list[dict[str, Any]] = [
        {
            "ticker": a.ticker,
            "label_pt": a.label_pt,
            "asset_class": a.asset_class,
            "mkt_weight": round(float(w_mkt_norm[i]), 8),
            "mkt_weight_pct": round(float(w_mkt_norm[i]) * 100.0, 2),
            "annual_fee_pct": round(a.annual_fee * 100.0, 2),
            "tax_rate_ir_pct": round(a.tax_rate_ir * 100.0, 1),
            "tax_note_pt": a.tax_note_pt,
            "proxy_note": a.proxy_note,
        }
        for i, a in enumerate(PORTFOLIO_ASSETS)
    ]

    # Extrai Selic e CDI mais recentes disponíveis (taxa anual % a.a.)
    selic_today_pct = 13.0
    selic_ref_date: str | None = None
    cdi_today_pct: float | None = None
    if monthly_df is not None and not monthly_df.empty and "selic_meta" in monthly_df.columns:
        m_sel = pd.to_numeric(monthly_df["selic_meta"], errors="coerce").dropna()
        if not m_sel.empty:
            selic_today_pct = _safe_float(m_sel.iloc[-1], selic_today_pct)
            if "ref_month" in monthly_df.columns:
                selic_ref_date = str(monthly_df.loc[m_sel.index[-1], "ref_month"])

    if not daily_df.empty and "ref_date" in daily_df.columns:
        d_sorted = daily_df.sort_values("ref_date")
        if "cdi_anual" in d_sorted.columns:
            c_valid = pd.to_numeric(d_sorted["cdi_anual"], errors="coerce").dropna()
            if not c_valid.empty:
                cdi_today_pct = round(_safe_float(c_valid.iloc[-1], selic_today_pct), 2)
        if "selic_meta" in d_sorted.columns:
            s_valid = pd.to_numeric(d_sorted["selic_meta"], errors="coerce").dropna()
            if not s_valid.empty:
                selic_today_pct = _safe_float(s_valid.iloc[-1], selic_today_pct)
                selic_ref_date = str(d_sorted.loc[s_valid.index[-1], "ref_date"])
        elif cdi_today_pct is not None:
            selic_today_pct = cdi_today_pct

    if daily_df.empty or "ref_date" not in daily_df.columns:
        return {
            "available": False,
            "reason": "Sem histórico diário disponível na base local.",
            "selic_today_pct": round(selic_today_pct, 2),
            "selic_ref_date": selic_ref_date,
            "cdi_today_pct": cdi_today_pct,
            "assets": assets_meta,
        }

    work = daily_df.sort_values("ref_date").copy()
    work["ref_dt"] = pd.to_datetime(work["ref_date"], errors="coerce")
    work = work.dropna(subset=["ref_dt"]).drop_duplicates(subset=["ref_dt"]).set_index("ref_dt")
    if len(work) < 40:
        return {
            "available": False,
            "reason": "Histórico insuficiente para formar retornos mensais (mínimo ~2 meses).",
            "selic_today_pct": round(selic_today_pct, 2),
            "selic_ref_date": selic_ref_date,
            "cdi_today_pct": cdi_today_pct,
            "assets": assets_meta,
        }

    # Reamostra para fechamento de fim de mês; guarda até 121 fechamentos para 120 retornos mensais
    monthly = work.resample("ME").last()
    if len(monthly) > 121:
        monthly = monthly.tail(121)

    empty_s = pd.Series(np.nan, index=monthly.index, dtype=float)

    stale_masks: dict[str, pd.Series[Any]] = {}

    def _mret(col: str) -> pd.Series[Any]:
        if col not in monthly.columns:
            return empty_s.copy()
        cleaned, stale_mask = _clean_stale_price_series(monthly[col], min_run=3)
        stale_masks[col] = stale_mask
        return cleaned.pct_change(fill_method=None)

    def _mrate(col: str) -> pd.Series[Any]:
        if col not in monthly.columns:
            return empty_s.copy()
        s = pd.to_numeric(monthly[col], errors="coerce").ffill()
        return ((1.0 + s.clip(lower=0.0) / 100.0) ** (1.0 / 12.0)) - 1.0

    r_cdi = _mrate("cdi_anual")
    r_selic = _mrate("selic_meta")
    if int(r_cdi.notna().sum()) >= 6:
        bench_m = r_cdi.combine_first(r_selic)
        bench_label = "CDI"
    elif int(r_selic.notna().sum()) >= 6:
        bench_m = r_selic
        bench_label = "SELIC"
    else:
        bench_m = pd.Series((1.0 + max(selic_today_pct, 0.0) / 100.0) ** (1.0 / 12.0) - 1.0, index=monthly.index, dtype=float)
        bench_label = "SELIC (est.)"

    selic_m = r_selic.combine_first(r_cdi).combine_first(bench_m)

    r_imab = _mret("imab11")
    r_ib5m = _mret("ib5m11")
    r_b5p2 = _mret("b5p211")
    r_lftb = _mret("lftb11")
    r_irfm = _mret("irfm11")
    r_bova = _mret("bova11")
    r_bvsp = _mret("bvsp")
    r_usd = _mret("usdbrl_spot")
    r_ptax = _mret("ptax_venda")
    r_ivvb = _mret("ivvb11")
    r_sp500 = _mret("sp500")
    r_ezu = _mret("ezu")
    r_vt = _mret("vt")
    r_qqq = _mret("qqq")
    r_btc = _mret("btc_usd")
    r_gld = _mret("gld")
    r_gcf = _mret("gold_fut")
    r_dbc = _mret("dbc")
    r_dba = _mret("dba")

    def _brl(r_asset_usd: pd.Series[Any], fx: pd.Series[Any]) -> pd.Series[Any]:
        return (1.0 + r_asset_usd) * (1.0 + fx) - 1.0

    fx_m = r_usd.combine_first(r_ptax)
    eq_br_base = r_bova.combine_first(r_bvsp)
    eq_br_fb = eq_br_base * 0.90
    eq_br_lbl = "BOVA11×0,90" if int(r_bova.notna().sum()) >= 6 else ("^BVSP×0,90" if int(r_bvsp.notna().sum()) >= 6 else "sem proxy")
    smal_fb = eq_br_base * 1.15
    smal_lbl = "BOVA11×1,15" if int(r_bova.notna().sum()) >= 6 else ("^BVSP×1,15" if int(r_bvsp.notna().sum()) >= 6 else "sem proxy")

    # Proxies de duration via IB5M11 + Selic/CDI (sem circularidade com o fallback de IB5M11 via r_imab)
    imab_fb = (0.71 * r_ib5m + 0.29 * selic_m).where(r_ib5m.notna() & selic_m.notna(), np.nan)
    imab_comb = r_imab.combine_first(imab_fb)

    lftb_fb = (0.90 * selic_m + 0.10 * imab_comb.fillna(0.0)).where(selic_m.notna(), np.nan)
    lftb_comb = r_lftb.combine_first(lftb_fb)

    b5p2_fb = (
        (0.24 * r_ib5m + 0.76 * selic_m)
        .where(r_ib5m.notna() & selic_m.notna(), np.nan)
        .combine_first((0.35 * r_imab + 0.65 * selic_m).where(r_imab.notna() & selic_m.notna(), np.nan))
    )
    b5p2_comb = r_b5p2.combine_first(b5p2_fb)

    irfm_fb = (
        (0.30 * r_ib5m + 0.70 * selic_m)
        .where(r_ib5m.notna() & selic_m.notna(), np.nan)
        .combine_first(r_imab * 0.65)
    )
    infra_fb = (b5p2_comb * 1.15).combine_first(imab_comb * 0.72)
    ib5m_fb = r_imab * 1.42

    divo_raw = _mret("divo11")
    divo_comb = divo_raw.combine_first(eq_br_fb)
    ivvb_fb = _brl(r_sp500, fx_m)
    ivvb_comb = r_ivvb.combine_first(ivvb_fb)
    wrld_usd = (0.70 * r_sp500 + 0.30 * r_ezu).combine_first(r_sp500)
    wrld_fb = _brl(r_vt, fx_m).combine_first((r_ivvb * 0.92).combine_first(_brl(wrld_usd, fx_m)))
    nasd_fb = _brl(r_qqq, fx_m).combine_first(ivvb_comb * 1.25)
    gold_fb = _brl(r_gld.combine_first(r_gcf), fx_m)
    cmdb_fb = _brl(r_dbc, fx_m)
    agri_fb = _brl(r_dba, fx_m)
    hash_fb = _brl(r_btc, fx_m)

    # Mapeamento (real, proxy_preenchimento, rótulo_proxy)
    spec_series: dict[str, tuple[pd.Series[Any], pd.Series[Any], str]] = {
        "LFTB11": (r_lftb, lftb_fb, "90% Selic + 10% IMA-B"),
        "LFIN11": (_mret("lfin11"), selic_m, "Selic/CDI"),
        "DEBB11": (_mret("debb11"), lftb_comb.combine_first(selic_m), "LFTB11/Selic"),
        "KNCR11": (_mret("kncr11"), lftb_comb.combine_first(selic_m), "LFTB11/Selic"),
        "KDIF11": (_mret("kdif11"), infra_fb, "B5P211×1,15 / IMA-B×0,72"),
        "JURO11": (_mret("juro11"), infra_fb, "B5P211×1,15 / IMA-B×0,72"),
        "IRFM11": (r_irfm, irfm_fb, "0,30×IB5M11 + 0,70×CDI / IMA-B×0,65"),
        "B5P211": (r_b5p2, b5p2_fb, "0,24×IB5M11 + 0,76×CDI / IMA-B curta"),
        "IMAB11": (r_imab, imab_fb, "0,71×IB5M11 + 0,29×CDI"),
        "IB5M11": (r_ib5m, ib5m_fb, "IMA-B×1,42"),
        "BOVA11": (r_bova, r_bvsp, "^BVSP"),
        "SMAL11": (_mret("smal11"), smal_fb, smal_lbl),
        "DIVO11": (divo_raw, eq_br_fb, eq_br_lbl),
        "NDIV11": (_mret("ndiv11"), divo_comb, f"DIVO11/{eq_br_lbl}"),
        "USDB11": (_mret("usdb11"), fx_m, "USDBRL=X/PTAX"),
        "WRLD11": (_mret("wrld11"), wrld_fb, "VT em BRL / IVVB11×0,92"),
        "IVVB11": (r_ivvb, ivvb_fb, "^GSPC em BRL"),
        "NASD11": (_mret("nasd11"), nasd_fb, "QQQ em BRL / IVVB11×1,25"),
        "GOLD11": (_mret("gold11"), gold_fb, "GLD/GC=F em BRL"),
        "CMDB11": (_mret("cmdb11"), cmdb_fb, "DBC em BRL"),
        "AGRI11": (_mret("agri11"), agri_fb, "DBA em BRL"),
        "HASH11": (_mret("hash11"), hash_fb, "BTC-USD em BRL"),
    }

    # Descarta o primeiro mês (sem pct_change) e mantém no máximo 120 meses
    valid_idx = monthly.index[1:]
    if len(valid_idx) > 120:
        valid_idx = valid_idx[-120:]
    if len(valid_idx) < 3:
        return {
            "available": False,
            "reason": "Menos de 3 retornos mensais disponíveis na base local.",
            "selic_today_pct": round(selic_today_pct, 2),
            "selic_ref_date": selic_ref_date,
            "cdi_today_pct": cdi_today_pct,
            "assets": assets_meta,
        }

    months_iso = [d.strftime("%Y-%m") for d in valid_idx]
    monthly_returns: dict[str, list[float | None]] = {}
    is_real_mask: dict[str, str] = {}
    asset_sources: dict[str, dict[str, Any]] = {}
    col_by_tk = {a.ticker: a.market_col for a in PORTFOLIO_ASSETS}

    for tk in ASSET_TICKERS:
        real_s, proxy_s, proxy_lbl = spec_series[tk]
        real_sub = real_s.reindex(valid_idx).clip(-0.75, 1.50)
        proxy_sub = proxy_s.reindex(valid_idx).clip(-0.75, 1.50)
        combined = real_sub.combine_first(proxy_sub)
        m_col = col_by_tk[tk]
        stale_count = (
            int(stale_masks[m_col].reindex(valid_idx).fillna(False).sum())
            if m_col in stale_masks
            else 0
        )

        vals_out: list[float | None] = []
        mask_chars: list[str] = []
        real_count = 0
        proxy_count = 0
        missing_count = 0
        first_real_month: str | None = None

        for i, (rv_raw, cv_raw) in enumerate(zip(real_sub.tolist(), combined.tolist(), strict=True)):
            rv = _safe_float(rv_raw, float("nan"))
            cv = _safe_float(cv_raw, float("nan"))
            if math.isfinite(rv):
                vals_out.append(round(rv, 6))
                mask_chars.append("1")
                real_count += 1
                if first_real_month is None:
                    first_real_month = months_iso[i]
            elif math.isfinite(cv):
                vals_out.append(round(cv, 6))
                mask_chars.append("0")
                proxy_count += 1
            else:
                vals_out.append(None)
                mask_chars.append("0")
                missing_count += 1

        if real_count > 0 and proxy_count == 0:
            src_label = f"real ({tk}.SA)"
        elif real_count > 0 and proxy_count > 0:
            src_label = f"real ({tk}.SA) + proxy ({proxy_lbl})"
        elif proxy_count > 0:
            src_label = f"proxy ({proxy_lbl})"
        else:
            src_label = "indisponível"

        monthly_returns[tk] = vals_out
        is_real_mask[tk] = "".join(mask_chars)
        asset_sources[tk] = {
            "source": src_label,
            "real_months": real_count,
            "proxy_months": proxy_count,
            "missing_months": missing_count,
            "stale_months": stale_count,
            "first_real_month": first_real_month,
            "proxy_label": proxy_lbl,
        }

    bench_sub = bench_m.reindex(valid_idx).clip(-0.10, 0.25)
    bench_out: list[float | None] = []
    for v_raw in bench_sub.tolist():
        vf = _safe_float(v_raw, float("nan"))
        bench_out.append(round(vf, 6) if math.isfinite(vf) else None)

    return {
        "available": True,
        "start_month": months_iso[0],
        "end_month": months_iso[-1],
        "total_months": len(months_iso),
        "max_months": 120,
        "benchmark_label": bench_label,
        "selic_today_pct": round(selic_today_pct, 2),
        "selic_ref_date": selic_ref_date,
        "cdi_today_pct": cdi_today_pct,
        "tickers": list(ASSET_TICKERS),
        "assets": assets_meta,
        "asset_sources": asset_sources,
        "months": months_iso,
        "monthly_returns": monthly_returns,
        "is_real_mask": is_real_mask,
        "benchmark_monthly": bench_out,
    }


def _build_asset_scenarios_table(
    asset_scen_map: dict[str, dict[str, float]],
    vols: np.ndarray,
    w_mkt: np.ndarray,
) -> list[dict[str, Any]]:
    table: list[dict[str, Any]] = []
    for i, spec in enumerate(PORTFOLIO_ASSETS):
        table.append(
            {
                "ticker": spec.ticker,
                "label_pt": spec.label_pt,
                "asset_class": spec.asset_class,
                "vol_pct": round(float(vols[i]) * 100.0, 2),
                "mkt_weight_pct": round(float(w_mkt[i]) * 100.0, 2),
                "duration_mod": spec.duration_mod,
                "tax_rate_ir_pct": round(spec.tax_rate_ir * 100.0, 1),
                "tax_note_pt": spec.tax_note_pt,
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
    return table


def _compute_configs_and_matrices(
    asset_scen_map: dict[str, dict[str, float]],
    full_ret_matrix: np.ndarray,
    scen_order: list[str],
    reg_probs: dict[str, float],
    cov: np.ndarray,
    vols: np.ndarray,
    w_mkt: np.ndarray,
    risk_free: float,
    target_values: dict[TargetMode, float],
) -> tuple[dict[str, Any], dict[str, Any]]:
    configs: dict[str, Any] = {}
    scenario_matrices: dict[str, Any] = {}
    sc_modes: tuple[ScenarioMode, ...] = ("combinado", "regra", "regra_pess", "regra_base", "regra_opt", "ml_bvar")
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
        if sm in ("regra", "regra_pess", "regra_base", "regra_opt"):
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
                                "tax_rate_ir_pct": round(spec.tax_rate_ir * 100.0, 1),
                                "tax_note_pt": spec.tax_note_pt,
                                "proxy_note": spec.proxy_note,
                            }
                            for i, spec in enumerate(PORTFOLIO_ASSETS)
                        ],
                    }

    return configs, scenario_matrices


def build_portfolio_analysis(
    conn: sqlite3.Connection,
    latest_run: dict[str, Any] | None,
    latest_scenarios: list[dict[str, Any]],
    latest_ml: list[dict[str, Any]],
    latest_bvar: list[dict[str, Any]],
    monthly_df: pd.DataFrame,
    daily_df: pd.DataFrame,
    global_outlook: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Calcula cenários de retorno dos 22 ativos e otimizações pré-computadas (Bruto e Líquido de IR PF)."""
    cur = _extract_current_state(conn, monthly_df, daily_df, global_outlook=global_outlook)
    cov, cov_n_obs, cov_method = estimate_asset_covariance(daily_df)
    vols = np.sqrt(np.maximum(np.diag(cov), 1e-8))
    w_mkt = np.array([a.mkt_weight for a in PORTFOLIO_ASSETS], dtype=float)
    w_mkt = w_mkt / np.sum(w_mkt)
    risk_free = max(0.02, cur["selic_0"] / 100.0)
    risk_free_net = risk_free * (1.0 - RF_TAX_RATE_1Y)

    macro_scens, reg_probs, bvar_joint_used = _extract_macro_scenarios(latest_scenarios, latest_ml, latest_bvar, cur)
    asset_scen_map: dict[str, dict[str, float]] = {
        k: project_asset_returns(m, cur) for k, m in macro_scens.items()
    }
    asset_scen_map_net: dict[str, dict[str, float]] = {
        sc: {
            tk: apply_pf_tax(ret_val, ASSET_TAX_BY_TICKER[tk])
            for tk, ret_val in rets.items()
        }
        for sc, rets in asset_scen_map.items()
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
    full_ret_matrix_net = np.array(
        [[asset_scen_map_net[sc][t] for t in ASSET_TICKERS] for sc in scen_order],
        dtype=float,
    )

    ipca_target = max(0.005, macro_scens["regra_base"].get("ipca_12m", cur["ipca_0"]) / 100.0)
    selic_target = max(0.02, macro_scens["regra_base"].get("selic_meta", cur["selic_0"]) / 100.0)
    target_values: dict[TargetMode, float] = {
        "selic": selic_target,
        "ipca": ipca_target,
        "nominal_0": 0.0,
    }
    # No modo líquido de IR PF: Selic/CDI sofre 17,5% (252 DU), mas IPCA permanece integral (proteção real líquida).
    target_values_net: dict[TargetMode, float] = {
        "selic": selic_target * (1.0 - RF_TAX_RATE_1Y),
        "ipca": ipca_target,
        "nominal_0": 0.0,
    }

    asset_scenarios_table = _build_asset_scenarios_table(asset_scen_map, vols, w_mkt)
    asset_scenarios_table_net = _build_asset_scenarios_table(asset_scen_map_net, vols, w_mkt)

    configs, scenario_matrices = _compute_configs_and_matrices(
        asset_scen_map=asset_scen_map,
        full_ret_matrix=full_ret_matrix,
        scen_order=scen_order,
        reg_probs=reg_probs,
        cov=cov,
        vols=vols,
        w_mkt=w_mkt,
        risk_free=risk_free,
        target_values=target_values,
    )
    configs_net, scenario_matrices_net = _compute_configs_and_matrices(
        asset_scen_map=asset_scen_map_net,
        full_ret_matrix=full_ret_matrix_net,
        scen_order=scen_order,
        reg_probs=reg_probs,
        cov=cov,
        vols=vols,
        w_mkt=w_mkt,
        risk_free=risk_free_net,
        target_values=target_values_net,
    )

    # Matriz de correlação para exibição diagnóstica
    corr = cov / np.outer(vols, vols)
    corr_matrix = [[round(float(corr[i, j]), 2) for j in range(N_ASSETS)] for i in range(N_ASSETS)]

    return {
        "meta": {
            "run_id": latest_run["run_id"] if latest_run else None,
            "as_of_date": latest_run["as_of_date"] if latest_run else None,
            "regime_label": latest_run["regime_label"] if latest_run else "Indefinido",
            "risk_free_pct": round(risk_free * 100.0, 2),
            "risk_free_net_pct": round(risk_free_net * 100.0, 2),
            "tax_rf_rate_pct": round(RF_TAX_RATE_1Y * 100.0, 1),
            "selic_0_pct": round(cur["selic_0"], 2),
            "ipca_0_pct": round(cur["ipca_0"], 2),
            "ptax_0": round(cur["ptax_0"], 2),
            "bvsp_0": round(cur["bvsp_0"], 0),
            "dbgg_0_pct": round(cur["dbgg_0"], 2),
            "ibcbr_0": round(cur["ibcbr_0"], 2),
            "be_2y_0_pct": round(cur["be_2y_0"], 2),
            "embi_0_bps": round(cur["embi_0"], 0),
            "embi_z_0": round(cur["embi_z_0"], 2),
            "us_rec_prob_0_pct": round(cur["us_rec_prob_0"] * 100.0, 1),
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
            "bvar_joint_tails": bvar_joint_used,
        },
        "options": {
            "scenario_modes": [{"id": k, "label": v} for k, v in SCENARIO_MODE_LABELS.items()],
            "target_modes": [{"id": k, "label": v} for k, v in TARGET_MODE_LABELS.items()],
            "confidence_modes": [{"id": k, "label": v} for k, v in CONF_MODE_LABELS.items()],
            "tax_modes": [{"id": k, "label": v} for k, v in TAX_MODE_LABELS.items()],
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
                "tax_rate_ir_pct": round(a.tax_rate_ir * 100.0, 1),
                "tax_note_pt": a.tax_note_pt,
                "proxy_note": a.proxy_note,
            }
            for i, a in enumerate(PORTFOLIO_ASSETS)
        ],
        "asset_scenarios": asset_scenarios_table,
        "asset_scenarios_net": asset_scenarios_table_net,
        "scenario_matrices": scenario_matrices,
        "scenario_matrices_net": scenario_matrices_net,
        "correlation": {"tickers": list(ASSET_TICKERS), "matrix": corr_matrix},
        "backtest_6m": build_six_month_backtest_data(daily_df),
        "inputs": {
            "tickers": list(ASSET_TICKERS),
            "w_mkt": [round(float(v), 8) for v in w_mkt.tolist()],
            "cov": [[round(float(cov[i, j]), 10) for j in range(N_ASSETS)] for i in range(N_ASSETS)],
            "risk_free": round(float(risk_free), 8),
            "risk_free_net": round(float(risk_free_net), 8),
            "tax_rf_rate": RF_TAX_RATE_1Y,
            "tax_rates": [round(a.tax_rate_ir, 4) for a in PORTFOLIO_ASSETS],
            "tax_notes": {a.ticker: a.tax_note_pt for a in PORTFOLIO_ASSETS},
            "delta": RISK_AVERSION_DELTA,
            "tau_bl": BL_TAU,
            "scen_order": list(scen_order),
            "scen_labels": dict(SCENARIO_LABELS_PT),
            "scen_sources": dict(SCENARIO_SOURCE_PT),
            "ret_matrix": [
                [round(float(full_ret_matrix[i, j]), 8) for j in range(N_ASSETS)]
                for i in range(len(scen_order))
            ],
            "ret_matrix_net": [
                [round(float(full_ret_matrix_net[i, j]), 8) for j in range(N_ASSETS)]
                for i in range(len(scen_order))
            ],
            "regra_probs": {k: round(float(v), 8) for k, v in reg_probs.items()},
            "target_values": {k: round(float(v), 8) for k, v in target_values.items()},
            "target_values_net": {k: round(float(v), 8) for k, v in target_values_net.items()},
            "cap_values": {k: round(float(v), 8) for k, v in CAP_VALUES.items()},
        },
        "pricing_inputs": {
            "horizon_du": 252,
            "initial_state": {k: round(float(v), 6) for k, v in cur.items()},
            "macro_scenarios": {
                sc: {k: round(float(v), 6) for k, v in macro_scens[sc].items()}
                for sc in scen_order
            },
            "asset_specs": [
                {
                    "ticker": a.ticker,
                    "label_pt": a.label_pt,
                    "asset_class": a.asset_class,
                    "duration_mod": a.duration_mod,
                    "convexity": a.convexity,
                    "annual_fee_pct": round(a.annual_fee * 100.0, 2),
                    "default_vol_pct": round(a.default_vol * 100.0, 2),
                    "tax_rate_ir_pct": round(a.tax_rate_ir * 100.0, 1),
                    "tax_note_pt": a.tax_note_pt,
                    "proxy_note": a.proxy_note,
                }
                for a in PORTFOLIO_ASSETS
            ],
        },
        "configs": configs,
        "configs_net": configs_net,
    }
