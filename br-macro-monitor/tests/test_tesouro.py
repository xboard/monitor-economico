"""Testes offline do coletor expandido e do builder oficial do Tesouro Direto."""

from __future__ import annotations

import json
import sqlite3
from datetime import date
from pathlib import Path

import pandas as pd

from br_macro_monitor.collectors import (
    parse_tesouro_api_json,
    parse_tesouro_csv,
    parse_tesouro_portal_csvs,
)
from br_macro_monitor.db import init_db, upsert_raw_tesouro, upsert_raw_tesouro_meta
from br_macro_monitor.reporting import _write_json
from br_macro_monitor.tesouro import build_tesouro_direto_data, classify_tesouro_bond


def _reject_json_constant(token: str) -> None:
    raise AssertionError(f"Invalid JSON constant emitted: {token}")


def test_parse_tesouro_csv_includes_all_families() -> None:
    sample_csv = "\n".join(
        [
            "Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha",
            "Tesouro Selic;01/03/2031;02/01/2026;0,08;0,09;16500,00;16480,00;16480,00",
            "Tesouro Prefixado;01/01/2029;02/01/2026;13,20;13,32;680,10;678,20;678,20",
            "Tesouro IPCA+;15/05/2035;02/01/2026;6,95;7,07;2350,50;2320,10;2320,10",
            "Tesouro Renda+ Aposentadoria Extra;15/12/2069;02/01/2026;6,80;6,92;1120,00;1100,00;1100,00",
            "Tesouro Educa+;15/12/2039;02/01/2026;6,75;6,87;1950,00;1920,00;1920,00",
            "Tesouro IGPM+ com Juros Semestrais;01/01/2031;02/01/2026;;6,10;;6200,00;6200,00",
        ]
    ).encode("utf-8")

    rows = parse_tesouro_csv(sample_csv, cutoff_date=date(2025, 1, 1))
    types = {r[0] for r in rows}
    assert "Tesouro Selic" in types
    assert "Tesouro Prefixado" in types
    assert "Tesouro IPCA+" in types
    assert "Tesouro Renda+ Aposentadoria Extra" in types
    assert "Tesouro Educa+" in types
    assert "Tesouro IGPM+ com Juros Semestrais" in types
    assert len(rows) == 6


def test_parse_tesouro_api_json_extracts_status_and_metadata() -> None:
    payload = {
        "response": {
            "TrsrBondMkt": {"qtnDtTm": "2026-01-02T14:30:00"},
            "TrsrBdTradgList": [
                {
                    "TrsrBd": {
                        "nm": "Tesouro IPCA+ 2035",
                        "mtrtyDt": "2035-05-15T00:00:00",
                        "isinCd": "BRSTNCNTB342",
                        "FinIndxs": {"nm": "IPCA"},
                        "anulInvstmtRate": 6.95,
                        "anulRedRate": 7.07,
                        "untrInvstmtVal": 2350.50,
                        "untrRedVal": 2320.10,
                        "minInvstmtAmt": 23.51,
                        "minRedQty": 0.01,
                        "featrs": "Título indexado ao IPCA",
                    }
                },
                {
                    "TrsrBd": {
                        "nm": "Tesouro IGPM+ com Juros Semestrais 2031",
                        "mtrtyDt": "2031-01-01T00:00:00",
                        "isinCd": "BRSTNCNTC0K2",
                        "FinIndxs": {"nm": "IGPM"},
                        "anulInvstmtRate": 0.0,
                        "anulRedRate": 6.10,
                        "untrInvstmtVal": 0.0,
                        "untrRedVal": 6200.00,
                        "minInvstmtAmt": 0.0,
                        "minRedQty": 0.01,
                    }
                },
            ],
        }
    }
    meta_rows, hist_rows = parse_tesouro_api_json(payload)
    assert len(meta_rows) == 2
    assert len(hist_rows) == 2
    # IPCA+ 2035 aberto para compra; IGPM+ 2031 apenas resgate
    assert meta_rows[0][0] == "Tesouro IPCA+"
    assert meta_rows[0][6] == 1  # available_buy
    assert meta_rows[0][4] == "BRSTNCNTB342"
    assert meta_rows[1][0] == "Tesouro IGPM+ com Juros Semestrais"
    assert meta_rows[1][6] == 0  # apenas resgate


