"""Testes offline do motor de Machine Learning (Ridge regularizado + CV purgada + IC conformal)."""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

from br_macro_monitor.config import Settings
from br_macro_monitor.db import db_session, init_db, upsert_raw_focus, upsert_raw_sgs
from br_macro_monitor.ml_forecast import backfill_missing_ml_forecasts
from br_macro_monitor.outlook import generate_outlook
from br_macro_monitor.reporting import export_site_data
from br_macro_monitor.validation import validate_all


def _seed_ml_history(conn, *, end_month: str = "2025-12-31", bump_after_cutoff: bool = False) -> None:
    rng = np.random.default_rng(42)
    rows_sgs = []
    rows_focus = []
    ipca = 4.5
    selic = 11.0
    ptax = 4.9
    ibcbr = 100.0
    dbgg = 72.0

    for i, dt in enumerate(pd.date_range("2018-01-31", end_month, freq="ME")):
        iso = dt.date().isoformat()
        noise = float(rng.normal(0.0, 0.12))
        ipca = max(1.8, min(9.5, 4.2 + 0.8 * np.sin(i / 6.0) + noise))
        selic = max(2.0, min(15.0, 7.5 + 0.75 * (ipca - 3.0) + 0.5 * np.cos(i / 9.0)))
        ptax = max(3.5, ptax + 0.02 + float(rng.normal(0.0, 0.06)))
        ibcbr = ibcbr + 0.18 + float(rng.normal(0.0, 0.45))
        dbgg = dbgg + 0.08 + float(rng.normal(0.0, 0.25))
        if bump_after_cutoff and iso > "2024-06-30":
            ipca += 4.5
            selic += 5.0
            ptax += 2.5

        rows_sgs.extend(
            [
                ("ipca_12m", 13522, iso, round(ipca, 2), iso),
                ("selic_meta", 432, iso, round(selic, 2), iso),
                ("ptax_venda", 1, iso, round(ptax, 2), iso),
                ("ibcbr_sa", 24364, iso, round(ibcbr, 2), iso),
                ("dbgg_pib", 13762, iso, round(dbgg, 2), iso),
                ("ipca_difusao", 21379, iso, round(52.0 + 4.0 * np.sin(i / 5.0), 2), iso),
                ("ipca_ex0", 11427, iso, round(0.32 + 0.08 * np.sin(i / 6.0), 3), iso),
                ("ipca_ms", 4466, iso, round(0.35 + 0.07 * np.sin(i / 6.0), 3), iso),
                ("ipca_ex2", 27838, iso, round(0.30 + 0.06 * np.sin(i / 6.0), 3), iso),
            ]
        )
        yr = str(dt.year)
        yr_next = str(dt.year + 1)
        f_ipca = ipca * 0.6 + 3.5 * 0.4
        f_selic = selic * 0.7 + 10.0 * 0.3
        if bump_after_cutoff and iso > "2024-06-30":
            f_ipca += 3.0
            f_selic += 4.0
        rows_focus.extend(
            [
                ("ExpectativasMercadoAnuais", "IPCA", iso, yr, 0, "", round(f_ipca, 2), round(f_ipca, 2), 0.35, 3.0, 6.0, 120, iso),
                ("ExpectativasMercadoAnuais", "IPCA", iso, yr_next, 0, "", round(3.8, 2), 3.8, 0.45, 3.0, 5.5, 110, iso),
                ("ExpectativasMercadoAnuais", "Selic", iso, yr, 0, "", round(f_selic, 2), round(f_selic, 2), 0.50, 8.0, 15.0, 115, iso),
                ("ExpectativasMercadoAnuais", "PIB Total", iso, yr, 0, "", 2.0, 2.0, 0.4, 1.0, 3.2, 110, iso),
                ("ExpectativasMercadoInflacao12Meses", "IPCA", iso, "", 0, "S", round(f_ipca, 2), round(f_ipca, 2), 0.3, 3.0, 6.0, 115, iso),
            ]
        )
    upsert_raw_sgs(conn, rows_sgs)
    upsert_raw_focus(conn, rows_focus)
    conn.commit()


