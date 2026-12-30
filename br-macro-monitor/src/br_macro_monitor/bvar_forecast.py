"""Bayesian VAR (BVAR) com Minnesota prior conjugado e simulação posterior Monte Carlo."""

from __future__ import annotations

import json
import math
import sqlite3
from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from br_macro_monitor.config import TARGET_VARIABLES, RunType, Settings
from br_macro_monitor.db import utc_now_iso

# Séries estritamente positivas modeladas em 100 * Δlog(y); demais em Δy (p.p.).
LOG_DIFF_VARS: frozenset[str] = frozenset({"ptax_venda", "ibcbr_sa", "bvsp"})

# Grade de tightness (lambda) do Minnesota prior (menor = mais encolhimento ao passeio aleatório).
LAMBDA_GRID: tuple[float, ...] = (0.05, 0.1, 0.2, 0.5, 1.0)
LAG_DECAY = 1.0
MIN_ROWS_FOR_BVAR = 30
MIN_TRAIN_CV = 20
N_POSTERIOR_DRAWS = 300
RNG_SEED = 20261224


def _add_business_days(start: date, n_du: int) -> date:
    cur = pd.Timestamp(start) + pd.offsets.BDay(n_du)
    return cur.date()


def _apply_sanity_floor(target_var: str, value: float) -> float:
    if target_var == "ipca_12m":
        return max(0.5, value)
    if target_var == "selic_meta":
        return max(2.0, value)
    return max(0.1, value)


def _estimate_ar1_scales(y_diff: np.ndarray) -> np.ndarray:
    """Estima desvio-padrão residual AR(1) por série dentro da janela de treino (Minnesota prior)."""
    k = y_diff.shape[1]
    scales = np.empty(k, dtype=float)
    for i in range(k):
        col = y_diff[:, i]
        if col.size >= 8:
            y_lag = col[:-1]
            y_cur = col[1:]
            x_ar = np.column_stack([np.ones(y_lag.size), y_lag])
            beta, *_ = np.linalg.lstsq(x_ar, y_cur, rcond=None)
            resid = y_cur - x_ar @ beta
            sd = float(np.std(resid, ddof=min(2, max(0, resid.size - 1))))
        else:
            sd = float(np.std(col))
        if not np.isfinite(sd) or sd <= 1e-6:
            col_sd = float(np.std(col))
            sd = col_sd if (np.isfinite(col_sd) and col_sd > 1e-6) else 0.25
        scales[i] = sd
    return scales


def _build_lag_matrices(y_diff: np.ndarray, lags: int) -> tuple[np.ndarray, np.ndarray]:
    """Constrói matrizes de regressão X (intercepto + p lags) e resposta Y."""
    t_len, k = y_diff.shape
    t_eff = t_len - lags
    y_mat = y_diff[lags:, :]
    x_blocks: list[np.ndarray] = [np.ones((t_eff, 1), dtype=float)]
    for lag in range(1, lags + 1):
        x_blocks.append(y_diff[lags - lag : t_len - lag, :])
    x_mat = np.hstack(x_blocks)
    return x_mat, y_mat


def _build_minnesota_dummies(
    scales: np.ndarray,
    lags: int,
    lam: float,
    decay: float = LAG_DECAY,
) -> tuple[np.ndarray, np.ndarray]:
    """Observações dummy do Minnesota prior (Bañbura, Giannone & Reichlin, 2010) para Δy."""
    k = scales.size
    m = 1 + k * lags

    # Bloco 1: encolhimento de coeficientes de defasagem para 0 (random walk em nível)
    xd_lags = np.zeros((k * lags, m), dtype=float)
    yd_lags = np.zeros((k * lags, k), dtype=float)
    for lag in range(1, lags + 1):
        row0 = (lag - 1) * k
        col0 = 1 + (lag - 1) * k
        factor = (lag**decay) / lam
        for i in range(k):
            xd_lags[row0 + i, col0 + i] = scales[i] * factor

    # Bloco 2: prior fraco sobre a covariância dos choques (Inverse-Wishart)
    xd_iw = np.zeros((k, m), dtype=float)
    yd_iw = np.diag(scales)

    # Bloco 3: regularização mínima no intercepto (garante inversibilidade numérica)
    xd_int = np.zeros((1, m), dtype=float)
    xd_int[0, 0] = 1e-3
    yd_int = np.zeros((1, k), dtype=float)

    x_d = np.vstack([xd_lags, xd_iw, xd_int])
    y_d = np.vstack([yd_lags, yd_iw, yd_int])
    return x_d, y_d


