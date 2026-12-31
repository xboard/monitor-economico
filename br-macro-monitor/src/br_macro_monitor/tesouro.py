"""Geração do dataset oficial do Tesouro Direto para a Calculadora client-side.

Usa exclusivamente dados oficiais ingeridos em raw_tesouro (CSV do Tesouro Transparente)
e raw_tesouro_meta (API pública treasurybondsinfo.json do Tesouro Direto).
"""

from __future__ import annotations

import math
import sqlite3
import unicodedata
from datetime import date, timedelta
from typing import Any

import numpy as np
import pandas as pd

from br_macro_monitor.db import query_df

# Regras oficiais B3 / Tesouro Direto (vigentes em 2025/2026)
B3_CUSTODY_RULES: dict[str, Any] = {
    "standard_pct_aa": 0.20,
    "selic_exempt_brl": 10000.0,
    "renda_mais_exempt_sm": 6,
    "educa_mais_exempt_sm": 4,
    "renda_educa_excess_pct_aa": 0.10,
    "ref_min_wage_brl": 1518.0,
    "charge_model": "pro_rata_diario_no_evento",
    "note": (
        "Desde 2025, a taxa de custódia da B3 deixou de ser debitada semestralmente "
        "(jan/jul) e passou a ser provisionada diariamente e cobrada no primeiro evento "
        "(resgate antecipado, vencimento, cupom semestral ou renda mensal)."
    ),
}


def _safe_float(val: Any) -> float | None:
    if val is None:
        return None
    try:
        f = float(val)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _norm_key(bond_type: str, maturity_date: str) -> str:
    txt = unicodedata.normalize("NFKD", str(bond_type or "")).encode("ascii", "ignore").decode("ascii")
    norm_type = " ".join(txt.lower().split())
    norm_type = norm_type.replace("igp-m", "igpm").replace("c/ juros", "com juros")
    if norm_type.startswith("tesouro renda+"):
        norm_type = "tesouro renda+"
    return f"{norm_type}|{str(maturity_date or '')[:10]}"


def _business_days_approx(d1: date, d2: date) -> int:
    """Conta dias úteis aproximados (seg-sex) entre duas datas ISO."""
    if d2 <= d1:
        return 0
    return max(0, int(np.busday_count(d1.isoformat(), d2.isoformat())))


def classify_tesouro_bond(bond_type: str, maturity_date: str, conv_date_api: str | None = None) -> dict[str, Any]:
    """Classifica família, indexador, estrutura de fluxo e datas contratuais de um título."""
    low = bond_type.lower()
    mat_year = int(maturity_date[:4]) if len(maturity_date) >= 4 and maturity_date[:4].isdigit() else 2030

    if "renda+" in low:
        conv_dt = conv_date_api or f"{mat_year - 19}-01-15"
        conv_yr = conv_dt[:4]
        return {
            "family": "renda_mais",
            "family_label": "RendA+",
            "indexer_label": "IPCA+",
            "cashflow_type": "renda_mensal",
            "coupon_rate_aa": 0.0,
            "amortization_months": 240,
            "conv_date": conv_dt,
            "display_name": f"Tesouro RendA+ {conv_yr}",
            "custody_rule": "Isento até 6 SM/mês no venc.; 0,10% a.a. sobre excedente",
        }
    if "educa+" in low:
        conv_dt = conv_date_api or f"{mat_year - 4}-01-15"
        conv_yr = conv_dt[:4]
        return {
            "family": "educa_mais",
            "family_label": "Educa+",
            "indexer_label": "IPCA+",
            "cashflow_type": "renda_mensal",
            "coupon_rate_aa": 0.0,
            "amortization_months": 60,
            "conv_date": conv_dt,
            "display_name": f"Tesouro Educa+ {conv_yr}",
            "custody_rule": "Isento até 4 SM/mês no venc.; 0,10% a.a. sobre excedente",
        }
    if "selic" in low:
        return {
            "family": "selic",
            "family_label": "Selic",
            "indexer_label": "SELIC",
            "cashflow_type": "bullet",
            "coupon_rate_aa": 0.0,
            "amortization_months": 0,
            "conv_date": None,
            "display_name": f"Tesouro Selic {mat_year}",
            "custody_rule": "Isento até R$ 10.000/CPF; 0,20% a.a. sobre excedente",
        }
    if "igpm" in low:
        has_coupon = "juros" in low
        coupon = 12.0 if (has_coupon and mat_year == 2031) else (6.0 if has_coupon else 0.0)
        suffix = " c/ Juros Semestrais" if has_coupon else ""
        return {
            "family": "igpm",
            "family_label": "IGPM+",
            "indexer_label": "IGP-M+",
            "cashflow_type": "cupom_semestral" if has_coupon else "bullet",
            "coupon_rate_aa": coupon,
            "amortization_months": 0,
            "conv_date": None,
            "display_name": f"Tesouro IGPM+{suffix} {mat_year}",
            "custody_rule": "0,20% a.a. (provisionado diário, cobrado no evento)",
        }
    if "ipca" in low:
        has_coupon = "juros" in low
        suffix = " c/ Juros Semestrais" if has_coupon else ""
        return {
            "family": "ipca",
            "family_label": "IPCA+",
            "indexer_label": "IPCA+",
            "cashflow_type": "cupom_semestral" if has_coupon else "bullet",
            "coupon_rate_aa": 6.0 if has_coupon else 0.0,
            "amortization_months": 0,
            "conv_date": None,
            "display_name": f"Tesouro IPCA+{suffix} {mat_year}",
            "custody_rule": "0,20% a.a. (provisionado diário, cobrado no evento)",
        }
    # Prefixado (LTN / NTN-F)
    has_coupon = "juros" in low
    suffix = " c/ Juros Semestrais" if has_coupon else ""
    return {
        "family": "prefixado",
        "family_label": "Prefixado",
        "indexer_label": "Prefixado",
        "cashflow_type": "cupom_semestral" if has_coupon else "bullet",
        "coupon_rate_aa": 10.0 if has_coupon else 0.0,
        "amortization_months": 0,
        "conv_date": None,
        "display_name": f"Tesouro Prefixado{suffix} {mat_year}",
        "custody_rule": "0,20% a.a. (provisionado diário, cobrado no evento)",
    }


