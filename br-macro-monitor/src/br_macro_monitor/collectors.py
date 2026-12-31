"""Coletores resilientes para BCB SGS, BCB Focus, Tesouro Direto, FRED e yfinance."""

from __future__ import annotations

import csv
import io
import json
import logging
import math
import re
import time
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any

import httpx
import pandas as pd
import yfinance as yf

from br_macro_monitor.config import (
    FOCUS_ENDPOINTS,
    FRED_SERIES,
    IPEADATA_SERIES,
    MARKET_TICKERS,
    SGS_SERIES,
    TESOURO_CSV_URL,
    TESOURO_PORTAL_INVESTIR_CSV_URL,
    TESOURO_PORTAL_RESGATAR_CSV_URL,
    Settings,
)
from br_macro_monitor.db import (
    upsert_raw_focus,
    upsert_raw_fred,
    upsert_raw_ipeadata,
    upsert_raw_market,
    upsert_raw_sgs,
    upsert_raw_tesouro,
    upsert_raw_tesouro_meta,
    utc_now_iso,
)

logger = logging.getLogger(__name__)


@dataclass
class SourceResult:
    source: str
    status: str  # "ok" | "partial" | "error" | "skipped"
    rows_upserted: int = 0
    errors: list[str] = field(default_factory=list)
    details: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "source": self.source,
            "status": self.status,
            "rows_upserted": self.rows_upserted,
            "errors": self.errors[:10],
            "details": self.details,
        }


def _retry_call[T](
    fn: Callable[[], T],
    *,
    retries: int = 3,
    backoff_base: float = 1.5,
    label: str = "request",
) -> T:
    last_exc: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            if attempt == retries:
                break
            wait = backoff_base ** attempt
            logger.warning("Tentativa %d/%d falhou para %s: %s (aguardando %.1fs)", attempt, retries, label, exc, wait)
            time.sleep(wait)
    assert last_exc is not None
    raise last_exc


def _safe_float(value: Any) -> float | None:
    if value is None:
        return None
    if isinstance(value, str):
        cleaned = value.strip()
        if not cleaned or cleaned in {".", "-", "N/A", "nan", "NaN"}:
            return None
        if "," in cleaned and "." in cleaned:
            cleaned = cleaned.replace(".", "").replace(",", ".")
        elif "," in cleaned:
            cleaned = cleaned.replace(",", ".")
        try:
            num = float(cleaned)
        except ValueError:
            return None
    else:
        try:
            num = float(value)
        except (TypeError, ValueError):
            return None
    return num if math.isfinite(num) else None


def _safe_int(value: Any) -> int | None:
    num = _safe_float(value)
    return int(round(num)) if num is not None else None


def _date_windows(start: date, end: date, max_years: int = 9) -> list[tuple[date, date]]:
    """Divide intervalos longos em blocos seguros (<10 anos exigidos pelo SGS diário)."""
    windows: list[tuple[date, date]] = []
    cur = start
    while cur <= end:
        chunk_end = min(end, date(cur.year + max_years, cur.month, min(cur.day, 28)))
        if chunk_end < cur:
            chunk_end = end
        windows.append((cur, chunk_end))
        cur = chunk_end + timedelta(days=1)
    return windows


def fetch_sgs_series_json(
    client: httpx.Client,
    code: int,
    start: date,
    end: date,
    *,
    retries: int = 3,
    backoff_base: float = 1.5,
) -> list[tuple[str, float | None]]:
    """Busca uma série no endpoint JSON oficial do BCB SGS com paginação por janela."""
    out: list[tuple[str, float | None]] = []
    for w_start, w_end in _date_windows(start, end, max_years=9):
        url = f"https://api.bcb.gov.br/dados/serie/bcdata.sgs.{code}/dados"
        params = {
            "formato": "json",
            "dataInicial": w_start.strftime("%d/%m/%Y"),
            "dataFinal": w_end.strftime("%d/%m/%Y"),
        }

        def _do_get(u: str = url, p: dict[str, str] = params) -> list[dict[str, Any]]:
            resp = client.get(u, params=p)
            resp.raise_for_status()
            payload = resp.json()
            if isinstance(payload, dict) and payload.get("erro"):
                raise ValueError(str(payload["erro"]))
            return payload if isinstance(payload, list) else []

        payload = _retry_call(_do_get, retries=retries, backoff_base=backoff_base, label=f"SGS {code}")
        for item in payload:
            raw_dt = str(item.get("data", "")).strip()
            if not raw_dt:
                continue
            try:
                iso_dt = pd.to_datetime(raw_dt, dayfirst=True).date().isoformat()
            except Exception:  # noqa: BLE001
                continue
            out.append((iso_dt, _safe_float(item.get("valor"))))
    return out


