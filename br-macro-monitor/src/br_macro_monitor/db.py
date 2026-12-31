"""Camada de persistência SQLite com UPSERT idempotente, WAL controlado e compactação."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pandas as pd

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- Camada bruta (UPSERT idempotente por chave natural)
CREATE TABLE IF NOT EXISTS raw_sgs (
    series_name TEXT NOT NULL,
    sgs_code INTEGER NOT NULL,
    ref_date TEXT NOT NULL,
    value REAL,
    ingested_at TEXT NOT NULL,
    PRIMARY KEY (series_name, ref_date)
);
CREATE INDEX IF NOT EXISTS idx_raw_sgs_date ON raw_sgs (ref_date);

CREATE TABLE IF NOT EXISTS raw_focus (
    endpoint TEXT NOT NULL,
    indicator TEXT NOT NULL,
    survey_date TEXT NOT NULL,
    ref_period TEXT NOT NULL,
    ref_base INTEGER NOT NULL DEFAULT 0,
    smoothed TEXT NOT NULL DEFAULT '',
    mean REAL,
    median REAL,
    std REAL,
    min_val REAL,
    max_val REAL,
    respondents INTEGER,
    ingested_at TEXT NOT NULL,
    PRIMARY KEY (endpoint, indicator, survey_date, ref_period, ref_base, smoothed)
);
CREATE INDEX IF NOT EXISTS idx_raw_focus_lookup
    ON raw_focus (endpoint, indicator, ref_period, survey_date);

CREATE TABLE IF NOT EXISTS raw_tesouro (
    bond_type TEXT NOT NULL,
    maturity_date TEXT NOT NULL,
    ref_date TEXT NOT NULL,
    buy_rate REAL,
    sell_rate REAL,
    buy_pu REAL,
    sell_pu REAL,
    ingested_at TEXT NOT NULL,
    PRIMARY KEY (bond_type, maturity_date, ref_date)
);
CREATE INDEX IF NOT EXISTS idx_raw_tesouro_date ON raw_tesouro (ref_date, bond_type);

CREATE TABLE IF NOT EXISTS raw_tesouro_meta (
    bond_type TEXT NOT NULL,
    maturity_date TEXT NOT NULL,
    ref_date TEXT NOT NULL,
    bond_name TEXT,
    isin_code TEXT,
    indexer TEXT,
    available_buy INTEGER NOT NULL DEFAULT 0,
    available_sell INTEGER NOT NULL DEFAULT 1,
    buy_rate REAL,
    sell_rate REAL,
    buy_pu REAL,
    sell_pu REAL,
    min_inv_amt REAL,
    min_red_qty REAL,
    conv_date TEXT,
    api_timestamp TEXT,
    features_json TEXT,
    ingested_at TEXT NOT NULL,
    PRIMARY KEY (bond_type, maturity_date)
);

CREATE TABLE IF NOT EXISTS raw_fred (
    series_id TEXT NOT NULL,
    ref_date TEXT NOT NULL,
    value REAL,
    ingested_at TEXT NOT NULL,
    PRIMARY KEY (series_id, ref_date)
);
CREATE INDEX IF NOT EXISTS idx_raw_fred_date ON raw_fred (ref_date);

CREATE TABLE IF NOT EXISTS raw_market (
    ticker TEXT NOT NULL,
    ref_date TEXT NOT NULL,
    close REAL,
    adj_close REAL,
    volume REAL,
    ingested_at TEXT NOT NULL,
    PRIMARY KEY (ticker, ref_date)
);
CREATE INDEX IF NOT EXISTS idx_raw_market_date ON raw_market (ref_date);

CREATE TABLE IF NOT EXISTS raw_ipeadata (
    series_name TEXT NOT NULL,
    sercodigo TEXT NOT NULL,
    ref_date TEXT NOT NULL,
    value REAL,
    ingested_at TEXT NOT NULL,
    PRIMARY KEY (series_name, ref_date)
);
CREATE INDEX IF NOT EXISTS idx_raw_ipeadata_date ON raw_ipeadata (ref_date);

-- Camada analítica (reconstruída no build sem look-ahead)
CREATE TABLE IF NOT EXISTS macro_panel_daily (
    ref_date TEXT PRIMARY KEY,
    selic_meta REAL,
    selic_efetiva REAL,
    cdi_anual REAL,
    ptax_venda REAL,
    bvsp REAL,
    usdbrl_spot REAL,
    bova11 REAL,
    smal11 REAL,
    ivvb11 REAL,
    imab11 REAL,
    b5p211 REAL,
    irfm11 REAL,
    lftb11 REAL,
    sp500 REAL,
    brent_fut REAL,
    dgs10 REAL,
    dgs2 REAL,
    t10y2y REAL,
    fedfunds REAL,
    vix REAL,
    dtwexbgs REAL,
    brent_spot REAL,
    focus_ipca_12m REAL,
    focus_selic_12m REAL,
    real_rate_ex_ante REAL,
    tesouro_pre_short REAL,
    tesouro_pre_long REAL,
    tesouro_ipca_short REAL,
    tesouro_ipca_long REAL,
    curve_slope_pre REAL,
    global_fci REAL,
    dfii10 REAL,
    t5yie REAL,
    t10yie REAL,
    hy_spread REAL,
    eurusd REAL,
    fxi REAL,
    ezu REAL,
    eem REAL,
    gold_fut REAL,
    gld REAL,
    silver_fut REAL,
    copper_fut REAL,
    dbc REAL,
    dba REAL,
    soy_fut REAL,
    corn_fut REAL,
    coffee_fut REAL,
    sugar_fut REAL,
    gold_silver_ratio REAL,
    copper_gold_ratio REAL,
    debb11 REAL,
    lfin11 REAL,
    kncr11 REAL,
    kdif11 REAL,
    juro11 REAL,
    usdb11 REAL,
    wrld11 REAL,
    nasd11 REAL,
    divo11 REAL,
    ndiv11 REAL,
    ib5m11 REAL,
    gold11 REAL,
    cmdb11 REAL,
    agri11 REAL,
    hash11 REAL,
    tesouro_pre_2y REAL,
    tesouro_pre_5y REAL,
    tesouro_ipca_2y REAL,
    tesouro_ipca_5y REAL,
    tesouro_ipca_10y REAL,
    tesouro_be_2y REAL,
    tesouro_be_5y REAL,
    tesouro_be_2y_comp REAL,
    tesouro_be_5y_comp REAL,
    curve_slope_ipca REAL,
    tesouro_pre_selic_spread REAL,
    tesouro_br_us_spread_5y REAL,
    nfci REAL,
    ig_spread REAL,
    reservas_int REAL,
    btc_usd REAL,
    qqq REAL,
    vt REAL,
    emb REAL,
    embi_brasil REAL,
    embi_is_proxy REAL,
    dgs5 REAL,
    vxewz REAL,
    em_oas REAL
);

CREATE TABLE IF NOT EXISTS macro_panel_monthly (
    ref_month TEXT PRIMARY KEY,
    ref_date TEXT NOT NULL,
    selic_meta REAL,
    cdi_anual REAL,
    ptax_venda REAL,
    ipca_12m REAL,
    ipca_difusao REAL,
    ipca_ex0 REAL,
    ipca_ms REAL,
    ipca_ex2 REAL,
    cores_mean REAL,
    cores_std REAL,
    cores_mean_12m_est REAL,
    ipca_accel_3m REAL,
    igpm_mensal REAL,
    ibcbr_sa REAL,
    ibcbr_mom REAL,
    ibcbr_qoq_ann REAL,
    ibcbr_yoy REAL,
    dbgg_pib REAL,
    dbgg_delta_12m REAL,
    balanca_comercial REAL,
    balanca_12m REAL,
    real_rate_ex_post REAL,
    real_rate_ex_ante REAL,
    focus_ipca_y0 REAL,
    focus_ipca_y1 REAL,
    focus_selic_y0 REAL,
    focus_selic_y1 REAL,
    focus_pib_y0 REAL,
    focus_cambio_y0 REAL,
    focus_ipca_12m REAL,
    focus_top5_ipca_y0 REAL,
    focus_top5_selic_y0 REAL,
    focus_div_ipca REAL,
    focus_div_selic REAL,
    dgs10 REAL,
    t10y2y REAL,
    vix REAL,
    dtwexbgs REAL,
    brent_spot REAL,
    global_fci REAL,
    bvsp REAL,
    regime_label TEXT,
    regime_growth_score REAL,
    regime_inflation_score REAL,
    fiscal_pressure REAL,
    dfii10 REAL,
    t5yie REAL,
    t10yie REAL,
    hy_spread REAL,
    us_cpi REAL,
    us_core_cpi REAL,
    us_core_pce REAL,
    us_indpro REAL,
    us_retail REAL,
    us_payems REAL,
    us_unrate REAL,
    ez_hicp REAL,
    cn_cpi REAL,
    imf_comm_all REAL,
    imf_copper REAL,
    imf_iron_ore REAL,
    imf_food REAL,
    gold_fut REAL,
    gld REAL,
    silver_fut REAL,
    copper_fut REAL,
    dbc REAL,
    dba REAL,
    soy_fut REAL,
    corn_fut REAL,
    coffee_fut REAL,
    sugar_fut REAL,
    fxi REAL,
    ezu REAL,
    eem REAL,
    gold_silver_ratio REAL,
    copper_gold_ratio REAL,
    us_cpi_yoy REAL,
    us_core_cpi_yoy REAL,
    us_core_pce_yoy REAL,
    us_indpro_yoy REAL,
    us_retail_yoy REAL,
    us_payems_mom REAL,
    ez_hicp_yoy REAL,
    cn_cpi_yoy REAL,
    imf_comm_all_yoy REAL,
    imf_copper_yoy REAL,
    imf_iron_ore_yoy REAL,
    imf_food_yoy REAL,
    gold_yoy REAL,
    dba_yoy REAL,
    dbc_yoy REAL,
    us_growth_score REAL,
    us_inflation_score REAL,
    global_demand_score REAL,
    gold_demand_score REAL,
    agri_demand_score REAL,
    tesouro_pre_short REAL,
    tesouro_pre_long REAL,
    tesouro_ipca_short REAL,
    tesouro_ipca_long REAL,
    curve_slope_pre REAL,
    tesouro_pre_2y REAL,
    tesouro_pre_5y REAL,
    tesouro_ipca_2y REAL,
    tesouro_ipca_5y REAL,
    tesouro_ipca_10y REAL,
    tesouro_be_2y REAL,
    tesouro_be_5y REAL,
    tesouro_be_2y_comp REAL,
    tesouro_be_5y_comp REAL,
    curve_slope_ipca REAL,
    tesouro_pre_selic_spread REAL,
    tesouro_be_focus_gap REAL,
    tesouro_ipca_long_delta_3m REAL,
    tesouro_br_us_spread_5y REAL,
    tesouro_curve_stress_score REAL,
    dgs2 REAL,
    nfci REAL,
    ig_spread REAL,
    ipca_15 REAL,
    ipca_servicos_sub REAL,
    desocupacao_pnad REAL,
    pim_pf REAL,
    pim_yoy REAL,
    pmc_varejo REAL,
    pmc_yoy REAL,
    nfsp_primario_pib REAL,
    conta_corrente_pib REAL,
    reservas_int REAL,
    ic_br REAL,
    ic_br_yoy REAL,
    focus_dbgg_y0 REAL,
    focus_primario_y0 REAL,
    emb REAL,
    embi_brasil REAL,
    embi_is_proxy REAL,
    embi_delta_3m REAL,
    embi_zscore REAL,
    dgs5 REAL,
    vxewz REAL,
    em_oas REAL
);

CREATE TABLE IF NOT EXISTS indicators_summary (
    indicator_id TEXT PRIMARY KEY,
    label_pt TEXT NOT NULL,
    category TEXT NOT NULL,
    unit TEXT NOT NULL,
    as_of_date TEXT NOT NULL,
    current_value REAL,
    delta_1m REAL,
    delta_3m REAL,
    delta_12m REAL,
    delta_ytd REAL,
    pct_rank_5y REAL,
    pct_rank_10y REAL,
    z_score REAL,
    direction TEXT,
    signal TEXT,
    sparkline_json TEXT
);

-- Camada de cenários, histórico e auditoria (APPEND-ONLY)
CREATE TABLE IF NOT EXISTS forecast_runs (
    run_id TEXT PRIMARY KEY,
    as_of_date TEXT NOT NULL,
    run_type TEXT NOT NULL CHECK (run_type IN ('live', 'backfill_walk_forward')),
    model_version TEXT NOT NULL,
    git_sha TEXT,
    horizon_du_short INTEGER NOT NULL,
    horizon_du_macro INTEGER NOT NULL,
    regime_label TEXT NOT NULL,
    regime_summary TEXT NOT NULL,
    changes_from_prev TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_forecast_runs_asof ON forecast_runs (as_of_date, run_type);

CREATE TABLE IF NOT EXISTS scenario_forecasts (
    run_id TEXT NOT NULL,
    target_variable TEXT NOT NULL,
    horizon_du INTEGER NOT NULL,
    target_date TEXT NOT NULL,
    scenario TEXT NOT NULL CHECK (scenario IN ('pessimista', 'base', 'otimista')),
    probability REAL NOT NULL,
    point_forecast REAL NOT NULL,
    lower_80 REAL NOT NULL,
    upper_80 REAL NOT NULL,
    lower_95 REAL NOT NULL,
    upper_95 REAL NOT NULL,
    focus_median_ref REAL,
    focus_top5_ref REAL,
    triggers_json TEXT,
    narrative TEXT,
    PRIMARY KEY (run_id, target_variable, horizon_du, scenario),
    FOREIGN KEY (run_id) REFERENCES forecast_runs (run_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sf_var_horizon ON scenario_forecasts (target_variable, horizon_du, target_date);

CREATE TABLE IF NOT EXISTS scenario_trajectories (
    run_id TEXT NOT NULL,
    target_variable TEXT NOT NULL,
    scenario TEXT NOT NULL CHECK (scenario IN ('pessimista', 'base', 'otimista')),
    step_date TEXT NOT NULL,
    value REAL NOT NULL,
    lower_80 REAL,
    upper_80 REAL,
    PRIMARY KEY (run_id, target_variable, scenario, step_date),
    FOREIGN KEY (run_id) REFERENCES forecast_runs (run_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS scenario_realized (
    run_id TEXT NOT NULL,
    target_variable TEXT NOT NULL,
    horizon_du INTEGER NOT NULL,
    target_date TEXT NOT NULL,
    scenario TEXT NOT NULL,
    forecast_value REAL NOT NULL,
    lower_80 REAL NOT NULL,
    upper_80 REAL NOT NULL,
    lower_95 REAL NOT NULL,
    upper_95 REAL NOT NULL,
    focus_ref_value REAL,
    realized_value REAL,
    realized_date TEXT,
    abs_error REAL,
    sq_error REAL,
    pct_error REAL,
    signed_error REAL,
    inside_80 INTEGER,
    inside_95 INTEGER,
    closest_scenario_flag INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('pendente', 'em_andamento', 'fechado')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (run_id, target_variable, horizon_du, scenario),
    FOREIGN KEY (run_id) REFERENCES forecast_runs (run_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sr_lookup ON scenario_realized (target_variable, horizon_du, status);

CREATE TABLE IF NOT EXISTS validation_metrics (
    computed_at TEXT NOT NULL,
    run_type TEXT NOT NULL,
    target_variable TEXT NOT NULL,
    horizon_du INTEGER NOT NULL,
    n_obs INTEGER NOT NULL,
    mae REAL,
    rmse REAL,
    mape REAL,
    bias REAL,
    hit_rate REAL,
    cov_80 REAL,
    cov_95 REAL,
    brier_or_rps REAL,
    mae_focus_ref REAL,
    mae_naive_ref REAL,
    skill_vs_focus REAL,
    skill_vs_naive REAL,
    PRIMARY KEY (run_type, target_variable, horizon_du)
);

CREATE TABLE IF NOT EXISTS ml_forecasts (
    run_id TEXT NOT NULL,
    as_of_date TEXT NOT NULL,
    run_type TEXT NOT NULL,
    target_variable TEXT NOT NULL,
    horizon_du INTEGER NOT NULL,
    target_date TEXT NOT NULL,
    model_name TEXT NOT NULL,
    ci_method TEXT NOT NULL,
    point_forecast REAL NOT NULL,
    lower_80 REAL NOT NULL,
    upper_80 REAL NOT NULL,
    lower_95 REAL NOT NULL,
    upper_95 REAL NOT NULL,
    best_alpha REAL NOT NULL,
    shrink_weight REAL NOT NULL,
    train_n INTEGER NOT NULL,
    cv_folds INTEGER NOT NULL,
    cv_mae REAL,
    cv_rmse REAL,
    cv_naive_rmse REAL,
    cv_skill_vs_naive REAL,
    cv_cov_80 REAL,
    features_json TEXT,
    coeffs_json TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (run_id, target_variable, horizon_du),
    FOREIGN KEY (run_id) REFERENCES forecast_runs (run_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ml_var_horizon ON ml_forecasts (target_variable, horizon_du, target_date);

CREATE TABLE IF NOT EXISTS ml_realized (
    run_id TEXT NOT NULL,
    target_variable TEXT NOT NULL,
    horizon_du INTEGER NOT NULL,
    target_date TEXT NOT NULL,
    forecast_value REAL NOT NULL,
    lower_80 REAL NOT NULL,
    upper_80 REAL NOT NULL,
    lower_95 REAL NOT NULL,
    upper_95 REAL NOT NULL,
    realized_value REAL,
    realized_date TEXT,
    abs_error REAL,
    sq_error REAL,
    pct_error REAL,
    signed_error REAL,
    inside_80 INTEGER,
    inside_95 INTEGER,
    status TEXT NOT NULL CHECK (status IN ('pendente', 'em_andamento', 'fechado')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (run_id, target_variable, horizon_du),
    FOREIGN KEY (run_id) REFERENCES forecast_runs (run_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_mlr_lookup ON ml_realized (target_variable, horizon_du, status);

CREATE TABLE IF NOT EXISTS ml_validation_metrics (
    computed_at TEXT NOT NULL,
    run_type TEXT NOT NULL,
    target_variable TEXT NOT NULL,
    horizon_du INTEGER NOT NULL,
    n_obs INTEGER NOT NULL,
    mae REAL,
    rmse REAL,
    mape REAL,
    bias REAL,
    hit_rate REAL,
    cov_80 REAL,
    cov_95 REAL,
    mae_naive_ref REAL,
    skill_vs_naive REAL,
    PRIMARY KEY (run_type, target_variable, horizon_du)
);

CREATE TABLE IF NOT EXISTS bvar_forecasts (
    run_id TEXT NOT NULL,
    as_of_date TEXT NOT NULL,
    run_type TEXT NOT NULL,
    target_variable TEXT NOT NULL,
    horizon_du INTEGER NOT NULL,
    target_date TEXT NOT NULL,
    model_name TEXT NOT NULL,
    ci_method TEXT NOT NULL,
    point_forecast REAL NOT NULL,
    lower_80 REAL NOT NULL,
    upper_80 REAL NOT NULL,
    lower_95 REAL NOT NULL,
    upper_95 REAL NOT NULL,
    lambda_tightness REAL NOT NULL,
    lags INTEGER NOT NULL,
    train_n INTEGER NOT NULL,
    cv_folds INTEGER NOT NULL,
    cv_rmse_std REAL,
    n_draws INTEGER NOT NULL,
    system_vars_json TEXT,
    joint_scenarios_json TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (run_id, target_variable, horizon_du),
    FOREIGN KEY (run_id) REFERENCES forecast_runs (run_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_bvar_var_horizon ON bvar_forecasts (target_variable, horizon_du, target_date);

CREATE TABLE IF NOT EXISTS bvar_trajectories (
    run_id TEXT NOT NULL,
    target_variable TEXT NOT NULL,
    step_date TEXT NOT NULL,
    value REAL NOT NULL,
    lower_80 REAL NOT NULL,
    upper_80 REAL NOT NULL,
    PRIMARY KEY (run_id, target_variable, step_date),
    FOREIGN KEY (run_id) REFERENCES forecast_runs (run_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS bvar_realized (
    run_id TEXT NOT NULL,
    target_variable TEXT NOT NULL,
    horizon_du INTEGER NOT NULL,
    target_date TEXT NOT NULL,
    forecast_value REAL NOT NULL,
    lower_80 REAL NOT NULL,
    upper_80 REAL NOT NULL,
    lower_95 REAL NOT NULL,
    upper_95 REAL NOT NULL,
    realized_value REAL,
    realized_date TEXT,
    abs_error REAL,
    sq_error REAL,
    pct_error REAL,
    signed_error REAL,
    inside_80 INTEGER,
    inside_95 INTEGER,
    status TEXT NOT NULL CHECK (status IN ('pendente', 'em_andamento', 'fechado')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (run_id, target_variable, horizon_du),
    FOREIGN KEY (run_id) REFERENCES forecast_runs (run_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_bvarr_lookup ON bvar_realized (target_variable, horizon_du, status);

CREATE TABLE IF NOT EXISTS bvar_validation_metrics (
    computed_at TEXT NOT NULL,
    run_type TEXT NOT NULL,
    target_variable TEXT NOT NULL,
    horizon_du INTEGER NOT NULL,
    n_obs INTEGER NOT NULL,
    mae REAL,
    rmse REAL,
    mape REAL,
    bias REAL,
    hit_rate REAL,
    cov_80 REAL,
    cov_95 REAL,
    mae_naive_ref REAL,
    skill_vs_naive REAL,
    PRIMARY KEY (run_type, target_variable, horizon_du)
);

-- Governança operacional
CREATE TABLE IF NOT EXISTS pipeline_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    command TEXT NOT NULL,
    status TEXT NOT NULL,
    sources_json TEXT,
    rows_upserted INTEGER NOT NULL DEFAULT 0,
    db_size_bytes INTEGER,
    error_summary TEXT
);
"""


