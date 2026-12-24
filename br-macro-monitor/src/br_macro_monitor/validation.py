"""Reconciliação sistemática Previsto × Real e cálculo de métricas de validação."""

from __future__ import annotations

import math
import sqlite3
from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from br_macro_monitor.db import query_df, utc_now_iso


def _lookup_realized(
    conn: sqlite3.Connection,
    target_var: str,
    target_date_iso: str,
    *,
    max_lag_days: int = 45,
) -> tuple[float | None, str | None]:
    """Busca o primeiro valor realizado disponível na janela ao redor de target_date."""
    if target_var == "bvsp":
        row = conn.execute(
            """
            SELECT ref_date, COALESCE(adj_close, close) AS val
            FROM raw_market
            WHERE ticker = '^BVSP' AND ref_date >= ? AND ref_date <= date(?, '+15 day')
            ORDER BY ref_date ASC
            LIMIT 1
            """,
            (target_date_iso, target_date_iso),
        ).fetchone()
        if row and row["val"] is not None:
            return float(row["val"]), str(row["ref_date"])
        # Fallback: última observação antes da data alvo se muito recente
        row = conn.execute(
            """
            SELECT ref_date, COALESCE(adj_close, close) AS val
            FROM raw_market
            WHERE ticker = '^BVSP' AND ref_date <= ? AND ref_date >= date(?, '-10 day')
            ORDER BY ref_date DESC
            LIMIT 1
            """,
            (target_date_iso, target_date_iso),
        ).fetchone()
        return (float(row["val"]), str(row["ref_date"])) if (row and row["val"] is not None) else (None, None)

    # Demais variáveis vivem em raw_sgs
    row = conn.execute(
        """
        SELECT ref_date, value
        FROM raw_sgs
        WHERE series_name = ? AND value IS NOT NULL
          AND ref_date >= date(?, '-5 day')
          AND ref_date <= date(?, ?)
        ORDER BY ABS(julianday(ref_date) - julianday(?)) ASC
        LIMIT 1
        """,
        (target_var, target_date_iso, target_date_iso, f"+{max_lag_days} day", target_date_iso),
    ).fetchone()
    if row and row["value"] is not None:
        return float(row["value"]), str(row["ref_date"])
    return None, None


def _lookup_naive_ref(conn: sqlite3.Connection, target_var: str, as_of_date_iso: str) -> float | None:
    """Último valor conhecido exatamente na data da previsão (benchmark Random Walk)."""
    if target_var == "bvsp":
        row = conn.execute(
            """
            SELECT COALESCE(adj_close, close) AS val
            FROM raw_market
            WHERE ticker = '^BVSP' AND ref_date <= ?
            ORDER BY ref_date DESC
            LIMIT 1
            """,
            (as_of_date_iso,),
        ).fetchone()
        return float(row["val"]) if row and row["val"] is not None else None

    row = conn.execute(
        """
        SELECT value
        FROM raw_sgs
        WHERE series_name = ? AND ref_date <= ? AND value IS NOT NULL
        ORDER BY ref_date DESC
        LIMIT 1
        """,
        (target_var, as_of_date_iso),
    ).fetchone()
    return float(row["value"]) if row and row["value"] is not None else None


