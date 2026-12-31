"""Testes offline dos coletores e verificação explícita de ExpectativaMercadoMensais."""

from __future__ import annotations

from datetime import date
from pathlib import Path
from typing import Any

import httpx
import pandas as pd
import pytest

from br_macro_monitor.collectors import (
    collect_bcb_focus,
    collect_ipeadata,
    parse_tesouro_csv,
    validate_focus_endpoint_names,
)
from br_macro_monitor.config import FOCUS_ENDPOINTS, Settings
from br_macro_monitor.db import db_session, init_db


def test_focus_mensais_endpoint_is_singular() -> None:
    names = [ep.endpoint for ep in FOCUS_ENDPOINTS]
    assert "ExpectativaMercadoMensais" in names
    assert "ExpectativasMercadoMensais" not in names


def test_validate_focus_endpoint_names_detects_missing() -> None:
    fake_api = {"ExpectativasMercadoAnuais", "ExpectativasMercadoMensais"}
    missing = validate_focus_endpoint_names(fake_api)
    assert "ExpectativaMercadoMensais" in missing


class _FakeCol:
    def __init__(self, name: str) -> None:
        self.name = name

    def __eq__(self, other: object) -> tuple[str, str, object]:
        return (self.name, "eq", other)

    def __ge__(self, other: object) -> tuple[str, str, object]:
        return (self.name, "ge", other)

    def desc(self) -> str:
        return f"{self.name} desc"


class _FakeQuery:
    def __init__(self, df: pd.DataFrame) -> None:
        self._df = df

    def filter(self, *args: Any) -> _FakeQuery:
        return self

    def orderby(self, *args: Any) -> _FakeQuery:
        return self

    def limit(self, n: int) -> _FakeQuery:
        return self

    def collect(self) -> pd.DataFrame:
        return self._df


class _FakeEndpoint:
    Indicador = _FakeCol("Indicador")
    Data = _FakeCol("Data")

    def __init__(self, name: str) -> None:
        self.name = name

    def query(self) -> _FakeQuery:
        if self.name == "ExpectativasMercadoSelic":
            df = pd.DataFrame(
                [{"Data": "2025-05-09", "Reuniao": "R4/2025", "Mediana": 14.75, "baseCalculo": 0}]
            )
        elif self.name == "ExpectativasMercadoInflacao12Meses":
            df = pd.DataFrame(
                [{"Indicador": "IPCA", "Data": "2025-05-09", "Suavizada": "S", "Mediana": 5.10, "baseCalculo": 0}]
            )
        else:
            df = pd.DataFrame(
                [{"Indicador": "Câmbio", "Data": "2025-05-09", "DataReferencia": "06/2025", "Mediana": 5.75, "baseCalculo": 0}]
            )
        return _FakeQuery(df)


class _FakeExpectativas:
    def __init__(self) -> None:
        self.called: list[str] = []

    def describe(self) -> list[str]:
        return [ep.endpoint for ep in FOCUS_ENDPOINTS]

    def get_endpoint(self, name: str) -> _FakeEndpoint:
        self.called.append(name)
        return _FakeEndpoint(name)


def test_collect_bcb_focus_uses_singular_endpoint(tmp_path: Path) -> None:
    fake = _FakeExpectativas()
    settings = Settings(db_path=tmp_path / "focus.db")
    with db_session(settings.db_path) as conn:
        init_db(conn)
        res = collect_bcb_focus(conn, settings, expectativas_factory=lambda: fake)
        assert res.status == "ok"
        assert res.rows_upserted > 0
        assert "ExpectativaMercadoMensais" in fake.called
        assert "ExpectativasMercadoMensais" not in fake.called


def test_parse_tesouro_csv_latin1_semicolon() -> None:
    csv_text = (
        "Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha\n"
        "Tesouro Prefixado;01/01/2029;10/05/2025;13,45;13,57;650,12;648,30\n"
        "Tesouro IPCA+;15/08/2035;10/05/2025;7,15;7,27;2.450,00;2.430,00\n"
    ).encode("latin-1")
    rows = parse_tesouro_csv(csv_text, cutoff_date=date(2025, 1, 1), ingested_at="2025-05-10T00:00:00+00:00")
    assert len(rows) == 2
    assert rows[0][3] == 13.45
    assert rows[1][5] == 2450.0


