"""Previsão macroeconômica com Machine Learning regularizado e intervalos conformais."""

from __future__ import annotations

import json
import math
import sqlite3
import warnings
from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from br_macro_monitor.config import (
    IPCA_TARGET_CENTER,
    TARGET_VARIABLES,
    RunType,
    Settings,
)
from br_macro_monitor.db import utc_now_iso

# Features compactas e economicamente motivadas por variável-alvo (evita sobreajuste em amostra curta).
# _select_active_features inclui automaticamente apenas features com cobertura >= 50% no histórico.
ML_FEATURE_SPECS: dict[str, tuple[str, ...]] = {
    "ipca_12m": (
        "ipca_accel_3m",
        "cores_mean",
        "ipca_difusao",
        "ipca_servicos_sub",
        "ipca_15",
        "igpm_mensal",
        "real_rate_ex_ante",
        "focus_ipca_12m",
        "focus_ipca_y1",
        "ptax_yoy",
        "agri_demand_score",
        "ic_br_yoy",
        "tesouro_be_2y",
        "tesouro_be_focus_gap",
    ),
    "selic_meta": (
        "selic_focus_gap",
        "focus_div_selic",
        "ipca_gap",
        "ipca_servicos_sub",
        "real_rate_ex_ante",
        "ibcbr_yoy",
        "desocupacao_pnad",
        "focus_ipca_y1",
        "selic_delta_3m",
        "dgs2",
        "tesouro_pre_selic_spread",
        "curve_slope_pre",
    ),
    "ptax_venda": (
        "ptax_delta_3m_pct",
        "real_rate_ex_ante",
        "dtwexbgs_yoy",
        "dgs10",
        "hy_spread",
        "fiscal_pressure",
        "balanca_12m",
        "conta_corrente_pib",
        "ic_br_yoy",
        "global_demand_score",
        "gold_demand_score",
        "tesouro_br_us_spread_5y",
        "tesouro_ipca_long_delta_3m",
        "embi_brasil",
    ),
    "ibcbr_sa": (
        "ibcbr_yoy",
        "ibcbr_qoq_ann",
        "pim_yoy",
        "pmc_yoy",
        "desocupacao_pnad",
        "real_rate_ex_ante",
        "focus_pib_y0",
        "global_fci",
        "us_growth_score",
        "global_demand_score",
        "agri_demand_score",
        "curve_slope_pre",
        "tesouro_ipca_5y",
    ),
    "dbgg_pib": (
        "dbgg_delta_12m",
        "nfsp_primario_pib",
        "focus_dbgg_y0",
        "focus_primario_y0",
        "real_rate_ex_post",
        "ibcbr_yoy",
        "selic_meta",
        "tesouro_ipca_5y",
        "tesouro_curve_stress_score",
        "embi_brasil",
    ),
    "bvsp": (
        "bvsp_yoy",
        "real_rate_ex_ante",
        "global_fci",
        "nfci",
        "hy_spread",
        "dgs10",
        "ibcbr_yoy",
        "us_growth_score",
        "global_demand_score",
        "ic_br_yoy",
        "us_inflation_score",
        "tesouro_ipca_5y",
        "tesouro_ipca_long_delta_3m",
        "embi_brasil",
    ),
}

# Features sazonais e de efeito-base aplicadas apenas em horizontes sub-anuais (ex.: 63 DU / trimestral),
# pois em 12 meses (252 DU) a sazonalidade fixa de calendário se cancela em Δy_{t+12} = y_{t+12} - y_t.
ML_SHORT_HORIZON_EXTRA_FEATURES: dict[str, tuple[str, ...]] = {
    "ipca_12m": (
        "month_sin",
        "month_cos",
        "ipca_base_effect_3m",
    ),
    "dbgg_pib": (
        "month_sin",
        "month_cos",
    ),
}

