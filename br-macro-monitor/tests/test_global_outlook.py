"""Testes do módulo de inferências globais e probabilidade de recessão nos EUA."""

from __future__ import annotations

import numpy as np
import pandas as pd

from br_macro_monitor.global_outlook import build_global_scenarios, compute_us_recession_model


def _make_monthly(
    *,
    t10y2y: float,
    unrate_start: float,
    unrate_end: float,
    hy_spread: float,
    us_growth: float,
    us_inflation: float,
    fci: float,
    n_months: int = 24,
) -> pd.DataFrame:
    months = pd.date_range("2024-01-31", periods=n_months, freq="ME")
    unrate = np.linspace(unrate_start, unrate_end, n_months)
    return pd.DataFrame(
        {
            "ref_month": months.strftime("%Y-%m"),
            "ref_date": months.date.astype(str),
            "t10y2y": [t10y2y] * n_months,
            "us_unrate": unrate,
            "hy_spread": [hy_spread] * n_months,
            "us_growth_score": [us_growth] * n_months,
            "us_inflation_score": [us_inflation] * n_months,
            "global_demand_score": [0.4 if us_growth > 0 else -0.8] * n_months,
            "gold_demand_score": [-0.3 if us_growth > 0 else 1.1] * n_months,
            "agri_demand_score": [0.1] * n_months,
            "global_fci": [fci] * n_months,
            "dfii10": [1.8] * n_months,
            "t5yie": [2.3] * n_months,
            "us_cpi_yoy": [2.6] * n_months,
            "us_core_pce_yoy": [2.5] * n_months,
            "ez_hicp_yoy": [2.1] * n_months,
            "cn_cpi_yoy": [0.5] * n_months,
        }
    )


def _make_daily(n_days: int = 300) -> pd.DataFrame:
    rng = np.random.default_rng(42)
    dates = pd.bdate_range("2025-01-02", periods=n_days)
    base_ret = rng.normal(0.0003, 0.01, size=(n_days, 9))
    cols = ["sp500", "ezu", "fxi", "eem", "gld", "brent_fut", "dba", "bvsp", "usdbrl_spot"]
    data: dict[str, object] = {"ref_date": dates.date.astype(str), "fedfunds": [4.5] * n_days}
    for j, col in enumerate(cols):
        data[col] = 100.0 * np.exp(np.cumsum(base_ret[:, j]))
    data["dtwexbgs"] = 105.0 * np.exp(np.cumsum(rng.normal(0.0, 0.003, size=n_days)))
    return pd.DataFrame(data)


def test_recession_model_empty_graceful() -> None:
    res = compute_us_recession_model(pd.DataFrame())
    assert res["available"] is False
    assert res["prob_pct"] is None


def test_recession_model_low_vs_high_risk() -> None:
    low_df = _make_monthly(
        t10y2y=1.1,
        unrate_start=4.0,
        unrate_end=3.8,
        hy_spread=3.0,
        us_growth=0.9,
        us_inflation=-0.2,
        fci=-0.6,
    )
    high_df = _make_monthly(
        t10y2y=-0.9,
        unrate_start=3.6,
        unrate_end=4.7,
        hy_spread=6.4,
        us_growth=-1.2,
        us_inflation=0.5,
        fci=1.4,
    )
    low_res = compute_us_recession_model(low_df)
    high_res = compute_us_recession_model(high_df)
    assert low_res["available"] is True and high_res["available"] is True
    assert low_res["prob_pct"] < 25.0
    assert high_res["prob_pct"] > 50.0
    assert high_res["prob_pct"] > low_res["prob_pct"]


def test_build_global_scenarios_probabilities_and_correlation() -> None:
    m_df = _make_monthly(
        t10y2y=0.3,
        unrate_start=3.9,
        unrate_end=4.1,
        hy_spread=3.6,
        us_growth=0.2,
        us_inflation=0.1,
        fci=0.0,
    )
    d_df = _make_daily()
    out = build_global_scenarios(d_df, m_df)

    total_prob = sum(float(s["probability_pct"]) for s in out["global_scenarios"])
    assert abs(total_prob - 100.0) < 0.2
    assert len(out["asset_inferences"]) == 8

    corr = out["correlation"]
    assert len(corr["labels"]) >= 5
    mat = corr["matrix"]
    for i in range(len(mat)):
        assert mat[i][i] == 1.0
        for j in range(len(mat)):
            assert mat[i][j] == mat[j][i]
