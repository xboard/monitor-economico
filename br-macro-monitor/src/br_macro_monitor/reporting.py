"""Geração de relatório Markdown e exportação de JSONs leves em site/data/."""

from __future__ import annotations

import json
import math
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pandas as pd

from br_macro_monitor.config import (
    FOCUS_ENDPOINTS,
    FRED_SERIES,
    IPEADATA_SERIES,
    MARKET_TICKERS,
    SGS_SERIES,
    TARGET_LABELS_PT,
    TARGET_UNITS,
    TARGET_VARIABLES,
    Settings,
)
from br_macro_monitor.db import query_df
from br_macro_monitor.features import compute_focus_revisions
from br_macro_monitor.global_outlook import build_global_scenarios
from br_macro_monitor.outlook import load_latest_run
from br_macro_monitor.portfolio import build_calculator_data, build_portfolio_analysis
from br_macro_monitor.tesouro import build_tesouro_direto_data


def _sanitize_json(value: Any) -> Any:
    """Converte NaN/Inf/pd.NA recursivamente para None garantindo JSON RFC 8259 válido."""
    if value is None or isinstance(value, bool | str | int):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {str(k): _sanitize_json(v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [_sanitize_json(v) for v in value]
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    return value


def _clean_records(df: pd.DataFrame) -> list[dict[str, Any]]:
    if df.empty:
        return []
    return [
        {str(k): _sanitize_json(v) for k, v in row.items()}
        for row in df.to_dict(orient="records")
    ]


def _write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    clean_payload = _sanitize_json(payload)
    path.write_text(
        json.dumps(clean_payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
        encoding="utf-8",
    )


def _format_pt_br(value: float | None, decimals: int = 2) -> str:
    if value is None:
        return "—"
    return f"{value:,.{decimals}f}".replace(",", "X").replace(".", ",").replace("X", ".")


def build_summary_30s(
    regime: dict[str, Any] | None,
    kpis: list[dict[str, Any]],
    latest_scenarios: list[dict[str, Any]],
) -> str:
    kpi_map = {k["indicator_id"]: k["current_value"] for k in kpis}
    selic = _format_pt_br(kpi_map.get("selic_meta"))
    ipca = _format_pt_br(kpi_map.get("ipca_12m"))
    ptax = _format_pt_br(kpi_map.get("ptax_venda"))
    juro_real = _format_pt_br(kpi_map.get("real_rate_ex_ante"))
    regime_name = regime["regime_label"] if regime else "Indefinido"
    probs = {r["scenario"]: r["probability"] for r in latest_scenarios if r["horizon_du"] == 252}
    p_base = _format_pt_br((probs.get("base") or 0.0) * 100, 0)
    return (
        f"A economia brasileira encontra-se em regime de {regime_name}. "
        f"Selic meta em {selic}% a.a., juro real ex-ante em {juro_real}% a.a., "
        f"IPCA acumulado em 12 meses de {ipca}% e dólar PTAX em R$ {ptax}. "
        f"O cenário base para 252 DU concentra {p_base}% de probabilidade calibrada."
    )


def generate_markdown_report(
    conn: sqlite3.Connection,
    settings: Settings,
    latest_run: dict[str, Any] | None,
    kpis: list[dict[str, Any]],
    latest_scenarios: list[dict[str, Any]],
    metrics: list[dict[str, Any]],
    latest_ml: list[dict[str, Any]] | None = None,
    latest_bvar: list[dict[str, Any]] | None = None,
    portfolio_data: dict[str, Any] | None = None,
    external_scores: list[dict[str, Any]] | None = None,
    global_outlook: dict[str, Any] | None = None,
    tesouro_curve_signals: list[dict[str, Any]] | None = None,
) -> str:
    lines: list[str] = [
        "# br-macro-monitor — Relatório Macroeconômico Consolidado",
        "",
        f"**Gerado em:** {datetime.now(UTC).strftime('%Y-%m-%d %H:%M UTC')}",
        "",
    ]
    if latest_run:
        lines += [
            f"## Regime Atual: {latest_run['regime_label']}",
            "",
            latest_run["regime_summary"],
            "",
            f"**O que mudou desde a execução anterior:** {latest_run.get('changes_from_prev') or '—'}",
            "",
        ]

    lines += [
        "## Indicadores-Chave",
        "",
        "| Indicador | Valor Atual | Δ 1m | Δ 12m | Percentil 5a | Sinal |",
        "| --- | ---: | ---: | ---: | ---: | --- |",
    ]
    for k in kpis:
        lines.append(
            f"| {k['label_pt']} ({k['unit']}) | {_format_pt_br(k['current_value'])} | "
            f"{_format_pt_br(k['delta_1m'])} | {_format_pt_br(k['delta_12m'])} | "
            f"{_format_pt_br(k['pct_rank_5y'], 1)}% | {k['signal']} |"
        )

    lines += ["", "## Cenários Atuais (252 DU)", ""]
    s252 = [s for s in latest_scenarios if s["horizon_du"] == 252]
    if s252:
        lines += [
            "| Variável | Cenário | Prob. | Projeção | Banda 80% | Focus Ref. |",
            "| --- | --- | ---: | ---: | --- | ---: |",
        ]
        for s in s252:
            lines.append(
                f"| {TARGET_LABELS_PT.get(s['target_variable'], s['target_variable'])} | "
                f"{s['scenario'].capitalize()} | {_format_pt_br(s['probability']*100, 0)}% | "
                f"{_format_pt_br(s['point_forecast'])} | "
                f"[{_format_pt_br(s['lower_80'])}; {_format_pt_br(s['upper_80'])}] | "
                f"{_format_pt_br(s.get('focus_median_ref'))} |"
            )
    else:
        lines.append("Sem cenários registrados até o momento.")

    lines += ["", "## Métricas de Validação (Consolidado)", ""]
    m_all = [m for m in metrics if m["run_type"] == "all"]
    if m_all:
        lines += [
            "| Variável | Horizonte | N | MAE | RMSE | Viés | Hit Rate | Cob. 80% | Skill vs Focus | Skill vs Naive |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
        for m in m_all:
            lines.append(
                f"| {TARGET_LABELS_PT.get(m['target_variable'], m['target_variable'])} | {m['horizon_du']} DU | "
                f"{m['n_obs']} | {_format_pt_br(m['mae'])} | {_format_pt_br(m['rmse'])} | "
                f"{_format_pt_br(m['bias'])} | {_format_pt_br(m['hit_rate'], 1)}% | "
                f"{_format_pt_br(m['cov_80'], 1)}% | {_format_pt_br(m['skill_vs_focus'], 3)} | "
                f"{_format_pt_br(m['skill_vs_naive'], 3)} |"
            )
    else:
        lines.append("Ainda não há previsões fechadas para avaliação fora da amostra.")

    ml_252 = [m for m in (latest_ml or []) if m.get("horizon_du") == 252]
    lines += ["", "## Previsões Machine Learning (252 DU — Ridge Regularizado + IC Conformal)", ""]
    if ml_252:
        lines += [
            "| Variável | Projeção ML | Banda 80% | Banda 95% | α L2 | Peso vs Naive | Skill CV | Método IC |",
            "| --- | ---: | --- | --- | ---: | ---: | ---: | --- |",
        ]
        for ml in ml_252:
            lines.append(
                f"| {TARGET_LABELS_PT.get(ml['target_variable'], ml['target_variable'])} | "
                f"{_format_pt_br(ml.get('point_forecast'))} | "
                f"[{_format_pt_br(ml.get('lower_80'))}; {_format_pt_br(ml.get('upper_80'))}] | "
                f"[{_format_pt_br(ml.get('lower_95'))}; {_format_pt_br(ml.get('upper_95'))}] | "
                f"{_format_pt_br(ml.get('best_alpha'), 1)} | "
                f"{_format_pt_br(ml.get('shrink_weight'), 2)} | "
                f"{_format_pt_br(ml.get('cv_skill_vs_naive'), 3)} | "
                f"{ml.get('ci_method', '—')} |"
            )
    else:
        lines.append("Sem previsões ML registradas até o momento.")

    bvar_252 = [b for b in (latest_bvar or []) if b.get("horizon_du") == 252]
    lines += ["", "## Previsões BVAR (252 DU — Minnesota Prior + Simulação Posterior)", ""]
    if bvar_252:
        lines += [
            "| Variável | Projeção BVAR | Banda 80% | Banda 95% | λ | Lags | Treino (meses) | Draws |",
            "| --- | ---: | --- | --- | ---: | ---: | ---: | ---: |",
        ]
        for bv in bvar_252:
            lines.append(
                f"| {TARGET_LABELS_PT.get(bv['target_variable'], bv['target_variable'])} | "
                f"{_format_pt_br(bv.get('point_forecast'))} | "
                f"[{_format_pt_br(bv.get('lower_80'))}; {_format_pt_br(bv.get('upper_80'))}] | "
                f"[{_format_pt_br(bv.get('lower_95'))}; {_format_pt_br(bv.get('upper_95'))}] | "
                f"{_format_pt_br(bv.get('lambda_tightness'), 2)} | "
                f"{bv.get('lags', '—')} | "
                f"{bv.get('train_n', '—')} | "
                f"{bv.get('n_draws', '—')} |"
            )
    else:
        lines.append("Sem previsões BVAR registradas até o momento.")

    default_cfg = (portfolio_data or {}).get("configs", {}).get("combinado|selic|calibrada|diversificado")
    lines += ["", "## Alocação de Portfólio (252 DU — Target Semi-MAD & Black-Litterman Idzorek)", ""]
    if default_cfg:
        lines += [
            "| Ativo | Classe | Target Semi-MAD | BL (Idzorek) | Consenso 50/50 | Equilíbrio | E[R] View | Conf. Idzorek |",
            "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
        for al in default_cfg["allocations"]:
            lines.append(
                f"| {al['ticker']} | {al['asset_class']} | "
                f"{_format_pt_br(al['tsmad_pct'], 1)}% | "
                f"{_format_pt_br(al['bl_pct'], 1)}% | "
                f"{_format_pt_br(al['consenso_pct'], 1)}% | "
                f"{_format_pt_br(al['mercado_pct'], 1)}% | "
                f"{_format_pt_br(al['q_pct'], 2)}% | "
                f"{_format_pt_br(al['conf_pct'], 0)}% |"
            )
    else:
        lines.append("Otimização de portfólio indisponível.")

    if external_scores:
        lines += ["", "## Ambiente Externo, Ouro & Commodities (Scores z-score 36m)", ""]
        lines += [
            "| Score | Referência | Valor (z) | Leitura |",
            "| --- | --- | ---: | --- |",
        ]
        for es in external_scores:
            lines.append(
                f"| {es['label_pt']} | {es.get('ref_month') or '—'} | "
                f"{_format_pt_br(es.get('value'), 2)} | {es.get('reading', '—')} |"
            )

    if tesouro_curve_signals:
        lines += ["", "## Sinais da Curva do Tesouro Direto (Vértices Constantes & Breakeven)", ""]
        lines += [
            "| Sinal | Referência | Valor | Leitura |",
            "| --- | --- | ---: | --- |",
        ]
        for ts in tesouro_curve_signals:
            lines.append(
                f"| {ts['label_pt']} ({ts['unit']}) | {ts.get('ref_month') or '—'} | "
                f"{_format_pt_br(ts.get('value'), 2)} | {ts.get('reading', '—')} |"
            )

    if global_outlook:
        rec = global_outlook.get("us_recession") or {}
        greg = global_outlook.get("global_regime") or {}
        lines += ["", "## Recessão EUA (12m), Regime Global & Ativos Externos", ""]
        if rec.get("available"):
            lines.append(
                f"**Probabilidade de recessão nos EUA (12m):** {_format_pt_br(rec.get('prob_pct'), 1)}% "
                f"({rec.get('risk_level')}) — {rec.get('summary')}"
            )
        else:
            lines.append(f"**Probabilidade de recessão nos EUA (12m):** {rec.get('summary') or 'indisponível.'}")
        lines.append(f"**Regime macro EUA:** {greg.get('label', 'Indefinido')} — {greg.get('summary', '')}")
        lines.append("")
        assets = global_outlook.get("asset_inferences") or []
        if assets:
            lines += [
                "| Classe / Ativo Global | Viés | Score | Ret. 12m | Vol. Anual | Pouso Suave | Base | Recessão |",
                "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
            ]
            for a in assets:
                lines.append(
                    f"| {a['label']} | {a['bias']} | {_format_pt_br(a['score'], 2)} | "
                    f"{_format_pt_br(a.get('ret_12m_pct'), 1)}% | {_format_pt_br(a['vol_ann_pct'], 1)}% | "
                    f"{_format_pt_br(a['exp_soft_pct'], 1)}% | {_format_pt_br(a['exp_base_pct'], 1)}% | "
                    f"{_format_pt_br(a['exp_rec_pct'], 1)}% |"
                )

    lines += [
        "",
        "---",
        "*Nota metodológica: conteúdo estritamente informativo e educacional. Não constitui recomendação de investimento.*",
    ]
    return "\n".join(lines) + "\n"


def export_site_data(conn: sqlite3.Connection, settings: Settings) -> dict[str, Any]:
    """Exporta JSONs otimizados em site/data/ e relatório Markdown report_latest.md."""
    settings.ensure_dirs()
    out_dir = settings.site_data_dir

    kpis_df = query_df(conn, "SELECT * FROM indicators_summary")
    kpis = _clean_records(kpis_df)
    for k in kpis:
        raw_spark = k.pop("sparkline_json", None)
        k["sparkline"] = json.loads(raw_spark) if raw_spark else []

    monthly_df = query_df(conn, "SELECT * FROM macro_panel_monthly ORDER BY ref_month ASC")
    monthly = _clean_records(monthly_df)

    daily_df = query_df(
        conn,
        """
        SELECT * FROM (
            SELECT * FROM macro_panel_daily ORDER BY ref_date DESC LIMIT 520
        ) ORDER BY ref_date ASC
        """,
    )
    daily = _clean_records(daily_df)

    latest_run = load_latest_run(conn)
    latest_scenarios: list[dict[str, Any]] = []
    latest_trajectories: list[dict[str, Any]] = []
    if latest_run:
        sf_df = query_df(
            conn,
            "SELECT * FROM scenario_forecasts WHERE run_id = ? ORDER BY target_variable, horizon_du, scenario",
            (latest_run["run_id"],),
        )
        latest_scenarios = _clean_records(sf_df)
        for s in latest_scenarios:
            raw_t = s.pop("triggers_json", None)
            s["triggers"] = json.loads(raw_t) if raw_t else []
        tr_df = query_df(
            conn,
            "SELECT * FROM scenario_trajectories WHERE run_id = ? ORDER BY target_variable, scenario, step_date",
            (latest_run["run_id"],),
        )
        latest_trajectories = _clean_records(tr_df)

    latest_ml: list[dict[str, Any]] = []
    if latest_run:
        ml_df = query_df(
            conn,
            "SELECT * FROM ml_forecasts WHERE run_id = ? ORDER BY target_variable, horizon_du",
            (latest_run["run_id"],),
        )
        latest_ml = _clean_records(ml_df)
        for ml in latest_ml:
            raw_f = ml.pop("features_json", None)
            raw_c = ml.pop("coeffs_json", None)
            ml["features"] = json.loads(raw_f) if raw_f else []
            ml["coeffs"] = json.loads(raw_c) if raw_c else {}

    latest_bvar: list[dict[str, Any]] = []
    latest_bvar_trajectories: list[dict[str, Any]] = []
    if latest_run:
        bv_df = query_df(
            conn,
            "SELECT * FROM bvar_forecasts WHERE run_id = ? ORDER BY target_variable, horizon_du",
            (latest_run["run_id"],),
        )
        latest_bvar = _clean_records(bv_df)
        for bv in latest_bvar:
            raw_sv = bv.pop("system_vars_json", None)
            bv["system_vars"] = json.loads(raw_sv) if raw_sv else []
            raw_js = bv.pop("joint_scenarios_json", None)
            bv["joint_scenarios"] = json.loads(raw_js) if raw_js else None
        bvt_df = query_df(
            conn,
            "SELECT * FROM bvar_trajectories WHERE run_id = ? ORDER BY target_variable, step_date",
            (latest_run["run_id"],),
        )
        latest_bvar_trajectories = _clean_records(bvt_df)

    # Curvas do Tesouro Direto (atual vs 1 semana vs 1 mês)
    td_dates_df = query_df(conn, "SELECT DISTINCT ref_date FROM raw_tesouro ORDER BY ref_date DESC LIMIT 45")
    tesouro_curves: dict[str, Any] = {"snapshots": []}
    if not td_dates_df.empty:
        all_dates = [str(d) for d in td_dates_df["ref_date"].tolist()]
        picked = [("Atual", all_dates[0])]
        if len(all_dates) > 5:
            picked.append(("1 semana atrás", all_dates[5]))
        if len(all_dates) > 21:
            picked.append(("1 mês atrás", all_dates[21]))
        for label, d_iso in picked:
            c_df = query_df(
                conn,
                """
                SELECT bond_type, maturity_date, buy_rate, sell_rate, buy_pu, sell_pu
                FROM raw_tesouro
                WHERE ref_date = ?
                ORDER BY bond_type, maturity_date
                """,
                (d_iso,),
            )
            tesouro_curves["snapshots"].append(
                {"label": label, "ref_date": d_iso, "bonds": _clean_records(c_df)}
            )

    # Focus consolidado
    focus_annual = _clean_records(
        query_df(
            conn,
            """
            SELECT indicator, survey_date, ref_period, median, mean, std, min_val, max_val, respondents
            FROM raw_focus
            WHERE endpoint = 'ExpectativasMercadoAnuais' AND ref_base = 0
              AND survey_date >= date('now', '-540 day')
            ORDER BY survey_date ASC
            """,
        )
    )
    focus_top5 = _clean_records(
        query_df(
            conn,
            """
            SELECT indicator, survey_date, ref_period, median
            FROM raw_focus
            WHERE endpoint = 'ExpectativasMercadoTop5Anuais' AND ref_base = 0
              AND survey_date >= date('now', '-540 day')
            ORDER BY survey_date ASC
            """,
        )
    )
    focus_selic_meetings = _clean_records(
        query_df(
            conn,
            """
            SELECT survey_date, ref_period, median, min_val, max_val, std
            FROM raw_focus
            WHERE endpoint = 'ExpectativasMercadoSelic' AND ref_base = 0
              AND survey_date = (SELECT MAX(survey_date) FROM raw_focus WHERE endpoint = 'ExpectativasMercadoSelic')
            ORDER BY ref_period ASC
            """,
        )
    )
    focus_cambio_monthly = _clean_records(
        query_df(
            conn,
            """
            SELECT survey_date, ref_period, median, min_val, max_val, std
            FROM raw_focus
            WHERE endpoint = 'ExpectativaMercadoMensais' AND indicator = 'Câmbio' AND ref_base = 0
              AND survey_date = (SELECT MAX(survey_date) FROM raw_focus WHERE endpoint = 'ExpectativaMercadoMensais' AND indicator = 'Câmbio')
            ORDER BY ref_period ASC
            """,
        )
    )
    focus_revisions = compute_focus_revisions(conn)

    # Histórico de runs, cenários e reconciliação
    runs = _clean_records(query_df(conn, "SELECT * FROM forecast_runs ORDER BY as_of_date DESC, created_at DESC"))
    history_forecasts = _clean_records(
        query_df(
            conn,
            """
            SELECT r.run_id, r.as_of_date, r.run_type, r.regime_label,
                   f.target_variable, f.horizon_du, f.target_date, f.scenario,
                   f.probability, f.point_forecast, f.lower_80, f.upper_80,
                   f.lower_95, f.upper_95, f.focus_median_ref, f.focus_top5_ref
            FROM scenario_forecasts f
            JOIN forecast_runs r ON r.run_id = f.run_id
            ORDER BY r.as_of_date ASC, f.target_variable, f.horizon_du
            """,
        )
    )
    realized = _clean_records(
        query_df(
            conn,
            """
            SELECT sr.*, r.as_of_date, r.run_type, r.regime_label
            FROM scenario_realized sr
            JOIN forecast_runs r ON r.run_id = sr.run_id
            ORDER BY r.as_of_date DESC, sr.target_variable, sr.horizon_du, sr.scenario
            """,
        )
    )
    metrics = _clean_records(query_df(conn, "SELECT * FROM validation_metrics ORDER BY run_type, target_variable, horizon_du"))

    ml_history = _clean_records(
        query_df(conn, "SELECT * FROM ml_forecasts ORDER BY as_of_date ASC, target_variable, horizon_du")
    )
    for ml in ml_history:
        raw_f = ml.pop("features_json", None)
        raw_c = ml.pop("coeffs_json", None)
        ml["features"] = json.loads(raw_f) if raw_f else []
        ml["coeffs"] = json.loads(raw_c) if raw_c else {}

    ml_realized = _clean_records(
        query_df(
            conn,
            """
            SELECT mr.*, r.as_of_date, r.run_type, r.regime_label
            FROM ml_realized mr
            JOIN forecast_runs r ON r.run_id = mr.run_id
            ORDER BY r.as_of_date DESC, mr.target_variable, mr.horizon_du
            """,
        )
    )
    ml_metrics = _clean_records(
        query_df(conn, "SELECT * FROM ml_validation_metrics ORDER BY run_type, target_variable, horizon_du")
    )

    bvar_history = _clean_records(
        query_df(conn, "SELECT * FROM bvar_forecasts ORDER BY as_of_date ASC, target_variable, horizon_du")
    )
    for bv in bvar_history:
        raw_sv = bv.pop("system_vars_json", None)
        bv["system_vars"] = json.loads(raw_sv) if raw_sv else []
        raw_js = bv.pop("joint_scenarios_json", None)
        bv["joint_scenarios"] = json.loads(raw_js) if raw_js else None

    bvar_realized = _clean_records(
        query_df(
            conn,
            """
            SELECT br.*, r.as_of_date, r.run_type, r.regime_label
            FROM bvar_realized br
            JOIN forecast_runs r ON r.run_id = br.run_id
            ORDER BY r.as_of_date DESC, br.target_variable, br.horizon_du
            """,
        )
    )
    bvar_metrics = _clean_records(
        query_df(conn, "SELECT * FROM bvar_validation_metrics ORDER BY run_type, target_variable, horizon_du")
    )

    # Saúde operacional e catálogo de fontes
    pipeline_runs = _clean_records(
        query_df(conn, "SELECT * FROM pipeline_runs ORDER BY id DESC LIMIT 30")
    )
    for pr in pipeline_runs:
        raw_src = pr.pop("sources_json", None)
        pr["sources"] = json.loads(raw_src) if raw_src else {}

    series_freshness: list[dict[str, Any]] = []
    for spec in SGS_SERIES:
        row = conn.execute(
            "SELECT MIN(ref_date), MAX(ref_date), COUNT(*) FROM raw_sgs WHERE series_name = ?",
            (spec.name,),
        ).fetchone()
        series_freshness.append(
            {
                "source": "BCB SGS",
                "id": f"{spec.name} ({spec.code})",
                "label": spec.label_pt,
                "earliest_date": row[0] if row else None,
                "latest_date": row[1] if row else None,
                "rows": int(row[2]) if row else 0,
            }
        )
    for ep in FOCUS_ENDPOINTS:
        row = conn.execute(
            "SELECT MIN(survey_date), MAX(survey_date), COUNT(*) FROM raw_focus WHERE endpoint = ?",
            (ep.endpoint,),
        ).fetchone()
        series_freshness.append(
            {
                "source": "BCB Focus",
                "id": ep.endpoint,
                "label": ep.description,
                "earliest_date": row[0] if row else None,
                "latest_date": row[1] if row else None,
                "rows": int(row[2]) if row else 0,
            }
        )
    for fs in FRED_SERIES:
        row = conn.execute(
            "SELECT MIN(ref_date), MAX(ref_date), COUNT(*) FROM raw_fred WHERE series_id = ?",
            (fs.series_id,),
        ).fetchone()
        series_freshness.append(
            {
                "source": "FRED",
                "id": fs.series_id,
                "label": fs.label_pt,
                "earliest_date": row[0] if row else None,
                "latest_date": row[1] if row else None,
                "rows": int(row[2]) if row else 0,
            }
        )
    for mk in MARKET_TICKERS:
        row = conn.execute(
            "SELECT MIN(ref_date), MAX(ref_date), COUNT(*) FROM raw_market WHERE ticker = ?",
            (mk.ticker,),
        ).fetchone()
        series_freshness.append(
            {
                "source": "yfinance",
                "id": mk.ticker,
                "label": mk.label_pt,
                "earliest_date": row[0] if row else None,
                "latest_date": row[1] if row else None,
                "rows": int(row[2]) if row else 0,
            }
        )
    for ip in IPEADATA_SERIES:
        try:
            row = conn.execute(
                "SELECT MIN(ref_date), MAX(ref_date), COUNT(*) FROM raw_ipeadata WHERE series_name = ?",
                (ip.name,),
            ).fetchone()
        except sqlite3.OperationalError:
            row = None
        series_freshness.append(
            {
                "source": "Ipeadata",
                "id": f"{ip.name} ({ip.sercodigo})",
                "label": ip.label_pt,
                "earliest_date": row[0] if row else None,
                "latest_date": row[1] if row else None,
                "rows": int(row[2]) if row else 0,
            }
        )
    td_row = conn.execute(
        "SELECT MIN(ref_date), MAX(ref_date), COUNT(*) FROM raw_tesouro"
    ).fetchone()
    series_freshness.append(
        {
            "source": "Tesouro Direto",
            "id": "raw_tesouro",
            "label": "Taxas e PUs oficiais (diário últimos 3a + semanal desde 2016)",
            "earliest_date": td_row[0] if td_row else None,
            "latest_date": td_row[1] if td_row else None,
            "rows": int(td_row[2]) if td_row else 0,
        }
    )

    db_size = settings.db_path.stat().st_size if settings.db_path.exists() else 0
    generated_at = datetime.now(UTC).strftime("%Y-%m-%d %H:%M UTC")
    summary_30s = build_summary_30s(latest_run, kpis, latest_scenarios)

    # Série normalizada base 100 para ativos de referência (últimos 252 DU)
    def _build_base100(cols: list[str]) -> dict[str, Any]:
        out: dict[str, Any] = {"dates": [], "series": {}}
        if daily_df.empty:
            return out
        tail_d = daily_df.tail(252).copy()
        out["dates"] = tail_d["ref_date"].tolist()
        for c in cols:
            if c in tail_d.columns:
                col_series = pd.to_numeric(tail_d[c], errors="coerce")
                first_valid = col_series.first_valid_index()
                if first_valid is not None:
                    base_val = float(col_series.loc[first_valid])
                    if base_val > 0:
                        norm = (col_series / base_val * 100.0).round(2)
                        out["series"][c] = [None if pd.isna(v) else float(v) for v in norm.tolist()]
        return out

    asset_base100 = _build_base100(["bvsp", "bova11", "smal11", "ivvb11", "imab11", "b5p211", "irfm11", "lftb11", "sp500"])
    externo_base100 = _build_base100([
        "gold_fut", "silver_fut", "copper_fut", "dbc", "dba",
        "soy_fut", "corn_fut", "coffee_fut", "sugar_fut", "fxi", "ezu", "eem", "emb", "qqq", "vt",
    ])

    # Síntese dos 5 scores externos compostos para Visão Executiva e relatório
    ext_score_specs = [
        ("us_growth_score", "Crescimento EUA", "Composto z-score (36m): Produção Industrial YoY, Varejo YoY, Payroll m/m e Desemprego invertido."),
        ("us_inflation_score", "Inflação EUA", "Composto z-score (36m): Core PCE YoY, Core CPI YoY, CPI Total YoY e Breakeven 5Y (TIPS)."),
        ("global_demand_score", "Demanda Global", "Composto z-score (36m): Cobre FMI/futuros YoY, Minério de Ferro FMI YoY, razão Cobre/Ouro, China (FXI) e Emergentes (EEM)."),
        ("gold_demand_score", "Demanda por Ouro", "Composto z-score (36m): juro real TIPS 10Y invertido, Dólar global invertido, Breakeven 5Y, VIX, spread High Yield, Ouro/Prata e GLD YoY."),
        ("agri_demand_score", "Demanda Agrária", "Composto z-score (36m): Índice Alimentos FMI YoY, ETF DBA YoY, Soja, Milho, Café e Açúcar futuros YoY."),
    ]
    external_scores: list[dict[str, Any]] = []
    for col_id, label_pt, tip_pt in ext_score_specs:
        val: float | None = None
        ref_m: str | None = None
        spark: list[float] = []
        if not monthly_df.empty and col_id in monthly_df.columns:
            s_ext = pd.to_numeric(monthly_df[col_id], errors="coerce").dropna()
            if not s_ext.empty:
                last_idx = s_ext.index[-1]
                val = round(float(s_ext.iloc[-1]), 3)
                ref_m = str(monthly_df.loc[last_idx, "ref_month"])
                spark = [round(float(v), 3) for v in s_ext.tail(18).tolist()]
        if val is None:
            reading = "sem dados"
        elif val >= 0.6:
            reading = "acima da média"
        elif val <= -0.6:
            reading = "abaixo da média"
        else:
            reading = "neutro"
        external_scores.append({
            "id": col_id,
            "label_pt": label_pt,
            "tooltip_pt": tip_pt,
            "ref_month": ref_m,
            "value": val,
            "reading": reading,
            "sparkline": spark,
        })

    # Síntese dos sinais da curva do Tesouro Direto usados nos cenários e ML
    td_signal_specs = [
        ("tesouro_be_2y", "Breakeven 2a", "% a.a.", "Inflação implícita (Fisher) de 2 anos entre Prefixado e IPCA+ bullet."),
        ("tesouro_be_focus_gap", "Breakeven 2a − Focus", "p.p.", "Descolamento entre inflação implícita de 2 anos e expectativa Focus (inclui prêmio de risco)."),
        ("tesouro_pre_selic_spread", "Pre 2a − Selic", "p.p.", "Inclinação curta frente à Selic meta: negativo sugere cortes; muito alto indica aperto/prêmio."),
        ("curve_slope_pre", "Inclinação Pre (L−C)", "p.p.", "Diferença entre o vértice prefixado mais longo e o mais curto."),
        ("tesouro_ipca_5y", "Juro Real 5a (IPCA+)", "% a.a.", "Taxa real constante de 5 anos interpolada na curva IPCA+ bullet."),
        ("tesouro_ipca_long_delta_3m", "Δ3m Juro Real Longo", "p.p.", "Abertura (+) ou fechamento (−) trimestral do juro real longo."),
        ("tesouro_br_us_spread_5y", "Pre 5a − Treasury 5Y", "p.p.", "Diferencial nominal entre a curva BR de 5 anos e o Treasury 5Y dos EUA (DGS5, fallback DGS10)."),
        ("tesouro_curve_stress_score", "Score Stress Curva TD", "z-score", "Média causal 36m de breakeven−Focus, juro real 5a, Δ3m real longo e spread BR−EUA."),
    ]
    tesouro_curve_signals: list[dict[str, Any]] = []
    for col_id, label_pt, unit_pt, tip_pt in td_signal_specs:
        val_t: float | None = None
        ref_t: str | None = None
        spark_t: list[float] = []
        if not monthly_df.empty and col_id in monthly_df.columns:
            s_td = pd.to_numeric(monthly_df[col_id], errors="coerce").dropna()
            if not s_td.empty:
                last_idx_t = s_td.index[-1]
                val_t = round(float(s_td.iloc[-1]), 3)
                ref_t = str(monthly_df.loc[last_idx_t, "ref_month"])
                spark_t = [round(float(v), 3) for v in s_td.tail(18).tolist()]
        if val_t is None:
            reading_t = "sem dados"
        elif col_id == "tesouro_curve_stress_score":
            reading_t = "stress elevado" if val_t >= 0.75 else ("alívio" if val_t <= -0.75 else "neutro")
        elif col_id == "tesouro_be_focus_gap":
            reading_t = "acima do Focus" if val_t >= 1.2 else ("abaixo do Focus" if val_t <= -0.5 else "alinhado")
        elif col_id == "tesouro_pre_selic_spread":
            reading_t = "aperto / prêmio" if val_t >= 2.0 else ("precifica cortes" if val_t <= -1.0 else "neutro")
        elif col_id == "tesouro_ipca_long_delta_3m":
            reading_t = "abertura forte" if val_t >= 0.6 else ("fechamento" if val_t <= -0.6 else "estável")
        else:
            reading_t = "monitorado"
        tesouro_curve_signals.append({
            "id": col_id,
            "label_pt": label_pt,
            "unit": unit_pt,
            "tooltip_pt": tip_pt,
            "ref_month": ref_t,
            "value": val_t,
            "reading": reading_t,
            "sparkline": spark_t,
        })

    # Grava arquivos JSON otimizados
    meta = {
        "generated_at": generated_at,
        "db_size_bytes": db_size,
        "db_size_mb": round(db_size / (1024 * 1024), 2),
        "latest_run": latest_run,
        "summary_30s": summary_30s,
        "total_runs": len(runs),
        "target_variables": [
            {"id": v, "label": TARGET_LABELS_PT[v], "unit": TARGET_UNITS[v]} for v in TARGET_VARIABLES
        ],
    }

    # Janela estendida de até 756 DU (~3 anos) reutilizada pelo panorama global e portfólio quantitativo
    daily_cov_df = query_df(
        conn,
        """
        SELECT * FROM (
            SELECT * FROM macro_panel_daily ORDER BY ref_date DESC LIMIT 756
        ) ORDER BY ref_date ASC
        """,
    )
    global_outlook = build_global_scenarios(daily_cov_df, monthly_df)
    rec = global_outlook["us_recession"]
    rec_overview = {
        "available": rec["available"],
        "prob_pct": rec["prob_pct"],
        "risk_level": rec["risk_level"],
        "signal_class": rec["signal_class"],
        "ref_month": rec["ref_month"],
        "summary": rec["summary"],
        "metrics": rec["metrics"],
        "disinversion_bonus_pp": rec.get("disinversion_bonus_pp", 0.0),
        "sparkline": rec.get("sparkline", []),
    }

    first_be_idx = next(
        (
            idx
            for idx, r in enumerate(monthly)
            if r.get("tesouro_be_2y") is not None or r.get("tesouro_be_5y") is not None
        ),
        None,
    )
    breakeven_history = (
        [
            {
                "ref_month": r["ref_month"],
                "tesouro_be_2y": r.get("tesouro_be_2y"),
                "tesouro_be_5y": r.get("tesouro_be_5y"),
                "tesouro_be_2y_comp": r.get("tesouro_be_2y_comp"),
                "tesouro_be_5y_comp": r.get("tesouro_be_5y_comp"),
                "focus_ipca_12m": r.get("focus_ipca_12m"),
                "ipca_12m": r.get("ipca_12m"),
                "tesouro_be_focus_gap": r.get("tesouro_be_focus_gap"),
            }
            for r in monthly[first_be_idx:]
        ]
        if first_be_idx is not None
        else []
    )

    _write_json(out_dir / "meta.json", meta)
    _write_json(out_dir / "overview.json", {
        "meta": meta,
        "kpis": kpis,
        "external_scores": external_scores,
        "us_recession": rec_overview,
        "global_regime": {
            "label": global_outlook["global_regime"]["label"],
            "summary": global_outlook["global_regime"]["summary"],
        },
        "regime_trajectory": [
            {
                "ref_month": r["ref_month"],
                "regime_label": r["regime_label"],
                "growth_score": r["regime_growth_score"],
                "inflation_score": r["regime_inflation_score"],
            }
            for r in monthly[-18:]
            if r.get("regime_growth_score") is not None and r.get("regime_inflation_score") is not None
        ],
        "breakeven_history": breakeven_history,
        "latest_scenarios": [s for s in latest_scenarios if s["horizon_du"] == 252],
        "latest_ml": [m for m in latest_ml if m["horizon_du"] == 252],
        "latest_bvar": [b for b in latest_bvar if b["horizon_du"] == 252],
    })
    _write_json(out_dir / "indicadores.json", {
        "monthly": monthly,
        "daily": daily,
        "tesouro_curves": tesouro_curves,
        "asset_base100": asset_base100,
        "externo_base100": externo_base100,
        "external_scores": external_scores,
    })
    _write_json(out_dir / "focus.json", {
        "annual": focus_annual,
        "top5": focus_top5,
        "selic_meetings": focus_selic_meetings,
        "cambio_monthly": focus_cambio_monthly,
        "revisions": focus_revisions,
    })
    _write_json(out_dir / "cenarios.json", {
        "latest_run": latest_run,
        "forecasts": latest_scenarios,
        "ml_forecasts": latest_ml,
        "bvar_forecasts": latest_bvar,
        "bvar_trajectories": latest_bvar_trajectories,
        "trajectories": latest_trajectories,
        "history_monthly": monthly[-36:],
        "history_daily": daily[-180:],
        "target_labels": TARGET_LABELS_PT,
        "global_outlook": global_outlook,
        "tesouro_curve_signals": tesouro_curve_signals,
    })
    _write_json(out_dir / "historico.json", {
        "runs": runs,
        "forecasts": history_forecasts,
        "realized": realized,
        "metrics": metrics,
        "ml_forecasts": ml_history,
        "ml_realized": ml_realized,
        "ml_metrics": ml_metrics,
        "bvar_forecasts": bvar_history,
        "bvar_realized": bvar_realized,
        "bvar_metrics": bvar_metrics,
        "target_labels": TARGET_LABELS_PT,
        "monthly_actuals": [
            {
                "ref_date": r["ref_date"],
                "ipca_12m": r.get("ipca_12m"),
                "selic_meta": r.get("selic_meta"),
                "ptax_venda": r.get("ptax_venda"),
                "ibcbr_sa": r.get("ibcbr_sa"),
                "dbgg_pib": r.get("dbgg_pib"),
                "bvsp": r.get("bvsp"),
            }
            for r in monthly
        ],
    })
    _write_json(out_dir / "metodologia.json", {
        "meta": meta,
        "pipeline_runs": pipeline_runs,
        "series_freshness": series_freshness,
        "catalog": {
            "sgs": [s.__dict__ for s in SGS_SERIES],
            "focus": [f.__dict__ for f in FOCUS_ENDPOINTS],
            "fred": [fr.__dict__ for fr in FRED_SERIES],
            "ipeadata": [ip.__dict__ for ip in IPEADATA_SERIES],
            "yfinance": [m.__dict__ for m in MARKET_TICKERS],
        },
    })

    # Portfólio quantitativo (usa até 756 DU para covariância empírica mais estável)
    portfolio_data = build_portfolio_analysis(
        conn=conn,
        latest_run=latest_run,
        latest_scenarios=latest_scenarios,
        latest_ml=latest_ml,
        latest_bvar=latest_bvar,
        monthly_df=monthly_df,
        daily_df=daily_cov_df,
        global_outlook=global_outlook,
    )
    _write_json(out_dir / "portfolio.json", portfolio_data)

    # Calculadora TS-MAD (até 10 anos de retornos mensais: ~2650 DU de pregões)
    daily_calc_df = query_df(
        conn,
        """
        SELECT * FROM (
            SELECT * FROM macro_panel_daily ORDER BY ref_date DESC LIMIT 2650
        ) ORDER BY ref_date ASC
        """,
    )
    calculadora_data = build_calculator_data(daily_df=daily_calc_df, monthly_df=monthly_df)
    _write_json(out_dir / "calculadora.json", calculadora_data)

    tesouro_direto_data = build_tesouro_direto_data(
        conn,
        latest_scenarios=latest_scenarios,
        monthly_df=monthly_df,
    )
    _write_json(out_dir / "tesouro_direto.json", tesouro_direto_data)

    report_md = generate_markdown_report(
        conn,
        settings,
        latest_run,
        kpis,
        latest_scenarios,
        metrics,
        latest_ml,
        latest_bvar,
        portfolio_data,
        external_scores,
        global_outlook,
        tesouro_curve_signals,
    )
    (out_dir / "report_latest.md").write_text(report_md, encoding="utf-8")

    return {"meta": meta, "report_path": str(out_dir / "report_latest.md"), "data_dir": str(out_dir)}
