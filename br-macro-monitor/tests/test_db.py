"""Testes do schema SQLite, idempotência de UPSERT, append-only e integridade."""

from __future__ import annotations

from pathlib import Path

from br_macro_monitor.db import (
    db_session,
    finalize_sqlite_for_git,
    init_db,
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
