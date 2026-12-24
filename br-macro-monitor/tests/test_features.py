"""Testes de ausência de look-ahead bias e classificação de regime."""

from __future__ import annotations

from pathlib import Path

import pandas as pd

from br_macro_monitor.db import db_session, init_db, upsert_raw_sgs
from br_macro_monitor.features import build_macro_panels, classify_regime


def test_no_lookahead_in_macro_panels(tmp_path: Path) -> None:
    db_path = tmp_path / "features.db"
    with db_session(db_path) as conn:
        init_db(conn)
        rows = []
        dates = pd.date_range("2023-01-31", "2024-12-31", freq="ME")
        for i, dt in enumerate(dates):
            iso = dt.date().isoformat()
            ipca_val = 4.5 if i < 18 else 12.0  # choque extremo no futuro (2º semestre 2024)
            rows.append(("ipca_12m", 13522, iso, ipca_val, iso))
            rows.append(("selic_meta", 432, iso, 10.75 if i < 18 else 18.0, iso))
            rows.append(("ibcbr_sa", 24364, iso, 100.0 + i * 0.2, iso))
        upsert_raw_sgs(conn, rows)
        conn.commit()

        _, monthly_cut = build_macro_panels(conn, as_of_date="2024-06-30")
        assert not monthly_cut.empty
        assert monthly_cut["ipca_12m"].max() == 4.5
        assert monthly_cut["selic_meta"].max() == 10.75


def test_classify_regime_quadrants() -> None:
    assert classify_regime(1.0, -0.5)[0] == "Desinflação"
    assert classify_regime(1.0, 0.8)[0] == "Superaquecimento / Aperto"
    assert classify_regime(-1.0, 0.8)[0] == "Estagflação"
    assert classify_regime(-1.0, -0.5)[0] == "Reflação / Desaceleração"