def test_parse_tesouro_csv_weekly_retention() -> None:
    csv_text = (
        "Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha\n"
        # 2020-01-02 é quinta (descartado antes do corte semanal), 2020-01-03 é sexta (mantido)
        "Tesouro Prefixado;01/01/2026;02/01/2020;6,50;6,60;700,00;698,00\n"
        "Tesouro Prefixado;01/01/2026;03/01/2020;6,55;6,65;699,00;697,00\n"
        # 2025-05-08 é quinta dentro da janela diária (mantido)
        "Tesouro Prefixado;01/01/2029;08/05/2025;13,40;13,52;651,00;649,00\n"
    ).encode("latin-1")
    rows = parse_tesouro_csv(
        csv_text,
        cutoff_date=date(2016, 1, 1),
        weekly_before_date=date(2023, 1, 1),
        ingested_at="2025-05-10T00:00:00+00:00",
    )
    dates_kept = [r[2] for r in rows]
    assert dates_kept == ["2020-01-03", "2025-05-08"]


def test_collect_ipeadata_parses_odata_and_filters_date(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    payload = {
        "value": [
            {"SERCODIGO": "JPM366_EMBI366", "VALDATA": "2019-12-30T00:00:00-03:00", "VALVALOR": 210.0},
            {"SERCODIGO": "JPM366_EMBI366", "VALDATA": "2025-05-08T00:00:00-03:00", "VALVALOR": 234.0},
            {"SERCODIGO": "JPM366_EMBI366", "VALDATA": "2025-05-09T00:00:00-03:00", "VALVALOR": None},
            {"SERCODIGO": "JPM366_EMBI366", "VALDATA": "2025-05-12T00:00:00-03:00", "VALVALOR": 228.5},
        ]
    }

    class _FakeResp:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, Any]:
            return payload

    class _FakeClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        def __enter__(self) -> _FakeClient:
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def get(self, url: str, *args: Any, **kwargs: Any) -> _FakeResp:
            assert "ipeadata.gov.br/api/odata4" in url
            return _FakeResp()

    monkeypatch.setattr(httpx, "Client", _FakeClient)
    settings = Settings(db_path=tmp_path / "ipea.db")
    with db_session(settings.db_path) as conn:
        init_db(conn)
        res = collect_ipeadata(conn, settings, start_date=date(2025, 1, 1))
        conn.commit()
        assert res.status == "ok"
        assert res.rows_upserted == 2
        rows = conn.execute(
            "SELECT series_name, sercodigo, ref_date, value FROM raw_ipeadata ORDER BY ref_date"
        ).fetchall()
        assert [(r[0], r[1], r[2], r[3]) for r in rows] == [
            ("embi_brasil", "JPM366_EMBI366", "2025-05-08", 234.0),
            ("embi_brasil", "JPM366_EMBI366", "2025-05-12", 228.5),
        ]


def test_collect_ipeadata_skips_discontinued_series_when_cached(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def _fail_client(*args: Any, **kwargs: Any) -> Any:
        raise AssertionError("Não deveria consultar Ipeadata quando o histórico até 2024-07-30 já existe")

    class _NoCallClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        def __enter__(self) -> _NoCallClient:
            return self

        def __exit__(self, *args: Any, **kwargs: Any) -> None:
            return None

        def get(self, *args: Any, **kwargs: Any) -> Any:
            return _fail_client()

    monkeypatch.setattr(httpx, "Client", _NoCallClient)
    settings = Settings(db_path=tmp_path / "ipea_cached.db")
    with db_session(settings.db_path) as conn:
        init_db(conn)
        conn.execute(
            "INSERT INTO raw_ipeadata (series_name, sercodigo, ref_date, value, ingested_at) "
            "VALUES ('embi_brasil', 'JPM366_EMBI366', '2024-07-30', 228.0, '2024-08-02T00:00:00+00:00')"
        )
        conn.commit()
        res = collect_ipeadata(conn, settings, start_date=date(2025, 1, 1))
        assert res.status == "ok"
        assert res.rows_upserted == 0
        assert not res.errors
        assert "embi_brasil_note" in res.details