def _interp_rate(points: list[tuple[float, float]], target_years: float) -> float | None:
    """Interpolação linear de taxa ao longo do prazo em anos (sem extrapolação extrema)."""
    if not points:
        return None
    pts = sorted(points, key=lambda x: x[0])
    if len(pts) == 1:
        return pts[0][1] if abs(pts[0][0] - target_years) <= 1.25 else None
    if target_years < pts[0][0] - 0.5 or target_years > pts[-1][0] + 0.5:
        return None
    if target_years <= pts[0][0]:
        return pts[0][1]
    if target_years >= pts[-1][0]:
        return pts[-1][1]
    for i in range(len(pts) - 1):
        x0, y0 = pts[i]
        x1, y1 = pts[i + 1]
        if x0 <= target_years <= x1:
            if abs(x1 - x0) < 1e-9:
                return y0
            t = (target_years - x0) / (x1 - x0)
            return y0 + t * (y1 - y0)
    return None


def _compute_breakevens(
    pre_pts: list[tuple[float, float]],
    ipca_pts: list[tuple[float, float]],
) -> list[dict[str, float]]:
    """Inflação implícita (Fisher) entre curvas oficiais Prefixado e IPCA+ do Tesouro."""
    out: list[dict[str, float]] = []
    if not pre_pts or not ipca_pts:
        return out
    for yr in (1.0, 2.0, 3.0, 5.0, 7.0, 10.0):
        yp = _interp_rate(pre_pts, yr)
        yi = _interp_rate(ipca_pts, yr)
        if yp is not None and yi is not None and yi > -50.0:
            be = ((1.0 + yp / 100.0) / (1.0 + yi / 100.0) - 1.0) * 100.0
            if math.isfinite(be) and -5.0 < be < 30.0:
                out.append(
                    {
                        "years": yr,
                        "pre_rate_pct": round(yp, 2),
                        "ipca_rate_pct": round(yi, 2),
                        "breakeven_pct": round(be, 2),
                    }
                )
    return out