def collect_bcb_sgs(conn: Any, settings: Settings, start_date: date | None = None) -> SourceResult:
    """Coleta todas as séries core e extras do BCB SGS."""
    res = SourceResult(source="bcb_sgs", status="ok")
    end_dt = date.today()
    start_dt = start_date or settings.history_start_date
    now_iso = utc_now_iso()
    rows_total: list[tuple[Any, ...]] = []
    loaded: dict[str, int] = {}

    with httpx.Client(timeout=settings.http_timeout_seconds, headers={"User-Agent": "br-macro-monitor/1.0"}) as client:
        for spec in SGS_SERIES:
            try:
                points = fetch_sgs_series_json(
                    client,
                    spec.code,
                    start_dt,
                    end_dt,
                    retries=settings.http_max_retries,
                    backoff_base=settings.http_backoff_base,
                )
                for ref_dt, val in points:
                    rows_total.append((spec.name, spec.code, ref_dt, val, now_iso))
                loaded[spec.name] = len(points)
            except Exception as exc:  # noqa: BLE001
                msg = f"{spec.name} ({spec.code}): {exc}"
                logger.warning("Erro coletor SGS: %s", msg)
                res.errors.append(msg)

    res.rows_upserted = upsert_raw_sgs(conn, rows_total)
    res.details["series_rows"] = loaded
    if res.errors and res.rows_upserted == 0:
        res.status = "error"
    elif res.errors:
        res.status = "partial"
    return res


def normalize_focus_dataframe(
    df: pd.DataFrame,
    endpoint_name: str,
    indicator_fallback: str,
    ingested_at: str,
) -> list[tuple[Any, ...]]:
    """Normaliza colunas heterogêneas da API Olinda do Focus para o schema `raw_focus`."""
    if df is None or df.empty:
        return []
    rows: list[tuple[Any, ...]] = []
    for rec in df.to_dict(orient="records"):
        survey_raw = rec.get("Data")
        if survey_raw is None or (isinstance(survey_raw, float) and math.isnan(survey_raw)):
            continue
        survey_date = pd.to_datetime(survey_raw).date().isoformat()
        indicator = str(rec.get("Indicador") or indicator_fallback).strip()

        if endpoint_name == "ExpectativasMercadoSelic":
            ref_period = str(rec.get("Reuniao") or rec.get("DataReferencia") or "").strip()
        elif endpoint_name == "ExpectativasMercadoInflacao12Meses":
            ref_period = "12M"
        else:
            ref_period = str(rec.get("DataReferencia") or "").strip()
        if not ref_period:
            continue

        ref_base = _safe_int(rec.get("baseCalculo"))
        if ref_base is None:
            ref_base = 0
        smoothed = str(rec.get("Suavizada") or "").strip().upper()
        rows.append(
            (
                endpoint_name,
                indicator,
                survey_date,
                ref_period,
                ref_base,
                smoothed,
                _safe_float(rec.get("Media")),
                _safe_float(rec.get("Mediana")),
                _safe_float(rec.get("DesvioPadrao")),
                _safe_float(rec.get("Minimo")),
                _safe_float(rec.get("Maximo")),
                _safe_int(rec.get("numeroRespondentes")),
                ingested_at,
            )
        )
    return rows


def validate_focus_endpoint_names(available_names: list[str] | set[str]) -> list[str]:
    """Verifica defensivamente se todos os endpoints configurados existem em Expectativas().describe()."""
    if not available_names:
        return []
    avail = {str(n).strip() for n in available_names}
    return [spec.endpoint for spec in FOCUS_ENDPOINTS if spec.endpoint not in avail]


def collect_bcb_focus(
    conn: Any,
    settings: Settings,
    *,
    expectativas_factory: Callable[[], Any] | None = None,
    start_date: date | None = None,
) -> SourceResult:
    """Coleta expectativas do BCB Focus via python-bcb com validação defensiva de endpoints."""
    res = SourceResult(source="bcb_focus", status="ok")
    now_iso = utc_now_iso()
    cutoff = (start_date or (date.today() - timedelta(days=settings.focus_retention_days))).isoformat()

    try:
        if expectativas_factory is None:
            from bcb import Expectativas  # type: ignore[import-untyped]

            em = Expectativas()
        else:
            em = expectativas_factory()
    except Exception as exc:  # noqa: BLE001
        res.status = "error"
        res.errors.append(f"Inicialização python-bcb Expectativas falhou: {exc}")
        return res

    # Validação defensiva contra describe() quando disponível
    try:
        described = em.describe() if hasattr(em, "describe") else None
        if isinstance(described, dict):
            missing = validate_focus_endpoint_names(list(described.keys()))
        elif isinstance(described, (list, tuple, set)):
            missing = validate_focus_endpoint_names([str(item) for item in described])
        else:
            missing = []
        if missing:
            logger.warning("Endpoints Focus ausentes em describe(): %s", missing)
            res.details["missing_in_describe"] = missing
    except Exception as exc:  # noqa: BLE001
        logger.debug("Validação describe() ignorada: %s", exc)

    rows_total: list[tuple[Any, ...]] = []
    endpoint_counts: dict[str, int] = {}

    for spec in FOCUS_ENDPOINTS:
        indicators_to_run: tuple[str | None, ...] = spec.indicators if spec.indicators else (None,)
        count_ep = 0
        for indicator in indicators_to_run:
            try:
                def _fetch(ep_name: str = spec.endpoint, ind: str | None = indicator) -> pd.DataFrame:
                    ep = em.get_endpoint(ep_name)
                    q = ep.query()
                    if ind is not None:
                        q = q.filter(ep.Indicador == ind, ep.Data >= cutoff)
                    else:
                        q = q.filter(ep.Data >= cutoff)
                    q = q.orderby(ep.Data.desc()).limit(10000)
                    result_df: pd.DataFrame = q.collect()
                    return result_df

                df = _retry_call(
                    _fetch,
                    retries=settings.http_max_retries,
                    backoff_base=settings.http_backoff_base,
                    label=f"Focus {spec.endpoint} [{indicator or 'ALL'}]",
                )
                norm = normalize_focus_dataframe(df, spec.endpoint, indicator or "Selic", now_iso)
                rows_total.extend(norm)
                count_ep += len(norm)
            except Exception as exc:  # noqa: BLE001
                msg = f"{spec.endpoint}[{indicator or 'ALL'}]: {exc}"
                logger.warning("Erro coletor Focus: %s", msg)
                res.errors.append(msg)
        endpoint_counts[spec.endpoint] = count_ep

    res.rows_upserted = upsert_raw_focus(conn, rows_total)
    res.details["endpoint_rows"] = endpoint_counts
    if res.errors and res.rows_upserted == 0:
        res.status = "error"
    elif res.errors:
        res.status = "partial"
    return res