def reconcile_scenarios(conn: sqlite3.Connection, *, today: date | None = None) -> int:
    """Popula/atualiza `scenario_realized` com erros, cobertura de bandas e cenário mais próximo."""
    ref_today = (today or date.today()).isoformat()
    now_iso = utc_now_iso()

    df = query_df(
        conn,
        """
        SELECT f.run_id, r.as_of_date, f.target_variable, f.horizon_du, f.target_date,
               f.scenario, f.probability, f.point_forecast, f.lower_80, f.upper_80,
               f.lower_95, f.upper_95, f.focus_median_ref
        FROM scenario_forecasts f
        JOIN forecast_runs r ON r.run_id = f.run_id
        ORDER BY f.run_id, f.target_variable, f.horizon_du
        """,
    )
    if df.empty:
        return 0

    rows_to_upsert: list[tuple[Any, ...]] = []
    for (run_id, target_var, horizon_du), grp in df.groupby(["run_id", "target_variable", "horizon_du"]):
        target_dt = str(grp["target_date"].iloc[0])
        if target_dt > ref_today:
            status = "pendente"
            realized_val, realized_dt = None, None
        else:
            realized_val, realized_dt = _lookup_realized(conn, str(target_var), target_dt)
            status = "fechado" if realized_val is not None else "em_andamento"

        closest_sc: str | None = None
        if realized_val is not None:
            best_err = float("inf")
            for rec in grp.to_dict(orient="records"):
                err = abs(realized_val - float(rec["point_forecast"]))
                if err < best_err:
                    best_err = err
                    closest_sc = str(rec["scenario"])

        for rec in grp.to_dict(orient="records"):
            sc = str(rec["scenario"])
            fval = float(rec["point_forecast"])
            l80, u80 = float(rec["lower_80"]), float(rec["upper_80"])
            l95, u95 = float(rec["lower_95"]), float(rec["upper_95"])
            focus_ref = float(rec["focus_median_ref"]) if pd.notna(rec["focus_median_ref"]) else None

            signed_err: float | None
            abs_err: float | None
            sq_err: float | None
            pct_err: float | None
            in_80: int | None
            in_95: int | None
            if realized_val is not None:
                signed_err = fval - realized_val
                abs_err = abs(signed_err)
                sq_err = signed_err ** 2
                pct_err = (abs_err / abs(realized_val) * 100.0) if abs(realized_val) > 1e-9 else None
                in_80 = 1 if l80 <= realized_val <= u80 else 0
                in_95 = 1 if l95 <= realized_val <= u95 else 0
                closest_flag = 1 if sc == closest_sc else 0
            else:
                signed_err = abs_err = sq_err = pct_err = None
                in_80 = in_95 = None
                closest_flag = 0

            rows_to_upsert.append(
                (
                    str(run_id),
                    str(target_var),
                    int(str(horizon_du)),
                    target_dt,
                    sc,
                    fval,
                    l80,
                    u80,
                    l95,
                    u95,
                    focus_ref,
                    realized_val,
                    realized_dt,
                    abs_err,
                    sq_err,
                    pct_err,
                    signed_err,
                    in_80,
                    in_95,
                    closest_flag,
                    status,
                    now_iso,
                )
            )

    conn.executemany(
        """
        INSERT INTO scenario_realized (
            run_id, target_variable, horizon_du, target_date, scenario,
            forecast_value, lower_80, upper_80, lower_95, upper_95,
            focus_ref_value, realized_value, realized_date, abs_error, sq_error,
            pct_error, signed_error, inside_80, inside_95, closest_scenario_flag,
            status, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, target_variable, horizon_du, scenario) DO UPDATE SET
            realized_value = excluded.realized_value,
            realized_date = excluded.realized_date,
            abs_error = excluded.abs_error,
            sq_error = excluded.sq_error,
            pct_error = excluded.pct_error,
            signed_error = excluded.signed_error,
            inside_80 = excluded.inside_80,
            inside_95 = excluded.inside_95,
            closest_scenario_flag = excluded.closest_scenario_flag,
            status = excluded.status,
            updated_at = excluded.updated_at
        """,
        rows_to_upsert,
    )
    conn.commit()
    return len(rows_to_upsert)