def _compute_bond_stats(hist_df: pd.DataFrame) -> dict[str, Any]:
    """Calcula retorno 12m, variação de taxa, vol anualizada, max drawdown e percentil histórico."""
    out: dict[str, Any] = {
        "ret_12m_pct": None,
        "rate_chg_12m_bps": None,
        "vol_12m_pct": None,
        "max_dd_12m_pct": None,
        "rate_min_hist": None,
        "rate_max_hist": None,
        "rate_median_hist": None,
        "rate_pct_rank": None,
        "hist_obs": 0,
        "hist_points": [],
    }
    if hist_df.empty:
        return out

    df = hist_df.sort_values("ref_date").copy()
    df["ref_dt"] = pd.to_datetime(df["ref_date"], errors="coerce")
    df = df.dropna(subset=["ref_dt"]).reset_index(drop=True)
    if df.empty:
        return out

    pu_s = pd.to_numeric(df["sell_pu"], errors="coerce").combine_first(
        pd.to_numeric(df["buy_pu"], errors="coerce")
    )
    rate_s = pd.to_numeric(df["sell_rate"], errors="coerce").combine_first(
        pd.to_numeric(df["buy_rate"], errors="coerce")
    )
    out["hist_obs"] = int(len(df))

    valid_rates = rate_s.dropna()
    if not valid_rates.empty:
        cur_rate = float(valid_rates.iloc[-1])
        out["rate_min_hist"] = round(float(valid_rates.min()), 2)
        out["rate_max_hist"] = round(float(valid_rates.max()), 2)
        out["rate_median_hist"] = round(float(valid_rates.median()), 2)
        out["rate_pct_rank"] = round(float((valid_rates <= cur_rate).mean() * 100.0), 1)

    # Janela de 12 meses (últimos ~365 dias corridos)
    last_dt = df["ref_dt"].iloc[-1]
    cutoff_12m = last_dt - pd.Timedelta(days=365)
    sub_idx = df["ref_dt"] >= cutoff_12m
    pu_12m = pu_s.loc[sub_idx].dropna()
    rate_12m = rate_s.loc[sub_idx].dropna()

    if len(pu_12m) >= 2 and float(pu_12m.iloc[0]) > 0.0:
        first_dt_12m = df.loc[pu_12m.index[0], "ref_dt"]
        span_days = int((last_dt - first_dt_12m).days)
        if span_days >= 250:
            raw_ret = float(pu_12m.iloc[-1]) / float(pu_12m.iloc[0]) - 1.0
            if math.isfinite(raw_ret) and -0.80 < raw_ret < 2.00:
                out["ret_12m_pct"] = round(raw_ret * 100.0, 2)
        rets = pu_12m.pct_change(fill_method=None).dropna()
        rets = rets[(rets > -0.25) & (rets < 0.25)]
        if len(rets) >= 20:
            vol = float(rets.std(ddof=1)) * math.sqrt(252.0) * 100.0
            if math.isfinite(vol):
                out["vol_12m_pct"] = round(vol, 2)
        roll_max = pu_12m.cummax()
        dd = (pu_12m / roll_max - 1.0) * 100.0
        min_dd = float(dd.min())
        if math.isfinite(min_dd):
            out["max_dd_12m_pct"] = round(min_dd, 2)

    if len(rate_12m) >= 2:
        first_r_dt = df.loc[rate_12m.index[0], "ref_dt"]
        if int((last_dt - first_r_dt).days) >= 250:
            chg_bps = (float(rate_12m.iloc[-1]) - float(rate_12m.iloc[0])) * 100.0
            if math.isfinite(chg_bps):
                out["rate_chg_12m_bps"] = round(chg_bps, 0)

    # Amostragem semanal compacta (~156 pontos máx.) preservando o último ponto oficial
    sampled = df.iloc[::5].copy()
    if sampled.empty or sampled["ref_date"].iloc[-1] != df["ref_date"].iloc[-1]:
        sampled = pd.concat([sampled, df.iloc[[-1]]], ignore_index=True)
    if len(sampled) > 160:
        sampled = sampled.tail(160)

    pts: list[list[Any]] = []
    for idx in sampled.index:
        r_date = str(sampled.at[idx, "ref_date"])
        orig_row = df.loc[df["ref_date"] == r_date]
        rv = _safe_float(rate_s.loc[orig_row.index[-1]]) if not orig_row.empty else None
        pv = _safe_float(pu_s.loc[orig_row.index[-1]]) if not orig_row.empty else None
        pts.append([
            r_date,
            round(rv, 4) if rv is not None else None,
            round(pv, 2) if pv is not None else None,
        ])
    out["hist_points"] = pts
    return out


def _compute_stress_replays(all_hist_df: pd.DataFrame, active_keys: dict[tuple[str, str], str]) -> dict[str, dict[str, Any]]:
    """Identifica as piores aberturas empíricas de taxa (21 DU e 63 DU) por família no histórico."""
    out: dict[str, dict[str, Any]] = {}
    if all_hist_df.empty:
        return out

    best: dict[str, dict[str, dict[str, Any]]] = {}
    for (b_type, mat_dt), grp in all_hist_df.groupby(["bond_type", "maturity_date"]):
        fam = active_keys.get((str(b_type), str(mat_dt)))
        if not fam or fam not in ("prefixado", "ipca", "selic"):
            continue
        g = grp.sort_values("ref_date")
        r = pd.to_numeric(g["sell_rate"], errors="coerce").combine_first(
            pd.to_numeric(g["buy_rate"], errors="coerce")
        )
        dates = g["ref_date"].astype(str).tolist()
        vals = r.to_numpy(dtype=float)
        if len(vals) < 25:
            continue
        for w_label, w_len in (("1m", 21), ("3m", 63)):
            if len(vals) <= w_len:
                continue
            diff_bps = (vals[w_len:] - vals[:-w_len]) * 100.0
            valid_mask = np.isfinite(diff_bps) & (np.abs(diff_bps) < 1500.0)
            if not np.any(valid_mask):
                continue
            masked = np.where(valid_mask, diff_bps, -1e9)
            pos = int(np.argmax(masked))
            val = float(masked[pos])
            if val <= 0:
                continue
            fam_bucket = best.setdefault(fam, {})
            cur = fam_bucket.get(w_label)
            if cur is None or val > cur["bps"]:
                fam_bucket[w_label] = {
                    "bps": round(val, 0),
                    "bond_type": str(b_type),
                    "maturity_date": str(mat_dt),
                    "start_date": dates[pos],
                    "end_date": dates[pos + w_len],
                }

    for fam, d in best.items():
        out[fam] = d
    return out