def test_parse_tesouro_portal_csvs_merges_investir_and_resgatar() -> None:
    investir_csv = "\n".join(
        [
            "Título;Rentabilidade anual;Investimento mínimo;Preço unitário de investimento;Vencimento",
            "Tesouro Selic 2031;SELIC + 0,1078%;R$ 165,00;R$ 16.500,00;01/03/2031",
            "Tesouro IPCA+ 2035;IPCA + 7,05%;R$ 23,50;R$ 2.350,50;15/05/2035",
            "Tesouro RendA+ 2050;IPCA + 6,85%;R$ 11,20;R$ 1.120,00;15/12/2069",
        ]
    ).encode("utf-8-sig")
    resgatar_csv = "\n".join(
        [
            "Título;Rentabilidade anual;Preço unitário de resgate;Vencimento",
            "Tesouro Selic 2027;SELIC + 0,0400%;R$ 16.200,00;01/03/2027",
            "Tesouro Selic 2031;SELIC + 0,1178%;R$ 16.480,00;01/03/2031",
            "Tesouro IPCA+ 2035;IPCA + 7,17%;R$ 2.320,10;15/05/2035",
            "Tesouro IGP-M+ com Juros Semestrais 2031;IGP-M + 6,10%;R$ 6.200,00;01/01/2031",
        ]
    ).encode("utf-8")

    rows = parse_tesouro_portal_csvs(investir_csv, resgatar_csv, ref_date="2026-01-02")
    by_key = {(r[0], r[1]): r for r in rows}

    # Selic 2027 existe apenas em resgatar -> available_buy == 0
    sel27 = by_key[("Tesouro Selic", "2027-03-01")]
    assert sel27[6] == 0
    assert sel27[7] == 1
    assert sel27[9] == 0.04
    assert sel27[11] == 16200.0

    # IPCA+ 2035 existe em ambos -> compra + resgate + mínimo
    ip35 = by_key[("Tesouro IPCA+", "2035-05-15")]
    assert ip35[5] == "IPCA"
    assert ip35[6] == 1
    assert ip35[8] == 7.05
    assert ip35[9] == 7.17
    assert ip35[10] == 2350.50
    assert ip35[11] == 2320.10
    assert ip35[12] == 23.50

    # RendA+ normalizado para o tipo do CSV oficial
    assert ("Tesouro Renda+ Aposentadoria Extra", "2069-12-15") in by_key
    # IGP-M+ normalizado para IGPM+
    igpm = by_key[("Tesouro IGPM+ com Juros Semestrais", "2031-01-01")]
    assert igpm[5] == "IGPM"
    assert igpm[6] == 0

    # Resposta HTML (WAF) deve ser descartada com segurança
    assert parse_tesouro_portal_csvs(b"<!DOCTYPE html><html>Blocked</html>", None) == []


def test_classify_tesouro_bond_conv_dates_and_coupons() -> None:
    rm = classify_tesouro_bond("Tesouro Renda+ Aposentadoria Extra", "2069-12-15")
    assert rm["family"] == "renda_mais"
    assert rm["amortization_months"] == 240
    assert rm["conv_date"] == "2050-01-15"
    assert rm["display_name"] == "Tesouro RendA+ 2050"

    ed = classify_tesouro_bond("Tesouro Educa+", "2039-12-15")
    assert ed["family"] == "educa_mais"
    assert ed["amortization_months"] == 60
    assert ed["conv_date"] == "2035-01-15"
    assert ed["display_name"] == "Tesouro Educa+ 2035"

    igpm = classify_tesouro_bond("Tesouro IGPM+ com Juros Semestrais", "2031-01-01")
    assert igpm["coupon_rate_aa"] == 12.0


