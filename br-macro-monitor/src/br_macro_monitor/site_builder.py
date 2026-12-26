"""Renderização estática multi-página via Jinja2 e cópia de assets static/ -> site/."""

from __future__ import annotations

import hashlib
import shutil
from pathlib import Path
from typing import Any

from jinja2 import Environment, FileSystemLoader, select_autoescape

from br_macro_monitor.config import Settings

PAGES: tuple[tuple[str, str, str], ...] = (
    ("index.html", "index.html", "Visão Executiva"),
    ("indicadores.html", "indicadores.html", "Indicadores"),
    ("focus.html", "focus.html", "Focus & Top 5"),
    ("cenarios.html", "cenarios.html", "Cenários"),
    ("portfolio.html", "portfolio.html", "Portfólio"),
    ("calculadora.html", "calculadora.html", "Calculadoras"),
    ("historico_previsoes.html", "historico_previsoes.html", "Histórico & Previsto×Real"),
    ("metodologia.html", "metodologia.html", "Metodologia"),
)


def _compute_asset_version(static_dir: Path) -> str:
    """Gera hash curto dos arquivos em static/ para evitar cache obsoleto no navegador."""
    hasher = hashlib.sha256()
    if static_dir.exists():
        for file_path in sorted(p for p in static_dir.rglob("*") if p.is_file()):
            rel = file_path.relative_to(static_dir).as_posix()
            hasher.update(rel.encode("utf-8"))
            hasher.update(file_path.read_bytes())
    return hasher.hexdigest()[:10]


def build_static_site(settings: Settings, meta: dict[str, Any] | None = None) -> list[Path]:
    """Renderiza todas as páginas HTML e copia CSS/JS para `site/`."""
    settings.ensure_dirs()
    env = Environment(
        loader=FileSystemLoader(str(settings.templates_dir)),
        autoescape=select_autoescape(["html", "xml"]),
        trim_blocks=True,
        lstrip_blocks=True,
    )

    # Copia static/ -> site/static/
    dest_static = settings.site_dir / "static"
    if dest_static.exists():
        shutil.rmtree(dest_static)
    shutil.copytree(settings.static_dir, dest_static)

    # Arquivo .nojekyll para garantir publicação limpa no GitHub Pages
    (settings.site_dir / ".nojekyll").write_text("", encoding="utf-8")

    asset_version = _compute_asset_version(settings.static_dir)
    nav_items = [{"href": href, "label": label} for _, href, label in PAGES]
    generated: list[Path] = []
    for tpl_name, out_name, page_title in PAGES:
        tpl = env.get_template(tpl_name)
        html = tpl.render(
            page_title=page_title,
            active_page=out_name,
            nav_items=nav_items,
            meta=meta or {},
            asset_version=asset_version,
        )
        out_path = settings.site_dir / out_name
        out_path.write_text(html, encoding="utf-8")
        generated.append(out_path)
    return generated
