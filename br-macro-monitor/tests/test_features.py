"""Testes de ausência de look-ahead bias e classificação de regime."""

from __future__ import annotations

from pathlib import Path

import pandas as pd

from br_macro_monitor.db import (
    db_session,
    init_db,
    upsert_raw_fred,
    upsert_raw_ipeadata,
    upsert_raw_market,
    upsert_raw_sgs,
    upsert_raw_tesouro,
)
from br_macro_monitor.features import build_macro_panels, classify_regime


def test_no_lookahead_in_macro_panels(tmp_path: Path) -> None:
    db_path = tmp_path / "features.db"
    with db_session(db_path) as conn:
        init_db(conn)
        rows = []
        dates = pd.date_range("2023-01-31", "2024-12-31", freq="ME")
        for i, dt in enumerate(dates):
            iso = dt.date().isoformat()
            ipca_val = 4.5 if i < 18 else 12.0  # choque extremo no futuro (2º semestre 2024)
            rows.append(("ipca_12m", 13522, iso, ipca_val, iso))
            rows.append(("selic_meta", 432, iso, 10.75 if i < 18 else 18.0, iso))
            rows.append(("ibcbr_sa", 24364, iso, 100.0 + i * 0.2, iso))
        upsert_raw_sgs(conn, rows)
        conn.commit()

        _, monthly_cut = build_macro_panels(conn, as_of_date="2024-06-30")
        assert not monthly_cut.empty
        assert monthly_cut["ipca_12m"].max() == 4.5
        assert monthly_cut["selic_meta"].max() == 10.75


def test_external_scores_causal_no_lookahead(tmp_path: Path) -> None:
    db_path = tmp_path / "ext_features.db"
    with db_session(db_path) as conn:
        init_db(conn)
        dates = pd.date_range("2022-01-31", "2024-12-31", freq="ME")
        fred_rows = []
        mkt_rows = []
        for i, dt in enumerate(dates):
            iso = dt.date().isoformat()
            shock = 50.0 if i >= 30 else 0.0
            fred_rows.extend([
                ("CPIAUCSL", iso, 280.0 + i * 0.6 + shock, iso),
                ("PCEPILFE", iso, 118.0 + i * 0.2 + shock * 0.4, iso),
                ("INDPRO", iso, 100.0 + i * 0.15, iso),
                ("RSXFS", iso, 600000.0 + i * 1500.0, iso),
                ("PAYEMS", iso, 150000.0 + i * 180.0, iso),
                ("UNRATE", iso, 3.8 + (i % 3) * 0.1, iso),
                ("DFII10", iso, 1.5 - i * 0.01, iso),
                ("T5YIE", iso, 2.3 + (i % 4) * 0.05, iso),
                ("BAMLH0A0HYM2", iso, 3.5 + (i % 5) * 0.1, iso),
                ("PCOPPUSDM", iso, 8500.0 + i * 35.0, iso),
                ("PFOODINDEXM", iso, 120.0 + i * 0.8 + shock, iso),
            ])
            mkt_rows.extend([
                ("GC=F", iso, 1900.0 + i * 15.0, 1900.0 + i * 15.0, 1000.0, iso),
                ("GLD", iso, 175.0 + i * 1.4, 175.0 + i * 1.4, 1000.0, iso),
                ("SI=F", iso, 23.0 + i * 0.15, 23.0 + i * 0.15, 1000.0, iso),
                ("HG=F", iso, 3.8 + i * 0.02, 3.8 + i * 0.02, 1000.0, iso),
                ("DBA", iso, 20.0 + i * 0.12 + shock * 0.2, 20.0 + i * 0.12 + shock * 0.2, 1000.0, iso),
            ])
        upsert_raw_fred(conn, fred_rows)
        upsert_raw_market(conn, mkt_rows)
        conn.commit()

        daily_cut, monthly_cut = build_macro_panels(conn, as_of_date="2024-06-30")
        assert not daily_cut.empty and not monthly_cut.empty
        assert daily_cut["gold_silver_ratio"].notna().any()
        assert daily_cut["copper_gold_ratio"].notna().any()
        for col in ("us_growth_score", "us_inflation_score", "global_demand_score", "gold_demand_score", "agri_demand_score"):
            assert col in monthly_cut.columns
            assert monthly_cut[col].notna().any()
        assert monthly_cut["us_cpi"].max() < 310.0  # choque após 2024-06-30 não vazou


def test_classify_regime_quadrants() -> None:
    assert classify_regime(1.0, -0.5)[0] == "Desinflação"
    assert classify_regime(1.0, 0.8)[0] == "Superaquecimento / Aperto"
    assert classify_regime(-1.0, 0.8)[0] == "Estagflação"
    assert classify_regime(-1.0, -0.5)[0] == "Reflação / Desaceleração"