def _build_macro_scenarios_block(
    latest_scenarios: list[dict[str, Any]] | None,
    monthly_df: pd.DataFrame | None,
    implied_ipca_2y: float | None,
    short_pre_rate: float | None,
) -> dict[str, Any] | None:
    """Traduz os cenários calibrados de 252 DU do Monitor em choques prontos para o Tesouro Direto."""
    selic_0: float | None = None
    ipca_0: float | None = None
    dbgg_0: float | None = None
    as_of_month: str | None = None

    if monthly_df is not None and not monthly_df.empty:
        df_m = monthly_df.sort_values("ref_month") if "ref_month" in monthly_df.columns else monthly_df
        if "ref_month" in df_m.columns and not df_m["ref_month"].dropna().empty:
            as_of_month = str(df_m["ref_month"].dropna().iloc[-1])

        def _last_num(col: str) -> float | None:
            if col not in df_m.columns:
                return None
            ser = pd.to_numeric(df_m[col], errors="coerce").dropna()
            if ser.empty:
                return None
            val = float(ser.iloc[-1])
            return val if math.isfinite(val) else None

        selic_0 = _last_num("selic_meta")
        ipca_0 = _last_num("ipca_12m")
        dbgg_0 = _last_num("dbgg_pib")

    if selic_0 is None and short_pre_rate is not None:
        selic_0 = max(4.0, min(20.0, short_pre_rate - 0.5))
    if ipca_0 is None and implied_ipca_2y is not None:
        ipca_0 = max(0.0, min(15.0, implied_ipca_2y))

    if selic_0 is None and ipca_0 is None and not latest_scenarios:
        return None

    s0 = selic_0 if selic_0 is not None else 12.5
    i0 = ipca_0 if ipca_0 is not None else 4.5
    d0 = dbgg_0 if dbgg_0 is not None else 78.0

    scen_map: dict[str, dict[str, Any]] = {}
    if latest_scenarios:
        by_sc: dict[str, dict[str, float]] = {}
        probs: dict[str, float] = {}
        for row in latest_scenarios:
            if int(row.get("horizon_du") or 0) != 252:
                continue
            sc = str(row.get("scenario") or "").strip().lower()
            var = str(row.get("target_variable") or "").strip()
            pt = _safe_float(row.get("point_forecast"))
            if sc not in ("pessimista", "base", "otimista") or pt is None:
                continue
            by_sc.setdefault(sc, {})[var] = pt
            pr = _safe_float(row.get("probability"))
            if pr is not None:
                probs[sc] = pr

        labels = {"pessimista": "Pessimista", "base": "Base", "otimista": "Otimista"}
        for sc in ("pessimista", "base", "otimista"):
            vals = by_sc.get(sc)
            if not vals:
                continue
            sc_selic = vals.get("selic_meta", s0)
            sc_ipca = vals.get("ipca_12m", i0)
            sc_dbgg = vals.get("dbgg_pib", d0)
            d_selic = sc_selic - s0
            d_ipca = sc_ipca - i0
            d_dbgg = sc_dbgg - d0
            par_nom_bps = max(-600, min(600, round((0.50 * d_selic + 0.22 * d_ipca + 0.06 * d_dbgg) * 100.0)))
            real_bps = max(-500, min(500, round((0.42 * (d_selic - 0.50 * d_ipca) + 0.08 * d_dbgg) * 100.0)))
            fisc_nom_bps = max(-300, min(300, round(0.06 * d_dbgg * 100.0)))
            fisc_real_bps = max(-300, min(300, round(0.08 * d_dbgg * 100.0)))
            scen_map[sc] = {
                "label": labels[sc],
                "probability_pct": round(probs.get(sc, 0.0) * 100.0, 1) if sc in probs else None,
                "selic_pct": round(sc_selic, 2),
                "ipca_pct": round(sc_ipca, 2),
                "dbgg_pct": round(sc_dbgg, 2),
                "selic_shock_bps": round(d_selic * 100.0),
                "ipca_shock_pp": round(d_ipca, 2),
                "dbgg_delta_pp": round(d_dbgg, 2),
                "parallel_nom_bps": int(par_nom_bps),
                "real_rate_bps": int(real_bps),
                "fiscal_nom_bps": int(fisc_nom_bps),
                "fiscal_real_bps": int(fisc_real_bps),
            }

    return {
        "as_of_month": as_of_month,
        "selic_0_pct": round(s0, 2),
        "ipca_0_pct": round(i0, 2),
        "dbgg_0_pct": round(d0, 2),
        "scenarios_252du": scen_map,
    }