def test_build_tesouro_direto_data_and_strict_json(tmp_path: Path) -> None:
    conn = sqlite3.connect(":memory:")
    init_db(conn)
    empty = build_tesouro_direto_data(conn)
    assert empty["available"] is False

    dates = pd.bdate_range("2025-01-02", "2026-01-02")
    raw_rows = []
    for i, d in enumerate(dates):
        iso = d.date().isoformat()
        raw_rows.append(("Tesouro Selic", "2031-03-01", iso, 0.08, 0.09, 15000.0 + i * 6.0, 14985.0 + i * 6.0, iso))
        raw_rows.append(("Tesouro Prefixado", "2029-01-01", iso, 13.0, 13.12, 650.0 + i * 0.3, 648.0 + i * 0.3, iso))
        raw_rows.append(("Tesouro Prefixado", "2032-01-01", iso, 13.5, 13.62, 460.0 + i * 0.25, 458.0 + i * 0.25, iso))
        raw_rows.append(("Tesouro IPCA+", "2029-05-15", iso, 6.8, 6.92, 3100.0 + i * 1.1, 3080.0 + i * 1.1, iso))
        raw_rows.append(("Tesouro IPCA+", "2035-05-15", iso, 7.0, 7.12, 2200.0 + i * 0.9, 2180.0 + i * 0.9, iso))
        raw_rows.append(("Tesouro Renda+ Aposentadoria Extra", "2069-12-15", iso, 6.9, 7.02, 1050.0 + i * 0.4, 1030.0 + i * 0.4, iso))
        raw_rows.append(("Tesouro IGPM+ com Juros Semestrais", "2031-01-01", iso, None, 6.10, None, 6100.0 + i * 1.5, iso))
        # Título vencido deve ser filtrado fora da lista vigente
        raw_rows.append(("Tesouro Prefixado", "2025-12-01", iso, 11.5, 11.6, 980.0, 978.0, iso))
    upsert_raw_tesouro(conn, raw_rows)

    meta_rows, _ = parse_tesouro_api_json(
        {
            "response": {
                "TrsrBondMkt": {"qtnDtTm": "2026-01-02T15:00:00"},
                "TrsrBdTradgList": [
                    {
                        "TrsrBd": {
                            "nm": "Tesouro IPCA+ 2035",
                            "mtrtyDt": "2035-05-15T00:00:00",
                            "isinCd": "BRSTNCNTB342",
                            "FinIndxs": {"nm": "IPCA"},
                            "anulInvstmtRate": 7.00,
                            "anulRedRate": 7.12,
                            "untrInvstmtVal": 2440.0,
                            "untrRedVal": 2420.0,
                            "minInvstmtAmt": 24.40,
                            "minRedQty": 0.01,
                        }
                    }
                ],
            }
        }
    )
    upsert_raw_tesouro_meta(conn, meta_rows)
    conn.commit()

    data = build_tesouro_direto_data(conn)
    assert data["available"] is True
    assert data["source_mode"] == "api_e_csv"
    assert data["summary"]["total_bonds"] == 7
    assert data["summary"]["buyable_bonds"] >= 1
    assert data["summary"]["redemption_only_bonds"] >= 1
    assert len(data["breakevens"]) > 0
    assert len(data["curves"]) >= 2

    igpm = next(b for b in data["bonds"] if b["family"] == "igpm")
    assert igpm["status"] == "apenas_resgate"
    assert igpm["coupon_rate_aa"] == 12.0

    ipca35 = next(b for b in data["bonds"] if b["maturity_date"] == "2035-05-15")
    assert ipca35["isin_code"] == "BRSTNCNTB342"
    assert ipca35["available_buy"] is True
    assert ipca35["ret_12m_pct"] is not None

    out = tmp_path / "tesouro_direto.json"
    _write_json(out, data)
    json.loads(out.read_text(encoding="utf-8"), parse_constant=_reject_json_constant)

    # Verifica integração opcional com cenários macro de 252 DU do Monitor
    monthly_df = pd.DataFrame(
        [
            {"ref_month": "2025-11", "selic_meta": 12.25, "ipca_12m": 4.80, "dbgg_pib": 77.5},
            {"ref_month": "2025-12", "selic_meta": 12.50, "ipca_12m": 4.90, "dbgg_pib": 78.2},
        ]
    )
    latest_scenarios = [
        {"horizon_du": 252, "scenario": "pessimista", "target_variable": "selic_meta", "point_forecast": 15.0, "probability": 0.28},
        {"horizon_du": 252, "scenario": "pessimista", "target_variable": "ipca_12m", "point_forecast": 7.0, "probability": 0.28},
        {"horizon_du": 252, "scenario": "pessimista", "target_variable": "dbgg_pib", "point_forecast": 83.0, "probability": 0.28},
        {"horizon_du": 252, "scenario": "base", "target_variable": "selic_meta", "point_forecast": 13.0, "probability": 0.50},
        {"horizon_du": 252, "scenario": "base", "target_variable": "ipca_12m", "point_forecast": 5.1, "probability": 0.50},
        {"horizon_du": 252, "scenario": "base", "target_variable": "dbgg_pib", "point_forecast": 79.5, "probability": 0.50},
        {"horizon_du": 252, "scenario": "otimista", "target_variable": "selic_meta", "point_forecast": 10.5, "probability": 0.22},
        {"horizon_du": 252, "scenario": "otimista", "target_variable": "ipca_12m", "point_forecast": 3.8, "probability": 0.22},
        {"horizon_du": 252, "scenario": "otimista", "target_variable": "dbgg_pib", "point_forecast": 75.5, "probability": 0.22},
    ]
    data_macro = build_tesouro_direto_data(
        conn,
        latest_scenarios=latest_scenarios,
        monthly_df=monthly_df,
    )
    ms = data_macro["macro_scenarios"]
    assert ms is not None
    assert ms["as_of_month"] == "2025-12"
    assert ms["selic_0_pct"] == 12.5
    assert ms["ipca_0_pct"] == 4.9
    sc252 = ms["scenarios_252du"]
    assert set(sc252.keys()) == {"pessimista", "base", "otimista"}
    assert sc252["pessimista"]["selic_shock_bps"] == 250
    assert sc252["pessimista"]["ipca_shock_pp"] == 2.1
    assert sc252["pessimista"]["parallel_nom_bps"] > sc252["base"]["parallel_nom_bps"] > sc252["otimista"]["parallel_nom_bps"]
    assert sc252["pessimista"]["fiscal_nom_bps"] > 0
    assert sc252["otimista"]["fiscal_nom_bps"] < 0

    out_macro = tmp_path / "tesouro_direto_macro.json"
    _write_json(out_macro, data_macro)
    json.loads(out_macro.read_text(encoding="utf-8"), parse_constant=_reject_json_constant)