def utc_now_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat()


def connect_db(db_path: Path, *, wal: bool = True) -> sqlite3.Connection:
    """Abre conexão SQLite configurada com foreign keys e WAL (em execução)."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=60.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    if wal:
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA synchronous = NORMAL;")
    conn.execute("PRAGMA temp_store = MEMORY;")
    return conn


@contextmanager
def db_session(db_path: Path, *, wal: bool = True) -> Iterator[sqlite3.Connection]:
    conn = connect_db(db_path, wal=wal)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


DAILY_MIGRATION_COLS: tuple[str, ...] = (
    "dfii10", "t5yie", "t10yie", "hy_spread", "eurusd", "fxi", "ezu", "eem",
    "gold_fut", "gld", "silver_fut", "copper_fut", "dbc", "dba",
    "soy_fut", "corn_fut", "coffee_fut", "sugar_fut",
    "gold_silver_ratio", "copper_gold_ratio",
    "debb11", "lfin11", "kncr11", "kdif11", "juro11",
    "usdb11", "wrld11", "nasd11", "divo11", "ndiv11",
    "ib5m11", "gold11", "cmdb11", "agri11", "hash11",
    "tesouro_pre_2y", "tesouro_pre_5y", "tesouro_ipca_2y", "tesouro_ipca_5y", "tesouro_ipca_10y",
    "tesouro_be_2y", "tesouro_be_5y", "tesouro_be_2y_comp", "tesouro_be_5y_comp", "curve_slope_ipca",
    "tesouro_pre_selic_spread", "tesouro_br_us_spread_5y",
    "nfci", "ig_spread", "reservas_int", "btc_usd", "qqq", "vt", "emb",
    "embi_brasil", "embi_is_proxy", "dgs5", "vxewz", "em_oas",
)

MONTHLY_MIGRATION_COLS: tuple[str, ...] = (
    "dfii10", "t5yie", "t10yie", "hy_spread",
    "us_cpi", "us_core_cpi", "us_core_pce", "us_indpro", "us_retail", "us_payems", "us_unrate",
    "ez_hicp", "cn_cpi", "imf_comm_all", "imf_copper", "imf_iron_ore", "imf_food",
    "gold_fut", "gld", "silver_fut", "copper_fut", "dbc", "dba",
    "soy_fut", "corn_fut", "coffee_fut", "sugar_fut", "fxi", "ezu", "eem",
    "gold_silver_ratio", "copper_gold_ratio",
    "us_cpi_yoy", "us_core_cpi_yoy", "us_core_pce_yoy", "us_indpro_yoy", "us_retail_yoy",
    "us_payems_mom", "ez_hicp_yoy", "cn_cpi_yoy",
    "imf_comm_all_yoy", "imf_copper_yoy", "imf_iron_ore_yoy", "imf_food_yoy",
    "gold_yoy", "dba_yoy", "dbc_yoy",
    "us_growth_score", "us_inflation_score", "global_demand_score",
    "gold_demand_score", "agri_demand_score",
    "tesouro_pre_short", "tesouro_pre_long", "tesouro_ipca_short", "tesouro_ipca_long",
    "curve_slope_pre",
    "tesouro_pre_2y", "tesouro_pre_5y", "tesouro_ipca_2y", "tesouro_ipca_5y", "tesouro_ipca_10y",
    "tesouro_be_2y", "tesouro_be_5y", "tesouro_be_2y_comp", "tesouro_be_5y_comp", "curve_slope_ipca",
    "tesouro_pre_selic_spread", "tesouro_be_focus_gap", "tesouro_ipca_long_delta_3m",
    "tesouro_br_us_spread_5y", "tesouro_curve_stress_score",
    "dgs2", "nfci", "ig_spread",
    "ipca_15", "ipca_servicos_sub", "desocupacao_pnad",
    "pim_pf", "pim_yoy", "pmc_varejo", "pmc_yoy",
    "nfsp_primario_pib", "conta_corrente_pib", "reservas_int",
    "ic_br", "ic_br_yoy", "focus_dbgg_y0", "focus_primario_y0", "emb",
    "embi_brasil", "embi_is_proxy", "embi_delta_3m", "embi_zscore",
    "dgs5", "vxewz", "em_oas",
)


def _ensure_real_columns(conn: sqlite3.Connection, table_name: str, columns: tuple[str, ...]) -> None:
    """Migração idempotente: adiciona colunas ausentes em bancos SQLite legados."""
    existing = {str(r[1]) for r in conn.execute(f"PRAGMA table_info({table_name})").fetchall()}
    for col in columns:
        if col not in existing:
            conn.execute(f"ALTER TABLE {table_name} ADD COLUMN {col} REAL")


def _ensure_column(conn: sqlite3.Connection, table_name: str, col_name: str, col_type: str) -> None:
    existing = {str(r[1]) for r in conn.execute(f"PRAGMA table_info({table_name})").fetchall()}
    if col_name not in existing:
        conn.execute(f"ALTER TABLE {table_name} ADD COLUMN {col_name} {col_type}")


def init_db(conn: sqlite3.Connection) -> None:
    """Cria tabelas/índices idempotentes, migra colunas novas e registra versão do schema."""
    conn.executescript(SCHEMA_SQL)
    _ensure_real_columns(conn, "macro_panel_daily", DAILY_MIGRATION_COLS)
    _ensure_real_columns(conn, "macro_panel_monthly", MONTHLY_MIGRATION_COLS)
    _ensure_column(conn, "bvar_forecasts", "joint_scenarios_json", "TEXT")
    conn.execute(
        """
        INSERT INTO schema_meta (key, value, updated_at)
        VALUES ('schema_version', '10', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
        """,
        (utc_now_iso(),),
    )
    conn.commit()


def upsert_raw_sgs(conn: sqlite3.Connection, rows: Iterable[tuple[Any, ...]]) -> int:
    data = list(rows)
    if not data:
        return 0
    conn.executemany(
        """
        INSERT INTO raw_sgs (series_name, sgs_code, ref_date, value, ingested_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(series_name, ref_date) DO UPDATE SET
            sgs_code = excluded.sgs_code,
            value = excluded.value,
            ingested_at = excluded.ingested_at
        """,
        data,
    )
    return len(data)


def upsert_raw_focus(conn: sqlite3.Connection, rows: Iterable[tuple[Any, ...]]) -> int:
    data = list(rows)
    if not data:
        return 0
    conn.executemany(
        """
        INSERT INTO raw_focus (
            endpoint, indicator, survey_date, ref_period, ref_base, smoothed,
            mean, median, std, min_val, max_val, respondents, ingested_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(endpoint, indicator, survey_date, ref_period, ref_base, smoothed) DO UPDATE SET
            mean = excluded.mean,
            median = excluded.median,
            std = excluded.std,
            min_val = excluded.min_val,
            max_val = excluded.max_val,
            respondents = excluded.respondents,
            ingested_at = excluded.ingested_at
        """,
        data,
    )
    return len(data)


def upsert_raw_tesouro(conn: sqlite3.Connection, rows: Iterable[tuple[Any, ...]]) -> int:
    data = list(rows)
    if not data:
        return 0
    conn.executemany(
        """
        INSERT INTO raw_tesouro (
            bond_type, maturity_date, ref_date, buy_rate, sell_rate, buy_pu, sell_pu, ingested_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(bond_type, maturity_date, ref_date) DO UPDATE SET
            buy_rate = excluded.buy_rate,
            sell_rate = excluded.sell_rate,
            buy_pu = excluded.buy_pu,
            sell_pu = excluded.sell_pu,
            ingested_at = excluded.ingested_at
        """,
        data,
    )
    return len(data)


def upsert_raw_tesouro_meta(conn: sqlite3.Connection, rows: Iterable[tuple[Any, ...]]) -> int:
    data = list(rows)
    if not data:
        return 0
    conn.executemany(
        """
        INSERT INTO raw_tesouro_meta (
            bond_type, maturity_date, ref_date, bond_name, isin_code, indexer,
            available_buy, available_sell, buy_rate, sell_rate, buy_pu, sell_pu,
            min_inv_amt, min_red_qty, conv_date, api_timestamp, features_json, ingested_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(bond_type, maturity_date) DO UPDATE SET
            ref_date = excluded.ref_date,
            bond_name = excluded.bond_name,
            isin_code = excluded.isin_code,
            indexer = excluded.indexer,
            available_buy = excluded.available_buy,
            available_sell = excluded.available_sell,
            buy_rate = excluded.buy_rate,
            sell_rate = excluded.sell_rate,
            buy_pu = excluded.buy_pu,
            sell_pu = excluded.sell_pu,
            min_inv_amt = excluded.min_inv_amt,
            min_red_qty = excluded.min_red_qty,
            conv_date = excluded.conv_date,
            api_timestamp = excluded.api_timestamp,
            features_json = excluded.features_json,
            ingested_at = excluded.ingested_at
        """,
        data,
    )
    return len(data)


def upsert_raw_fred(conn: sqlite3.Connection, rows: Iterable[tuple[Any, ...]]) -> int:
    data = list(rows)
    if not data:
        return 0
    conn.executemany(
        """
        INSERT INTO raw_fred (series_id, ref_date, value, ingested_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(series_id, ref_date) DO UPDATE SET
            value = excluded.value,
            ingested_at = excluded.ingested_at
        """,
        data,
    )
    return len(data)


def upsert_raw_market(conn: sqlite3.Connection, rows: Iterable[tuple[Any, ...]]) -> int:
    data = list(rows)
    if not data:
        return 0
    conn.executemany(
        """
        INSERT INTO raw_market (ticker, ref_date, close, adj_close, volume, ingested_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(ticker, ref_date) DO UPDATE SET
            close = excluded.close,
            adj_close = excluded.adj_close,
            volume = excluded.volume,
            ingested_at = excluded.ingested_at
        """,
        data,
    )
    return len(data)


def upsert_raw_ipeadata(conn: sqlite3.Connection, rows: Iterable[tuple[Any, ...]]) -> int:
    data = list(rows)
    if not data:
        return 0
    conn.executemany(
        """
        INSERT INTO raw_ipeadata (series_name, sercodigo, ref_date, value, ingested_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(series_name, ref_date) DO UPDATE SET
            sercodigo = excluded.sercodigo,
            value = excluded.value,
            ingested_at = excluded.ingested_at
        """,
        data,
    )
    return len(data)


def compact_raw_tables(
    conn: sqlite3.Connection,
    *,
    focus_retention_days: int = 365 * 4,
    tesouro_retention_days: int = 365 * 3,
    reference_date: date | None = None,
) -> dict[str, int]:
    """Aplica retenção inteligente em Focus/Tesouro para manter o SQLite compacto (< 50 MB)."""
    ref = reference_date or date.today()
    focus_cutoff = (ref - timedelta(days=focus_retention_days)).isoformat()
    tesouro_cutoff = (ref - timedelta(days=tesouro_retention_days)).isoformat()

    cur_focus = conn.execute(
        "DELETE FROM raw_focus WHERE survey_date < ? AND ref_base != 0",
        (focus_cutoff,),
    )
    # Remove linhas diárias antigas do Tesouro mantendo apenas fechamentos semanais (sexta) se > cutoff
    cur_tesouro = conn.execute(
        """
        DELETE FROM raw_tesouro
        WHERE ref_date < ?
          AND CAST(strftime('%w', ref_date) AS INTEGER) NOT IN (5)
        """,
        (tesouro_cutoff,),
    )
    return {
        "focus_pruned": cur_focus.rowcount if cur_focus.rowcount > 0 else 0,
        "tesouro_pruned": cur_tesouro.rowcount if cur_tesouro.rowcount > 0 else 0,
    }


def replace_table_from_df(conn: sqlite3.Connection, table_name: str, df: pd.DataFrame) -> None:
    """Substitui atomicamente tabelas analíticas reconstruídas pelo comando build."""
    allowed = {"macro_panel_daily", "macro_panel_monthly", "indicators_summary"}
    if table_name not in allowed:
        raise ValueError(f"Tabela não permitida para substituição integral: {table_name}")
    conn.execute(f"DELETE FROM {table_name}")
    if df.empty:
        return
    clean_df = df.where(pd.notna(df), None)
    cols = list(clean_df.columns)
    placeholders = ", ".join(["?"] * len(cols))
    col_sql = ", ".join(cols)
    sql = f"INSERT INTO {table_name} ({col_sql}) VALUES ({placeholders})"
    conn.executemany(sql, (tuple(row) for row in clean_df.itertuples(index=False, name=None)))


def record_pipeline_run_start(conn: sqlite3.Connection, command: str) -> int:
    cur = conn.execute(
        """
        INSERT INTO pipeline_runs (started_at, command, status, rows_upserted)
        VALUES (?, ?, 'running', 0)
        """,
        (utc_now_iso(), command),
    )
    conn.commit()
    return int(cur.lastrowid or 0)


def record_pipeline_run_finish(
    conn: sqlite3.Connection,
    run_db_id: int,
    *,
    status: str,
    sources: dict[str, Any] | None = None,
    rows_upserted: int = 0,
    db_path: Path | None = None,
    error_summary: str | None = None,
) -> None:
    size_bytes = db_path.stat().st_size if db_path and db_path.exists() else None
    conn.execute(
        """
        UPDATE pipeline_runs
        SET finished_at = ?,
            status = ?,
            sources_json = ?,
            rows_upserted = ?,
            db_size_bytes = ?,
            error_summary = ?
        WHERE id = ?
        """,
        (
            utc_now_iso(),
            status,
            json.dumps(sources or {}, ensure_ascii=False),
            rows_upserted,
            size_bytes,
            error_summary,
            run_db_id,
        ),
    )
    conn.commit()


def finalize_sqlite_for_git(db_path: Path) -> str:
    """Executa checkpoint WAL, converte para DELETE, VACUUM, ANALYZE e integrity_check."""
    conn = sqlite3.connect(str(db_path), timeout=60.0)
    try:
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
        conn.execute("PRAGMA journal_mode = DELETE;")
        conn.execute("VACUUM;")
        conn.execute("ANALYZE;")
        row = conn.execute("PRAGMA integrity_check;").fetchone()
        result = str(row[0]) if row else "unknown"
        if result.lower() != "ok":
            raise RuntimeError(f"Falha no PRAGMA integrity_check do SQLite: {result}")
        conn.commit()
        return result
    finally:
        conn.close()


def query_df(conn: sqlite3.Connection, sql: str, params: tuple[Any, ...] = ()) -> pd.DataFrame:
    return pd.read_sql_query(sql, conn, params=params)