def parse_tesouro_csv(
    content: bytes,
    *,
    cutoff_date: date | None = None,
    weekly_before_date: date | None = None,
    ingested_at: str | None = None,
) -> list[tuple[Any, ...]]:
    """Parser resiliente a encoding/separador para CSV público do Tesouro Transparente."""
    now_iso = ingested_at or utc_now_iso()
    text: str | None = None
    for enc in ("utf-8-sig", "latin-1", "cp1252"):
        try:
            text = content.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if not text:
        raise ValueError("Não foi possível decodificar o CSV do Tesouro Direto.")

    sep = ";" if text.splitlines()[0].count(";") >= text.splitlines()[0].count(",") else ","
    df = pd.read_csv(io.StringIO(text), sep=sep, dtype=str)
    cols = {c.strip(): c for c in df.columns}

    def _pick(*candidates: str) -> str | None:
        for cand in candidates:
            if cand in cols:
                return cols[cand]
            for raw_name in cols:
                if cand.lower() in raw_name.lower():
                    return cols[raw_name]
        return None

    c_tipo = _pick("Tipo Titulo", "Tipo Título")
    c_venc = _pick("Data Vencimento")
    c_base = _pick("Data Base")
    c_taxa_c = _pick("Taxa Compra Manha", "Taxa Compra Manhã")
    c_taxa_v = _pick("Taxa Venda Manha", "Taxa Venda Manhã")
    c_pu_c = _pick("PU Compra Manha", "PU Compra Manhã")
    c_pu_v = _pick("PU Venda Manha", "PU Venda Manhã")

    if not (c_tipo and c_venc and c_base):
        raise ValueError(f"Colunas obrigatórias ausentes no CSV do Tesouro: {list(df.columns)}")

    allowed_prefixes = (
        "Tesouro Prefixado",
        "Tesouro IPCA+",
        "Tesouro Selic",
        "Tesouro RendA+",
        "Tesouro Renda+",
        "Tesouro Educa+",
        "Tesouro IGPM+",
    )
    cutoff_iso = cutoff_date.isoformat() if cutoff_date else None
    weekly_iso = weekly_before_date.isoformat() if weekly_before_date else None
    rows: list[tuple[Any, ...]] = []

    for rec in df.to_dict(orient="records"):
        bond_type = str(rec.get(c_tipo) or "").strip()
        if not bond_type.startswith(allowed_prefixes):
            continue
        raw_base = rec.get(c_base)
        raw_venc = rec.get(c_venc)
        if raw_base is None or raw_venc is None:
            continue
        try:
            ref_d = pd.to_datetime(raw_base, dayfirst=True).date()
            ref_dt = ref_d.isoformat()
            mat_dt = pd.to_datetime(raw_venc, dayfirst=True).date().isoformat()
        except Exception:  # noqa: BLE001
            continue
        if cutoff_iso and ref_dt < cutoff_iso:
            continue
        # Mantém consistência com compact_raw_tables: antes da janela diária, preserva só sextas-feiras
        if weekly_iso and ref_dt < weekly_iso and ref_d.weekday() != 4:
            continue
        rows.append(
            (
                bond_type,
                mat_dt,
                ref_dt,
                _safe_float(rec.get(c_taxa_c)) if c_taxa_c else None,
                _safe_float(rec.get(c_taxa_v)) if c_taxa_v else None,
                _safe_float(rec.get(c_pu_c)) if c_pu_c else None,
                _safe_float(rec.get(c_pu_v)) if c_pu_v else None,
                now_iso,
            )
        )
    return rows