# Grade ampla de regularização L2 (valores altos protegem contra overfitting em amostras pequenas).
ALPHA_GRID: tuple[float, ...] = (0.3, 1.0, 3.0, 10.0, 30.0, 100.0, 300.0)
SHRINK_GRID: tuple[float, ...] = (0.0, 0.25, 0.5, 0.75, 1.0)

DEFAULT_ANNUAL_VOL: dict[str, float] = {
    "ipca_12m": 1.15,
    "selic_meta": 1.50,
    "ptax_venda": 0.45,
    "ibcbr_sa": 2.40,
    "dbgg_pib": 2.20,
    "bvsp": 18500.0,
}

MIN_TRAIN_ROWS = 18
MIN_TOTAL_SAMPLES = 26
MIN_CONFORMAL_RESIDUALS = 12
Z_80 = 1.2816
Z_95 = 1.9600


def _apply_sanity_floor(target_var: str, value: float) -> float:
    if target_var == "ipca_12m":
        return max(0.5, value)
    if target_var == "selic_meta":
        return max(2.0, value)
    return max(0.1, value)


def _add_business_days(start: date, n_du: int) -> date:
    cur = pd.Timestamp(start) + pd.offsets.BDay(n_du)
    return cur.date()


def _engineer_monthly_ml_features(monthly_df: pd.DataFrame) -> pd.DataFrame:
    """Constrói features estritamente causais (apenas passado -> presente) no painel mensal."""
    df = monthly_df.sort_values("ref_month").copy().reset_index(drop=True)

    def _num(col: str) -> pd.Series[Any]:
        if col in df.columns:
            return pd.to_numeric(df[col], errors="coerce")
        return pd.Series(np.nan, index=df.index, dtype=float)

    ipca = _num("ipca_12m")
    selic = _num("selic_meta")
    ptax = _num("ptax_venda")
    dtwex = _num("dtwexbgs")
    bvsp = _num("bvsp")
    focus_selic_y0 = _num("focus_selic_y0")

    df["ipca_gap"] = ipca - IPCA_TARGET_CENTER
    df["selic_focus_gap"] = focus_selic_y0 - selic
    df["selic_delta_3m"] = selic.diff(3)
    df["ptax_yoy"] = ptax.pct_change(12, fill_method=None) * 100.0
    df["ptax_delta_3m_pct"] = ptax.pct_change(3, fill_method=None) * 100.0
    df["dtwexbgs_yoy"] = dtwex.pct_change(12, fill_method=None) * 100.0
    df["bvsp_yoy"] = bvsp.pct_change(12, fill_method=None) * 100.0

    # Harmônicos anuais (período 12 meses) para sazonalidade de calendário em previsões trimestrais
    if "ref_month" in df.columns:
        ref_dt = pd.to_datetime(df["ref_month"].astype(str), format="%Y-%m", errors="coerce")
        month_num = ref_dt.dt.month.to_numpy(dtype=float)
        angle = (2.0 * math.pi / 12.0) * month_num
        df["month_sin"] = np.sin(angle)
        df["month_cos"] = np.cos(angle)
    else:
        df["month_sin"] = np.nan
        df["month_cos"] = np.nan

    # Efeito-base trimestral estritamente causal do IPCA 12m: soma dos 3 meses (t-11, t-10, t-9)
    # que sairão da janela acumulada nos próximos 3 meses (prioriza IPCA-15 m/m com fallback para média dos núcleos).
    ipca_15 = _num("ipca_15")
    cores_mean = _num("cores_mean")
    monthly_ipca_proxy = ipca_15.combine_first(cores_mean)
    df["ipca_base_effect_3m"] = (
        monthly_ipca_proxy.shift(9)
        + monthly_ipca_proxy.shift(10)
        + monthly_ipca_proxy.shift(11)
    )
    return df