def _fit_bvar_posterior(
    y_diff: np.ndarray,
    lags: int,
    lam: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, float]:
    """Retorna posterior conjugada NIW: (B_post, V_post, S_post, nu_post)."""
    t_len, k = y_diff.shape
    scales = _estimate_ar1_scales(y_diff)
    x_mat, y_mat = _build_lag_matrices(y_diff, lags)
    x_d, y_d = _build_minnesota_dummies(scales, lags, lam)

    x_aug = np.vstack([x_mat, x_d])
    y_aug = np.vstack([y_mat, y_d])

    xtx = x_aug.T @ x_aug
    xtx = xtx + 1e-8 * np.eye(xtx.shape[0], dtype=float)
    v_post = np.linalg.inv(xtx)
    b_post = v_post @ (x_aug.T @ y_aug)
    resid = y_aug - x_aug @ b_post
    s_post = resid.T @ resid
    s_post = 0.5 * (s_post + s_post.T) + 1e-8 * np.eye(k, dtype=float)

    t_eff = t_len - lags
    nu_post = float(t_eff + k + 2)
    return b_post, v_post, s_post, nu_post


def _forecast_mean_path(
    y_diff: np.ndarray,
    b_coef: np.ndarray,
    lags: int,
    steps: int,
) -> np.ndarray:
    """Projeta trajetória média (sem choques) iterando o sistema VAR passo a passo."""
    k = y_diff.shape[1]
    hist = list(y_diff[-lags:, :])
    preds = np.empty((steps, k), dtype=float)
    for s in range(steps):
        x_row = np.empty(1 + k * lags, dtype=float)
        x_row[0] = 1.0
        for lag in range(1, lags + 1):
            col0 = 1 + (lag - 1) * k
            x_row[col0 : col0 + k] = hist[-lag]
        next_y = x_row @ b_coef
        preds[s, :] = next_y
        hist.append(next_y)
    return preds


def _sample_inverse_wishart(
    rng: np.random.Generator,
    scale: np.ndarray,
    df: float,
) -> np.ndarray:
    """Amostra Sigma ~ InvWishart(df, scale) via fatoração de Bartlett em NumPy puro."""
    k = scale.shape[0]
    df_int = max(int(round(df)), k + 2)
    inv_scale = np.linalg.inv(scale)
    inv_scale = 0.5 * (inv_scale + inv_scale.T) + 1e-9 * np.eye(k, dtype=float)
    chol = np.linalg.cholesky(inv_scale)
    z = rng.standard_normal((df_int, k))
    wishart = chol @ (z.T @ z) @ chol.T
    wishart = 0.5 * (wishart + wishart.T) + 1e-9 * np.eye(k, dtype=float)
    sigma = np.linalg.inv(wishart)
    return np.asarray(0.5 * (sigma + sigma.T), dtype=float)


def _select_best_lambda_cv(
    y_diff: np.ndarray,
    lags: int,
    cv_horizon: int = 3,
) -> tuple[float, int, float | None]:
    """Seleciona tightness lambda via CV expansiva com purga (sem vazamento temporal)."""
    t_len, _ = y_diff.shape
    scales_ref = np.std(y_diff, axis=0)
    scales_ref = np.where((np.isfinite(scales_ref)) & (scales_ref > 1e-6), scales_ref, 1.0)

    # Fold t_end usa linhas [:t_end] para prever o acumulado de t_end até t_end + cv_horizon
    val_ends = list(range(MIN_TRAIN_CV + lags, t_len - cv_horizon + 1))
    if len(val_ends) > 24:
        # Limita a 24 folds espaçados uniformemente para manter runtime ágil no CI
        idx = np.linspace(0, len(val_ends) - 1, 24, dtype=int)
        val_ends = [val_ends[i] for i in idx]

    if len(val_ends) < 4:
        return 0.2, 0, None

    best_lam = 0.2
    best_score = float("inf")
    for lam in LAMBDA_GRID:
        sq_errs: list[float] = []
        for t_end in val_ends:
            train = y_diff[:t_end, :]
            b_post, _, _, _ = _fit_bvar_posterior(train, lags, lam)
            pred_path = _forecast_mean_path(train, b_post, lags, cv_horizon)
            pred_cum = np.sum(pred_path, axis=0)
            actual_cum = np.sum(y_diff[t_end : t_end + cv_horizon, :], axis=0)
            z_err = (pred_cum - actual_cum) / (scales_ref * math.sqrt(cv_horizon))
            sq_errs.append(float(np.mean(z_err**2)))
        score = math.sqrt(float(np.mean(sq_errs)))
        if np.isfinite(score) and score < best_score:
            best_score = score
            best_lam = lam

    return best_lam, len(val_ends), (round(best_score, 4) if np.isfinite(best_score) else None)