def _normalize_tesouro_bond_type(name: str) -> str:
    """Converte o nome completo (ex.: 'Tesouro IPCA+ 2035') para a chave canônica do CSV."""
    cleaned = " ".join(str(name or "").split()).strip()
    if not cleaned:
        return ""
    # Remove ano final (ex.: 'Tesouro Renda+ Aposentadoria Extra 2065' -> 'Tesouro Renda+ Aposentadoria Extra')
    base = re.sub(r"\s+(?:19|20)\d{2}$", "", cleaned).strip()
    base = re.sub(r"\bIGP-M\+", "IGPM+", base, flags=re.IGNORECASE)
    base = re.sub(r"\bc/\s*Juros Semestrais", "com Juros Semestrais", base, flags=re.IGNORECASE)
    if base.lower() in {"tesouro renda+", "tesouro renda+ aposentadoria"}:
        return "Tesouro Renda+ Aposentadoria Extra"
    return base


def _norm_ascii_header(text: str) -> str:
    raw = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode("ascii")
    return " ".join(raw.lower().split())


def _parse_portal_money(raw: Any) -> float | None:
    if raw is None:
        return None
    txt = str(raw).replace("R$", "").replace("\xa0", " ").strip()
    return _safe_float(txt)


def _parse_portal_rate(raw: Any) -> tuple[float | None, str | None]:
    if raw is None:
        return None, None
    txt = " ".join(str(raw).replace("\xa0", " ").split()).strip()
    if not txt or txt in {"-", "--", "N/A"}:
        return None, None
    up = txt.upper()
    indexer: str | None = None
    if "IPCA" in up:
        indexer = "IPCA"
    elif "SELIC" in up:
        indexer = "SELIC"
    elif "IGP-M" in up or "IGPM" in up:
        indexer = "IGPM"
    elif "%" in up:
        indexer = "PREFIXADO"

    # Extrai taxa numérica (ex.: 'IPCA + 7,05%', 'SELIC + 0,1078%', 'IPCA - 0,15%', '13,22%')
    m = re.search(r"([+-])?\s*(\d+(?:[.,]\d+)?)\s*%?", txt)
    if not m:
        return None, indexer
    sign = -1.0 if m.group(1) == "-" else 1.0
    val = _safe_float(m.group(2))
    return (sign * val if val is not None else None), indexer