def test_ml_forecasts_ordered_intervals_and_conformal_oos(tmp_path: Path) -> None:
    settings = Settings(
        project_root=Path(__file__).resolve().parents[1],
        db_path=tmp_path / "ml.db",
        site_dir=tmp_path / "site",
        templates_dir=Path(__file__).resolve().parents[1] / "templates",
        static_dir=Path(__file__).resolve().parents[1] / "static",
    )
    with db_session(settings.db_path) as conn:
        init_db(conn)
        _seed_ml_history(conn)

        res = generate_outlook(conn, settings, as_of_date=date(2024, 6, 28), run_type="backfill_walk_forward")
        assert res is not None
        assert res["ml_forecasts_written"] > 0

        rows = conn.execute(
            """
            SELECT target_variable, horizon_du, model_name, ci_method,
                   point_forecast, lower_80, upper_80, lower_95, upper_95,
                   best_alpha, shrink_weight, cv_folds, cv_cov_80
            FROM ml_forecasts
            WHERE run_id = ?
            """,
            (res["run_id"],),
        ).fetchall()
        assert len(rows) >= 8
        for r in rows:
            assert r["lower_95"] <= r["lower_80"] <= r["point_forecast"] <= r["upper_80"] <= r["upper_95"]
            assert 0.0 <= r["shrink_weight"] <= 1.0
            if r["target_variable"] in ("ipca_12m", "selic_meta") and r["horizon_du"] == 63:
                assert r["ci_method"] == "conformal_oos"
                assert r["cv_folds"] >= 12
                assert r["cv_cov_80"] is not None

        val = validate_all(conn, today=date(2025, 12, 31))
        assert val["ml_rows_reconciled"] > 0
        assert val["ml_metrics_computed"] > 0

        # Testa backfill de ML em runs pré-existentes sem ML
        conn.execute("DELETE FROM ml_forecasts")
        conn.commit()
        restored = backfill_missing_ml_forecasts(conn, settings)
        assert restored == len(rows)

        export_site_data(conn, settings)

    def _reject(tok: str) -> None:
        raise AssertionError(f"Invalid JSON token: {tok}")

    cen = json.loads((settings.site_data_dir / "cenarios.json").read_text(encoding="utf-8"), parse_constant=_reject)
    hist = json.loads((settings.site_data_dir / "historico.json").read_text(encoding="utf-8"), parse_constant=_reject)
    assert len(cen["ml_forecasts"]) == len(rows)
    assert len(hist["ml_realized"]) == len(rows)
    assert len(hist["ml_metrics"]) > 0


def test_ml_forecast_has_no_lookahead_bias(tmp_path: Path) -> None:
    s1 = Settings(db_path=tmp_path / "base.db")
    s2 = Settings(db_path=tmp_path / "future_changed.db")
    cutoff = date(2024, 6, 28)

    with db_session(s1.db_path) as c1:
        init_db(c1)
        _seed_ml_history(c1, bump_after_cutoff=False)
        generate_outlook(c1, s1, as_of_date=cutoff, run_type="backfill_walk_forward")
        p1 = c1.execute(
            "SELECT target_variable, horizon_du, point_forecast, lower_80, upper_80, best_alpha FROM ml_forecasts ORDER BY 1, 2"
        ).fetchall()

    with db_session(s2.db_path) as c2:
        init_db(c2)
        _seed_ml_history(c2, bump_after_cutoff=True)
        generate_outlook(c2, s2, as_of_date=cutoff, run_type="backfill_walk_forward")
        p2 = c2.execute(
            "SELECT target_variable, horizon_du, point_forecast, lower_80, upper_80, best_alpha FROM ml_forecasts ORDER BY 1, 2"
        ).fetchall()

    assert [tuple(r) for r in p1] == [tuple(r) for r in p2]


def test_ml_quarterly_seasonality_and_ipca_base_effect(tmp_path: Path) -> None:
    """Features sazonais (sin/cos) e efeito-base 3m entram apenas no horizonte trimestral (63 DU)."""
    settings = Settings(db_path=tmp_path / "ml_season.db")
    with db_session(settings.db_path) as conn:
        init_db(conn)
        _seed_ml_history(conn)
        res = generate_outlook(conn, settings, as_of_date=date(2024, 6, 28), run_type="backfill_walk_forward")
        assert res is not None

        rows = conn.execute(
            """
            SELECT target_variable, horizon_du, features_json
            FROM ml_forecasts
            WHERE run_id = ? AND target_variable IN ('ipca_12m', 'dbgg_pib')
            """,
            (res["run_id"],),
        ).fetchall()
        feats_by_key = {
            (str(r["target_variable"]), int(r["horizon_du"])): set(json.loads(str(r["features_json"])))
            for r in rows
        }

        assert {"month_sin", "month_cos", "ipca_base_effect_3m"} <= feats_by_key[("ipca_12m", 63)]
        assert not ({"month_sin", "month_cos", "ipca_base_effect_3m"} & feats_by_key[("ipca_12m", 252)])
        assert {"month_sin", "month_cos"} <= feats_by_key[("dbgg_pib", 63)]
        assert not ({"month_sin", "month_cos"} & feats_by_key[("dbgg_pib", 252)])

