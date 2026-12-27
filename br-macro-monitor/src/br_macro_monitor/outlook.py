"""Motor de cenários (Pessimista / Base / Otimista), fan charts e histórico append-only."""

from __future__ import annotations

import json
import sqlite3
from datetime import date, timedelta
from typing import Any

import numpy as np
import pandas as pd

from br_macro_monitor.bvar_forecast import generate_bvar_forecasts
from br_macro_monitor.config import (
    IPCA_TARGET_CENTER,
    TARGET_DECIMALS,
    TARGET_LABELS_PT,
    TARGET_VARIABLES,
    RunType,
    Settings,
)
from br_macro_monitor.db import query_df, utc_now_iso
from br_macro_monitor.features import build_macro_panels, classify_regime
from br_macro_monitor.ml_forecast import generate_ml_forecasts

FOCUS_MAP: dict[str, tuple[str, str]] = {
    "ipca_12m": ("ExpectativasMercadoAnuais", "IPCA"),
    "selic_meta": ("ExpectativasMercadoAnuais", "Selic"),
    "ptax_venda": ("ExpectativasMercadoAnuais", "Câmbio"),
}

# Se True, valores mais altos correspondem ao cenário pessimista (ex.: inflação, juros, câmbio, dívida).
HIGHER_IS_PESSIMISTIC: dict[str, bool] = {
    "ipca_12m": True,
    "selic_meta": True,
    "ptax_venda": True,
    "dbgg_pib": True,
    "ibcbr_sa": False,
    "bvsp": False,
}

# Desvio anualizado fallback caso o histórico disponível seja muito curto.
DEFAULT_ANNUAL_VOL: dict[str, float] = {
    "ipca_12m": 1.15,
    "selic_meta": 1.50,
    "ptax_venda": 0.45,
    "ibcbr_sa": 2.40,
    "dbgg_pib": 2.20,
    "bvsp": 18500.0,
}


def add_business_days(start: date, n_du: int) -> date:
    """Adiciona dias úteis (seg–sex) de forma determinística."""
    cur = pd.Timestamp(start) + pd.offsets.BDay(n_du)
    return cur.date()


def _focus_ref_for_asof(
    conn: sqlite3.Connection,
    target_var: str,
    target_date: date,
    as_of_date: date,
) -> tuple[float | None, float | None, float | None]:
    """Retorna (mediana, desvio-padrão, mediana_top5) disponíveis estritamente até as_of_date."""
    if target_var not in FOCUS_MAP:
        return None, None, None
    ep, ind = FOCUS_MAP[target_var]
    yr = str(target_date.year)
    row = conn.execute(
        """
        SELECT median, std
        FROM raw_focus
        WHERE endpoint = ? AND indicator = ? AND ref_period = ?
          AND ref_base = 0 AND survey_date <= ?
        ORDER BY survey_date DESC
        LIMIT 1
        """,
        (ep, ind, yr, as_of_date.isoformat()),
    ).fetchone()
    if row is None:
        # Fallback para ano corrente do snapshot
        row = conn.execute(
            """
            SELECT median, std
            FROM raw_focus
            WHERE endpoint = ? AND indicator = ? AND ref_period = ?
              AND ref_base = 0 AND survey_date <= ?
            ORDER BY survey_date DESC
            LIMIT 1
            """,
            (ep, ind, str(as_of_date.year), as_of_date.isoformat()),
        ).fetchone()
    med = float(row[0]) if row and row[0] is not None else None
    std = float(row[1]) if row and row[1] is not None else None

    top5_val: float | None = None
    if ind in ("IPCA", "Selic"):
        t5 = conn.execute(
            """
            SELECT median
            FROM raw_focus
            WHERE endpoint = 'ExpectativasMercadoTop5Anuais' AND indicator = ?
              AND ref_period = ? AND ref_base = 0 AND survey_date <= ?
            ORDER BY survey_date DESC
            LIMIT 1
            """,
            (ind, yr, as_of_date.isoformat()),
        ).fetchone()
        if t5 and t5[0] is not None:
            top5_val = float(t5[0])
    return med, std, top5_val