def compute_validation_metrics(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """Calcula métricas de erro, cobertura, hit rate, Brier score e skill vs Focus/Naive."""
    df = query_df(
        conn,
        """
        SELECT sr.*, r.run_type, r.as_of_date, f.probability
        FROM scenario_realized sr
        JOIN forecast_runs r ON r.run_id = sr.run_id
        JOIN scenario_forecasts f
          ON f.run_id = sr.run_id
         AND f.target_variable = sr.target_variable
         AND f.horizon_du = sr.horizon_du
         AND f.scenario = sr.scenario
        WHERE sr.status = 'fechado' AND sr.realized_value IS NOT NULL
        """,
    )
    now_iso = utc_now_iso()
    conn.execute("DELETE FROM validation_metrics")
    if df.empty:
        conn.commit()
        return []

    results: list[dict[str, Any]] = []
    # Avalia separadamente: 'all', 'live', 'backfill_walk_forward'
    for scope in ("all", "live", "backfill_walk_forward"):
        sub_scope = df if scope == "all" else df[df["run_type"] == scope]
        if sub_scope.empty:
            continue
        for (target_var, horizon_du), grp in sub_scope.groupby(["target_variable", "horizon_du"]):
            base_grp = grp[grp["scenario"] == "base"].copy()
            if base_grp.empty:
                continue

            abs_errs = base_grp["abs_error"].astype(float).to_numpy()
            sq_errs = base_grp["sq_error"].astype(float).to_numpy()
            signed_errs = base_grp["signed_error"].astype(float).to_numpy()
            pct_vals = pd.to_numeric(base_grp["pct_error"], errors="coerce").dropna().to_numpy()

            mae = float(np.mean(abs_errs))
            rmse = float(math.sqrt(np.mean(sq_errs)))
            mape = float(np.mean(pct_vals)) if len(pct_vals) else None
            bias = float(np.mean(signed_errs))
            cov_80 = float(base_grp["inside_80"].astype(float).mean() * 100.0)
            cov_95 = float(base_grp["inside_95"].astype(float).mean() * 100.0)

            # Hit rate direcional e Naive benchmark
            naive_errs: list[float] = []
            dir_hits: list[int] = []
            focus_errs: list[float] = []
            base_errs_for_focus: list[float] = []

            for rec in base_grp.to_dict(orient="records"):
                naive = _lookup_naive_ref(conn, str(target_var), str(rec["as_of_date"]))
                real_v = float(rec["realized_value"])
                f_v = float(rec["forecast_value"])
                if naive is not None:
                    naive_errs.append(abs(real_v - naive))
                    pred_dir = np.sign(f_v - naive)
                    real_dir = np.sign(real_v - naive)
                    dir_hits.append(1 if pred_dir == real_dir else 0)
                if rec.get("focus_ref_value") is not None and pd.notna(rec["focus_ref_value"]):
                    focus_errs.append(abs(real_v - float(rec["focus_ref_value"])))
                    base_errs_for_focus.append(abs(real_v - f_v))

            mae_naive = float(np.mean(naive_errs)) if naive_errs else None
            mae_focus = float(np.mean(focus_errs)) if focus_errs else None
            hit_rate = float(np.mean(dir_hits) * 100.0) if dir_hits else None

            skill_naive = (
                float(1.0 - (mae / mae_naive)) if (mae_naive is not None and mae_naive > 1e-9) else None
            )
            skill_focus = (
                float(1.0 - (float(np.mean(base_errs_for_focus)) / mae_focus))
                if (mae_focus is not None and mae_focus > 1e-9 and base_errs_for_focus)
                else None
            )

            # Brier score multiclasse comparando probabilidade atribuída vs cenário mais próximo realizado
            brier_vals: list[float] = []
            for _, run_grp in grp.groupby("run_id"):
                s = sum(
                    (float(r["probability"]) - float(r["closest_scenario_flag"])) ** 2
                    for r in run_grp.to_dict(orient="records")
                )
                brier_vals.append(s)
            brier = float(np.mean(brier_vals)) if brier_vals else None

            row_dict = {
                "computed_at": now_iso,
                "run_type": scope,
                "target_variable": str(target_var),
                "horizon_du": int(str(horizon_du)),
                "n_obs": int(len(base_grp)),
                "mae": round(mae, 4),
                "rmse": round(rmse, 4),
                "mape": round(mape, 2) if mape is not None else None,
                "bias": round(bias, 4),
                "hit_rate": round(hit_rate, 1) if hit_rate is not None else None,
                "cov_80": round(cov_80, 1),
                "cov_95": round(cov_95, 1),
                "brier_or_rps": round(brier, 4) if brier is not None else None,
                "mae_focus_ref": round(mae_focus, 4) if mae_focus is not None else None,
                "mae_naive_ref": round(mae_naive, 4) if mae_naive is not None else None,
                "skill_vs_focus": round(skill_focus, 4) if skill_focus is not None else None,
                "skill_vs_naive": round(skill_naive, 4) if skill_naive is not None else None,
            }
            results.append(row_dict)

    conn.executemany(
        """
        INSERT INTO validation_metrics (
            computed_at, run_type, target_variable, horizon_du, n_obs,
            mae, rmse, mape, bias, hit_rate, cov_80, cov_95, brier_or_rps,
            mae_focus_ref, mae_naive_ref, skill_vs_focus, skill_vs_naive
        ) VALUES (
            :computed_at, :run_type, :target_variable, :horizon_du, :n_obs,
            :mae, :rmse, :mape, :bias, :hit_rate, :cov_80, :cov_95, :brier_or_rps,
            :mae_focus_ref, :mae_naive_ref, :skill_vs_focus, :skill_vs_naive
        )
        """,
        results,
    )
    conn.commit()
    return results


def reconcile_ml_forecasts(conn: sqlite3.Connection, *, today: date | None = None) -> int:
    """Reconcilia `ml_forecasts` contra valores realizados e popula `ml_realized`."""
    ref_today = (today or date.today()).isoformat()
    now_iso = utc_now_iso()
    df = query_df(
        conn,
        """
        SELECT run_id, target_variable, horizon_du, target_date,
               point_forecast, lower_80, upper_80, lower_95, upper_95
        FROM ml_forecasts
        ORDER BY run_id, target_variable, horizon_du
        """,
    )
    if df.empty:
        return 0

    rows_to_upsert: list[tuple[Any, ...]] = []
    for rec in df.to_dict(orient="records"):
        target_var = str(rec["target_variable"])
        target_dt = str(rec["target_date"])
        fval = float(rec["point_forecast"])
        l80, u80 = float(rec["lower_80"]), float(rec["upper_80"])
        l95, u95 = float(rec["lower_95"]), float(rec["upper_95"])

        if target_dt > ref_today:
            status = "pendente"
            realized_val: float | None = None
            realized_dt: str | None = None
        else:
            realized_val, realized_dt = _lookup_realized(conn, target_var, target_dt)
            status = "fechado" if realized_val is not None else "em_andamento"

        signed_err: float | None
        abs_err: float | None
        sq_err: float | None
        pct_err: float | None
        in_80: int | None
        in_95: int | None
        if realized_val is not None:
            signed_err = fval - realized_val
            abs_err = abs(signed_err)
            sq_err = signed_err**2
            pct_err = (abs_err / abs(realized_val) * 100.0) if abs(realized_val) > 1e-9 else None
            in_80 = 1 if l80 <= realized_val <= u80 else 0
            in_95 = 1 if l95 <= realized_val <= u95 else 0
        else:
            signed_err = abs_err = sq_err = pct_err = None
            in_80 = in_95 = None

        rows_to_upsert.append(
            (
                str(rec["run_id"]),
                target_var,
                int(str(rec["horizon_du"])),
                target_dt,
                fval,
                l80,
                u80,
                l95,
                u95,
                realized_val,
                realized_dt,
                abs_err,
                sq_err,
                pct_err,
                signed_err,
                in_80,
                in_95,
                status,
                now_iso,
            )
        )

    conn.executemany(
        """
        INSERT INTO ml_realized (
            run_id, target_variable, horizon_du, target_date,
            forecast_value, lower_80, upper_80, lower_95, upper_95,
            realized_value, realized_date, abs_error, sq_error,
            pct_error, signed_error, inside_80, inside_95, status, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, target_variable, horizon_du) DO UPDATE SET
            forecast_value = excluded.forecast_value,
            lower_80 = excluded.lower_80,
            upper_80 = excluded.upper_80,
            lower_95 = excluded.lower_95,
            upper_95 = excluded.upper_95,
            realized_value = excluded.realized_value,
            realized_date = excluded.realized_date,
            abs_error = excluded.abs_error,
            sq_error = excluded.sq_error,
            pct_error = excluded.pct_error,
            signed_error = excluded.signed_error,
            inside_80 = excluded.inside_80,
            inside_95 = excluded.inside_95,
            status = excluded.status,
            updated_at = excluded.updated_at
        """,
        rows_to_upsert,
    )
    conn.commit()
    return len(rows_to_upsert)


def compute_ml_validation_metrics(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """Calcula métricas fora da amostra (MAE, RMSE, viés, cobertura e skill vs naive) do ML."""
    df = query_df(
        conn,
        """
        SELECT mr.*, r.run_type, r.as_of_date
        FROM ml_realized mr
        JOIN forecast_runs r ON r.run_id = mr.run_id
        WHERE mr.status = 'fechado' AND mr.realized_value IS NOT NULL
        """,
    )
    now_iso = utc_now_iso()
    conn.execute("DELETE FROM ml_validation_metrics")
    if df.empty:
        conn.commit()
        return []

    results: list[dict[str, Any]] = []
    for scope in ("all", "live", "backfill_walk_forward"):
        sub_scope = df if scope == "all" else df[df["run_type"] == scope]
        if sub_scope.empty:
            continue
        for (target_var, horizon_du), grp in sub_scope.groupby(["target_variable", "horizon_du"]):
            abs_errs = grp["abs_error"].astype(float).to_numpy()
            sq_errs = grp["sq_error"].astype(float).to_numpy()
            signed_errs = grp["signed_error"].astype(float).to_numpy()
            pct_vals = pd.to_numeric(grp["pct_error"], errors="coerce").dropna().to_numpy()

            mae = float(np.mean(abs_errs))
            rmse = float(math.sqrt(np.mean(sq_errs)))
            mape = float(np.mean(pct_vals)) if len(pct_vals) else None
            bias = float(np.mean(signed_errs))
            cov_80 = float(grp["inside_80"].astype(float).mean() * 100.0)
            cov_95 = float(grp["inside_95"].astype(float).mean() * 100.0)

            naive_errs: list[float] = []
            dir_hits: list[int] = []
            for rec in grp.to_dict(orient="records"):
                naive = _lookup_naive_ref(conn, str(target_var), str(rec["as_of_date"]))
                if naive is not None:
                    real_v = float(rec["realized_value"])
                    f_v = float(rec["forecast_value"])
                    naive_errs.append(abs(real_v - naive))
                    dir_hits.append(1 if np.sign(f_v - naive) == np.sign(real_v - naive) else 0)

            mae_naive = float(np.mean(naive_errs)) if naive_errs else None
            hit_rate = float(np.mean(dir_hits) * 100.0) if dir_hits else None
            skill_naive = (
                float(1.0 - (mae / mae_naive)) if (mae_naive is not None and mae_naive > 1e-9) else None
            )

            results.append(
                {
                    "computed_at": now_iso,
                    "run_type": scope,
                    "target_variable": str(target_var),
                    "horizon_du": int(str(horizon_du)),
                    "n_obs": int(len(grp)),
                    "mae": round(mae, 4),
                    "rmse": round(rmse, 4),
                    "mape": round(mape, 2) if mape is not None else None,
                    "bias": round(bias, 4),
                    "hit_rate": round(hit_rate, 1) if hit_rate is not None else None,
                    "cov_80": round(cov_80, 1),
                    "cov_95": round(cov_95, 1),
                    "mae_naive_ref": round(mae_naive, 4) if mae_naive is not None else None,
                    "skill_vs_naive": round(skill_naive, 4) if skill_naive is not None else None,
                }
            )

    conn.executemany(
        """
        INSERT INTO ml_validation_metrics (
            computed_at, run_type, target_variable, horizon_du, n_obs,
            mae, rmse, mape, bias, hit_rate, cov_80, cov_95, mae_naive_ref, skill_vs_naive
        ) VALUES (
            :computed_at, :run_type, :target_variable, :horizon_du, :n_obs,
            :mae, :rmse, :mape, :bias, :hit_rate, :cov_80, :cov_95, :mae_naive_ref, :skill_vs_naive
        )
        """,
        results,
    )
    conn.commit()
    return results


def _reconcile_point_table(
    conn: sqlite3.Connection,
    *,
    src_table: str,
    dst_table: str,
    today: date | None = None,
) -> int:
    """Reconcilia previsões pontuais com intervalos (80%/95%) contra valores realizados."""
    ref_today = (today or date.today()).isoformat()
    now_iso = utc_now_iso()
    df = query_df(
        conn,
        f"""
        SELECT run_id, target_variable, horizon_du, target_date,
               point_forecast, lower_80, upper_80, lower_95, upper_95
        FROM {src_table}
        ORDER BY run_id, target_variable, horizon_du
        """,
    )
    if df.empty:
        return 0

    rows_to_upsert: list[tuple[Any, ...]] = []
    for rec in df.to_dict(orient="records"):
        target_var = str(rec["target_variable"])
        target_dt = str(rec["target_date"])
        fval = float(rec["point_forecast"])
        l80, u80 = float(rec["lower_80"]), float(rec["upper_80"])
        l95, u95 = float(rec["lower_95"]), float(rec["upper_95"])

        if target_dt > ref_today:
            status = "pendente"
            realized_val: float | None = None
            realized_dt: str | None = None
        else:
            realized_val, realized_dt = _lookup_realized(conn, target_var, target_dt)
            status = "fechado" if realized_val is not None else "em_andamento"

        signed_err: float | None
        abs_err: float | None
        sq_err: float | None
        pct_err: float | None
        in_80: int | None
        in_95: int | None
        if realized_val is not None:
            signed_err = fval - realized_val
            abs_err = abs(signed_err)
            sq_err = signed_err**2
            pct_err = (abs_err / abs(realized_val) * 100.0) if abs(realized_val) > 1e-9 else None
            in_80 = 1 if l80 <= realized_val <= u80 else 0
            in_95 = 1 if l95 <= realized_val <= u95 else 0
        else:
            signed_err = abs_err = sq_err = pct_err = None
            in_80 = in_95 = None

        rows_to_upsert.append(
            (
                str(rec["run_id"]),
                target_var,
                int(str(rec["horizon_du"])),
                target_dt,
                fval,
                l80,
                u80,
                l95,
                u95,
                realized_val,
                realized_dt,
                abs_err,
                sq_err,
                pct_err,
                signed_err,
                in_80,
                in_95,
                status,
                now_iso,
            )
        )

    conn.executemany(
        f"""
        INSERT INTO {dst_table} (
            run_id, target_variable, horizon_du, target_date,
            forecast_value, lower_80, upper_80, lower_95, upper_95,
            realized_value, realized_date, abs_error, sq_error,
            pct_error, signed_error, inside_80, inside_95, status, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, target_variable, horizon_du) DO UPDATE SET
            forecast_value = excluded.forecast_value,
            lower_80 = excluded.lower_80,
            upper_80 = excluded.upper_80,
            lower_95 = excluded.lower_95,
            upper_95 = excluded.upper_95,
            realized_value = excluded.realized_value,
            realized_date = excluded.realized_date,
            abs_error = excluded.abs_error,
            sq_error = excluded.sq_error,
            pct_error = excluded.pct_error,
            signed_error = excluded.signed_error,
            inside_80 = excluded.inside_80,
            inside_95 = excluded.inside_95,
            status = excluded.status,
            updated_at = excluded.updated_at
        """,
        rows_to_upsert,
    )
    conn.commit()
    return len(rows_to_upsert)


def _compute_point_metrics(
    conn: sqlite3.Connection,
    *,
    realized_table: str,
    metrics_table: str,
) -> list[dict[str, Any]]:
    df = query_df(
        conn,
        f"""
        SELECT mr.*, r.run_type, r.as_of_date
        FROM {realized_table} mr
        JOIN forecast_runs r ON r.run_id = mr.run_id
        WHERE mr.status = 'fechado' AND mr.realized_value IS NOT NULL
        """,
    )
    now_iso = utc_now_iso()
    conn.execute(f"DELETE FROM {metrics_table}")
    if df.empty:
        conn.commit()
        return []

    results: list[dict[str, Any]] = []
    for scope in ("all", "live", "backfill_walk_forward"):
        sub_scope = df if scope == "all" else df[df["run_type"] == scope]
        if sub_scope.empty:
            continue
        for (target_var, horizon_du), grp in sub_scope.groupby(["target_variable", "horizon_du"]):
            abs_errs = grp["abs_error"].astype(float).to_numpy()
            sq_errs = grp["sq_error"].astype(float).to_numpy()
            signed_errs = grp["signed_error"].astype(float).to_numpy()
            pct_vals = pd.to_numeric(grp["pct_error"], errors="coerce").dropna().to_numpy()

            mae = float(np.mean(abs_errs))
            rmse = float(math.sqrt(np.mean(sq_errs)))
            mape = float(np.mean(pct_vals)) if len(pct_vals) else None
            bias = float(np.mean(signed_errs))
            cov_80 = float(grp["inside_80"].astype(float).mean() * 100.0)
            cov_95 = float(grp["inside_95"].astype(float).mean() * 100.0)

            naive_errs: list[float] = []
            dir_hits: list[int] = []
            for rec in grp.to_dict(orient="records"):
                naive = _lookup_naive_ref(conn, str(target_var), str(rec["as_of_date"]))
                if naive is not None:
                    real_v = float(rec["realized_value"])
                    f_v = float(rec["forecast_value"])
                    naive_errs.append(abs(real_v - naive))
                    dir_hits.append(1 if np.sign(f_v - naive) == np.sign(real_v - naive) else 0)

            mae_naive = float(np.mean(naive_errs)) if naive_errs else None
            hit_rate = float(np.mean(dir_hits) * 100.0) if dir_hits else None
            skill_naive = (
                float(1.0 - (mae / mae_naive)) if (mae_naive is not None and mae_naive > 1e-9) else None
            )

            results.append(
                {
                    "computed_at": now_iso,
                    "run_type": scope,
                    "target_variable": str(target_var),
                    "horizon_du": int(str(horizon_du)),
                    "n_obs": int(len(grp)),
                    "mae": round(mae, 4),
                    "rmse": round(rmse, 4),
                    "mape": round(mape, 2) if mape is not None else None,
                    "bias": round(bias, 4),
                    "hit_rate": round(hit_rate, 1) if hit_rate is not None else None,
                    "cov_80": round(cov_80, 1),
                    "cov_95": round(cov_95, 1),
                    "mae_naive_ref": round(mae_naive, 4) if mae_naive is not None else None,
                    "skill_vs_naive": round(skill_naive, 4) if skill_naive is not None else None,
                }
            )

    conn.executemany(
        f"""
        INSERT INTO {metrics_table} (
            computed_at, run_type, target_variable, horizon_du, n_obs,
            mae, rmse, mape, bias, hit_rate, cov_80, cov_95, mae_naive_ref, skill_vs_naive
        ) VALUES (
            :computed_at, :run_type, :target_variable, :horizon_du, :n_obs,
            :mae, :rmse, :mape, :bias, :hit_rate, :cov_80, :cov_95, :mae_naive_ref, :skill_vs_naive
        )
        """,
        results,
    )
    conn.commit()
    return results


def reconcile_bvar_forecasts(conn: sqlite3.Connection, *, today: date | None = None) -> int:
    """Reconcilia `bvar_forecasts` contra valores realizados e popula `bvar_realized`."""
    return _reconcile_point_table(
        conn, src_table="bvar_forecasts", dst_table="bvar_realized", today=today
    )


def compute_bvar_validation_metrics(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """Calcula métricas fora da amostra do BVAR (Minnesota prior)."""
    return _compute_point_metrics(
        conn, realized_table="bvar_realized", metrics_table="bvar_validation_metrics"
    )


def validate_all(conn: sqlite3.Connection, *, today: date | None = None) -> dict[str, Any]:
    reconciled = reconcile_scenarios(conn, today=today)
    metrics = compute_validation_metrics(conn)
    ml_reconciled = reconcile_ml_forecasts(conn, today=today)
    ml_metrics = compute_ml_validation_metrics(conn)
    bvar_reconciled = reconcile_bvar_forecasts(conn, today=today)
    bvar_metrics = compute_bvar_validation_metrics(conn)
    return {
        "rows_reconciled": reconciled,
        "metrics_computed": len(metrics),
        "ml_rows_reconciled": ml_reconciled,
        "ml_metrics_computed": len(ml_metrics),
        "bvar_rows_reconciled": bvar_reconciled,
        "bvar_metrics_computed": len(bvar_metrics),
    }
