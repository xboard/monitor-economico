"""Calcula fingerprint determinístico do conteúdo real do SQLite, ignorando logs/timestamps voláteis."""

from __future__ import annotations

import hashlib
import sqlite3
import sys
from pathlib import Path

IGNORED_TABLES = frozenset({
    "pipeline_runs",
    "schema_meta",
    "sqlite_sequence",
    "sqlite_stat1",
    "validation_metrics",  # computed_at varia a cada execução; métricas derivam das demais tabelas
})

IGNORED_COLUMNS = frozenset({
    "ingested_at",
    "updated_at",
    "created_at",
    "computed_at",
    "started_at",
    "finished_at",
})


def compute_db_fingerprint(db_path: Path) -> str:
    """Retorna SHA-256 hex apenas dos dados de negócio (ignora timestamps de ingestão e pipeline_runs)."""
    if not db_path.exists():
        return "MISSING"

    digest = hashlib.sha256()
    conn = sqlite3.connect(str(db_path))
    try:
        tables = [
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
            ).fetchall()
            if row[0] not in IGNORED_TABLES
        ]
        for table in tables:
            cols_info = conn.execute(f'PRAGMA table_info("{table}")').fetchall()
            cols = [row[1] for row in cols_info if row[1] not in IGNORED_COLUMNS]
            if not cols:
                continue
            # Ordem determinística pelas colunas da chave primária (ou todas as colunas selecionadas)
            pk_cols = [row[1] for row in sorted(cols_info, key=lambda r: r[5]) if row[5] > 0 and row[1] in cols]
            order_cols = pk_cols if pk_cols else cols
            col_sql = ", ".join(f'"{c}"' for c in cols)
            order_sql = ", ".join(f'"{c}"' for c in order_cols)

            digest.update(f"TABLE:{table}:{col_sql}\n".encode())
            cur = conn.execute(f'SELECT {col_sql} FROM "{table}" ORDER BY {order_sql}')
            for row in cur:
                digest.update(repr(row).encode("utf-8"))
                digest.update(b"\n")
    finally:
        conn.close()
    return digest.hexdigest()


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Uso: python3 scripts/db_fingerprint.py <caminho_do_db>")
    print(compute_db_fingerprint(Path(sys.argv[1])))
