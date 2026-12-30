"""Testes offline da otimização Target Semi-MAD e Black-Litterman (Idzorek)."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import numpy as np
import pandas as pd

from br_macro_monitor.db import init_db
from br_macro_monitor.portfolio import (
    ASSET_TAX_BY_TICKER,
    ASSET_TICKERS,
    N_ASSETS,
    RF_TAX_RATE_1Y,
    apply_pf_tax,
    build_calculator_data,
    build_portfolio_analysis,
    build_six_month_backtest_data,
    estimate_asset_covariance,
    project_asset_returns,
    solve_black_litterman_idzorek,
    solve_target_semi_mad,
)
from br_macro_monitor.reporting import _write_json


def _reject_json_constant(token: str) -> None:
    raise AssertionError(f"Invalid JSON constant emitted: {token}")


def _sample_inputs() -> tuple[list[dict[str, object]], list[dict[str, object]], list[dict[str, object]]]:
    regra = [
        {"target_variable": "ipca_12m", "horizon_du": 252, "scenario": "pessimista", "probability": 0.25, "point_forecast": 5.8},
        {"target_variable": "ipca_12m", "horizon_du": 252, "scenario": "base", "probability": 0.55, "point_forecast": 4.4},
        {"target_variable": "ipca_12m", "horizon_du": 252, "scenario": "otimista", "probability": 0.20, "point_forecast": 3.4},
        {"target_variable": "selic_meta", "horizon_du": 252, "scenario": "pessimista", "probability": 0.25, "point_forecast": 15.0},
        {"target_variable": "selic_meta", "horizon_du": 252, "scenario": "base", "probability": 0.55, "point_forecast": 13.0},
        {"target_variable": "selic_meta", "horizon_du": 252, "scenario": "otimista", "probability": 0.20, "point_forecast": 11.25},
        {"target_variable": "ptax_venda", "horizon_du": 252, "scenario": "pessimista", "probability": 0.25, "point_forecast": 6.25},
        {"target_variable": "ptax_venda", "horizon_du": 252, "scenario": "base", "probability": 0.55, "point_forecast": 5.75},
        {"target_variable": "ptax_venda", "horizon_du": 252, "scenario": "otimista", "probability": 0.20, "point_forecast": 5.25},
        {"target_variable": "dbgg_pib", "horizon_du": 252, "scenario": "pessimista", "probability": 0.25, "point_forecast": 82.0},
        {"target_variable": "dbgg_pib", "horizon_du": 252, "scenario": "base", "probability": 0.55, "point_forecast": 79.0},
        {"target_variable": "dbgg_pib", "horizon_du": 252, "scenario": "otimista", "probability": 0.20, "point_forecast": 76.5},
        {"target_variable": "bvsp", "horizon_du": 252, "scenario": "pessimista", "probability": 0.25, "point_forecast": 112000.0},
        {"target_variable": "bvsp", "horizon_du": 252, "scenario": "base", "probability": 0.55, "point_forecast": 134000.0},
        {"target_variable": "bvsp", "horizon_du": 252, "scenario": "otimista", "probability": 0.20, "point_forecast": 152000.0},
    ]
    ml = [
        {"target_variable": "ipca_12m", "horizon_du": 252, "point_forecast": 4.6, "lower_80": 3.7, "upper_80": 5.5},
        {"target_variable": "selic_meta", "horizon_du": 252, "point_forecast": 12.75, "lower_80": 11.5, "upper_80": 14.2},
        {"target_variable": "ptax_venda", "horizon_du": 252, "point_forecast": 5.65, "lower_80": 5.2, "upper_80": 6.1},
        {"target_variable": "bvsp", "horizon_du": 252, "point_forecast": 138000.0, "lower_80": 118000.0, "upper_80": 155000.0},
    ]
    bvar = [
        {"target_variable": "ipca_12m", "horizon_du": 252, "point_forecast": 4.2, "lower_80": 3.2, "upper_80": 5.3},
        {"target_variable": "selic_meta", "horizon_du": 252, "point_forecast": 12.5, "lower_80": 11.0, "upper_80": 14.5},
        {"target_variable": "ptax_venda", "horizon_du": 252, "point_forecast": 5.8, "lower_80": 5.1, "upper_80": 6.4},
        {"target_variable": "bvsp", "horizon_du": 252, "point_forecast": 136000.0, "lower_80": 115000.0, "upper_80": 158000.0},
    ]
    return regra, ml, bvar


def test_expected_twenty_two_assets_present() -> None:
    expected = {
        "LFTB11",
        "LFIN11",
        "DEBB11",
        "KNCR11",
        "KDIF11",
        "JURO11",
        "IRFM11",
        "B5P211",
        "IMAB11",
        "IB5M11",
        "BOVA11",
        "SMAL11",
        "DIVO11",
        "NDIV11",
        "USDB11",
        "WRLD11",
        "IVVB11",
        "NASD11",
        "GOLD11",
        "CMDB11",
        "AGRI11",
        "HASH11",
    }
    removed = {"NTFB11", "NTNF11", "SELIC", "USD"}
    assert set(ASSET_TICKERS) == expected
    assert not (set(ASSET_TICKERS) & removed)
    assert N_ASSETS == 22


def test_idzorek_boundary_limits() -> None:
    cov, _, _ = estimate_asset_covariance(pd.DataFrame())
    assert cov.shape == (N_ASSETS, N_ASSETS)
    w_mkt = np.full(N_ASSETS, 1.0 / N_ASSETS, dtype=float)
    q_views = np.linspace(0.08, 0.22, N_ASSETS, dtype=float)
    rf = 0.12

    low = solve_black_litterman_idzorek(cov, w_mkt, q_views, np.full(N_ASSETS, 0.001), rf)
    high = solve_black_litterman_idzorek(cov, w_mkt, q_views, np.full(N_ASSETS, 0.999), rf)

    assert np.allclose(low["mu_bl_total"], low["pi_total"], atol=1e-2)
    assert np.allclose(high["mu_bl_total"], q_views, atol=1e-2)
    assert abs(float(np.sum(low["weights"])) - 1.0) < 1e-6
    assert abs(float(np.sum(high["weights"])) - 1.0) < 1e-6


def test_target_semi_mad_respects_bounds_and_monotonicity() -> None:
    ret_mat = np.vstack(
        [
            np.array([0.12, 0.13, 0.11, 0.08, -0.02, -0.03, -0.04, 0.06, -0.06, -0.10, -0.16, -0.22, -0.14, -0.14, 0.12, -0.08, -0.09, -0.16, 0.14, 0.06, 0.05, -0.35]),
            np.array([0.13, 0.13, 0.13, 0.13, 0.12, 0.12, 0.11, 0.12, 0.12, 0.13, 0.08, 0.09, 0.08, 0.08, 0.03, 0.09, 0.09, 0.11, 0.08, 0.06, 0.07, 0.14]),
            np.array([0.12, 0.12, 0.12, 0.14, 0.18, 0.18, 0.16, 0.14, 0.22, 0.28, 0.26, 0.34, 0.24, 0.24, -0.06, 0.18, 0.19, 0.26, 0.04, 0.03, 0.04, 0.42]),
        ]
    )
    probs = np.array([0.25, 0.55, 0.20], dtype=float)

    w_low, _, sm_low = solve_target_semi_mad(ret_mat, probs, target_tau=0.0, w_max=0.35)
    w_hi, _, sm_hi = solve_target_semi_mad(ret_mat, probs, target_tau=0.14, w_max=0.35)

    assert abs(float(np.sum(w_low)) - 1.0) < 1e-6
    assert abs(float(np.sum(w_hi)) - 1.0) < 1e-6
    assert float(np.max(w_low)) <= 0.3502
    assert float(np.max(w_hi)) <= 0.3502
    assert sm_hi >= sm_low - 1e-9


def test_build_portfolio_analysis_and_strict_json(tmp_path: Path) -> None:
    conn = sqlite3.connect(":memory:")
    init_db(conn)
    regra, ml, bvar = _sample_inputs()
    monthly_df = pd.DataFrame(
        [{"ref_month": "2025-12", "selic_meta": 13.75, "ipca_12m": 4.8, "ptax_venda": 5.8, "bvsp": 124000.0, "dbgg_pib": 78.5}]
    )
    payload = build_portfolio_analysis(
        conn=conn,
        latest_run={"run_id": "live_2025-12-31", "as_of_date": "2025-12-31", "regime_label": "Desinflação"},
        latest_scenarios=regra,
        latest_ml=ml,
        latest_bvar=bvar,
        monthly_df=monthly_df,
        daily_df=pd.DataFrame(),
    )
    assert len(payload["assets"]) == 22
    assert set(payload["scenario_matrices"].keys()) == {
        "combinado",
        "regra",
        "regra_pess",
        "regra_base",
        "regra_opt",
        "ml_bvar",
    }
    assert len(payload["scenario_matrices"]["regra"]["rows"]) == 3
    for single_mode in ("regra_pess", "regra_base", "regra_opt"):
        s_rows = payload["scenario_matrices"][single_mode]["rows"]
        assert len(s_rows) == 1
        assert s_rows[0]["scenario_id"] == single_mode
        assert s_rows[0]["prob_pct"] == 100.0
    assert len(payload["scenario_matrices"]["ml_bvar"]["rows"]) == 6
    assert len(payload["scenario_matrices"]["combinado"]["rows"]) == 9
    assert len(payload["configs"]) == 6 * 3 * 3 * 2
    inputs = payload["inputs"]
    assert len(inputs["tickers"]) == 22
    assert len(inputs["w_mkt"]) == 22
    assert abs(sum(inputs["w_mkt"]) - 1.0) < 1e-6
    assert len(inputs["cov"]) == 22 and all(len(row) == 22 for row in inputs["cov"])
    assert len(inputs["ret_matrix"]) == 9 and all(len(row) == 22 for row in inputs["ret_matrix"])
    assert set(inputs["target_values"].keys()) == {"selic", "ipca", "nominal_0"}
    assert set(inputs["cap_values"].keys()) == {"diversificado", "flexivel"}
    p_in = payload["pricing_inputs"]
    assert p_in["horizon_du"] == 252
    assert len(p_in["macro_scenarios"]) == 9
    assert len(p_in["asset_specs"]) == 22
    assert "y_real_long_0" in p_in["initial_state"] and "us_rf_0" in p_in["initial_state"]
    for cfg in payload["configs"].values():
        allocs = cfg["allocations"]
        assert abs(sum(a["tsmad_pct"] for a in allocs) - 100.0) < 0.2
        assert abs(sum(a["bl_pct"] for a in allocs) - 100.0) < 0.2
        assert abs(sum(a["consenso_pct"] for a in allocs) - 100.0) < 0.2
        assert len(cfg["asset_points"]) == 22
        assert isinstance(cfg["frontier_degenerate"], bool)

    out_json = tmp_path / "portfolio.json"
    _write_json(out_json, payload)
    json.loads(out_json.read_text(encoding="utf-8"), parse_constant=_reject_json_constant)


def test_duration_pricing_sign_coherence() -> None:
    cur = {
        "selic_0": 13.5,
        "ipca_0": 4.5,
        "ptax_0": 5.8,
        "bvsp_0": 125000.0,
        "dbgg_0": 78.0,
        "us_rf_0": 0.04,
        "y_pre_short_0": 0.132,
        "y_pre_mid_0": 0.134,
        "y_pre_long_0": 0.135,
        "y_real_short_0": 0.068,
        "y_real_mid_0": 0.066,
        "y_real_long_0": 0.065,
    }
    rally = project_asset_returns(
        {"selic_meta": 11.0, "ipca_12m": 3.5, "ptax_venda": 5.4, "bvsp": 145000.0, "dbgg_pib": 76.0},
        cur,
    )
    stress = project_asset_returns(
        {"selic_meta": 15.5, "ipca_12m": 5.8, "ptax_venda": 6.4, "bvsp": 108000.0, "dbgg_pib": 82.0},
        cur,
    )
    # Queda de juros favorece ativos longos; alta do dólar favorece USDB11 e GOLD11
    assert rally["IB5M11"] > stress["IB5M11"]
    assert rally["IRFM11"] > stress["IRFM11"]
    assert rally["BOVA11"] > stress["BOVA11"]
    assert rally["SMAL11"] > rally["BOVA11"]
    assert rally["DIVO11"] > stress["DIVO11"]
    assert stress["USDB11"] > rally["USDB11"]
    assert stress["GOLD11"] > rally["GOLD11"]
    assert stress["CMDB11"] > 0.0 or rally["CMDB11"] > -0.5
    assert stress["AGRI11"] > 0.0 or rally["AGRI11"] > -0.5


def test_six_month_backtest_data_structure_and_fallback() -> None:
    empty_bt = build_six_month_backtest_data(pd.DataFrame())
    assert empty_bt["available"] is False

    dates = pd.bdate_range("2025-04-01", "2025-12-31")
    n = len(dates)
    rng = np.random.default_rng(42)
    daily_df = pd.DataFrame(
        {
            "ref_date": [d.date().isoformat() for d in dates],
            "cdi_anual": np.full(n, 13.15),
            "selic_meta": np.full(n, 13.25),
            "lftb11": 100.0 * np.cumprod(1.0 + rng.normal(0.0005, 0.001, n)),
            "b5p211": 80.0 * np.cumprod(1.0 + rng.normal(0.0005, 0.002, n)),
            "imab11": 95.0 * np.cumprod(1.0 + rng.normal(0.0006, 0.005, n)),
            "irfm11": 85.0 * np.cumprod(1.0 + rng.normal(0.0005, 0.003, n)),
            "bova11": 120.0 * np.cumprod(1.0 + rng.normal(0.0004, 0.012, n)),
            "usdbrl_spot": 5.5 * np.cumprod(1.0 + rng.normal(0.0001, 0.007, n)),
        }
    )
    bt = build_six_month_backtest_data(daily_df)
    assert bt["available"] is True
    assert bt["benchmark_label"] == "CDI"
    assert 5 <= len(bt["months"]) <= 6
    assert len(bt["benchmark_daily"]) == bt["trading_days"]
    for tk in ASSET_TICKERS:
        assert len(bt["daily_returns"][tk]) == bt["trading_days"]
        assert all(np.isfinite(bt["daily_returns"][tk]))


def test_build_calculator_data_and_strict_json(tmp_path: Path) -> None:
    empty_calc = build_calculator_data(pd.DataFrame())
    assert empty_calc["available"] is False
    assert len(empty_calc["assets"]) == N_ASSETS

    # Gera ~11 anos de pregões para validar teto máximo de 120 meses
    dates = pd.bdate_range("2015-01-01", "2026-01-31")
    n = len(dates)
    rng = np.random.default_rng(7)
    daily_df = pd.DataFrame(
        {
            "ref_date": [d.date().isoformat() for d in dates],
            "cdi_anual": np.full(n, 11.75),
            "selic_meta": np.full(n, 12.25),
            "imab11": 80.0 * np.cumprod(1.0 + rng.normal(0.0004, 0.005, n)),
            "b5p211": 70.0 * np.cumprod(1.0 + rng.normal(0.0004, 0.002, n)),
            "lftb11": 100.0 * np.cumprod(1.0 + rng.normal(0.00045, 0.001, n)),
            "bova11": 100.0 * np.cumprod(1.0 + rng.normal(0.0005, 0.012, n)),
            "usdbrl_spot": 4.0 * np.cumprod(1.0 + rng.normal(0.0002, 0.007, n)),
            "sp500": 2100.0 * np.cumprod(1.0 + rng.normal(0.0004, 0.010, n)),
            "gld": 120.0 * np.cumprod(1.0 + rng.normal(0.0003, 0.008, n)),
        }
    )
    # HASH11 existe apenas nos últimos ~600 pregões (sem proxy pré-lançamento)
    hash_vals = np.full(n, np.nan)
    hash_vals[-600:] = 30.0 * np.cumprod(1.0 + rng.normal(0.001, 0.03, 600))
    daily_df["hash11"] = hash_vals

    calc = build_calculator_data(daily_df)
    assert calc["available"] is True
    assert calc["total_months"] == 120
    assert len(calc["months"]) == 120
    assert calc["selic_today_pct"] == 12.25
    assert calc["cdi_today_pct"] == 11.75
    assert calc["benchmark_label"] == "CDI"
    assert abs(sum(a["mkt_weight"] for a in calc["assets"]) - 1.0) < 1e-6
    assert len(calc["benchmark_monthly"]) == 120
    for tk in ASSET_TICKERS:
        assert len(calc["monthly_returns"][tk]) == 120
        assert len(calc["is_real_mask"][tk]) == 120
    # HASH11 deve ter meses nulos pré-lançamento e meses reais recentes
    assert calc["asset_sources"]["HASH11"]["missing_months"] > 0
    assert calc["asset_sources"]["HASH11"]["real_months"] > 0

    out_json = tmp_path / "calculadora.json"
    _write_json(out_json, calc)
    json.loads(out_json.read_text(encoding="utf-8"), parse_constant=_reject_json_constant)


def test_build_calculator_data_masks_stale_yahoo_prices_and_uses_proxy() -> None:
    dates = pd.bdate_range("2024-01-01", "2026-12-31")
    n = len(dates)
    rng = np.random.default_rng(123)
    ib5m = 100.0 * np.cumprod(1.0 + rng.normal(0.0005, 0.004, n))
    daily_df = pd.DataFrame(
        {
            "ref_date": [d.date().isoformat() for d in dates],
            "cdi_anual": np.full(n, 13.0),
            "selic_meta": np.full(n, 13.25),
            "ib5m11": ib5m,
            "irfm11": 80.0 * np.cumprod(1.0 + rng.normal(0.00045, 0.002, n)),
            "b5p211": 85.0 * np.cumprod(1.0 + rng.normal(0.00048, 0.0015, n)),
            "imab11": 90.0 * np.cumprod(1.0 + rng.normal(0.00050, 0.003, n)),
        }
    )
    # Simula congelamento de cotações do Yahoo (2024-06..2025-12) seguido de salto artificial em 2026-01
    freeze_mask = (dates >= pd.Timestamp("2024-06-01")) & (dates <= pd.Timestamp("2025-12-31"))
    after_mask = dates >= pd.Timestamp("2026-01-01")
    for col, frozen_px, jump_px in (("irfm11", 63.63, 98.76), ("b5p211", 71.25, 102.90), ("imab11", 79.50, 109.68)):
        daily_df.loc[freeze_mask, col] = frozen_px
        after_n = int(after_mask.sum())
        daily_df.loc[after_mask, col] = jump_px * np.cumprod(1.0 + rng.normal(0.00045, 0.002, after_n))

    calc = build_calculator_data(daily_df)
    assert calc["available"] is True
    months = calc["months"]
    idx_jan26 = months.index("2026-01")
    idx_feb26 = months.index("2026-02")
    idx_dec25 = months.index("2025-12")

    for tk in ("IRFM11", "B5P211", "IMAB11"):
        src = calc["asset_sources"][tk]
        assert src["stale_months"] >= 18
        assert src["proxy_months"] >= 18
        mask = calc["is_real_mask"][tk]
        rets = calc["monthly_returns"][tk]
        # Meses congelados e o mês de salto de retomada devem usar proxy (mask == '0') sem salto >= 20%
        assert mask[idx_dec25] == "0"
        assert mask[idx_jan26] == "0"
        assert rets[idx_jan26] is not None and abs(rets[idx_jan26]) < 0.20
        # Meses limpos após a retomada voltam a usar a série real
        assert mask[idx_feb26] == "1"
        assert rets[idx_feb26] is not None
        # Retorno acumulado nos últimos 12m não pode ficar inflado pelo salto artificial
        r12 = 1.0
        for v in rets[-12:]:
            assert v is not None
            r12 *= 1.0 + v
        assert 0.80 < r12 < 1.35


def test_foreign_usd_returns_decoupled_from_domestic_br_shock_and_ibcbr_affects_domestic() -> None:
    cur = {
        "selic_0": 13.5,
        "ipca_0": 4.5,
        "ptax_0": 5.8,
        "bvsp_0": 125000.0,
        "dbgg_0": 78.0,
        "ibcbr_0": 100.0,
        "us_rf_0": 0.042,
        "y_pre_short_0": 0.130,
        "y_pre_mid_0": 0.132,
        "y_pre_long_0": 0.135,
        "y_real_short_0": 0.068,
        "y_real_mid_0": 0.066,
        "y_real_long_0": 0.065,
        "be_2y_0": 4.8,
        "curve_pre_implied_d_selic_0": -0.011,
        "us_growth_0": 0.5,
        "us_infl_0": -0.2,
        "global_dem_0": 0.4,
        "gold_dem_0": 0.3,
        "agri_dem_0": 0.6,
        "global_fci_0": -0.2,
        "us_rec_prob_0": 0.18,
    }
    # Choque puramente doméstico no Brasil com PTAX e ext_shock congelados:
    # ativos globais em USD (convertidos pelo mesmo PTAX) NÃO podem mudar!
    m_calm = {
        "selic_meta": 12.5,
        "ipca_12m": 4.2,
        "ptax_venda": 5.8,
        "bvsp": 135000.0,
        "dbgg_pib": 78.0,
        "ibcbr_sa": 103.5,
        "ext_shock": 0.0,
    }
    m_br_crisis_same_fx = {
        "selic_meta": 16.0,
        "ipca_12m": 6.5,
        "ptax_venda": 5.8,
        "bvsp": 105000.0,
        "dbgg_pib": 83.0,
        "ibcbr_sa": 96.5,
        "ext_shock": 0.0,
    }
    r_calm = project_asset_returns(m_calm, cur)
    r_crisis = project_asset_returns(m_br_crisis_same_fx, cur)
    for tk in ("IVVB11", "WRLD11", "NASD11", "GOLD11", "CMDB11", "AGRI11", "HASH11", "USDB11"):
        assert abs(r_calm[tk] - r_crisis[tk]) < 1e-12

    # Atividade doméstica (IBC-Br) mais fraca abre spread de crédito e reduz SMAL11/DIVO11
    m_ibc_weak = dict(m_calm, ibcbr_sa=96.0)
    r_weak = project_asset_returns(m_ibc_weak, cur)
    assert r_weak["KNCR11"] < r_calm["KNCR11"]
    assert r_weak["DEBB11"] < r_calm["DEBB11"]
    assert r_weak["SMAL11"] < r_calm["SMAL11"]
    assert r_weak["DIVO11"] < r_calm["DIVO11"]

    # Choque externo adverso (ext_shock=+1) derruba ações globais/cripto e fortalece ouro
    r_ext_stress = project_asset_returns(dict(m_calm, ext_shock=1.0), cur)
    assert r_ext_stress["IVVB11"] < r_calm["IVVB11"]
    assert r_ext_stress["NASD11"] < r_calm["NASD11"]
    assert r_ext_stress["HASH11"] < r_calm["HASH11"]
    assert r_ext_stress["GOLD11"] > r_calm["GOLD11"]


def test_bvar_joint_scenarios_and_long_history_proxies() -> None:
    conn = sqlite3.connect(":memory:")
    init_db(conn)
    regra, ml, bvar = _sample_inputs()
    joint_payload = {
        "pessimista": {"ipca_12m": 6.1, "selic_meta": 15.25, "ptax_venda": 6.35, "ibcbr_sa": 97.5, "dbgg_pib": 82.5, "bvsp": 109000.0},
        "otimista": {"ipca_12m": 3.3, "selic_meta": 10.75, "ptax_venda": 5.15, "ibcbr_sa": 104.5, "dbgg_pib": 75.5, "bvsp": 154000.0},
    }
    bvar_joint = [dict(row, joint_scenarios=joint_payload) for row in bvar]
    monthly_df = pd.DataFrame(
        [
            {
                "ref_month": "2025-12",
                "selic_meta": 13.75,
                "ipca_12m": 4.8,
                "ptax_venda": 5.8,
                "bvsp": 124000.0,
                "dbgg_pib": 78.5,
                "ibcbr_sa": 102.0,
                "tesouro_pre_2y": 14.1,
                "tesouro_pre_5y": 14.4,
                "tesouro_ipca_2y": 7.6,
                "tesouro_ipca_5y": 7.2,
                "tesouro_ipca_10y": 6.9,
                "tesouro_be_2y": 5.8,
            }
        ]
    )
    payload = build_portfolio_analysis(
        conn=conn,
        latest_run={"run_id": "live_2025-12-31", "as_of_date": "2025-12-31", "regime_label": "Desinflação"},
        latest_scenarios=regra,
        latest_ml=ml,
        latest_bvar=bvar_joint,
        monthly_df=monthly_df,
        daily_df=pd.DataFrame(),
        global_outlook={"us_recession": {"prob_pct": 38.0}},
    )
    assert payload["meta"]["bvar_joint_tails"] is True
    assert payload["meta"]["us_rec_prob_0_pct"] == 38.0
    assert payload["pricing_inputs"]["macro_scenarios"]["bvar_pess"]["selic_meta"] == 15.25
    assert payload["pricing_inputs"]["macro_scenarios"]["bvar_opt"]["ibcbr_sa"] == 104.5
    # Vértices constantes do Tesouro Direto prevalecem
    st = payload["pricing_inputs"]["initial_state"]
    assert abs(st["y_real_short_0"] - 0.076) < 1e-6
    assert abs(st["y_real_mid_0"] - 0.072) < 1e-6
    assert abs(st["y_real_long_0"] - 0.069) < 1e-6

    # Proxy BTC-USD / QQQ / VT preenche HASH11 / NASD11 / WRLD11 na calculadora
    dates = pd.bdate_range("2022-01-01", "2025-12-31")
    n = len(dates)
    rng = np.random.default_rng(99)
    daily_df = pd.DataFrame(
        {
            "ref_date": [d.date().isoformat() for d in dates],
            "cdi_anual": np.full(n, 12.0),
            "selic_meta": np.full(n, 12.25),
            "usdbrl_spot": 5.0 * np.cumprod(1.0 + rng.normal(0.0001, 0.007, n)),
            "btc_usd": 30000.0 * np.cumprod(1.0 + rng.normal(0.0005, 0.03, n)),
            "qqq": 350.0 * np.cumprod(1.0 + rng.normal(0.0004, 0.012, n)),
            "vt": 100.0 * np.cumprod(1.0 + rng.normal(0.0003, 0.009, n)),
        }
    )
    calc = build_calculator_data(daily_df)
    assert calc["available"] is True
    assert calc["asset_sources"]["HASH11"]["proxy_months"] > 24
    assert "BTC-USD" in calc["asset_sources"]["HASH11"]["source"]
    assert "QQQ" in calc["asset_sources"]["NASD11"]["source"]
    assert "VT" in calc["asset_sources"]["WRLD11"]["source"]


def test_pf_tax_mode_net_returns_configs_and_embi_credit_sensitivity() -> None:
    # 1. apply_pf_tax incide apenas sobre retornos positivos
    assert abs(apply_pf_tax(0.10, 0.15) - 0.085) < 1e-12
    assert abs(apply_pf_tax(-0.12, 0.15) - (-0.12)) < 1e-12
    assert abs(apply_pf_tax(0.14, 0.0) - 0.14) < 1e-12

    # 2. Alíquotas corretas por classe (FII/FI-Infra isentos, ETFs 15%)
    for exempt_tk in ("KNCR11", "KDIF11", "JURO11"):
        assert ASSET_TAX_BY_TICKER[exempt_tk] == 0.0
    for etf_tk in ("LFTB11", "IMAB11", "BOVA11", "IVVB11", "GOLD11"):
        assert ASSET_TAX_BY_TICKER[etf_tk] == 0.15

    # 3. EMBI+ Brasil elevado abre spread de crédito doméstico (DEBB11/KNCR11)
    cur_base = {
        "selic_0": 13.5,
        "ipca_0": 4.5,
        "ptax_0": 5.8,
        "bvsp_0": 125000.0,
        "dbgg_0": 78.0,
        "ibcbr_0": 100.0,
        "us_rf_0": 0.04,
        "y_pre_short_0": 0.132,
        "y_pre_mid_0": 0.134,
        "y_pre_long_0": 0.135,
        "y_real_short_0": 0.068,
        "y_real_mid_0": 0.066,
        "y_real_long_0": 0.065,
        "embi_0": 210.0,
        "embi_z_0": -0.5,
    }
    cur_stress_embi = dict(cur_base, embi_0=360.0, embi_z_0=1.8)
    macro_base = {"selic_meta": 13.0, "ipca_12m": 4.4, "ptax_venda": 5.8, "bvsp": 132000.0, "dbgg_pib": 78.5, "ibcbr_sa": 101.5}
    r_calm = project_asset_returns(macro_base, cur_base)
    r_embi_hi = project_asset_returns(macro_base, cur_stress_embi)
    assert r_embi_hi["DEBB11"] < r_calm["DEBB11"]
    assert r_embi_hi["KNCR11"] < r_calm["KNCR11"]
    assert r_embi_hi["KDIF11"] < r_calm["KDIF11"]

    # 4. Payload inclui configs_net, ret_matrix_net, risk_free_net e alvos líquidos coerentes
    conn = sqlite3.connect(":memory:")
    init_db(conn)
    regra, ml, bvar = _sample_inputs()
    monthly_df = pd.DataFrame(
        [
            {
                "ref_month": "2025-12",
                "selic_meta": 13.75,
                "ipca_12m": 4.8,
                "ptax_venda": 5.8,
                "bvsp": 124000.0,
                "dbgg_pib": 78.5,
                "embi_brasil": 245.0,
                "embi_zscore": 0.65,
            }
        ]
    )
    payload = build_portfolio_analysis(
        conn=conn,
        latest_run={"run_id": "live_2025-12-31", "as_of_date": "2025-12-31", "regime_label": "Desinflação"},
        latest_scenarios=regra,
        latest_ml=ml,
        latest_bvar=bvar,
        monthly_df=monthly_df,
        daily_df=pd.DataFrame(),
    )
    inputs = payload["inputs"]
    assert abs(inputs["risk_free_net"] - inputs["risk_free"] * (1.0 - RF_TAX_RATE_1Y)) < 1e-6
    assert inputs["target_values_net"]["ipca"] == inputs["target_values"]["ipca"]
    assert inputs["target_values_net"]["nominal_0"] == 0.0
    assert inputs["target_values_net"]["selic"] < inputs["target_values"]["selic"]
    assert len(payload["configs_net"]) == len(payload["configs"])
    assert set(payload["scenario_matrices_net"].keys()) == set(payload["scenario_matrices"].keys())
    assert payload["meta"]["embi_0_bps"] == 245.0
    assert "tax_modes" in payload["options"]

    # Para todo ativo isento, retorno líquido == bruto; para ETF 15% positivo, líquido < bruto
    idx_kncr = ASSET_TICKERS.index("KNCR11")
    idx_lftb = ASSET_TICKERS.index("LFTB11")
    for s_idx in range(len(inputs["ret_matrix"])):
        assert abs(inputs["ret_matrix_net"][s_idx][idx_kncr] - inputs["ret_matrix"][s_idx][idx_kncr]) < 1e-9
        g_lftb = inputs["ret_matrix"][s_idx][idx_lftb]
        n_lftb = inputs["ret_matrix_net"][s_idx][idx_lftb]
        if g_lftb > 0:
            assert abs(n_lftb - g_lftb * 0.85) < 1e-5