def build_tesouro_direto_data(
    conn: sqlite3.Connection,
    *,
    latest_scenarios: list[dict[str, Any]] | None = None,
    monthly_df: pd.DataFrame | None = None,
) -> dict[str, Any]:
    """Constrói data/tesouro_direto.json exclusivamente com dados oficiais do Tesouro Nacional."""
    dates_df = query_df(conn, "SELECT DISTINCT ref_date FROM raw_tesouro ORDER BY ref_date DESC LIMIT 30")
    if dates_df.empty:
        return {
            "available": False,
            "reason": "Nenhum dado oficial do Tesouro Direto encontrado na tabela raw_tesouro.",
            "custody_rules": B3_CUSTODY_RULES,
            "bonds": [],
        }

    all_dates = [str(d) for d in dates_df["ref_date"].tolist()]
    latest_ref = all_dates[0]
    latest_d = date.fromisoformat(latest_ref)

    # Lê metadados opcionais enriquecidos pela API treasurybondsinfo.json
    meta_map: dict[str, dict[str, Any]] = {}
    api_timestamp: str | None = None
    has_meta_table = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='raw_tesouro_meta'"
    ).fetchone() is not None
    if has_meta_table:
        meta_df = query_df(conn, "SELECT * FROM raw_tesouro_meta")
        if not meta_df.empty:
            for rec in meta_df.to_dict(orient="records"):
                rec_str: dict[str, Any] = {str(k): v for k, v in rec.items()}
                key = _norm_key(str(rec_str.get("bond_type") or ""), str(rec_str.get("maturity_date") or ""))
                meta_map[key] = rec_str
                if not api_timestamp and rec_str.get("api_timestamp"):
                    api_timestamp = str(rec_str["api_timestamp"])

    source_mode = "api_e_csv" if meta_map else "apenas_csv"

    # Carrega snapshot mais recente do CSV oficial
    snap_df = query_df(
        conn,
        """
        SELECT bond_type, maturity_date, ref_date, buy_rate, sell_rate, buy_pu, sell_pu
        FROM raw_tesouro
        WHERE ref_date = ?
        ORDER BY bond_type, maturity_date
        """,
        (latest_ref,),
    )
    if snap_df.empty:
        return {
            "available": False,
            "reason": f"Sem cotações do Tesouro Direto em {latest_ref}.",
            "custody_rules": B3_CUSTODY_RULES,
            "bonds": [],
        }

    # Histórico completo (até ~3 anos retidos no SQLite) para estatísticas de risco e replay
    hist_start = (latest_d - timedelta(days=365 * 3 + 15)).isoformat()
    all_hist_df = query_df(
        conn,
        """
        SELECT bond_type, maturity_date, ref_date, buy_rate, sell_rate, buy_pu, sell_pu
        FROM raw_tesouro
        WHERE ref_date >= ? AND maturity_date >= ?
        ORDER BY bond_type, maturity_date, ref_date ASC
        """,
        (hist_start, latest_ref),
    )

    hist_by_key: dict[tuple[str, str], pd.DataFrame] = {}
    if not all_hist_df.empty:
        for (bt, md), grp in all_hist_df.groupby(["bond_type", "maturity_date"]):
            hist_by_key[(str(bt), str(md))] = grp

    bonds_out: list[dict[str, Any]] = []
    active_keys: dict[tuple[str, str], str] = {}
    seen_norm_keys: set[str] = set()

    for rec in snap_df.to_dict(orient="records"):
        b_type = str(rec["bond_type"])
        mat_dt = str(rec["maturity_date"])[:10]
        if mat_dt < latest_ref:
            continue
        norm_k = _norm_key(b_type, mat_dt)
        seen_norm_keys.add(norm_k)
        meta = meta_map.get(norm_k)

        conv_api = str(meta["conv_date"]) if (meta and meta.get("conv_date")) else None
        cls = classify_tesouro_bond(b_type, mat_dt, conv_date_api=conv_api)
        active_keys[(b_type, mat_dt)] = cls["family"]

        buy_rate = _safe_float(rec.get("buy_rate"))
        sell_rate = _safe_float(rec.get("sell_rate"))
        buy_pu = _safe_float(rec.get("buy_pu"))
        sell_pu = _safe_float(rec.get("sell_pu"))

        # Usa metadados da API apenas se o snapshot da API for tão recente quanto o CSV ou não houver valor
        min_inv_amt: float | None = None
        min_red_qty: float | None = None
        isin_code: str | None = None
        if meta:
            isin_code = str(meta["isin_code"]) if meta.get("isin_code") else None
            min_inv_amt = _safe_float(meta.get("min_inv_amt"))
            min_red_qty = _safe_float(meta.get("min_red_qty"))
            api_ref = str(meta.get("ref_date") or "")
            if api_ref >= latest_ref:
                api_br = _safe_float(meta.get("buy_rate"))
                api_sr = _safe_float(meta.get("sell_rate"))
                api_bp = _safe_float(meta.get("buy_pu"))
                api_sp = _safe_float(meta.get("sell_pu"))
                if api_bp is not None and api_bp > 0:
                    buy_pu = api_bp
                    buy_rate = api_br if api_br is not None else buy_rate
                if api_sp is not None and api_sp > 0:
                    sell_pu = api_sp
                    sell_rate = api_sr if api_sr is not None else sell_rate
            available_buy = bool(meta.get("available_buy"))
        else:
            available_buy = bool(buy_pu is not None and buy_pu > 0.0 and buy_rate is not None)

        if available_buy and (buy_pu is None or buy_pu <= 0.0):
            available_buy = False

        status = "compra_e_resgate" if available_buy else "apenas_resgate"
        mat_d = date.fromisoformat(mat_dt)
        du_rem = _business_days_approx(latest_d, mat_d)
        dc_rem = max(0, (mat_d - latest_d).days)
        years_rem = round(du_rem / 252.0, 3)

        spread_bps = (
            round((sell_rate - buy_rate) * 100.0, 1)
            if (available_buy and buy_rate is not None and sell_rate is not None)
            else None
        )
        pu_spread_pct = (
            round((buy_pu / sell_pu - 1.0) * 100.0, 3)
            if (available_buy and buy_pu is not None and sell_pu is not None and sell_pu > 0.0)
            else None
        )
        ir_maturity_pct = 22.5 if dc_rem <= 180 else (20.0 if dc_rem <= 360 else (17.5 if dc_rem <= 720 else 15.0))
        if min_inv_amt is None and buy_pu is not None and buy_pu > 0.0:
            min_inv_amt = round(buy_pu * 0.01, 2)

        stats = _compute_bond_stats(hist_by_key.get((b_type, mat_dt), pd.DataFrame()))
        bond_id = f"{cls['family']}_{mat_dt}" + ("_js" if cls["cashflow_type"] == "cupom_semestral" else "")

        bonds_out.append(
            {
                "id": bond_id,
                "bond_type": b_type,
                "display_name": str(meta["bond_name"]) if (meta and meta.get("bond_name")) else cls["display_name"],
                "family": cls["family"],
                "family_label": cls["family_label"],
                "indexer_label": cls["indexer_label"],
                "cashflow_type": cls["cashflow_type"],
                "coupon_rate_aa": cls["coupon_rate_aa"],
                "amortization_months": cls["amortization_months"],
                "conv_date": cls["conv_date"],
                "maturity_date": mat_dt,
                "ref_date": latest_ref,
                "status": status,
                "available_buy": available_buy,
                "isin_code": isin_code,
                "du_remaining": du_rem,
                "dc_remaining": dc_rem,
                "years_remaining": years_rem,
                "buy_rate": round(buy_rate, 4) if buy_rate is not None else None,
                "sell_rate": round(sell_rate, 4) if sell_rate is not None else None,
                "buy_pu": round(buy_pu, 2) if buy_pu is not None else None,
                "sell_pu": round(sell_pu, 2) if sell_pu is not None else None,
                "spread_bps": spread_bps,
                "pu_spread_pct": pu_spread_pct,
                "min_inv_amt": round(min_inv_amt, 2) if min_inv_amt is not None else None,
                "min_red_qty": round(min_red_qty, 4) if min_red_qty is not None else None,
                "ir_maturity_pct": ir_maturity_pct,
                "custody_rule": cls["custody_rule"],
                **stats,
            }
        )

    # Inclui eventuais títulos ativos presentes na API mas ainda ausentes no CSV do dia
    if meta_map:
        for norm_k, meta in meta_map.items():
            if norm_k in seen_norm_keys:
                continue
            mat_dt = str(meta.get("maturity_date") or "")[:10]
            if not mat_dt or mat_dt < latest_ref:
                continue
            b_type = str(meta.get("bond_type") or "")
            conv_api = str(meta["conv_date"]) if meta.get("conv_date") else None
            cls = classify_tesouro_bond(b_type, mat_dt, conv_date_api=conv_api)
            buy_rate = _safe_float(meta.get("buy_rate"))
            sell_rate = _safe_float(meta.get("sell_rate"))
            buy_pu = _safe_float(meta.get("buy_pu"))
            sell_pu = _safe_float(meta.get("sell_pu"))
            available_buy = bool(meta.get("available_buy")) and buy_pu is not None and buy_pu > 0.0
            mat_d = date.fromisoformat(mat_dt)
            du_rem = _business_days_approx(latest_d, mat_d)
            dc_rem = max(0, (mat_d - latest_d).days)
            ir_mat = 22.5 if dc_rem <= 180 else (20.0 if dc_rem <= 360 else (17.5 if dc_rem <= 720 else 15.0))
            bond_id = f"{cls['family']}_{mat_dt}" + ("_js" if cls["cashflow_type"] == "cupom_semestral" else "")
            bonds_out.append(
                {
                    "id": bond_id,
                    "bond_type": b_type,
                    "display_name": str(meta.get("bond_name") or cls["display_name"]),
                    "family": cls["family"],
                    "family_label": cls["family_label"],
                    "indexer_label": cls["indexer_label"],
                    "cashflow_type": cls["cashflow_type"],
                    "coupon_rate_aa": cls["coupon_rate_aa"],
                    "amortization_months": cls["amortization_months"],
                    "conv_date": cls["conv_date"],
                    "maturity_date": mat_dt,
                    "ref_date": str(meta.get("ref_date") or latest_ref),
                    "status": "compra_e_resgate" if available_buy else "apenas_resgate",
                    "available_buy": available_buy,
                    "isin_code": str(meta["isin_code"]) if meta.get("isin_code") else None,
                    "du_remaining": du_rem,
                    "dc_remaining": dc_rem,
                    "years_remaining": round(du_rem / 252.0, 3),
                    "buy_rate": round(buy_rate, 4) if buy_rate is not None else None,
                    "sell_rate": round(sell_rate, 4) if sell_rate is not None else None,
                    "buy_pu": round(buy_pu, 2) if buy_pu is not None else None,
                    "sell_pu": round(sell_pu, 2) if sell_pu is not None else None,
                    "spread_bps": (
                        round((sell_rate - buy_rate) * 100.0, 1)
                        if (available_buy and buy_rate is not None and sell_rate is not None)
                        else None
                    ),
                    "pu_spread_pct": (
                        round((buy_pu / sell_pu - 1.0) * 100.0, 3)
                        if (available_buy and buy_pu is not None and sell_pu is not None and sell_pu > 0.0)
                        else None
                    ),
                    "min_inv_amt": _safe_float(meta.get("min_inv_amt")),
                    "min_red_qty": _safe_float(meta.get("min_red_qty")),
                    "ir_maturity_pct": ir_mat,
                    "custody_rule": cls["custody_rule"],
                    "ret_12m_pct": None,
                    "rate_chg_12m_bps": None,
                    "vol_12m_pct": None,
                    "max_dd_12m_pct": None,
                    "rate_min_hist": None,
                    "rate_max_hist": None,
                    "rate_median_hist": None,
                    "rate_pct_rank": None,
                    "hist_obs": 0,
                    "hist_points": [],
                }
            )

    family_order = {
        "selic": 0,
        "prefixado": 1,
        "ipca": 2,
        "renda_mais": 3,
        "educa_mais": 4,
        "igpm": 5,
    }
    bonds_out.sort(key=lambda b: (family_order.get(b["family"], 9), b["cashflow_type"], b["maturity_date"]))

    # Snapshots de curva (Atual vs 1 semana vs 1 mês)
    picked: list[tuple[str, str]] = [("Atual", all_dates[0])]
    if len(all_dates) > 5:
        picked.append(("1 semana atrás", all_dates[5]))
    if len(all_dates) > 21:
        picked.append(("1 mês atrás", all_dates[21]))

    curve_snapshots: list[dict[str, Any]] = []
    pre_pts_now: list[tuple[float, float]] = []
    ipca_pts_now: list[tuple[float, float]] = []

    for label, d_iso in picked:
        c_df = query_df(
            conn,
            """
            SELECT bond_type, maturity_date, buy_rate, sell_rate
            FROM raw_tesouro
            WHERE ref_date = ? AND maturity_date >= ?
            ORDER BY maturity_date
            """,
            (d_iso, d_iso),
        )
        c_d = date.fromisoformat(d_iso)
        pts_pre: list[dict[str, Any]] = []
        pts_ipca: list[dict[str, Any]] = []
        pts_rm: list[dict[str, Any]] = []
        pts_ed: list[dict[str, Any]] = []
        for row in c_df.to_dict(orient="records"):
            b_type = str(row["bond_type"])
            mat_dt = str(row["maturity_date"])[:10]
            cls = classify_tesouro_bond(b_type, mat_dt)
            rate = _safe_float(row.get("sell_rate"))
            if rate is None:
                rate = _safe_float(row.get("buy_rate"))
            if rate is None:
                continue
            yrs = round(_business_days_approx(c_d, date.fromisoformat(mat_dt)) / 252.0, 2)
            if yrs <= 0.05:
                continue
            entry = {
                "name": cls["display_name"],
                "years": yrs,
                "maturity_date": mat_dt,
                "rate_pct": round(rate, 4),
                "cashflow_type": cls["cashflow_type"],
            }
            if cls["family"] == "prefixado":
                pts_pre.append(entry)
                if label == "Atual" and cls["cashflow_type"] == "bullet":
                    pre_pts_now.append((yrs, rate))
            elif cls["family"] == "ipca":
                pts_ipca.append(entry)
                if label == "Atual" and cls["cashflow_type"] == "bullet":
                    ipca_pts_now.append((yrs, rate))
            elif cls["family"] == "renda_mais":
                pts_rm.append(entry)
            elif cls["family"] == "educa_mais":
                pts_ed.append(entry)

        curve_snapshots.append(
            {
                "label": label,
                "ref_date": d_iso,
                "prefixado": sorted(pts_pre, key=lambda x: x["years"]),
                "ipca": sorted(pts_ipca, key=lambda x: x["years"]),
                "renda_mais": sorted(pts_rm, key=lambda x: x["years"]),
                "educa_mais": sorted(pts_ed, key=lambda x: x["years"]),
            }
        )

    # Fallback para breakeven usando todos os vencimentos caso haja < 2 bullets
    if len(pre_pts_now) < 2 and curve_snapshots:
        pre_pts_now = [(p["years"], p["rate_pct"]) for p in curve_snapshots[0]["prefixado"]]
    if len(ipca_pts_now) < 2 and curve_snapshots:
        ipca_pts_now = [(p["years"], p["rate_pct"]) for p in curve_snapshots[0]["ipca"]]
    breakevens = _compute_breakevens(pre_pts_now, ipca_pts_now)

    stress_replays = _compute_stress_replays(all_hist_df, active_keys)

    buyable_count = sum(1 for b in bonds_out if b["available_buy"])
    pre_rates = [b["buy_rate"] for b in bonds_out if b["family"] == "prefixado" and b["available_buy"] and b["buy_rate"] is not None]
    ipca_rates = [b["buy_rate"] for b in bonds_out if b["family"] == "ipca" and b["available_buy"] and b["buy_rate"] is not None]
    selic_ref = next((b for b in bonds_out if b["family"] == "selic" and b["available_buy"]), None) or next(
        (b for b in bonds_out if b["family"] == "selic"), None
    )

    implied_2y = next((b["breakeven_pct"] for b in breakevens if b["years"] == 2.0), breakevens[0]["breakeven_pct"] if breakevens else None)
    short_pre = next((b["buy_rate"] for b in bonds_out if b["family"] == "prefixado" and b["available_buy"] and b["buy_rate"] is not None), None)
    macro_scenarios = _build_macro_scenarios_block(latest_scenarios, monthly_df, implied_2y, short_pre)

    return {
        "available": True,
        "ref_date": latest_ref,
        "api_timestamp": api_timestamp,
        "source_mode": source_mode,
        "sources": {
            "csv": "Tesouro Transparente (precotaxatesourodireto.csv)",
            "api": "Portal Tesouro Direto (Investir/Resgatar CSV)" if source_mode == "api_e_csv" else None,
        },
        "summary": {
            "total_bonds": len(bonds_out),
            "buyable_bonds": buyable_count,
            "redemption_only_bonds": len(bonds_out) - buyable_count,
            "max_pre_rate_pct": round(max(pre_rates), 2) if pre_rates else None,
            "max_ipca_rate_pct": round(max(ipca_rates), 2) if ipca_rates else None,
            "selic_spread_pct": selic_ref["buy_rate"] if (selic_ref and selic_ref["buy_rate"] is not None) else (selic_ref["sell_rate"] if selic_ref else None),
            "selic_pu": selic_ref["buy_pu"] if (selic_ref and selic_ref["buy_pu"] is not None) else (selic_ref["sell_pu"] if selic_ref else None),
            "implied_ipca_2y_pct": implied_2y,
            "implied_ipca_5y_pct": next((b["breakeven_pct"] for b in breakevens if b["years"] == 5.0), None),
        },
        "custody_rules": B3_CUSTODY_RULES,
        "curves": curve_snapshots,
        "breakevens": breakevens,
        "stress_replays": stress_replays,
        "macro_scenarios": macro_scenarios,
        "bonds": bonds_out,
    }
