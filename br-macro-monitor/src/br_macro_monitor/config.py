"""Configurações centralizadas, catálogos de séries e parâmetros do modelo."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

RunType = Literal["live", "backfill_walk_forward"]
ScenarioName = Literal["pessimista", "base", "otimista"]


@dataclass(frozen=True)
class SGSSeriesSpec:
    name: str
    code: int
    group: Literal["core", "extra"]
    frequency: Literal["D", "M"]
    unit: str
    label_pt: str
    description: str
    higher_is_better: bool | None = None


@dataclass(frozen=True)
class FocusEndpointSpec:
    endpoint: str
    indicators: tuple[str, ...]
    description: str
    has_ref_date: bool = True
    is_meeting: bool = False


@dataclass(frozen=True)
class FredSeriesSpec:
    series_id: str
    label_pt: str
    unit: str
    description: str


@dataclass(frozen=True)
class MarketTickerSpec:
    ticker: str
    label_pt: str
    asset_class: str
    currency: str


SGS_SERIES: tuple[SGSSeriesSpec, ...] = (
    # Core
    SGSSeriesSpec("selic_meta", 432, "core", "D", "% a.a.", "Selic Meta", "Taxa de juros básica definida pelo Copom", None),
    SGSSeriesSpec("selic_efetiva", 1178, "core", "D", "% a.a.", "Selic Efetiva", "Taxa anualizada das operações compromissadas overnight", None),
    SGSSeriesSpec("cdi_anual", 4389, "core", "D", "% a.a.", "CDI Anual", "Taxa média anualizada dos depósitos interfinanceiros", None),
    SGSSeriesSpec("ptax_venda", 1, "core", "D", "R$/US$", "Dólar PTAX (Venda)", "Taxa de câmbio de referência do BCB", False),
    SGSSeriesSpec("ipca_12m", 13522, "core", "M", "% 12m", "IPCA 12 meses", "Índice Nacional de Preços ao Consumidor Amplo acumulado em 12 meses", False),
    SGSSeriesSpec("ibcbr_sa", 24364, "core", "M", "Índice", "IBC-Br (dessaz.)", "Índice de Atividade Econômica do BCB com ajuste sazonal", True),
    SGSSeriesSpec("dbgg_pib", 13762, "core", "M", "% PIB", "DBGG / PIB", "Dívida Bruta do Governo Geral em proporção do PIB", False),
    # Extras
    SGSSeriesSpec("ipca_difusao", 21379, "extra", "M", "%", "Difusão do IPCA", "Percentual de subitens com variação positiva no IPCA", False),
    SGSSeriesSpec("ipca_ex0", 11427, "extra", "M", "% m/m", "Núcleo IPCA EX0", "Exclui alimentação no domicílio e administrados", False),
    SGSSeriesSpec("ipca_ms", 4466, "extra", "M", "% m/m", "Núcleo IPCA MS", "Médias aparadas com suavização", False),
    SGSSeriesSpec("ipca_ex2", 27838, "extra", "M", "% m/m", "Núcleo IPCA EX2", "Exclui itens sensíveis e voláteis (serviços subjacentes + industriais)", False),
    SGSSeriesSpec("igpm_mensal", 189, "extra", "M", "% m/m", "IGP-M mensal", "Índice Geral de Preços do Mercado (FGV)", False),
    SGSSeriesSpec("balanca_comercial", 22707, "extra", "M", "US$ mi", "Balança Comercial", "Saldo comercial mensal de bens (exportações menos importações)", True),
)

SGS_BY_NAME: dict[str, SGSSeriesSpec] = {s.name: s for s in SGS_SERIES}

# ATENÇÃO: ExpectativaMercadoMensais é SINGULAR em "Expectativa" na API Olinda do BCB.
# Usar "ExpectativasMercadoMensais" (plural) provoca ODataError: Invalid name.
FOCUS_ENDPOINTS: tuple[FocusEndpointSpec, ...] = (
    FocusEndpointSpec(
        endpoint="ExpectativasMercadoAnuais",
        indicators=("IPCA", "Selic", "PIB Total", "Câmbio"),
        description="Medianas anuais de mercado para o ano corrente e próximos anos-calendário",
    ),
    FocusEndpointSpec(
        endpoint="ExpectativasMercadoTop5Anuais",
        indicators=("IPCA", "Selic"),
        description="Medianas anuais das instituições Top 5 (melhor acurácia histórica)",
    ),
    FocusEndpointSpec(
        endpoint="ExpectativasMercadoInflacao12Meses",
        indicators=("IPCA",),
        description="Expectativa suavizada e não suavizada de IPCA acumulado em 12 meses à frente",
        has_ref_date=False,
    ),
    FocusEndpointSpec(
        endpoint="ExpectativasMercadoSelic",
        indicators=(),
        description="Trajetória esperada da taxa Selic por reunião do Copom",
        has_ref_date=False,
        is_meeting=True,
    ),
    FocusEndpointSpec(
        endpoint="ExpectativaMercadoMensais",
        indicators=("Câmbio",),
        description="Expectativas mensais para a taxa de câmbio (endpoint singular na API Olinda)",
    ),
)

FRED_SERIES: tuple[FredSeriesSpec, ...] = (
    FredSeriesSpec("DGS10", "Treasury 10Y (EUA)", "% a.a.", "Rendimento dos títulos do Tesouro dos EUA de 10 anos"),
    FredSeriesSpec("DGS2", "Treasury 2Y (EUA)", "% a.a.", "Rendimento dos títulos do Tesouro dos EUA de 2 anos"),
    FredSeriesSpec("T10Y2Y", "Spread 10Y - 2Y (EUA)", "p.p.", "Inclinação da curva soberana norte-americana"),
    FredSeriesSpec("FEDFUNDS", "Fed Funds Rate", "% a.a.", "Taxa básica efetiva do Federal Reserve"),
    FredSeriesSpec("VIXCLS", "VIX", "pts", "Volatilidade implícita de 30 dias do S&P 500"),
    FredSeriesSpec("DTWEXBGS", "Dólar Global (Broad)", "Índice", "Índice amplo do dólar americano ponderado pelo comércio"),
    FredSeriesSpec("DCOILBRENTEU", "Petróleo Brent", "US$/bbl", "Preço spot do barril Brent"),
)

MARKET_TICKERS: tuple[MarketTickerSpec, ...] = (
    MarketTickerSpec("^BVSP", "Ibovespa", "Renda Variável BR", "BRL"),
    MarketTickerSpec("USDBRL=X", "USD/BRL Spot", "Câmbio", "BRL"),
    MarketTickerSpec("BOVA11.SA", "BOVA11", "ETF Ibovespa", "BRL"),
    MarketTickerSpec("SMAL11.SA", "SMAL11", "ETF Small Caps", "BRL"),
    MarketTickerSpec("IVVB11.SA", "IVVB11", "ETF S&P 500 (BRL)", "BRL"),
    MarketTickerSpec("IMAB11.SA", "IMAB11", "ETF IMA-B", "BRL"),
    MarketTickerSpec("B5P211.SA", "B5P211", "ETF IMA-B 5+", "BRL"),
    MarketTickerSpec("IRFM11.SA", "IRFM11", "ETF Prefixados", "BRL"),
    MarketTickerSpec("LFTB11.SA", "LFTB11", "ETF Tesouro Selic", "BRL"),
    MarketTickerSpec("^GSPC", "S&P 500", "Renda Variável EUA", "USD"),
    MarketTickerSpec("BZ=F", "Brent Futuros", "Commodities", "USD"),
)

TARGET_VARIABLES: tuple[str, ...] = (
    "ipca_12m",
    "selic_meta",
    "ptax_venda",
    "ibcbr_sa",
    "dbgg_pib",
    "bvsp",
)

TARGET_LABELS_PT: dict[str, str] = {
    "ipca_12m": "IPCA 12m (%)",
    "selic_meta": "Selic Meta (% a.a.)",
    "ptax_venda": "Câmbio PTAX (R$/US$)",
    "ibcbr_sa": "IBC-Br (dessaz.)",
    "dbgg_pib": "DBGG / PIB (%)",
    "bvsp": "Ibovespa (pts)",
}

TARGET_UNITS: dict[str, str] = {
    "ipca_12m": "%",
    "selic_meta": "% a.a.",
    "ptax_venda": "R$/US$",
    "ibcbr_sa": "pts",
    "dbgg_pib": "% PIB",
    "bvsp": "pts",
}

TARGET_DECIMALS: dict[str, int] = {
    "ipca_12m": 2,
    "selic_meta": 2,
    "ptax_venda": 2,
    "ibcbr_sa": 2,
    "dbgg_pib": 1,
    "bvsp": 0,
}

# Meta contínua de inflação adotada pelo CMN (referência institucional)
IPCA_TARGET_CENTER = 3.0
IPCA_TARGET_BAND = 1.5

TESOURO_CSV_URL = (
    "https://www.tesourotransparente.gov.br/ckan/dataset/"
    "df56aa42-484a-4a59-8184-7676580c81e3/resource/"
    "796d2059-14e9-44e3-80c9-2d9e30b405c1/download/precotaxatesourodireto.csv"
)


class Settings(BaseSettings):
    """Configurações carregadas do ambiente (.env opcional) ou valores padrão."""

    model_config = SettingsConfigDict(
        env_prefix="MACRO_MONITOR_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    project_root: Path = Field(default_factory=lambda: Path(__file__).resolve().parents[2])
    db_path: Path = Field(default_factory=lambda: Path(__file__).resolve().parents[2] / "data" / "macro_monitor.db")
    site_dir: Path = Field(default_factory=lambda: Path(__file__).resolve().parents[2] / "site")
    templates_dir: Path = Field(default_factory=lambda: Path(__file__).resolve().parents[2] / "templates")
    static_dir: Path = Field(default_factory=lambda: Path(__file__).resolve().parents[2] / "static")

    history_start_date: date = date(2016, 1, 1)
    focus_retention_days: int = 365 * 4  # Compactação: mantém 4 anos de surveys diários do Focus
    tesouro_retention_days: int = 365 * 3
    horizon_du_short: int = 63
    horizon_du_macro: int = 252
    model_version: str = "1.0.0"

    http_timeout_seconds: float = 30.0
    http_max_retries: int = 3
    http_backoff_base: float = 1.5

    fred_api_key: str | None = Field(default=None, validation_alias="FRED_API_KEY")
    git_sha: str | None = Field(default=None, validation_alias="GITHUB_SHA")

    @property
    def site_data_dir(self) -> Path:
        return self.site_dir / "data"

    def ensure_dirs(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.site_dir.mkdir(parents=True, exist_ok=True)
        self.site_data_dir.mkdir(parents=True, exist_ok=True)


def get_settings() -> Settings:
    return Settings()