def _fit_ridge_standard(
    x_train: np.ndarray,
    y_train: np.ndarray,
    alpha: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, float, np.ndarray]:
    """Ajusta Ridge com imputação mediana e padronização feitas SOMENTE no fold de treino."""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        medians = np.nanmedian(x_train, axis=0)
    medians = np.where(np.isfinite(medians), medians, 0.0)
    x_imp = np.where(np.isfinite(x_train), x_train, medians)

    means = np.mean(x_imp, axis=0)
    stds = np.std(x_imp, axis=0)
    stds_safe = np.where(stds > 1e-8, stds, 1.0)
    z = (x_imp - means) / stds_safe

    y_mean = float(np.mean(y_train))
    y_centered = y_train - y_mean

    p = z.shape[1]
    reg = alpha * np.eye(p, dtype=float)
    lhs = z.T @ z + reg
    rhs = z.T @ y_centered
    coef = np.linalg.solve(lhs, rhs)
    return medians, means, stds_safe, y_mean, coef


def _predict_ridge_standard(
    x_row: np.ndarray,
    medians: np.ndarray,
    means: np.ndarray,
    stds: np.ndarray,
    y_mean: float,
    coef: np.ndarray,
) -> float:
    x_imp = np.where(np.isfinite(x_row), x_row, medians)
    z = (x_imp - means) / stds
    return float(y_mean + float(z @ coef))


def _conformal_quantile(abs_errors: np.ndarray, coverage: float) -> float:
    """Quantil conformal de amostra finita para garantir cobertura nominal fora da amostra."""
    n = int(abs_errors.size)
    if n == 0:
        return 0.0
    ordered = np.sort(abs_errors)
    rank = math.ceil((n + 1) * coverage) - 1
    idx = min(max(rank, 0), n - 1)
    return float(ordered[idx])


def _select_active_features(
    df: pd.DataFrame,
    candidates: tuple[str, ...],
    min_coverage: float = 0.5,
) -> list[str]:
    active: list[str] = []
    for col in candidates:
        if col in df.columns:
            cov = float(pd.to_numeric(df[col], errors="coerce").notna().mean())
            if cov >= min_coverage:
                active.append(col)
    return active


