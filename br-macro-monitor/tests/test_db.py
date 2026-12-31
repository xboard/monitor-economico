"""Testes do schema SQLite, idempotência de UPSERT, append-only e integridade."""

from __future__ import annotations

from pathlib import Path

from br_macro_monitor.db import (
    db_session,
    finalize_sqlite_for_git,
    init_db,
    upsert_raw_ipeadata,
    upsert_raw_sgs,
)


def test_schema_and_upsert_idempotency(tmp_path: Path) -> None:
    db_path = tmp_path / "test_macro.db"
    with db_session(db_path) as conn:
        init_db(conn)
        rows = [
            ("selic_meta", 432, "2025-01-02", 12.25, "2025-01-02T12:00:00+00:00"),
            ("ipca_12m", 13522, "2025-01-31", 4.56, "2025-01-31T12:00:00+00:00"),
        ]
        assert upsert_raw_sgs(conn, rows) == 2
        # Repete mesma chave natural com valor revisado
        updated = [("ipca_12m", 13522, "2025-01-31", 4.58, "2025-02-01T12:00:00+00:00")]
        assert upsert_raw_sgs(conn, updated) == 1
        conn.commit()

        count = conn.execute("SELECT COUNT(*) FROM raw_sgs").fetchone()[0]
        val = conn.execute(
            "SELECT value FROM raw_sgs WHERE series_name = 'ipca_12m' AND ref_date = '2025-01-31'"
        ).fetchone()[0]
        assert count == 2
        assert val == 4.58

        ipea_rows = [
            ("embi_brasil", "JPM366_EMBI366", "2025-01-02", 215.0, "2025-01-02T12:00:00+00:00"),
            ("embi_brasil", "JPM366_EMBI366", "2025-01-03", 221.0, "2025-01-03T12:00:00+00:00"),
        ]
        assert upsert_raw_ipeadata(conn, ipea_rows) == 2
        assert upsert_raw_ipeadata(
            conn, [("embi_brasil", "JPM366_EMBI366", "2025-01-03", 223.5, "2025-01-04T12:00:00+00:00")]
        ) == 1
        conn.commit()
        assert conn.execute("SELECT COUNT(*) FROM raw_ipeadata").fetchone()[0] == 2
        assert (
            conn.execute(
                "SELECT value FROM raw_ipeadata WHERE series_name = 'embi_brasil' AND ref_date = '2025-01-03'"
            ).fetchone()[0]
            == 223.5
        )


def test_finalize_sqlite_checkpoint_and_integrity(tmp_path: Path) -> None:
    db_path = tmp_path / "compact.db"
    with db_session(db_path, wal=True) as conn:
        init_db(conn)
        upsert_raw_sgs(conn, [("selic_meta", 432, "2025-01-02", 12.25, "2025-01-02T12:00:00+00:00")])
        conn.commit()

    result = finalize_sqlite_for_git(db_path)
    assert result.lower() == "ok"
    assert not (tmp_path / "compact.db-wal").exists()
    assert not (tmp_path / "compact.db-shm").exists()


def test_legacy_table_migration_adds_new_columns(tmp_path: Path) -> None:
    db_path = tmp_path / "legacy.db"
    with db_session(db_path) as conn:
        conn.execute("CREATE TABLE macro_panel_daily (ref_date TEXT PRIMARY KEY, selic_meta REAL)")
        conn.execute("CREATE TABLE macro_panel_monthly (ref_month TEXT PRIMARY KEY, ref_date TEXT NOT NULL)")
        conn.execute("INSERT INTO macro_panel_daily (ref_date, selic_meta) VALUES ('2025-01-02', 12.25)")
        conn.commit()

        init_db(conn)
        init_db(conn)  # idempotente

        daily_cols = {str(r[1]) for r in conn.execute("PRAGMA table_info(macro_panel_daily)").fetchall()}
        monthly_cols = {str(r[1]) for r in conn.execute("PRAGMA table_info(macro_panel_monthly)").fetchall()}
        assert {
            "dfii10",
            "gold_fut",
            "copper_fut",
            "gold_silver_ratio",
            "copper_gold_ratio",
            "debb11",
            "lfin11",
            "kncr11",
            "kdif11",
            "juro11",
            "usdb11",
            "wrld11",
            "nasd11",
            "divo11",
            "ndiv11",
            "ib5m11",
            "gold11",
            "cmdb11",
            "agri11",
            "hash11",
            "tesouro_pre_2y",
            "tesouro_ipca_5y",
            "tesouro_be_2y",
            "tesouro_be_2y_comp",
            "tesouro_be_5y_comp",
            "tesouro_pre_selic_spread",
            "nfci",
            "ig_spread",
            "reservas_int",
            "btc_usd",
            "qqq",
            "vt",
            "emb",
            "embi_brasil",
            "embi_is_proxy",
            "dgs5",
            "vxewz",
            "em_oas",
        } <= daily_cols
        assert {
            "us_growth_score",
            "us_inflation_score",
            "global_demand_score",
            "gold_demand_score",
            "agri_demand_score",
            "imf_food_yoy",
            "tesouro_be_2y",
            "tesouro_be_2y_comp",
            "tesouro_be_5y_comp",
            "tesouro_be_focus_gap",
            "tesouro_pre_selic_spread",
            "tesouro_curve_stress_score",
            "dgs2",
            "nfci",
            "ig_spread",
            "ipca_15",
            "ipca_servicos_sub",
            "desocupacao_pnad",
            "pim_yoy",
            "pmc_yoy",
            "nfsp_primario_pib",
            "conta_corrente_pib",
            "reservas_int",
            "ic_br_yoy",
            "focus_dbgg_y0",
            "focus_primario_y0",
            "embi_brasil",
            "embi_is_proxy",
            "embi_delta_3m",
            "embi_zscore",
            "dgs5",
            "vxewz",
            "em_oas",
        } <= monthly_cols
        bvar_cols = {str(r[1]) for r in conn.execute("PRAGMA table_info(bvar_forecasts)").fetchall()}
        assert "joint_scenarios_json" in bvar_cols
        assert conn.execute("SELECT selic_meta FROM macro_panel_daily WHERE ref_date = '2025-01-02'").fetchone()[0] == 12.25
        meta_cols = {str(r[1]) for r in conn.execute("PRAGMA table_info(raw_tesouro_meta)").fetchall()}
        assert {"bond_type", "maturity_date", "isin_code", "available_buy", "min_inv_amt", "conv_date"} <= meta_cols
        assert conn.execute("SELECT value FROM schema_meta WHERE key = 'schema_version'").fetchone()[0] == "10"