def _prepare_bvar_panel(monthly_df: pd.DataFrame) -> tuple[list[str], np.ndarray, dict[str, float]]:
    """Prepara matriz mensal estacionária (Δy ou 100·Δlog y) apenas com séries suficientemente preenchidas."""
    work = monthly_df.sort_values("ref_month").copy().reset_index(drop=True)
    active_vars: list[str] = []
    for var in TARGET_VARIABLES:
        if var in work.columns:
            ser = pd.to_numeric(work[var], errors="coerce")
            if float(ser.notna().mean()) >= 0.65 and int(ser.notna().sum()) >= MIN_ROWS_FOR_BVAR:
                if var in LOG_DIFF_VARS:
                    if int((ser.dropna() > 0).sum()) >= MIN_ROWS_FOR_BVAR:
                        active_vars.append(var)
                else:
                    active_vars.append(var)

    if len(active_vars) < 2:
        return [], np.empty((0, 0), dtype=float), {}

    levels = work[active_vars].apply(pd.to_numeric, errors="coerce")
    # Forward-fill causal (nunca bfill) e descarte de linhas iniciais incompletas
    levels = levels.ffill().dropna()
    if len(levels) < MIN_ROWS_FOR_BVAR + 1:
        return [], np.empty((0, 0), dtype=float), {}

    last_levels: dict[str, float] = {
        var: float(levels[var].iloc[-1]) for var in active_vars
    }

    diff_cols: list[np.ndarray] = []
    for var in active_vars:
        vals = levels[var].to_numpy(dtype=float)
        if var in LOG_DIFF_VARS:
            safe_vals = np.maximum(vals, 1e-6)
            diff_cols.append(np.diff(np.log(safe_vals)) * 100.0)
        else:
            diff_cols.append(np.diff(vals))
    y_diff = np.column_stack(diff_cols)
    # Clipa apenas spikes extremos de dados inválidos (> 6 desvios) mantendo choques reais
    for j in range(y_diff.shape[1]):
        sd = float(np.std(y_diff[:, j]))
        if np.isfinite(sd) and sd > 1e-6:
            mu = float(np.mean(y_diff[:, j]))
            y_diff[:, j] = np.clip(y_diff[:, j], mu - 6.0 * sd, mu + 6.0 * sd)

    return active_vars, y_diff, last_levels


def _cum_to_level(var: str, base_level: float, cum_delta: np.ndarray) -> np.ndarray:
    if var in LOG_DIFF_VARS:
        clipped = np.clip(cum_delta / 100.0, -1.5, 1.5)
        vals = base_level * np.exp(clipped)
    else:
        vals = base_level + cum_delta
    floor = 0.5 if var == "ipca_12m" else (2.0 if var == "selic_meta" else 0.1)
    return np.asarray(np.maximum(vals, floor), dtype=float)