def _extract_variable_history(monthly_df: pd.DataFrame, daily_df: pd.DataFrame, var: str) -> pd.Series:
    if var in {"selic_meta", "ptax_venda", "bvsp"} and not daily_df.empty and var in daily_df.columns:
        s = pd.to_numeric(daily_df[var], errors="coerce").dropna()
        s.index = pd.to_datetime(daily_df.loc[s.index, "ref_date"])
        return s.sort_index()
    if not monthly_df.empty and var in monthly_df.columns:
        s = pd.to_numeric(monthly_df[var], errors="coerce").dropna()
        s.index = pd.to_datetime(monthly_df.loc[s.index, "ref_date"])
        return s.sort_index()
    return pd.Series(dtype=float)


def _calibrate_probabilities(
    growth_score: float,
    inflation_score: float,
    fiscal_pressure: float,
    global_fci: float,
    focus_div_ipca: float,
    us_inflation_score: float = 0.0,
    global_demand_score: float = 0.0,
    gold_demand_score: float = 0.0,
    agri_demand_score: float = 0.0,
    curve_stress_score: float = 0.0,
) -> dict[str, float]:
    """Calibra probabilidades transparentes que somam exatamente 100%."""
    risk_index = (
        0.32 * np.clip(inflation_score, -2.0, 2.0)
        - 0.22 * np.clip(growth_score, -2.0, 2.0)
        + 0.18 * np.clip(fiscal_pressure / 3.0, -1.5, 2.0)
        + 0.16 * np.clip(global_fci, -2.0, 2.0)
        + 0.12 * np.clip(focus_div_ipca, -1.0, 1.0)
        + 0.10 * np.clip(us_inflation_score, -2.0, 2.0)
        + 0.08 * np.clip(gold_demand_score, -2.0, 2.0)
        - 0.12 * np.clip(global_demand_score, -2.0, 2.0)
        - 0.08 * np.clip(agri_demand_score, -2.0, 2.0)
        + 0.10 * np.clip(curve_stress_score, -2.0, 2.0)
    )
    # Base ancorada em 55%; inclinação para pessimista ou otimista conforme índice de risco
    p_pess = float(np.clip(0.24 + 0.10 * risk_index, 0.12, 0.48))
    p_opt = float(np.clip(0.21 - 0.08 * risk_index, 0.10, 0.42))
    p_base = round(1.0 - p_pess - p_opt, 4)
    p_pess = round(p_pess, 4)
    p_opt = round(1.0 - p_base - p_pess, 4)
    return {"pessimista": p_pess, "base": p_base, "otimista": p_opt}


def _estimate_horizon_vol(hist: pd.Series, horizon_du: int, var: str) -> float:
    default_1y = DEFAULT_ANNUAL_VOL.get(var, 1.0)
    if len(hist) < 24:
        return float(default_1y * np.sqrt(horizon_du / 252.0))
    is_daily = len(hist) > 180 and (hist.index[-1] - hist.index[0]).days / max(len(hist), 1) < 10
    if is_daily:
        step = horizon_du
        diffs = hist.diff(step).dropna() if len(hist) > step + 30 else hist.diff(21).dropna() * np.sqrt(horizon_du / 21.0)
    else:
        step_m = max(1, round(horizon_du / 21.0))
        diffs = hist.diff(step_m).dropna() if len(hist) > step_m + 12 else hist.diff(1).dropna() * np.sqrt(step_m)
    vol = float(diffs.tail(60).std()) if len(diffs) >= 8 else default_1y * np.sqrt(horizon_du / 252.0)
    if not np.isfinite(vol) or vol <= 1e-6:
        vol = default_1y * np.sqrt(horizon_du / 252.0)
    return vol