def _fit_and_forecast_target(
    feat_df: pd.DataFrame,
    target_var: str,
    horizon_du: int,
) -> dict[str, Any] | None:
    """Treina Ridge em Δy_{t+h} com CV expansiva purgada (sem vazamento temporal) e IC conformal."""
    if target_var not in feat_df.columns:
        return None
    horizon_m = max(1, round(horizon_du / 21.0))

    y_level = pd.to_numeric(feat_df[target_var], errors="coerce")
    valid_current = y_level.dropna()
    if valid_current.empty:
        return None
    last_idx = int(valid_current.index[-1])
    cur_val = float(y_level.iloc[last_idx])

    # Delta futuro apenas como alvo de treino histórico; nunca vaza para a linha de predição.
    y_delta = y_level.shift(-horizon_m) - y_level
    hist_mask = y_level.notna() & y_delta.notna()
    sample_idx = np.flatnonzero(hist_mask.to_numpy())

    default_vol = float(DEFAULT_ANNUAL_VOL.get(target_var, 1.0) * math.sqrt(horizon_du / 252.0))
    hist_diffs = y_level.diff(horizon_m).dropna().tail(60)
    hist_vol = float(hist_diffs.std()) if len(hist_diffs) >= 8 and np.isfinite(hist_diffs.std()) else default_vol
    if hist_vol <= 1e-6:
        hist_vol = default_vol

    candidates = ML_FEATURE_SPECS.get(target_var, ())
    if horizon_m < 12:
        candidates = candidates + ML_SHORT_HORIZON_EXTRA_FEATURES.get(target_var, ())
    hist_frame = feat_df.iloc[sample_idx]
    active_features = _select_active_features(hist_frame, candidates)

    # Fallback conservador (random walk / naive) quando não há histórico suficiente para treinar com segurança.
    if len(sample_idx) < MIN_TOTAL_SAMPLES or not active_features:
        b80 = Z_80 * hist_vol
        b95 = Z_95 * hist_vol
        pt = _apply_sanity_floor(target_var, cur_val)
        return {
            "model_name": "naive_insufficient_history",
            "ci_method": "normal_fallback",
            "point_forecast": round(pt, 4),
            "lower_80": round(pt - b80, 4),
            "upper_80": round(pt + b80, 4),
            "lower_95": round(pt - b95, 4),
            "upper_95": round(pt + b95, 4),
            "best_alpha": 0.0,
            "shrink_weight": 0.0,
            "train_n": int(len(sample_idx)),
            "cv_folds": 0,
            "cv_mae": None,
            "cv_rmse": None,
            "cv_naive_rmse": round(hist_vol, 4),
            "cv_skill_vs_naive": 0.0,
            "cv_cov_80": None,
            "features_used": active_features,
            "coeffs": {},
        }

    x_all = feat_df[active_features].apply(pd.to_numeric, errors="coerce").to_numpy(dtype=float)
    y_all = y_delta.to_numpy(dtype=float)
    x_hist = x_all[sample_idx]
    y_hist = y_all[sample_idx]

    # CV expansiva com PURGA: para validar a linha `val_pos`, o treino só inclui linhas
    # cujo alvo (t + horizon_m) já era conhecido em t_val (t_train + horizon_m <= t_val).
    val_positions: list[int] = []
    train_sets: list[np.ndarray] = []
    for pos, t_val in enumerate(sample_idx):
        eligible = np.flatnonzero(sample_idx + horizon_m <= t_val)
        if eligible.size >= MIN_TRAIN_ROWS:
            val_positions.append(pos)
            train_sets.append(eligible)

    if len(val_positions) < 6:
        # Poucos folds purgados: usa janela mínima padrão conservadora sem purga excessiva
        b80 = Z_80 * hist_vol
        b95 = Z_95 * hist_vol
        pt = _apply_sanity_floor(target_var, cur_val)
        return {
            "model_name": "naive_insufficient_cv_folds",
            "ci_method": "normal_fallback",
            "point_forecast": round(pt, 4),
            "lower_80": round(pt - b80, 4),
            "upper_80": round(pt + b80, 4),
            "lower_95": round(pt - b95, 4),
            "upper_95": round(pt + b95, 4),
            "best_alpha": 0.0,
            "shrink_weight": 0.0,
            "train_n": int(len(sample_idx)),
            "cv_folds": int(len(val_positions)),
            "cv_mae": None,
            "cv_rmse": None,
            "cv_naive_rmse": round(hist_vol, 4),
            "cv_skill_vs_naive": 0.0,
            "cv_cov_80": None,
            "features_used": active_features,
            "coeffs": {},
        }

    # Seleciona o melhor alpha L2 exclusivamente nos folds purgados fora da amostra.
    best_alpha = ALPHA_GRID[-1]
    best_rmse = float("inf")
    best_preds = np.zeros(len(val_positions), dtype=float)
    y_val_arr = y_hist[val_positions]

    for alpha in ALPHA_GRID:
        preds = np.empty(len(val_positions), dtype=float)
        for k, (val_pos, tr_idx) in enumerate(zip(val_positions, train_sets, strict=True)):
            med, mu, sd, ym, coef = _fit_ridge_standard(x_hist[tr_idx], y_hist[tr_idx], alpha)
            preds[k] = _predict_ridge_standard(x_hist[val_pos], med, mu, sd, ym, coef)
        rmse = float(math.sqrt(float(np.mean((y_val_arr - preds) ** 2))))
        if rmse < best_rmse:
            best_rmse = rmse
            best_alpha = alpha
            best_preds = preds

    # Shrinkage empírico em direção ao Naive (Δy = 0) para impedir sobreajuste caso Ridge perca para o passeio aleatório.
    best_shrink = 0.0
    best_shrunk_rmse = float(math.sqrt(float(np.mean(y_val_arr**2))))
    naive_rmse = best_shrunk_rmse
    shrunk_preds = np.zeros_like(best_preds)

    for w in SHRINK_GRID:
        cand = w * best_preds
        cand_rmse = float(math.sqrt(float(np.mean((y_val_arr - cand) ** 2))))
        if cand_rmse <= best_shrunk_rmse:
            best_shrunk_rmse = cand_rmse
            best_shrink = w
            shrunk_preds = cand

    cv_residuals = y_val_arr - shrunk_preds
    cv_abs_err = np.abs(cv_residuals)
    cv_mae = float(np.mean(cv_abs_err))
    cv_rmse = float(math.sqrt(float(np.mean(cv_residuals**2))))
    cv_skill = float(1.0 - (cv_rmse / naive_rmse)) if naive_rmse > 1e-9 else 0.0

    # Ajuste final com todo o histórico elegível até `last_idx` (sem usar futuro)
    med_f, mu_f, sd_f, ym_f, coef_f = _fit_ridge_standard(x_hist, y_hist, best_alpha)
    raw_delta_pred = _predict_ridge_standard(x_all[last_idx], med_f, mu_f, sd_f, ym_f, coef_f)
    delta_pred = best_shrink * raw_delta_pred
    # Trava de segurança suave para impedir extrapolações absurdas em caudas
    cap = 2.5 * hist_vol
    delta_pred = float(np.clip(delta_pred, -cap, cap))
    point_forecast = _apply_sanity_floor(target_var, cur_val + delta_pred)

    # Intervalos de confiança (80% e 95%): Prediction Conformal fora da amostra quando disponível.
    n_res = int(cv_abs_err.size)
    if n_res >= MIN_CONFORMAL_RESIDUALS:
        q80 = _conformal_quantile(cv_abs_err, 0.80)
        q95 = max(q80, _conformal_quantile(cv_abs_err, 0.95))
        ci_method = "conformal_oos"
        # Cobertura empírica OOS aproximada usando o próprio quantil leave-one-out
        hits = 0
        for i in range(n_res):
            others = np.delete(cv_abs_err, i)
            qi = _conformal_quantile(others, 0.80)
            if cv_abs_err[i] <= qi:
                hits += 1
        cv_cov_80 = round(hits / n_res * 100.0, 1)
    else:
        scale_rmse = max(cv_rmse, hist_vol * 0.6)
        q80 = Z_80 * scale_rmse
        q95 = Z_95 * scale_rmse
        ci_method = "normal_fallback"
        cv_cov_80 = round(float(np.mean(cv_abs_err <= q80) * 100.0), 1)

    if best_shrink == 0.0:
        model_name = "ridge_shrunk_to_naive"
    elif best_shrink < 1.0:
        model_name = "ridge_cv_blended"
    else:
        model_name = "ridge_cv"

    coeff_map = {
        feat: round(float(c * best_shrink), 4)
        for feat, c in zip(active_features, coef_f, strict=True)
    }

    return {
        "model_name": model_name,
        "ci_method": ci_method,
        "point_forecast": round(point_forecast, 4),
        "lower_80": round(point_forecast - q80, 4),
        "upper_80": round(point_forecast + q80, 4),
        "lower_95": round(point_forecast - q95, 4),
        "upper_95": round(point_forecast + q95, 4),
        "best_alpha": float(best_alpha),
        "shrink_weight": float(best_shrink),
        "train_n": int(len(sample_idx)),
        "cv_folds": int(len(val_positions)),
        "cv_mae": round(cv_mae, 4),
        "cv_rmse": round(cv_rmse, 4),
        "cv_naive_rmse": round(naive_rmse, 4),
        "cv_skill_vs_naive": round(cv_skill, 4),
        "cv_cov_80": cv_cov_80,
        "features_used": active_features,
        "coeffs": coeff_map,
    }


