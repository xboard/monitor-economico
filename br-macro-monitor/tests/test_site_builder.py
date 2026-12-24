"""Testes de renderização do site estático e geração de JSONs."""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path

from br_macro_monitor.config import Settings
from br_macro_monitor.db import db_session, init_db, upsert_raw_sgs
from br_macro_monitor.features import build_all
from br_macro_monitor.outlook import generate_outlook
from br_macro_monitor.reporting import export_site_data
from br_macro_monitor.site_builder import PAGES, build_static_site
from br_macro_monitor.validation import validate_all


def test_site_builder_generates_all_html_and_json(tmp_path: Path) -> None:
    repo_root = Path(__file__).resolve().parents[1]
    settings = Settings(
        project_root=repo_root,
        db_path=tmp_path / "site.db",
        site_dir=tmp_path / "site",
        templates_dir=repo_root / "templates",
        static_dir=repo_root / "static",
    )
    with db_session(settings.db_path) as conn:
        init_db(conn)
        upsert_raw_sgs(
            conn,
            [
                ("selic_meta", 432, "2025-01-31", 13.25, "2025-01-31"),
                ("ipca_12m", 13522, "2025-01-31", 4.56, "2025-01-31"),
                ("ibcbr_sa", 24364, "2025-01-31", 104.5, "2025-01-31"),
                ("ptax_venda", 1, "2025-01-31", 5.83, "2025-01-31"),
            ],
        )
        conn.commit()
        build_all(conn)
        generate_outlook(conn, settings, as_of_date=date(2025, 1, 31), run_type="live")
        validate_all(conn, today=date(2025, 1, 31))
        exported = export_site_data(conn, settings)
        pages = build_static_site(settings, exported["meta"])

    assert len(pages) == len(PAGES)
    for _, out_name, _ in PAGES:
        html_file = settings.site_dir / out_name
        assert html_file.exists()
        text = html_file.read_text(encoding="utf-8")
        assert "echarts@5.6.0" in text
        assert "static/css/styles.css" in text

    for json_name in ("meta.json", "overview.json", "indicadores.json", "focus.json", "cenarios.json", "historico.json", "metodologia.json"):
        jf = settings.site_data_dir / json_name
        assert jf.exists()
        json.loads(jf.read_text(encoding="utf-8"))

    assert (settings.site_data_dir / "report_latest.md").exists()
    assert (settings.site_dir / ".nojekyll").exists()