def _build_triggers(var: str, base_val: float, pess_val: float, opt_val: float) -> list[str]:
    dec = TARGET_DECIMALS.get(var, 2)

    def fmt(v: float) -> str:
        return f"{v:,.{dec}f}".replace(",", "X").replace(".", ",").replace("X", ".")
    if var == "ipca_12m":
        return [
            f"Migração para Pessimista se núcleos/serviços acelerarem e projeção superar {fmt(pess_val)}%.",
            f"Migração para Otimista se difusão recuar e IPCA 12m convergir abaixo de {fmt(opt_val)}%.",
        ]
    if var == "selic_meta":
        return [
            f"Viés Pessimista se desancoragem do Focus exigir Selic ≥ {fmt(pess_val)}% a.a.",
            f"Viés Otimista se queda das expectativas permitir Selic ≤ {fmt(opt_val)}% a.a.",
        ]
    if var == "ptax_venda":
        return [
            f"Estresse cambial acima de R$ {fmt(pess_val)} com dólar global forte ou ruído fiscal.",
            f"Apreciação para abaixo de R$ {fmt(opt_val)} com entrada de fluxo e alívio nos Treasuries.",
        ]
    if var == "dbgg_pib":
        return [
            f"Pressão fiscal caso DBGG/PIB ultrapasse {fmt(pess_val)}% do PIB.",
            f"Ancoragem fiscal caso resultado primário leve dívida abaixo de {fmt(opt_val)}% do PIB.",
        ]
    if var == "ibcbr_sa":
        return [
            f"Desaceleração se IBC-Br recuar abaixo de {fmt(pess_val)} pts.",
            f"Tração acima do esperado se IBC-Br superar {fmt(opt_val)} pts.",
        ]
    return [
        f"Cenário adverso caso Ibovespa rompa abaixo de {fmt(pess_val)} pts com abertura de curva.",
        f"Cenário construtivo se Ibovespa avançar acima de {fmt(opt_val)} pts com fechamento dos juros reais.",
    ]


def _educational_asset_reading(regime_label: str) -> str:
    readings = {
        "Desinflação": (
            "Leitura educacional (não é recomendação): ambientes de desinflação costumam favorecer "
            "duration em renda fixa (prefixados e IPCA+ intermediários) e ativos sensíveis a juros."
        ),
        "Reflação / Desaceleração": (
            "Leitura educacional (não é recomendação): desaceleração com inflação cedendo tende a "
            "reforçar busca por qualidade em crédito, pós-fixados líquidos e juros reais."
        ),
        "Superaquecimento / Aperto": (
            "Leitura educacional (não é recomendação): pressão inflacionária com atividade forte "
            "historicamente beneficia indexados à Selic (LFT) e proteção inflacionária de curto prazo."
        ),
        "Estagflação": (
            "Leitura educacional (não é recomendação): estagflação exige atenção redobrada à preservação "
            "de capital, liquidez, ativos indexados ao IPCA curto e diversificação cambial/global."
        ),
    }
    return readings.get(
        regime_label,
        "Leitura educacional (não é recomendação): diversificação entre indexadores tende a reduzir risco de regime.",
    )


def _summarize_changes_from_prev(
    conn: sqlite3.Connection,
    as_of_iso: str,
    regime_label: str,
    probs: dict[str, float],
    base_252: dict[str, float],
) -> str:
    prev_run = conn.execute(
        """
        SELECT run_id, as_of_date, regime_label
        FROM forecast_runs
        WHERE as_of_date < ?
        ORDER BY as_of_date DESC, created_at DESC
        LIMIT 1
        """,
        (as_of_iso,),
    ).fetchone()
    if prev_run is None:
        return "Primeira execução registrada na base histórica de cenários."

    parts: list[str] = []
    if prev_run["regime_label"] != regime_label:
        parts.append(f"Regime migrou de {prev_run['regime_label']} para {regime_label}.")
    else:
        parts.append(f"Regime mantido em {regime_label} desde {prev_run['as_of_date']}.")

    prev_rows = conn.execute(
        """
        SELECT target_variable, point_forecast, probability
        FROM scenario_forecasts
        WHERE run_id = ? AND horizon_du = 252 AND scenario = 'base'
        """,
        (prev_run["run_id"],),
    ).fetchall()
    prev_map = {r["target_variable"]: float(r["point_forecast"]) for r in prev_rows}
    prev_p_base = float(prev_rows[0]["probability"]) if prev_rows else None

    if prev_p_base is not None:
        dp = (probs["base"] - prev_p_base) * 100.0
        if abs(dp) >= 0.5:
            parts.append(f"Probabilidade do cenário base variou {dp:+.1f} p.p.")

    for var in ("ipca_12m", "selic_meta", "ptax_venda"):
        if var in prev_map and var in base_252:
            delta = base_252[var] - prev_map[var]
            if abs(delta) >= 0.05:
                parts.append(f"{TARGET_LABELS_PT[var]} (252 DU): {delta:+.2f}.")
    return " ".join(parts)