def generate_ml_forecasts(
    conn: sqlite3.Connection,
    settings: Settings,
    monthly_df: pd.DataFrame,
    *,
    run_id: str,
    as_of_date: date,
    run_type: RunType,
    force: bool = False,
) -> int:
    """Gera e persiste previsões ML (Ridge + CV purgada + IC conformal) para um `run_id`."""
    if monthly_df.empty:
        return 0
    if force:
        conn.execute("DELETE FROM ml_forecasts WHERE run_id = ?", (run_id,))

    feat_df = _engineer_monthly_ml_features(monthly_df)
    as_of_iso = as_of_date.isoformat()
    now_iso = utc_now_iso()
    horizons = (settings.horizon_du_short, settings.horizon_du_macro)
    rows: list[tuple[Any, ...]] = []

    for target_var in TARGET_VARIABLES:
        for h in horizons:
            res = _fit_and_forecast_target(feat_df, target_var, h)
            if res is None:
                continue
            target_dt = _add_business_days(as_of_date, h).isoformat()
            rows.append(
                (
                    run_id,
                    as_of_iso,
                    run_type,
                    target_var,
                    h,
                    target_dt,
                    res["model_name"],
                    res["ci_method"],
                    res["point_forecast"],
                    res["lower_80"],
                    res["upper_80"],
                    res["lower_95"],
                    res["upper_95"],
                    res["best_alpha"],
                    res["shrink_weight"],
                    res["train_n"],
                    res["cv_folds"],
                    res["cv_mae"],
                    res["cv_rmse"],
                    res["cv_naive_rmse"],
                    res["cv_skill_vs_naive"],
                    res["cv_cov_80"],
                    json.dumps(res["features_used"], ensure_ascii=False),
                    json.dumps(res["coeffs"], ensure_ascii=False),
                    now_iso,
                )
            )

    if not rows:
        return 0

    conn.executemany(
        """
        INSERT INTO ml_forecasts (
            run_id, as_of_date, run_type, target_variable, horizon_du, target_date,
            model_name, ci_method, point_forecast, lower_80, upper_80, lower_95, upper_95,
            best_alpha, shrink_weight, train_n, cv_folds, cv_mae, cv_rmse, cv_naive_rmse,
            cv_skill_vs_naive, cv_cov_80, features_json, coeffs_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, target_variable, horizon_du) DO UPDATE SET
            model_name = excluded.model_name,
            ci_method = excluded.ci_method,
            point_forecast = excluded.point_forecast,
            lower_80 = excluded.lower_80,
            upper_80 = excluded.upper_80,
            lower_95 = excluded.lower_95,
            upper_95 = excluded.upper_95,
            best_alpha = excluded.best_alpha,
            shrink_weight = excluded.shrink_weight,
            train_n = excluded.train_n,
            cv_folds = excluded.cv_folds,
            cv_mae = excluded.cv_mae,
            cv_rmse = excluded.cv_rmse,
            cv_naive_rmse = excluded.cv_naive_rmse,
            cv_skill_vs_naive = excluded.cv_skill_vs_naive,
            cv_cov_80 = excluded.cv_cov_80,
            features_json = excluded.features_json,
            coeffs_json = excluded.coeffs_json,
            created_at = excluded.created_at
        """,
        rows,
    )
    conn.commit()
    return len(rows)


def backfill_missing_ml_forecasts(
    conn: sqlite3.Connection,
    settings: Settings,
) -> int:
    """Preenche `ml_forecasts` para execuções já existentes em `forecast_runs` ainda sem ML."""
    from br_macro_monitor.features import build_macro_panels

    missing = conn.execute(
        """
        SELECT r.run_id, r.as_of_date, r.run_type
        FROM forecast_runs r
        WHERE NOT EXISTS (
            SELECT 1 FROM ml_forecasts m WHERE m.run_id = r.run_id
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
        total += generate_ml_forecasts(
            conn,
            settings,
            monthly_df,
            run_id=str(row["run_id"]),
            as_of_date=date.fromisoformat(as_of_iso),
            run_type=run_type,
        )
    return total