def test_tesouro_curve_vertices_and_breakeven_no_lookahead(tmp_path: Path) -> None:
    db_path = tmp_path / "tesouro_features.db"
    with db_session(db_path) as conn:
        init_db(conn)
        dates = pd.date_range("2023-01-31", "2024-12-31", freq="ME")
        sgs_rows = []
        td_rows = []
        for i, dt in enumerate(dates):
            iso = dt.date().isoformat()
            shock = 4.0 if i >= 18 else 0.0  # choque após 2024-06-30
            sgs_rows.extend([
                ("selic_meta", 432, iso, 10.75 + shock * 0.5, iso),
                ("ipca_12m", 13522, iso, 4.2 + shock * 0.3, iso),
                ("ibcbr_sa", 24364, iso, 100.0 + i * 0.1, iso),
            ])
            td_rows.extend([
                ("Tesouro Prefixado", "2026-01-01", iso, 11.5 + shock, 11.6 + shock, 800.0, 798.0, iso),
                ("Tesouro Prefixado", "2031-01-01", iso, 12.2 + shock, 12.3 + shock, 500.0, 498.0, iso),
                ("Tesouro IPCA+", "2026-08-15", iso, 6.2 + shock * 0.5, 6.3 + shock * 0.5, 3200.0, 3190.0, iso),
                ("Tesouro IPCA+", "2035-05-15", iso, 6.5 + shock * 0.5, 6.6 + shock * 0.5, 2100.0, 2090.0, iso),
            ])
        upsert_raw_sgs(conn, sgs_rows)
        upsert_raw_tesouro(conn, td_rows)
        conn.commit()

        daily_cut, monthly_cut = build_macro_panels(conn, as_of_date="2024-06-30")
        assert not daily_cut.empty and not monthly_cut.empty
        assert daily_cut["tesouro_pre_2y"].notna().any()
        assert daily_cut["tesouro_be_2y"].notna().any()
        assert monthly_cut["tesouro_pre_selic_spread"].notna().any()
        assert monthly_cut["tesouro_curve_stress_score"].notna().any()
        # Choque futuro após 2024-06-30 não vazou para o corte
        assert monthly_cut["tesouro_pre_2y"].max() < 13.0


def test_tesouro_breakeven_coupon_complement_flag(tmp_path: Path) -> None:
    db_path = tmp_path / "tesouro_comp.db"
    with db_session(db_path) as conn:
        init_db(conn)
        # Data 2021-08-31:
        # - Prefixado bullet mais longo é 2026-01-01 (~4.3a < 4.5a) -> 5a requer Prefixado com Juros Semestrais 2029
        # - IPCA+ bullet mais curto é 2024-08-15 (~3.0a > 2.5a) -> 2a requer IPCA+ com Juros Semestrais 2022
        iso_comp = "2021-08-31"
        # Data 2023-08-31: bullets cobrem tanto 2a quanto 5a diretamente -> comp == 0.0
        iso_bullet = "2023-08-31"
        sgs_rows = [
            ("selic_meta", 432, iso_comp, 5.25, iso_comp),
            ("selic_meta", 432, iso_bullet, 13.25, iso_bullet),
        ]
        td_rows = [
            # 2021-08-31 (complementado em 2a e 5a)
            ("Tesouro Prefixado", "2024-07-01", iso_comp, 9.2, 9.3, 800.0, 798.0, iso_comp),
            ("Tesouro Prefixado", "2026-01-01", iso_comp, 9.8, 9.9, 680.0, 678.0, iso_comp),
            ("Tesouro Prefixado com Juros Semestrais", "2029-01-01", iso_comp, 10.4, 10.5, 980.0, 978.0, iso_comp),
            ("Tesouro IPCA+ com Juros Semestrais", "2022-08-15", iso_comp, 3.8, 3.9, 3900.0, 3890.0, iso_comp),
            ("Tesouro IPCA+", "2024-08-15", iso_comp, 4.3, 4.4, 3400.0, 3390.0, iso_comp),
            ("Tesouro IPCA+", "2035-05-15", iso_comp, 4.8, 4.9, 2100.0, 2090.0, iso_comp),
            # 2023-08-31 (bullet puro em 2a e 5a)
            ("Tesouro Prefixado", "2025-07-01", iso_bullet, 10.6, 10.7, 830.0, 828.0, iso_bullet),
            ("Tesouro Prefixado", "2029-01-01", iso_bullet, 11.2, 11.3, 560.0, 558.0, iso_bullet),
            ("Tesouro IPCA+", "2025-08-15", iso_bullet, 5.4, 5.5, 3600.0, 3590.0, iso_bullet),
            ("Tesouro IPCA+", "2029-05-15", iso_bullet, 5.6, 5.7, 3000.0, 2990.0, iso_bullet),
        ]
        upsert_raw_sgs(conn, sgs_rows)
        upsert_raw_tesouro(conn, td_rows)
        conn.commit()

        _, monthly = build_macro_panels(conn)
        row_comp = monthly[monthly["ref_month"] == "2021-08"].iloc[0]
        row_bullet = monthly[monthly["ref_month"] == "2023-08"].iloc[0]
        assert pd.notna(row_comp["tesouro_be_2y"]) and pd.notna(row_comp["tesouro_be_5y"])
        assert row_comp["tesouro_be_2y_comp"] == 1.0
        assert row_comp["tesouro_be_5y_comp"] == 1.0
        assert pd.notna(row_bullet["tesouro_be_2y"]) and pd.notna(row_bullet["tesouro_be_5y"])
        assert row_bullet["tesouro_be_2y_comp"] == 0.0
        assert row_bullet["tesouro_be_5y_comp"] == 0.0


