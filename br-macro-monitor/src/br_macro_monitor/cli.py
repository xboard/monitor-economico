"""CLI Typer + Rich do br-macro-monitor."""

from __future__ import annotations

import logging
from datetime import date
from typing import Annotated

import typer
from rich.console import Console
from rich.table import Table

from br_macro_monitor.collectors import ingest_all
from br_macro_monitor.config import get_settings
from br_macro_monitor.db import (
    compact_raw_tables,
    db_session,
    finalize_sqlite_for_git,
    init_db,
    record_pipeline_run_finish,
    record_pipeline_run_start,
)
from br_macro_monitor.bvar_forecast import backfill_missing_bvar_forecasts
from br_macro_monitor.features import build_all
from br_macro_monitor.ml_forecast import backfill_missing_ml_forecasts
from br_macro_monitor.outlook import backfill_walk_forward_history, generate_outlook
from br_macro_monitor.reporting import export_site_data
from br_macro_monitor.site_builder import build_static_site
from br_macro_monitor.validation import validate_all

app = typer.Typer(
    name="macro-monitor",
    help="Monitor macroeconômico quantitativo brasileiro com SQLite, cenários e publicação estática.",
    no_args_is_help=True,
)
console = Console()


def _setup_logging(verbose: bool = False) -> None:
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format="%(levelname)s %(name)s: %(message)s",
    )


@app.command()
def ingest(verbose: bool = typer.Option(False, "--verbose", "-v")) -> None:
    """Coleta dados brutos de BCB SGS, BCB Focus, Tesouro Direto, FRED e yfinance."""
    _setup_logging(verbose)
    settings = get_settings()
    settings.ensure_dirs()
    with db_session(settings.db_path) as conn:
        init_db(conn)
        run_id = record_pipeline_run_start(conn, "ingest")
        results = ingest_all(conn, settings)
        compact = compact_raw_tables(
            conn,
            focus_retention_days=settings.focus_retention_days,
            tesouro_retention_days=settings.tesouro_retention_days,
        )
        total_rows = sum(r.rows_upserted for r in results.values())
        errs = [f"{k}: {'; '.join(v.errors)}" for k, v in results.items() if v.errors]
        status = "ok" if not errs else ("partial" if total_rows > 0 else "error")
        record_pipeline_run_finish(
            conn,
            run_id,
            status=status,
            sources={k: v.to_dict() for k, v in results.items()} | {"compaction": compact},
            rows_upserted=total_rows,
            db_path=settings.db_path,
            error_summary=" | ".join(errs)[:1000] if errs else None,
        )

    table = Table(title="Resultado da Coleta (ingest)")
    table.add_column("Fonte")
    table.add_column("Status")
    table.add_column("Linhas upsert", justify="right")
    table.add_column("Observações")
    for k, v in results.items():
        table.add_row(k, v.status, str(v.rows_upserted), "; ".join(v.errors[:2]) or "—")
    console.print(table)


@app.command()
def build() -> None:
    """Constrói painéis analíticos diário/mensal e resumo de indicadores."""
    settings = get_settings()
    with db_session(settings.db_path) as conn:
        init_db(conn)
        counts = build_all(conn)
    console.print(f"[green]Build concluído:[/green] {counts}")


@app.command()
def outlook(
    as_of: Annotated[str | None, typer.Option("--as-of", help="Data de referência YYYY-MM-DD")] = None,
    force: Annotated[bool, typer.Option("--force", help="Sobrescreve run da mesma data")] = False,
) -> None:
    """Gera e registra cenários (Pessimista/Base/Otimista) de forma append-only."""
    settings = get_settings()
    ref_dt = date.fromisoformat(as_of) if as_of else date.today()
    with db_session(settings.db_path) as conn:
        init_db(conn)
        res = generate_outlook(conn, settings, as_of_date=ref_dt, run_type="live", force=force)
    if res is None:
        console.print(f"[yellow]Run live para {ref_dt.isoformat()} já existe ou não há dados suficientes.[/yellow]")
    else:
        console.print(
            f"[green]Outlook gravado:[/green] run_id={res['run_id']} · regime={res['regime_label']} · probs={res['probabilities']}"
        )


@app.command()
def validate(
    horizon: Annotated[int, typer.Option("--horizon", help="Horizonte curto em DU")] = 63,
    macro_horizon: Annotated[int, typer.Option("--macro-horizon", help="Horizonte macro em DU")] = 252,
) -> None:
    """Reconcilia previsões contra dados realizados e atualiza métricas de validação."""
    _ = (horizon, macro_horizon)
    settings = get_settings()
    with db_session(settings.db_path) as conn:
        init_db(conn)
        res = validate_all(conn)
    console.print(f"[green]Validação concluída:[/green] {res}")


@app.command("backfill-history")
def backfill_history(
    months: Annotated[int, typer.Option("--months", help="Meses passados para reconstruir")] = 24,
    force: Annotated[bool, typer.Option("--force")] = False,
) -> None:
    """Reconstrói snapshots históricos mensais walk-forward sem look-ahead bias."""
    settings = get_settings()
    with db_session(settings.db_path) as conn:
        init_db(conn)
        created = backfill_walk_forward_history(conn, settings, months=months, force=force)
        val_res = validate_all(conn)
    console.print(
        f"[green]Backfill concluído:[/green] {len(created)} snapshots criados · reconciliação={val_res}"
    )