def generate_outlook(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    as_of_date: date | None = None,
    run_type: RunType = "live",
    force: bool = False,
) -> dict[str, Any] | None:
    """Gera e persiste de forma append-only um run completo de cenários (63 DU e 252 DU)."""
    ref_date = as_of_date or date.today()
    as_of_iso = ref_date.isoformat()
    run_id = f"{'live' if run_type == 'live' else 'bt'}_{as_of_iso}"

    existing = conn.execute("SELECT run_id FROM forecast_runs WHERE run_id = ?", (run_id,)).fetchone()
    if existing and not force:
        return None
    if existing and force:
        conn.execute("DELETE FROM forecast_runs WHERE run_id = ?", (run_id,))

    daily_df, monthly_df = build_macro_panels(conn, as_of_date=as_of_iso)
    if monthly_df.empty:
        return None

    last_m = monthly_df.sort_values("ref_month").iloc[-1]

    def _m_val(col: str) -> float:
        return float(last_m[col]) if col in last_m.index and pd.notna(last_m[col]) else 0.0

    def _m_opt(col: str) -> float | None:
        return float(last_m[col]) if col in last_m.index and pd.notna(last_m[col]) else None

    growth_score = _m_val("regime_growth_score")
    inflation_score = _m_val("regime_inflation_score")
    fiscal_pressure = _m_val("fiscal_pressure")
    global_fci = _m_val("global_fci")
    focus_div_ipca = _m_val("focus_div_ipca")
    us_growth_score = _m_val("us_growth_score")
    us_inflation_score = _m_val("us_inflation_score")
    global_demand_score = _m_val("global_demand_score")
    gold_demand_score = _m_val("gold_demand_score")
    agri_demand_score = _m_val("agri_demand_score")

    # Sinais opcionais da curva do Tesouro Direto (None = sem ajuste artificial se série faltar)
    td_curve_stress_opt = _m_opt("tesouro_curve_stress_score")
    td_curve_stress = td_curve_stress_opt if td_curve_stress_opt is not None else 0.0
    td_be_focus_gap = _m_opt("tesouro_be_focus_gap")
    td_pre_selic_spread = _m_opt("tesouro_pre_selic_spread")
    td_ipca_long_d3m = _m_opt("tesouro_ipca_long_delta_3m")

    regime_label, regime_summary = classify_regime(
        growth_score,
        inflation_score,
        fiscal_pressure,
        global_fci,
        curve_stress_score=td_curve_stress_opt,
    )
    ext_notes: list[str] = []
    if us_inflation_score >= 0.6:
        ext_notes.append("inflação EUA pressionada")
    elif us_inflation_score <= -0.6:
        ext_notes.append("desinflação nos EUA")
    if us_growth_score <= -0.6:
        ext_notes.append("desaceleração industrial EUA")
    if global_demand_score >= 0.6:
        ext_notes.append("demanda global/commodities aquecida")
    elif global_demand_score <= -0.6:
        ext_notes.append("demanda global fraca")
    if gold_demand_score >= 0.6:
        ext_notes.append("busca defensiva elevada (ouro)")
    if agri_demand_score >= 0.6:
        ext_notes.append("alta nas commodities agrárias")
    elif agri_demand_score <= -0.6:
        ext_notes.append("alívio nas commodities agrárias")
    if ext_notes:
        regime_summary = f"{regime_summary} Sinais externos: {', '.join(ext_notes)}."

    curve_notes: list[str] = []
    if td_be_focus_gap is not None and td_be_focus_gap >= 1.2:
        curve_notes.append("inflação implícita (breakeven 2a) bem acima do Focus")
    elif td_be_focus_gap is not None and td_be_focus_gap <= -0.5:
        curve_notes.append("breakeven 2a abaixo do Focus")
    if td_pre_selic_spread is not None and td_pre_selic_spread >= 2.0:
        curve_notes.append("curva Pre 2a precificando aperto ou prêmio elevado")
    elif td_pre_selic_spread is not None and td_pre_selic_spread <= -1.0:
        curve_notes.append("curva Pre 2a precificando cortes de Selic")
    if td_ipca_long_d3m is not None and td_ipca_long_d3m >= 0.6:
        curve_notes.append("abertura forte no juro real longo (3m)")
    elif td_ipca_long_d3m is not None and td_ipca_long_d3m <= -0.6:
        curve_notes.append("fechamento relevante no juro real longo (3m)")
    if curve_notes:
        regime_summary = f"{regime_summary} Curva Tesouro Direto: {', '.join(curve_notes)}."

    probs = _calibrate_probabilities(
        growth_score,
        inflation_score,
        fiscal_pressure,
        global_fci,
        focus_div_ipca,
        us_inflation_score=us_inflation_score,
        global_demand_score=global_demand_score,
        gold_demand_score=gold_demand_score,
        agri_demand_score=agri_demand_score,
        curve_stress_score=td_curve_stress,
    )
    horizons = (settings.horizon_du_short, settings.horizon_du_macro)

    scenario_rows: list[tuple[Any, ...]] = []
    traj_rows: list[tuple[Any, ...]] = []
    base_252_map: dict[str, float] = {}
    asset_note = _educational_asset_reading(regime_label)

    for var in TARGET_VARIABLES:
        hist = _extract_variable_history(monthly_df, daily_df, var)
        if hist.empty:
            continue
        cur = float(hist.iloc[-1])
        higher_pess = HIGHER_IS_PESSIMISTIC.get(var, True)
        sign_pess = 1.0 if higher_pess else -1.0

        # Tendência recente suave (arrefecida para evitar extrapolação explosiva)
        recent_slope_1y = 0.0
        if len(hist) >= 12:
            if var == "ibcbr_sa":
                yoy = (cur / float(hist.iloc[-12]) - 1.0) if float(hist.iloc[-12]) > 0 else 0.015
                recent_slope_1y = cur * float(np.clip(yoy * 0.5, -0.04, 0.05))
            elif var == "bvsp":
                ext_eq = (
                    0.03 * global_demand_score
                    + 0.015 * agri_demand_score
                    - 0.015 * gold_demand_score
                    - 0.015 * float(np.clip(td_curve_stress, -2.0, 2.0))
                )
                recent_slope_1y = cur * float(
                    np.clip(0.06 - 0.04 * global_fci + 0.02 * growth_score + ext_eq, -0.10, 0.18)
                )
            elif var == "dbgg_pib":
                recent_slope_1y = float(np.clip(float(hist.iloc[-1] - hist.iloc[-12]) * 0.65, -2.5, 4.5))

        for h in horizons:
            t_dt = add_business_days(ref_date, h)
            scale = h / 252.0
            f_med, f_std, f_top5 = _focus_ref_for_asof(conn, var, t_dt, ref_date)
            vol_h = _estimate_horizon_vol(hist, h, var)
            if f_std is not None and f_std > 0:
                vol_h = 0.55 * vol_h + 0.45 * (f_std * np.sqrt(max(scale, 0.35)))

            # Projeção base transparente ancorada em Focus (quando disponível) + inércia/reversão à média
            if f_med is not None:
                weight_focus = 0.45 if h == 63 else 0.72
                if var == "ipca_12m":
                    model_anchor = 0.75 * cur + 0.25 * IPCA_TARGET_CENTER
                elif var == "selic_meta":
                    model_anchor = cur + 0.30 * (f_med - cur)
                else:
                    model_anchor = cur
                base_val = (1.0 - weight_focus) * model_anchor + weight_focus * f_med
            else:
                base_val = cur + recent_slope_1y * scale

            # Ajustes externos e da curva do Tesouro Direto (limitados e somente se a série estiver disponível)
            if var == "ipca_12m":
                base_val += 0.18 * float(np.clip(agri_demand_score, -2.0, 2.0)) * scale
                if td_be_focus_gap is not None:
                    # Desconta prêmio típico de liquidez/risco (~0,50 p.p.) embutido no breakeven
                    base_val += 0.10 * float(np.clip(td_be_focus_gap - 0.50, -2.5, 2.5)) * scale
            elif var == "selic_meta":
                if td_pre_selic_spread is not None:
                    # Desconta prêmio de prazo típico (~0,60 p.p.) entre Prefixado 2a e Selic spot
                    base_val += 0.15 * float(np.clip(td_pre_selic_spread - 0.60, -3.5, 3.5)) * scale
            elif var == "ptax_venda":
                fx_adj = (
                    -0.015 * float(np.clip(global_demand_score + 0.5 * agri_demand_score, -2.5, 2.5))
                    + 0.012 * float(np.clip(gold_demand_score, -2.0, 2.0))
                    + 0.008 * float(np.clip(td_curve_stress, -2.0, 2.0))
                )
                base_val += cur * fx_adj * scale
            elif var == "ibcbr_sa":
                base_val += cur * 0.006 * float(np.clip(global_demand_score + 0.5 * agri_demand_score, -2.5, 2.5)) * scale
                if td_ipca_long_d3m is not None:
                    base_val -= cur * 0.004 * float(np.clip(td_ipca_long_d3m, -2.5, 2.5)) * scale

            # Spreads dos cenários Pessimista e Otimista
            pess_val = base_val + sign_pess * (0.95 * vol_h)
            opt_val = base_val - sign_pess * (0.85 * vol_h)

            if var == "ipca_12m":
                base_val = max(0.5, base_val)
                pess_val = max(0.8, pess_val)
                opt_val = max(0.5, opt_val)
            elif var == "selic_meta":
                base_val = max(2.0, base_val)
                pess_val = max(2.0, pess_val)
                opt_val = max(2.0, opt_val)
            elif var in {"ptax_venda", "ibcbr_sa", "bvsp", "dbgg_pib"}:
                base_val = max(0.1, base_val)
                pess_val = max(0.1, pess_val)
                opt_val = max(0.1, opt_val)

            if h == settings.horizon_du_macro:
                base_252_map[var] = base_val

            triggers = _build_triggers(var, base_val, pess_val, opt_val)
            triggers_json = json.dumps(triggers, ensure_ascii=False)

            for sc_name, sc_val in (("pessimista", pess_val), ("base", base_val), ("otimista", opt_val)):
                b80 = 1.2816 * vol_h * (0.85 if sc_name == "base" else 0.72)
                b95 = 1.9600 * vol_h * (0.85 if sc_name == "base" else 0.72)
                narrative = (
                    f"Cenário {sc_name.capitalize()} ({probs[sc_name]*100:.0f}%) para {TARGET_LABELS_PT[var]} "
                    f"em {h} DU ({t_dt.isoformat()}): projeção central {sc_val:.2f}. "
                    f"Regime atual: {regime_label}. {asset_note}"
                )
                scenario_rows.append(
                    (
                        run_id,
                        var,
                        h,
                        t_dt.isoformat(),
                        sc_name,
                        probs[sc_name],
                        round(sc_val, 4),
                        round(sc_val - b80, 4),
                        round(sc_val + b80, 4),
                        round(sc_val - b95, 4),
                        round(sc_val + b95, 4),
                        round(f_med, 4) if f_med is not None else None,
                        round(f_top5, 4) if f_top5 is not None else None,
                        triggers_json,
                        narrative,
                    )
                )

            # Trajetória intermediária para fan chart (somente para horizonte macro 252 DU)
            if h == settings.horizon_du_macro:
                steps = [21, 63, 126, 189, 252]
                for step_du in steps:
                    frac = step_du / float(h)
                    sqrt_f = float(np.sqrt(frac))
                    step_dt = add_business_days(ref_date, step_du).isoformat()
                    for sc_name, sc_end in (("pessimista", pess_val), ("base", base_val), ("otimista", opt_val)):
                        val_step = cur + (sc_end - cur) * frac
                        band_step = 1.2816 * vol_h * sqrt_f * 0.78
                        traj_rows.append(
                            (
                                run_id,
                                var,
                                sc_name,
                                step_dt,
                                round(val_step, 4),
                                round(val_step - band_step, 4),
                                round(val_step + band_step, 4),
                            )
                        )

    changes_txt = _summarize_changes_from_prev(conn, as_of_iso, regime_label, probs, base_252_map)
    now_iso = utc_now_iso()

    conn.execute(
        """
        INSERT INTO forecast_runs (
            run_id, as_of_date, run_type, model_version, git_sha,
            horizon_du_short, horizon_du_macro, regime_label, regime_summary,
            changes_from_prev, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            run_id,
            as_of_iso,
            run_type,
            settings.model_version,
            settings.git_sha,
            settings.horizon_du_short,
            settings.horizon_du_macro,
            regime_label,
            regime_summary,
            changes_txt,
            now_iso,
        ),
    )
    conn.executemany(
        """
        INSERT INTO scenario_forecasts (
            run_id, target_variable, horizon_du, target_date, scenario,
            probability, point_forecast, lower_80, upper_80, lower_95, upper_95,
            focus_median_ref, focus_top5_ref, triggers_json, narrative
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        scenario_rows,
    )
    conn.executemany(
        """
        INSERT INTO scenario_trajectories (
            run_id, target_variable, scenario, step_date, value, lower_80, upper_80
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        traj_rows,
    )
    conn.commit()
    ml_written = generate_ml_forecasts(
        conn,
        settings,
        monthly_df,
        run_id=run_id,
        as_of_date=ref_date,
        run_type=run_type,
        force=force,
    )
    bvar_written = generate_bvar_forecasts(
        conn,
        settings,
        monthly_df,
        run_id=run_id,
        as_of_date=ref_date,
        run_type=run_type,
        force=force,
    )
    return {
        "run_id": run_id,
        "as_of_date": as_of_iso,
        "run_type": run_type,
        "regime_label": regime_label,
        "probabilities": probs,
        "forecasts_written": len(scenario_rows),
        "trajectories_written": len(traj_rows),
        "ml_forecasts_written": ml_written,
        "bvar_forecasts_written": bvar_written,
    }


def backfill_walk_forward_history(
    conn: sqlite3.Connection,
    settings: Settings,
    *,
    months: int = 24,
    end_date: date | None = None,
    force: bool = False,
) -> list[dict[str, Any]]:
    """Reconstrói snapshots mensais históricos estritamente sem look-ahead bias."""
    ref_end = end_date or date.today()
    # Snapshots no último dia útil de cada mês passado (não sobrepõe mês corrente live)
    dates: list[date] = []
    cur_first = date(ref_end.year, ref_end.month, 1)
    for _m in range(1, months + 1):
        prev_end = cur_first - timedelta(days=1)
        b_end = pd.bdate_range(end=prev_end, periods=1)[0].date()
        dates.append(b_end)
        cur_first = date(prev_end.year, prev_end.month, 1)
    dates.reverse()

    created: list[dict[str, Any]] = []
    for snap_dt in dates:
        res = generate_outlook(
            conn,
            settings,
            as_of_date=snap_dt,
            run_type="backfill_walk_forward",
            force=force,
        )
        if res is not None:
            created.append(res)
    return created


def load_latest_run(conn: sqlite3.Connection) -> dict[str, Any] | None:
    row = conn.execute(
        """
        SELECT * FROM forecast_runs
        ORDER BY CASE WHEN run_type = 'live' THEN 0 ELSE 1 END,
                 as_of_date DESC, created_at DESC
        LIMIT 1
        """
    ).fetchone()
    return dict(row) if row else None


def get_scenario_history_series(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    df = query_df(
        conn,
        """
        SELECT r.run_id, r.as_of_date, r.run_type, r.regime_label,
               f.target_variable, f.horizon_du, f.target_date,
               f.scenario, f.probability, f.point_forecast,
               f.lower_80, f.upper_80, f.focus_median_ref
        FROM scenario_forecasts f
        JOIN forecast_runs r ON r.run_id = f.run_id
        ORDER BY r.as_of_date ASC, f.target_variable, f.horizon_du
        """,
    )
    return [
        {str(k): v for k, v in row.items()}
        for row in df.where(pd.notna(df), None).to_dict(orient="records")
    ]
