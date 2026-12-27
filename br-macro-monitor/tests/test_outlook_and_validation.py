"""Testes matemáticos de cenários, backfill walk-forward e reconciliação Previsto × Real."""

from __future__ import annotations

from datetime import date
from pathlib import Path

import pandas as pd

from br_macro_monitor.config import Settings
from br_macro_monitor.db import (
    db_session,
    init_db,
    upsert_raw_focus,
    upsert_raw_sgs,
    upsert_raw_tesouro,
)
from br_macro_monitor.outlook import generate_outlook
from br_macro_monitor.validation import compute_validation_metrics, reconcile_scenarios


def _seed_synthetic_history(conn) -> None:
    rows_sgs = []
    rows_focus = []
    for i, dt in enumerate(pd.date_range("2022-01-31", "2025-12-31", freq="ME")):
        iso = dt.date().isoformat()
        ipca = 4.0 + 0.04 * (i % 12)
        selic = 11.75 if i < 24 else 13.25
        ptax = 5.0 + 0.02 * i
        ibcbr = 100.0 + 0.25 * i
        dbgg = 74.0 + 0.1 * i
        rows_sgs.extend([
            ("ipca_12m", 13522, iso, round(ipca, 2), iso),
            ("selic_meta", 432, iso, round(selic, 2), iso),
            ("ptax_venda", 1, iso, round(ptax, 2), iso),
            ("ibcbr_sa", 24364, iso, round(ibcbr, 2), iso),
            ("dbgg_pib", 13762, iso, round(dbgg, 2), iso),
        ])
        yr = str(dt.year)
        rows_focus.append(
            ("ExpectativasMercadoAnuais", "IPCA", iso, yr, 0, "", 4.2, 4.1, 0.35, 3.5, 5.1, 120, iso)
        )
        rows_focus.append(
            ("ExpectativasMercadoAnuais", "Selic", iso, yr, 0, "", 12.0, 12.0, 0.5, 11.0, 13.5, 115, iso)
        )
    upsert_raw_sgs(conn, rows_sgs)
    upsert_raw_focus(conn, rows_focus)
    conn.commit()


def test_outlook_probabilities_sum_to_one_and_reconciliation_math(tmp_path: Path) -> None:
    settings = Settings(db_path=tmp_path / "val.db")
    with db_session(settings.db_path) as conn:
        init_db(conn)
        _seed_synthetic_history(conn)

        res1 = generate_outlook(conn, settings, as_of_date=date(2024, 3, 28), run_type="backfill_walk_forward")
        res2 = generate_outlook(conn, settings, as_of_date=date(2024, 6, 28), run_type="backfill_walk_forward")
        assert res1 is not None and res2 is not None
        assert abs(sum(res1["probabilities"].values()) - 1.0) < 1e-6

        reconciled = reconcile_scenarios(conn, today=date(2025, 12, 31))
        assert reconciled > 0

        # Verifica que exatamente 1 cenário por (run_id, target_variable, horizon_du) vence como closest
        closest_sums = conn.execute(
            """
            SELECT SUM(closest_scenario_flag)
            FROM scenario_realized
            WHERE status = 'fechado'
            GROUP BY run_id, target_variable, horizon_du
            """
        ).fetchall()
        assert len(closest_sums) > 0
        assert all(row[0] == 1 for row in closest_sums)

        metrics = compute_validation_metrics(conn)
        assert len(metrics) > 0
        ipca_63 = [m for m in metrics if m["run_type"] == "all" and m["target_variable"] == "ipca_12m" and m["horizon_du"] == 63]
        assert ipca_63
        assert ipca_63[0]["mae"] is not None
        assert ipca_63[0]["skill_vs_naive"] is not None
        assert ipca_63[0]["brier_or_rps"] is not None


def test_outlook_incorporates_tesouro_curve_signals(tmp_path: Path) -> None:
    settings = Settings(db_path=tmp_path / "val_td.db")
    with db_session(settings.db_path) as conn:
        init_db(conn)
        _seed_synthetic_history(conn)
        td_rows = []
        for dt in pd.date_range("2022-01-31", "2024-06-30", freq="ME"):
            iso = dt.date().isoformat()
            # Curva abre bastante no último trimestre
            bump = 2.5 if iso >= "2024-04-01" else 0.0
            td_rows.extend([
                ("Tesouro Prefixado", "2026-01-01", iso, 12.0 + bump, 12.1 + bump, 800.0, 798.0, iso),
                ("Tesouro Prefixado", "2031-01-01", iso, 12.6 + bump, 12.7 + bump, 500.0, 498.0, iso),
                ("Tesouro IPCA+", "2026-08-15", iso, 6.0 + bump * 0.4, 6.1 + bump * 0.4, 3200.0, 3190.0, iso),
                ("Tesouro IPCA+", "2035-05-15", iso, 6.3 + bump * 0.5, 6.4 + bump * 0.5, 2100.0, 2090.0, iso),
            ])
        upsert_raw_tesouro(conn, td_rows)
        conn.commit()

        res = generate_outlook(conn, settings, as_of_date=date(2024, 6, 28), run_type="live")
        assert res is not None
        assert abs(sum(res["probabilities"].values()) - 1.0) < 1e-6
        row = conn.execute(
            "SELECT regime_summary FROM forecast_runs WHERE run_id = ?",
            (res["run_id"],),
        ).fetchone()
        assert row is not None
        assert "Tesouro Direto" in str(row[0])