@app.command()
def report() -> None:
    """Exporta JSONs em site/data/, gera report_latest.md e renderiza o site estático."""
    settings = get_settings()
    with db_session(settings.db_path) as conn:
        init_db(conn)
        exported = export_site_data(conn, settings)
        pages = build_static_site(settings, exported["meta"])
    console.print(
        f"[green]Site gerado:[/green] {len(pages)} páginas HTML em {settings.site_dir} · relatório em {exported['report_path']}"
    )


@app.command("run-all")
def run_all(
    skip_ingest: Annotated[bool, typer.Option("--skip-ingest")] = False,
    force_outlook: Annotated[bool, typer.Option("--force-outlook")] = False,
    verbose: bool = typer.Option(False, "--verbose", "-v"),
) -> None:
    """Executa a esteira completa e finaliza SQLite (checkpoint WAL, DELETE, VACUUM, ANALYZE)."""
    _setup_logging(verbose)
    settings = get_settings()
    settings.ensure_dirs()
    with db_session(settings.db_path) as conn:
        init_db(conn)
        run_db_id = record_pipeline_run_start(conn, "run-all")
        total_rows = 0
        sources_summary: dict[str, object] = {}
        err_list: list[str] = []

        if not skip_ingest:
            ing = ingest_all(conn, settings)
            total_rows = sum(r.rows_upserted for r in ing.values())
            sources_summary = {k: v.to_dict() for k, v in ing.items()}
            for k, v in ing.items():
                if v.errors:
                    err_list.append(f"{k}: {'; '.join(v.errors[:2])}")
            compact = compact_raw_tables(
                conn,
                focus_retention_days=settings.focus_retention_days,
                tesouro_retention_days=settings.tesouro_retention_days,
            )
            sources_summary["compaction"] = compact
        else:
            sources_summary["ingest"] = {"status": "skipped"}

        build_counts = build_all(conn)
        sources_summary["build"] = build_counts

        outlook_res = generate_outlook(conn, settings, run_type="live", force=force_outlook)
        sources_summary["outlook"] = outlook_res or {"status": "already_exists"}

        ml_backfilled = backfill_missing_ml_forecasts(conn, settings)
        sources_summary["ml_backfilled"] = ml_backfilled

        bvar_backfilled = backfill_missing_bvar_forecasts(conn, settings)
        sources_summary["bvar_backfilled"] = bvar_backfilled

        val_res = validate_all(conn)
        sources_summary["validate"] = val_res

        exported = export_site_data(conn, settings)
        pages = build_static_site(settings, exported["meta"])
        sources_summary["site_pages"] = len(pages)

        status = "ok" if not err_list else "partial"
        record_pipeline_run_finish(
            conn,
            run_db_id,
            status=status,
            sources=sources_summary,
            rows_upserted=total_rows,
            db_path=settings.db_path,
            error_summary=" | ".join(err_list)[:1000] if err_list else None,
        )

    integrity = finalize_sqlite_for_git(settings.db_path)
    size_mb = settings.db_path.stat().st_size / (1024 * 1024)
    console.print(
        f"[bold green]Pipeline concluído[/bold green] · integridade SQLite={integrity} · tamanho={size_mb:.2f} MB · páginas={len(pages)}"
    )


@app.command()
def status() -> None:
    """Mostra saúde das fontes, datas mais recentes, runs registrados e tamanho do SQLite."""
    settings = get_settings()
    if not settings.db_path.exists():
        console.print(f"[yellow]Banco ainda não existe em {settings.db_path}. Execute `macro-monitor run-all`.[/yellow]")
        return

    with db_session(settings.db_path, wal=False) as conn:
        init_db(conn)
        size_mb = settings.db_path.stat().st_size / (1024 * 1024)
        runs_live = conn.execute("SELECT COUNT(*) FROM forecast_runs WHERE run_type = 'live'").fetchone()[0]
        runs_bt = conn.execute("SELECT COUNT(*) FROM forecast_runs WHERE run_type = 'backfill_walk_forward'").fetchone()[0]
        pend = conn.execute("SELECT COUNT(*) FROM scenario_realized WHERE status = 'pendente'").fetchone()[0]
        closed = conn.execute("SELECT COUNT(*) FROM scenario_realized WHERE status = 'fechado'").fetchone()[0]
        ml_cnt = conn.execute("SELECT COUNT(*) FROM ml_forecasts").fetchone()[0]
        bvar_cnt = conn.execute("SELECT COUNT(*) FROM bvar_forecasts").fetchone()[0]

        table = Table(title=f"br-macro-monitor — Status ({size_mb:.2f} MB)")
        table.add_column("Métrica")
        table.add_column("Valor", justify="right")
        table.add_row("SQLite", str(settings.db_path))
        table.add_row("Forecast runs (live)", str(runs_live))
        table.add_row("Forecast runs (backfill)", str(runs_bt))
        table.add_row("Previsões pendentes", str(pend))
        table.add_row("Previsões fechadas/reconciliadas", str(closed))
        table.add_row("Previsões ML (Ridge + Conformal)", str(ml_cnt))
        table.add_row("Previsões BVAR (Minnesota Prior)", str(bvar_cnt))
        console.print(table)


if __name__ == "__main__":
    app()