def test_embi_causal_fred_proxy_splice_and_dgs5_spread(tmp_path: Path) -> None:
    db_path = tmp_path / "embi_splice.db"
    with db_session(db_path) as conn:
        init_db(conn)
        bdays = pd.bdate_range("2024-05-01", "2024-12-31")
        ipea_rows = []
        fred_rows = []
        td_rows = []
        for dt in bdays:
            iso = dt.date().isoformat()
            # Ipeadata EMBI+ oficial encerra em 2024-07-30 com último valor 228 bps
            if iso <= "2024-07-30":
                ipea_rows.append(("embi_brasil", "JPM366_EMBI366", iso, 228.0, iso))
            # Após outubro/2024 simula estresse forte no EM OAS e VXEWZ
            stress = 1.5 if iso >= "2024-11-01" else 0.0
            fred_rows.extend([
                ("BAMLEMCBPIOAS", iso, 2.40 + stress, iso),
                ("VXEWZCLS", iso, 30.0 + stress * 12.0, iso),
                ("DGS5", iso, 4.10, iso),
                ("DGS10", iso, 4.50, iso),
            ])
            td_rows.extend([
                ("Tesouro Prefixado", "2027-01-01", iso, 11.4, 11.5, 800.0, 798.0, iso),
                ("Tesouro Prefixado", "2031-01-01", iso, 12.1, 12.2, 520.0, 518.0, iso),
            ])
        upsert_raw_ipeadata(conn, ipea_rows)
        upsert_raw_fred(conn, fred_rows)
        upsert_raw_tesouro(conn, td_rows)
        conn.commit()

        daily_full, monthly_full = build_macro_panels(conn)
        row_last_real = daily_full[daily_full["ref_date"] == "2024-07-30"].iloc[0]
        row_first_proxy = daily_full[daily_full["ref_date"] == "2024-07-31"].iloc[0]
        row_stress = daily_full[daily_full["ref_date"] == "2024-12-20"].iloc[0]

        # Histórico oficial preservado intacto até 30/07/2024
        assert row_last_real["embi_brasil"] == 228.0
        assert row_last_real["embi_is_proxy"] == 0.0

        # Transição contínua em 31/07/2024 sem salto artificial (calibrada na sobreposição de 60 DU)
        assert row_first_proxy["embi_is_proxy"] == 1.0
        assert abs(float(row_first_proxy["embi_brasil"]) - 228.0) < 5.0

        # Estresse pós-novembro eleva o proxy significativamente
        assert row_stress["embi_is_proxy"] == 1.0
        assert float(row_stress["embi_brasil"]) > 310.0

        # Spread BR-EUA 5a usa DGS5 (4.10) em vez de DGS10 (4.50)
        assert float(row_first_proxy["dgs5"]) == 4.10
        assert abs(float(row_first_proxy["tesouro_br_us_spread_5y"]) - (float(row_first_proxy["tesouro_pre_5y"]) - 4.10)) < 1e-6

        # Mensal preserva continuidade após julho/2024
        row_dec = monthly_full[monthly_full["ref_month"] == "2024-12"].iloc[0]
        assert pd.notna(row_dec["embi_brasil"])
        assert row_dec["embi_is_proxy"] == 1.0

        # Sem look-ahead: corte em 2024-07-30 usa apenas EMBI+ oficial (nenhum ponto proxy)
        daily_cut, _ = build_macro_panels(conn, as_of_date="2024-07-30")
        assert (daily_cut["embi_is_proxy"] == 0.0).all()
        assert daily_cut["embi_brasil"].max() == 228.0