def _parse_portal_date(raw: Any) -> str | None:
    if raw is None:
        return None
    txt = str(raw).strip()
    if not txt:
        return None
    for fmt in ("%d/%m/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(txt[:10], fmt).date().isoformat()
        except ValueError:
            continue
    return None


def _decode_csv_text(content: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "latin-1"):
        try:
            txt = content.decode(enc)
            if txt.strip():
                return txt
        except UnicodeDecodeError:
            continue
    return ""


def _parse_portal_single_csv(content: bytes | None) -> list[dict[str, Any]]:
    if not content:
        return []
    text = _decode_csv_text(content)
    if not text:
        return []
    lines = [ln for ln in text.splitlines() if ln.strip()]
    if len(lines) < 2:
        return []
    # Rejeita respostas HTML (ex.: página de erro / desafio WAF retornada com 200)
    first_low = lines[0].lstrip().lower()
    if first_low.startswith(("<!doctype", "<html")):
        return []
    sep = ";" if lines[0].count(";") >= lines[0].count(",") else ","
    reader = csv.DictReader(io.StringIO("\n".join(lines)), delimiter=sep)
    if not reader.fieldnames:
        return []

    norm_fields = {_norm_ascii_header(f): f for f in reader.fieldnames if f}

    def _find_col(*keywords: str) -> str | None:
        for kw in keywords:
            for nh, orig in norm_fields.items():
                if kw in nh:
                    return orig
        return None

    c_title = _find_col("titulo", "nome")
    c_mat = _find_col("vencimento")
    c_rate = _find_col("rentabilidade", "taxa")
    c_min = _find_col("minimo")
    c_pu = _find_col("preco", "pu", "unitario")
    if not (c_title and c_mat):
        return []

    parsed: list[dict[str, Any]] = []
    for row in reader:
        bond_name = " ".join(str(row.get(c_title) or "").split()).strip()
        mat_dt = _parse_portal_date(row.get(c_mat))
        if not bond_name or not mat_dt:
            continue
        rate_val, indexer = _parse_portal_rate(row.get(c_rate)) if c_rate else (None, None)
        pu_val = _parse_portal_money(row.get(c_pu)) if c_pu else None
        min_val = _parse_portal_money(row.get(c_min)) if c_min else None
        parsed.append(
            {
                "bond_name": bond_name,
                "bond_type": _normalize_tesouro_bond_type(bond_name),
                "maturity_date": mat_dt,
                "rate": rate_val,
                "indexer": indexer,
                "pu": pu_val,
                "min_inv_amt": min_val,
            }
        )
    return parsed


def parse_tesouro_portal_csvs(
    investir_content: bytes | None,
    resgatar_content: bytes | None,
    *,
    ref_date: str | None = None,
    ingested_at: str | None = None,
) -> list[tuple[Any, ...]]:
    """Combina os CSVs oficiais Investir e Resgatar do portal Tesouro Direto em linhas para raw_tesouro_meta."""
    now_iso = ingested_at or utc_now_iso()
    eff_ref = ref_date or date.today().isoformat()
    inv_rows = _parse_portal_single_csv(investir_content)
    res_rows = _parse_portal_single_csv(resgatar_content)
    if not inv_rows and not res_rows:
        return []

    merged: dict[tuple[str, str], dict[str, Any]] = {}

    def _key_for(item: dict[str, Any]) -> tuple[str, str]:
        return (str(item["bond_type"]), str(item["maturity_date"]))

    for item in res_rows:
        k = _key_for(item)
        pu_s = item.get("pu")
        merged[k] = {
            "bond_type": item["bond_type"],
            "maturity_date": item["maturity_date"],
            "bond_name": item["bond_name"],
            "indexer": item.get("indexer"),
            "available_buy": 0,
            "available_sell": 1 if (pu_s is None or float(pu_s) > 0.0) else 0,
            "buy_rate": None,
            "sell_rate": item.get("rate"),
            "buy_pu": None,
            "sell_pu": pu_s,
            "min_inv_amt": None,
        }

    for item in inv_rows:
        k = _key_for(item)
        pu_b = item.get("pu")
        rate_b = item.get("rate")
        avail_b = 1 if (pu_b is not None and float(pu_b) > 0.0 and rate_b is not None) else 0
        rec = merged.get(k)
        if rec is None:
            merged[k] = {
                "bond_type": item["bond_type"],
                "maturity_date": item["maturity_date"],
                "bond_name": item["bond_name"],
                "indexer": item.get("indexer"),
                "available_buy": avail_b,
                "available_sell": 1,
                "buy_rate": rate_b,
                "sell_rate": None,
                "buy_pu": pu_b,
                "sell_pu": None,
                "min_inv_amt": item.get("min_inv_amt"),
            }
        else:
            rec["bond_name"] = item["bond_name"] or rec["bond_name"]
            rec["indexer"] = item.get("indexer") or rec.get("indexer")
            rec["available_buy"] = avail_b
            rec["buy_rate"] = rate_b
            rec["buy_pu"] = pu_b
            rec["min_inv_amt"] = item.get("min_inv_amt")

    out: list[tuple[Any, ...]] = []
    for rec in merged.values():
        features_json = json.dumps({"source": "portal_tesouro_direto_csv"}, ensure_ascii=False)
        out.append(
            (
                rec["bond_type"],
                rec["maturity_date"],
                eff_ref,
                rec["bond_name"],
                None,  # isin_code (não publicado no CSV do portal)
                rec["indexer"],
                int(rec["available_buy"]),
                int(rec["available_sell"]),
                rec["buy_rate"],
                rec["sell_rate"],
                rec["buy_pu"],
                rec["sell_pu"],
                rec["min_inv_amt"],
                0.01,  # min_red_qty padrão do Tesouro Direto (1% do título)
                None,  # conv_date inferido pela classificação contratual
                now_iso,
                features_json,
                now_iso,
            )
        )
    return out


def parse_tesouro_api_json(
    payload: dict[str, Any],
    *,
    ingested_at: str | None = None,
) -> tuple[list[tuple[Any, ...]], list[tuple[Any, ...]]]:
    """Extrai metadados e snapshot do JSON oficial treasurybondsinfo.json do Tesouro Direto."""
    now_iso = ingested_at or utc_now_iso()
    resp = payload.get("response") if isinstance(payload.get("response"), dict) else payload
    if not isinstance(resp, dict):
        return [], []

    raw_mkt = resp.get("TrsrBondMkt")
    mkt: dict[str, Any] = raw_mkt if isinstance(raw_mkt, dict) else {}
    api_ts = str(mkt.get("qtnDtTm") or mkt.get("opngDt") or "").strip() or None
    ref_date = api_ts[:10] if (api_ts and len(api_ts) >= 10 and re.match(r"^\d{4}-\d{2}-\d{2}", api_ts)) else date.today().isoformat()

    tradg_list = resp.get("TrsrBdTradgList")
    if not isinstance(tradg_list, list):
        return [], []

    meta_rows: list[tuple[Any, ...]] = []
    hist_rows: list[tuple[Any, ...]] = []

    for item in tradg_list:
        if not isinstance(item, dict):
            continue
        bd = item.get("TrsrBd")
        if not isinstance(bd, dict):
            continue
        bond_name = " ".join(str(bd.get("nm") or "").split()).strip()
        raw_mat = str(bd.get("mtrtyDt") or "").strip()
        if not bond_name or len(raw_mat) < 10:
            continue
        mat_dt = raw_mat[:10]
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", mat_dt):
            continue

        bond_type = _normalize_tesouro_bond_type(bond_name)
        isin_code = str(bd.get("isinCd") or "").strip() or None
        raw_fin_idx = bd.get("FinIndxs")
        if not isinstance(raw_fin_idx, dict):
            raw_fin_idx = bd.get("finIndxs")
        fin_idx: dict[str, Any] = raw_fin_idx if isinstance(raw_fin_idx, dict) else {}
        indexer = str(fin_idx.get("nm") or "").strip() or None

        buy_rate = _safe_float(bd.get("anulInvstmtRate"))
        sell_rate = _safe_float(bd.get("anulRedRate"))
        buy_pu = _safe_float(bd.get("untrInvstmtVal"))
        sell_pu = _safe_float(bd.get("untrRedVal"))
        min_inv_amt = _safe_float(bd.get("minInvstmtAmt"))
        min_red_qty = _safe_float(bd.get("minRedQty"))

        raw_conv = str(bd.get("convDt") or "").strip()
        conv_date = raw_conv[:10] if (len(raw_conv) >= 10 and re.match(r"^\d{4}-\d{2}-\d{2}", raw_conv)) else None

        # Na API oficial, títulos apenas de resgate vêm com preço/taxa de compra zerados ou ausentes
        available_buy = 1 if (buy_pu is not None and buy_pu > 0.0 and buy_rate is not None) else 0
        available_sell = 1 if (sell_pu is not None and sell_pu > 0.0) else 0

        features_payload = {
            "featrs": bd.get("featrs"),
            "wdwlDt": bd.get("wdwlDt"),
            "bal": bd.get("bal"),
            "rcvg": bd.get("rcvg"),
        }
        features_json = json.dumps(features_payload, ensure_ascii=False)

        meta_rows.append(
            (
                bond_type,
                mat_dt,
                ref_date,
                bond_name,
                isin_code,
                indexer,
                available_buy,
                available_sell,
                buy_rate,
                sell_rate,
                buy_pu,
                sell_pu,
                min_inv_amt,
                min_red_qty,
                conv_date,
                api_ts,
                features_json,
                now_iso,
            )
        )
        # Só grava no histórico diário se houver cotação válida
        if (buy_pu is not None and buy_pu > 0.0) or (sell_pu is not None and sell_pu > 0.0):
            hist_rows.append(
                (
                    bond_type,
                    mat_dt,
                    ref_date,
                    buy_rate if available_buy else None,
                    sell_rate,
                    buy_pu if available_buy else None,
                    sell_pu if available_sell else None,
                    now_iso,
                )
            )

    return meta_rows, hist_rows


def collect_tesouro(conn: Any, settings: Settings) -> SourceResult:
    """Coleta taxas indicativas e PUs do Tesouro Direto (CSV Tesouro Transparente + CSVs do Portal)."""
    res = SourceResult(source="tesouro_direto", status="ok")
    history_cutoff = settings.history_start_date
    weekly_before = date.today() - timedelta(days=settings.tesouro_retention_days)
    now_iso = utc_now_iso()
    try:
        with httpx.Client(timeout=max(settings.http_timeout_seconds, 45.0), follow_redirects=True) as client:
            def _download_csv() -> bytes:
                r = client.get(TESOURO_CSV_URL)
                r.raise_for_status()
                return r.content

            content = _retry_call(
                _download_csv,
                retries=settings.http_max_retries,
                backoff_base=settings.http_backoff_base,
                label="Tesouro Direto CSV",
            )
            rows = parse_tesouro_csv(
                content,
                cutoff_date=history_cutoff,
                weekly_before_date=weekly_before,
                ingested_at=now_iso,
            )
            res.rows_upserted = upsert_raw_tesouro(conn, rows)
            res.details["rows_parsed"] = len(rows)
            res.details["history_cutoff"] = history_cutoff.isoformat()
            res.details["weekly_before"] = weekly_before.isoformat()

            # Enriquecimento oficial opcional via CSVs Investir/Resgatar do portal Tesouro Direto
            # (substitui o endpoint legado treasurybondsinfo.json descontinuado com HTTP 410 Gone)
            portal_headers = {
                "User-Agent": (
                    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                ),
                "Accept": "text/csv,text/plain,*/*;q=0.8",
                "Referer": "https://www.tesourodireto.com.br/",
            }
            portal_timeout = min(max(settings.http_timeout_seconds, 15.0), 30.0)
            inv_bytes: bytes | None = None
            res_bytes: bytes | None = None
            portal_errs: list[str] = []

            for label_p, url_p in (
                ("investir", TESOURO_PORTAL_INVESTIR_CSV_URL),
                ("resgatar", TESOURO_PORTAL_RESGATAR_CSV_URL),
            ):
                try:
                    p_resp = client.get(url_p, headers=portal_headers, timeout=portal_timeout)
                    p_resp.raise_for_status()
                    if label_p == "investir":
                        inv_bytes = p_resp.content
                    else:
                        res_bytes = p_resp.content
                except Exception as p_exc:  # noqa: BLE001
                    portal_errs.append(f"{label_p}: {p_exc}")

            meta_rows = parse_tesouro_portal_csvs(
                inv_bytes,
                res_bytes,
                ref_date=date.today().isoformat(),
                ingested_at=now_iso,
            )
            if meta_rows:
                # Se ambos os CSVs (Investir + Resgatar) responderam, limpa snapshot anterior obsoleto
                if inv_bytes and res_bytes:
                    conn.execute("DELETE FROM raw_tesouro_meta")
                meta_upserted = upsert_raw_tesouro_meta(conn, meta_rows)
                res.details["api_status"] = "portal_csv"
                res.details["api_bonds"] = meta_upserted
            else:
                res.details["api_status"] = "fallback_csv"
                if portal_errs:
                    res.details["api_error"] = "; ".join(portal_errs)
                logger.info(
                    "CSVs do Portal Tesouro Direto indisponíveis; mantendo base CSV oficial do Tesouro Transparente (%s)",
                    "; ".join(portal_errs) if portal_errs else "sem registros válidos",
                )
    except Exception as exc:  # noqa: BLE001
        res.status = "error"
        res.errors.append(str(exc))
        logger.warning("Erro coletor Tesouro Direto: %s", exc)
    return res


def collect_fred(conn: Any, settings: Settings, start_date: date | None = None) -> SourceResult:
    """Coleta séries globais do FRED usando API oficial (se houver FRED_API_KEY) ou fredgraph.csv."""
    res = SourceResult(source="fred", status="ok")
    start_iso = (start_date or settings.history_start_date).isoformat()
    now_iso = utc_now_iso()
    use_api = bool(settings.fred_api_key)
    res.details["mode"] = "api" if use_api else "csv_fallback"
    rows_total: list[tuple[Any, ...]] = []
    loaded: dict[str, int] = {}

    with httpx.Client(timeout=settings.http_timeout_seconds, follow_redirects=True) as client:
        for spec in FRED_SERIES:
            try:
                if use_api:
                    url = "https://api.stlouisfed.org/fred/series/observations"
                    params = {
                        "series_id": spec.series_id,
                        "api_key": settings.fred_api_key or "",
                        "file_type": "json",
                        "observation_start": start_iso,
                    }

                    def _get_api(u: str = url, p: dict[str, str] = params) -> list[tuple[str, float | None]]:
                        r = client.get(u, params=p)
                        r.raise_for_status()
                        obs = r.json().get("observations", [])
                        return [(str(o["date"]), _safe_float(o.get("value"))) for o in obs]

                    pts = _retry_call(_get_api, retries=settings.http_max_retries, backoff_base=settings.http_backoff_base, label=f"FRED {spec.series_id}")
                else:
                    url = "https://fred.stlouisfed.org/graph/fredgraph.csv"
                    params = {"id": spec.series_id, "cosd": start_iso}

                    def _get_csv(u: str = url, p: dict[str, str] = params) -> list[tuple[str, float | None]]:
                        r = client.get(u, params=p)
                        r.raise_for_status()
                        df = pd.read_csv(io.StringIO(r.text))
                        if df.shape[1] < 2:
                            return []
                        c_dt, c_val = df.columns[0], df.columns[1]
                        return [
                            (str(d)[:10], _safe_float(v))
                            for d, v in zip(df[c_dt], df[c_val], strict=False)
                        ]

                    pts = _retry_call(_get_csv, retries=settings.http_max_retries, backoff_base=settings.http_backoff_base, label=f"FRED CSV {spec.series_id}")

                for ref_dt, val in pts:
                    rows_total.append((spec.series_id, ref_dt, val, now_iso))
                loaded[spec.series_id] = len(pts)
            except Exception as exc:  # noqa: BLE001
                res.errors.append(f"{spec.series_id}: {exc}")
                logger.warning("Erro coletor FRED %s: %s", spec.series_id, exc)

    res.rows_upserted = upsert_raw_fred(conn, rows_total)
    res.details["series_rows"] = loaded
    if res.errors and res.rows_upserted == 0:
        res.status = "error"
    elif res.errors:
        res.status = "partial"
    return res


def collect_yfinance(conn: Any, settings: Settings, start_date: date | None = None) -> SourceResult:
    """Coleta ativos de mercado e ETFs de referência via yfinance com tolerância a falhas individuais."""
    res = SourceResult(source="yfinance", status="ok")
    start_iso = (start_date or settings.history_start_date).isoformat()
    now_iso = utc_now_iso()
    rows_total: list[tuple[Any, ...]] = []
    loaded: dict[str, int] = {}

    for spec in MARKET_TICKERS:
        try:
            def _dl(tk: str = spec.ticker) -> pd.DataFrame:
                dl_df: pd.DataFrame = yf.download(tk, start=start_iso, auto_adjust=False, progress=False, threads=False)
                return dl_df

            df = _retry_call(_dl, retries=2, backoff_base=settings.http_backoff_base, label=f"yfinance {spec.ticker}")
            if df is None or df.empty:
                res.errors.append(f"{spec.ticker}: sem dados retornados")
                loaded[spec.ticker] = 0
                continue
            if isinstance(df.columns, pd.MultiIndex):
                df.columns = [col[0] for col in df.columns]
            count = 0
            for idx, rec in df.iterrows():
                ref_dt = pd.Timestamp(str(idx)).date().isoformat()
                close = _safe_float(rec.get("Close"))
                adj_close = _safe_float(rec.get("Adj Close"))
                vol = _safe_float(rec.get("Volume"))
                if close is None and adj_close is None:
                    continue
                rows_total.append((spec.ticker, ref_dt, close, adj_close, vol, now_iso))
                count += 1
            loaded[spec.ticker] = count
        except Exception as exc:  # noqa: BLE001
            res.errors.append(f"{spec.ticker}: {exc}")
            logger.warning("Erro coletor yfinance %s: %s", spec.ticker, exc)

    res.rows_upserted = upsert_raw_market(conn, rows_total)
    res.details["ticker_rows"] = loaded
    if res.errors and res.rows_upserted == 0:
        res.status = "error"
    elif res.errors:
        res.status = "partial"
    return res


def collect_ipeadata(conn: Any, settings: Settings, start_date: date | None = None) -> SourceResult:
    """Coleta séries abertas da API OData v4 do Ipeadata (ex.: EMBI+ Brasil — JPM366_EMBI366)."""
    res = SourceResult(source="ipeadata", status="ok")
    start_iso = (start_date or settings.history_start_date).isoformat()
    now_iso = utc_now_iso()
    rows_total: list[tuple[Any, ...]] = []
    loaded: dict[str, int] = {}

    headers = {
        "User-Agent": "br-macro-monitor/1.0 (https://github.com/br-macro-monitor)",
        "Accept": "application/json",
    }

    with httpx.Client(timeout=settings.http_timeout_seconds, follow_redirects=True, headers=headers) as client:
        for spec in IPEADATA_SERIES:
            if spec.discontinued_after:
                try:
                    existing_row = conn.execute(
                        "SELECT MAX(ref_date), COUNT(*) FROM raw_ipeadata WHERE series_name = ?",
                        (spec.name,),
                    ).fetchone()
                except Exception:  # noqa: BLE001
                    existing_row = None
                if (
                    existing_row
                    and existing_row[0]
                    and str(existing_row[0]) >= spec.discontinued_after
                    and int(existing_row[1]) > 0
                ):
                    loaded[spec.name] = 0
                    res.details[f"{spec.name}_note"] = (
                        f"histórico preservado até {existing_row[0]} "
                        "(série encerrada no Ipeadata; continuação via proxy FRED)"
                    )
                    continue

            urls = (
                f"https://www.ipeadata.gov.br/api/odata4/ValoresSerie(SERCODIGO='{spec.sercodigo}')",
                f"https://www.ipeadata.gov.br/api/odata4/Metadados('{spec.sercodigo}')/Valores",
            )
            try:
                def _fetch_series(cand_urls: tuple[str, ...] = urls) -> list[dict[str, Any]]:
                    last_err: Exception | None = None
                    for u in cand_urls:
                        try:
                            r = client.get(u)
                            r.raise_for_status()
                            payload = r.json()
                            vals = payload.get("value", []) if isinstance(payload, dict) else []
                            if isinstance(vals, list) and vals:
                                return vals
                        except Exception as exc:  # noqa: BLE001
                            last_err = exc
                    if last_err is not None:
                        raise last_err
                    return []

                items = _retry_call(
                    _fetch_series,
                    retries=settings.http_max_retries,
                    backoff_base=settings.http_backoff_base,
                    label=f"Ipeadata {spec.sercodigo}",
                )
                count = 0
                for item in items:
                    raw_dt = str(item.get("VALDATA", "")).strip()
                    if len(raw_dt) < 10:
                        continue
                    iso_dt = raw_dt[:10]
                    if iso_dt < start_iso:
                        continue
                    val = _safe_float(item.get("VALVALOR"))
                    if val is None:
                        continue
                    rows_total.append((spec.name, spec.sercodigo, iso_dt, val, now_iso))
                    count += 1
                loaded[spec.name] = count
                if count == 0:
                    if spec.discontinued_after and start_iso > spec.discontinued_after:
                        res.details[f"{spec.name}_note"] = (
                            f"série encerrada em {spec.discontinued_after} no Ipeadata; "
                            "continuação via proxy FRED"
                        )
                    else:
                        res.errors.append(f"{spec.name} ({spec.sercodigo}): sem observações >= {start_iso}")
            except Exception as exc:  # noqa: BLE001
                res.errors.append(f"{spec.name} ({spec.sercodigo}): {exc}")
                loaded[spec.name] = 0
                logger.warning("Erro coletor Ipeadata %s: %s", spec.sercodigo, exc)

    res.rows_upserted = upsert_raw_ipeadata(conn, rows_total)
    res.details["series_rows"] = loaded
    if res.errors and res.rows_upserted == 0:
        res.status = "error"
    elif res.errors:
        res.status = "partial"
    return res


def ingest_all(conn: Any, settings: Settings, start_date: date | None = None) -> dict[str, SourceResult]:
    """Executa todos os coletores com degradação graciosa entre fontes."""
    results: dict[str, SourceResult] = {}
    for name, runner in (
        ("bcb_sgs", lambda: collect_bcb_sgs(conn, settings, start_date=start_date)),
        ("bcb_focus", lambda: collect_bcb_focus(conn, settings, start_date=start_date)),
        ("tesouro_direto", lambda: collect_tesouro(conn, settings)),
        ("fred", lambda: collect_fred(conn, settings, start_date=start_date)),
        ("ipeadata", lambda: collect_ipeadata(conn, settings, start_date=start_date)),
        ("yfinance", lambda: collect_yfinance(conn, settings, start_date=start_date)),
    ):
        try:
            r = runner()
            conn.commit()
            results[name] = r
        except Exception as exc:  # noqa: BLE001
            logger.exception("Falha inesperada na fonte %s", name)
            results[name] = SourceResult(source=name, status="error", errors=[str(exc)])
    return results