def generate_bvar_forecasts(
    conn: sqlite3.Connection,
    settings: Settings,
    monthly_df: pd.DataFrame,
    *,
    run_id: str,
    as_of_date: date,
    run_type: RunType,
    force: bool = False,
) -> int:
    """Estima BVAR (Minnesota prior) e persiste previsões, bandas 80%/95% e trajetórias."""
    if monthly_df.empty:
        return 0
    if force:
        conn.execute("DELETE FROM bvar_forecasts WHERE run_id = ?", (run_id,))
        conn.execute("DELETE FROM bvar_trajectories WHERE run_id = ?", (run_id,))

    active_vars, y_diff, last_levels = _prepare_bvar_panel(monthly_df)
    if not active_vars or y_diff.shape[0] < MIN_ROWS_FOR_BVAR:
        return 0

    t_len, k = y_diff.shape
    lags = 3 if t_len >= 66 else 2
    max_horizon_du = max(settings.horizon_du_short, settings.horizon_du_macro)
    max_steps_m = max(1, round(max_horizon_du / 21.0))

    best_lam, cv_folds, cv_rmse_std = _select_best_lambda_cv(y_diff, lags, cv_horizon=3)
    b_post, v_post, s_post, nu_post = _fit_bvar_posterior(y_diff, lags, best_lam)

    # Fatoração de Cholesky da covariância dos parâmetros para amostragem Matrix Normal
    v_sym = 0.5 * (v_post + v_post.T) + 1e-9 * np.eye(v_post.shape[0], dtype=float)
    chol_v = np.linalg.cholesky(v_sym)

    # Seed determinística baseada na data de corte para reprodutibilidade total
    seed_offset = int(as_of_date.strftime("%Y%m%d")) % 10000
    rng = np.random.default_rng(RNG_SEED + seed_offset)

    cum_draws = np.empty((N_POSTERIOR_DRAWS, max_steps_m, k), dtype=float)
    m_rows = b_post.shape[0]
    for d in range(N_POSTERIOR_DRAWS):
        sigma_d = _sample_inverse_wishart(rng, s_post, nu_post)
        sigma_d = 0.5 * (sigma_d + sigma_d.T) + 1e-9 * np.eye(k, dtype=float)
        chol_s = np.linalg.cholesky(sigma_d)

        z_b = rng.standard_normal((m_rows, k))
        b_d = b_post + chol_v @ z_b @ chol_s.T

        hist = list(y_diff[-lags:, :])
        running = np.zeros(k, dtype=float)
        for s in range(max_steps_m):
            x_row = np.empty(m_rows, dtype=float)
            x_row[0] = 1.0
            for lag in range(1, lags + 1):
                col0 = 1 + (lag - 1) * k
                x_row[col0 : col0 + k] = hist[-lag]
            shock = chol_s @ rng.standard_normal(k)
            step_val = x_row @ b_d + shock
            # Evita trajetórias explosivas isoladas em sorteios raros da matriz AR
            step_val = np.clip(step_val, -40.0, 40.0)
            running = running + step_val
            cum_draws[d, s, :] = running
            hist.append(step_val)

    as_of_iso = as_of_date.isoformat()
    now_iso = utc_now_iso()
    sys_json = json.dumps(active_vars, ensure_ascii=False)
    horizons = (settings.horizon_du_short, settings.horizon_du_macro)
    traj_steps_du = (21, 63, 126, 189, 252)

    # Cenários conjuntos coerentes a partir dos 300 sorteios da posterior (evita empilhar extremos marginais)
    higher_pess_sign: dict[str, float] = {
        "ipca_12m": 1.0,
        "selic_meta": 1.0,
        "ptax_venda": 1.0,
        "dbgg_pib": 1.0,
        "ibcbr_sa": -1.0,
        "bvsp": -1.0,
    }
    joint_by_horizon: dict[int, str] = {}
    for h in horizons:
        step_m = min(max(1, round(h / 21.0)), max_steps_m)
        mat_lvl = np.column_stack(
            [
                _cum_to_level(var, last_levels[var], cum_draws[:, step_m - 1, j])
                for j, var in enumerate(active_vars)
            ]
        )
        meds = np.median(mat_lvl, axis=0)
        stds = np.std(mat_lvl, axis=0)
        stds_safe = np.where(stds > 1e-8, stds, 1.0)
        signs = np.array([higher_pess_sign.get(v, 1.0) for v in active_vars], dtype=float)
        stress_score = ((mat_lvl - meds) / stds_safe) @ signs
        order = np.argsort(stress_score)
        tail_n = max(10, int(round(0.15 * len(order))))
        fav_idx = order[:tail_n]
        pess_idx = order[-tail_n:]
        joint_payload = {
            "pessimista": {
                var: round(_apply_sanity_floor(var, float(np.median(mat_lvl[pess_idx, j]))), 4)
                for j, var in enumerate(active_vars)
            },
            "otimista": {
                var: round(_apply_sanity_floor(var, float(np.median(mat_lvl[fav_idx, j]))), 4)
                for j, var in enumerate(active_vars)
            },
        }
        joint_by_horizon[h] = json.dumps(joint_payload, ensure_ascii=False)

    fc_rows: list[tuple[Any, ...]] = []
    traj_rows: list[tuple[Any, ...]] = []

    for j, var in enumerate(active_vars):
        base_lvl = last_levels[var]
        for h in horizons:
            step_m = min(max(1, round(h / 21.0)), max_steps_m)
            lvl_draws = _cum_to_level(var, base_lvl, cum_draws[:, step_m - 1, j])
            med = float(np.percentile(lvl_draws, 50.0))
            l80 = float(np.percentile(lvl_draws, 10.0))
            u80 = float(np.percentile(lvl_draws, 90.0))
            l95 = float(np.percentile(lvl_draws, 2.5))
            u95 = float(np.percentile(lvl_draws, 97.5))
            med = _apply_sanity_floor(var, med)
            t_dt = _add_business_days(as_of_date, h).isoformat()
            fc_rows.append(
                (
                    run_id,
                    as_of_iso,
                    run_type,
                    var,
                    h,
                    t_dt,
                    f"bvar_minnesota_p{lags}",
                    "posterior_mc",
                    round(med, 4),
                    round(min(l80, med), 4),
                    round(max(u80, med), 4),
                    round(min(l95, l80, med), 4),
                    round(max(u95, u80, med), 4),
                    float(best_lam),
                    int(lags),
                    int(t_len),
                    int(cv_folds),
                    cv_rmse_std,
                    int(N_POSTERIOR_DRAWS),
                    sys_json,
                    joint_by_horizon[h],
                    now_iso,
                )
            )

        for step_du in traj_steps_du:
            if step_du > max_horizon_du:
                continue
            step_m = min(max(1, round(step_du / 21.0)), max_steps_m)
            lvl_draws = _cum_to_level(var, base_lvl, cum_draws[:, step_m - 1, j])
            s_dt = _add_business_days(as_of_date, step_du).isoformat()
            med = _apply_sanity_floor(var, float(np.percentile(lvl_draws, 50.0)))
            l80 = float(np.percentile(lvl_draws, 10.0))
            u80 = float(np.percentile(lvl_draws, 90.0))
            traj_rows.append(
                (
                    run_id,
                    var,
                    s_dt,
                    round(med, 4),
                    round(min(l80, med), 4),
                    round(max(u80, med), 4),
                )
            )

    conn.executemany(
        """
        INSERT INTO bvar_forecasts (
            run_id, as_of_date, run_type, target_variable, horizon_du, target_date,
            model_name, ci_method, point_forecast, lower_80, upper_80, lower_95, upper_95,
            lambda_tightness, lags, train_n, cv_folds, cv_rmse_std, n_draws,
            system_vars_json, joint_scenarios_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, target_variable, horizon_du) DO UPDATE SET
            model_name = excluded.model_name,
            ci_method = excluded.ci_method,
            point_forecast = excluded.point_forecast,
            lower_80 = excluded.lower_80,
            upper_80 = excluded.upper_80,
            lower_95 = excluded.lower_95,
            upper_95 = excluded.upper_95,
            lambda_tightness = excluded.lambda_tightness,
            lags = excluded.lags,
            train_n = excluded.train_n,
            cv_folds = excluded.cv_folds,
            cv_rmse_std = excluded.cv_rmse_std,
            n_draws = excluded.n_draws,
            system_vars_json = excluded.system_vars_json,
            joint_scenarios_json = excluded.joint_scenarios_json,
            created_at = excluded.created_at
        """,
        fc_rows,
    )
    conn.executemany(
        """
        INSERT INTO bvar_trajectories (
            run_id, target_variable, step_date, value, lower_80, upper_80
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, target_variable, step_date) DO UPDATE SET
            value = excluded.value,
            lower_80 = excluded.lower_80,
            upper_80 = excluded.upper_80
        """,
        traj_rows,
    )
    conn.commit()
    return len(fc_rows)


def backfill_missing_bvar_forecasts(
    conn: sqlite3.Connection,
    settings: Settings,
) -> int:
    """Preenche `bvar_forecasts` para execuções já existentes em `forecast_runs` ainda sem BVAR."""
    from br_macro_monitor.features import build_macro_panels

    missing = conn.execute(
        """
        SELECT r.run_id, r.as_of_date, r.run_type
        FROM forecast_runs r
        WHERE NOT EXISTS (
            SELECT 1 FROM bvar_forecasts b WHERE b.run_id = r.run_id
        )
        ORDER BY r.as_of_date ASC
        """
    ).fetchall()
    total = 0
    for row in missing:
        as_of_iso = str(row["as_of_date"])
        run_type: RunType = "live" if str(row["run_type"]) == "live" else "backfill_walk_forward"
        _, monthly_df = build_macro_panels(conn, as_of_date=as_of_iso)
        if monthly_df.empty:
            continue
        total += generate_bvar_forecasts(
            conn,
            settings,
            monthly_df,
            run_id=str(row["run_id"]),
            as_of_date=date.fromisoformat(as_of_iso),
            run_type=run_type,
        )
    return total
