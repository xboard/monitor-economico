"""Testes offline do modelo BVAR (Minnesota prior + simulação posterior)."""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

from br_macro_monitor.bvar_forecast import backfill_missing_bvar_forecasts
from br_macro_monitor.config import Settings
from br_macro_monitor.db import db_session, init_db, upsert_raw_focus, upsert_raw_sgs
from br_macro_monitor.outlook import generate_outlook
from br_macro_monitor.reporting import export_site_data
from br_macro_monitor.validation import validate_all


def _seed_bvar_history(conn, *, bump_after_cutoff: bool = False) -> None:
    rng = np.random.default_rng(7)
    rows_sgs = []
    rows_focus = []
    ipca = 4.4
    selic = 10.75
    ptax = 4.8
    ibcbr = 100.0
    dbgg = 72.0

    for i, dt in enumerate(pd.date_range("2018-01-31", "2025-12-31", freq="ME")):
        iso = dt.date().isoformat()
        ipca = max(1.8, min(9.5, 4.1 + 0.7 * np.sin(i / 6.0) + float(rng.normal(0.0, 0.1))))
        selic = max(2.0, min(15.0, 7.2 + 0.8 * (ipca - 3.0) + 0.4 * np.cos(i / 8.0)))
        ptax = max(3.5, ptax + 0.015 + float(rng.normal(0.0, 0.05)))
        ibcbr = ibcbr + 0.16 + float(rng.normal(0.0, 0.4))
        dbgg = dbgg + 0.07 + float(rng.normal(0.0, 0.2))
        if bump_after_cutoff and iso > "2024-06-30":
            ipca += 4.0
            selic += 4.5
            ptax += 2.2
        rows_sgs.extend(
            [
                ("ipca_12m", 13522, iso, round(ipca, 2), iso),
                ("selic_meta", 432, iso, round(selic, 2), iso),
                ("ptax_venda", 1, iso, round(ptax, 2), iso),
                ("ibcbr_sa", 24364, iso, round(ibcbr, 2), iso),
                ("dbgg_pib", 13762, iso, round(dbgg, 2), iso),
            ]
        )
        yr = str(dt.year)
        rows_focus.extend(
            [
                ("ExpectativasMercadoAnuais", "IPCA", iso, yr, 0, "", round(ipca * 0.8 + 0.8, 2), round(ipca, 2), 0.35, 3.0, 6.0, 120, iso),
                ("ExpectativasMercadoAnuais", "Selic", iso, yr, 0, "", round(selic * 0.8 + 2.0, 2), round(selic, 2), 0.5, 8.0, 15.0, 115, iso),
            ]
        )
    upsert_raw_sgs(conn, rows_sgs)
    upsert_raw_focus(conn, rows_focus)
    conn.commit()


def test_bvar_posterior_intervals_trajectories_and_metrics(tmp_path: Path) -> None:
    repo_root = Path(__file__).resolve().parents[1]
    settings = Settings(
        project_root=repo_root,
        db_path=tmp_path / "bvar.db",
        site_dir=tmp_path / "site",
        templates_dir=repo_root / "templates",
        static_dir=repo_root / "static",
    )
    with db_session(settings.db_path) as conn:
        init_db(conn)
        _seed_bvar_history(conn)

        res = generate_outlook(conn, settings, as_of_date=date(2024, 6, 28), run_type="backfill_walk_forward")
        assert res is not None
        assert res["bvar_forecasts_written"] >= 8

        rows = conn.execute(
            """
            SELECT target_variable, horizon_du, ci_method, point_forecast,
                   lower_80, upper_80, lower_95, upper_95, lambda_tightness, lags, n_draws, joint_scenarios_json
            FROM bvar_forecasts
            WHERE run_id = ?
            """,
            (res["run_id"],),
        ).fetchall()
        for r in rows:
            assert r["ci_method"] == "posterior_mc"
            assert r["lower_95"] <= r["lower_80"] <= r["point_forecast"] <= r["upper_80"] <= r["upper_95"]
            assert r["lambda_tightness"] > 0
            assert r["n_draws"] == 300
            if r["horizon_du"] == 252:
                js = json.loads(str(r["joint_scenarios_json"]))
                assert "pessimista" in js and "otimista" in js
                assert "ipca_12m" in js["pessimista"] and "selic_meta" in js["otimista"]

        trajs = conn.execute("SELECT COUNT(*) FROM bvar_trajectories WHERE run_id = ?", (res["run_id"],)).fetchone()[0]
        assert trajs > 0

        val = validate_all(conn, today=date(2025, 12, 31))
        assert val["bvar_rows_reconciled"] == len(rows)
        assert val["bvar_metrics_computed"] > 0

        # Backfill em run pré-existente sem BVAR
        conn.execute("DELETE FROM bvar_forecasts")
        conn.execute("DELETE FROM bvar_trajectories")
        conn.commit()
        restored = backfill_missing_bvar_forecasts(conn, settings)
        assert restored == len(rows)

        export_site_data(conn, settings)

    def _reject(tok: str) -> None:
        raise AssertionError(f"Invalid JSON token: {tok}")

    cen = json.loads((settings.site_data_dir / "cenarios.json").read_text(encoding="utf-8"), parse_constant=_reject)
    hist = json.loads((settings.site_data_dir / "historico.json").read_text(encoding="utf-8"), parse_constant=_reject)
    assert len(cen["bvar_forecasts"]) == len(rows)
    assert any(b.get("horizon_du") == 252 and isinstance(b.get("joint_scenarios"), dict) for b in cen["bvar_forecasts"])
    assert len(cen["bvar_trajectories"]) == trajs
    assert len(hist["bvar_realized"]) == len(rows)
    assert len(hist["bvar_metrics"]) > 0


def test_bvar_has_no_lookahead_bias(tmp_path: Path) -> None:
    s1 = Settings(db_path=tmp_path / "b1.db")
    s2 = Settings(db_path=tmp_path / "b2.db")
    cutoff = date(2024, 6, 28)

    with db_session(s1.db_path) as c1:
        init_db(c1)
        _seed_bvar_history(c1, bump_after_cutoff=False)
        generate_outlook(c1, s1, as_of_date=cutoff, run_type="backfill_walk_forward")
        p1 = c1.execute(
            "SELECT target_variable, horizon_du, point_forecast, lower_80, upper_80, lambda_tightness FROM bvar_forecasts ORDER BY 1, 2"
        ).fetchall()

    with db_session(s2.db_path) as c2:
        init_db(c2)
        _seed_bvar_history(c2, bump_after_cutoff=True)
        generate_outlook(c2, s2, as_of_date=cutoff, run_type="backfill_walk_forward")
        p2 = c2.execute(
            "SELECT target_variable, horizon_du, point_forecast, lower_80, upper_80, lambda_tightness FROM bvar_forecasts ORDER BY 1, 2"
        ).fetchall()

    assert [tuple(r) for r in p1] == [tuple(r) for r in p2]
