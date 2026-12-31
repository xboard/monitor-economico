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


@dataclass(frozen=True)
class IpeadataSeriesSpec:
    name: str
    sercodigo: str
    frequency: Literal["D", "M"]
    unit: str
    label_pt: str
    description: str
    discontinued_after: str | None = None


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
    SGSSeriesSpec("ipca_15", 7478, "extra", "M", "% m/m", "IPCA-15 mensal", "Prévia quinzenal do IPCA que antecipa a leitura mensal", False),
    SGSSeriesSpec("ipca_servicos_sub", 27839, "extra", "M", "% m/m", "IPCA Serviços Subjacentes", "Núcleo de serviços subjacentes do IPCA (foco central do Copom)", False),
    SGSSeriesSpec("desocupacao_pnad", 24369, "extra", "M", "%", "Taxa de Desocupação (PNAD)", "Taxa de desocupação trimestral móvel (PNAD Contínua/IBGE)", False),
    SGSSeriesSpec("pim_pf", 21859, "extra", "M", "Índice", "Produção Industrial (PIM-PF)", "Produção física industrial geral com ajuste sazonal (IBGE)", True),
    SGSSeriesSpec("pmc_varejo", 1455, "extra", "M", "Índice", "Vendas no Varejo (PMC)", "Volume de vendas no comércio varejista (IBGE)", True),
    SGSSeriesSpec("nfsp_primario_pib", 5793, "extra", "M", "% PIB", "NFSP Primário 12m (% PIB)", "Necessidade de financiamento primário do setor público consolidado em 12m (% PIB; positivo = déficit)", False),
    SGSSeriesSpec("conta_corrente_pib", 23079, "extra", "M", "% PIB", "Conta Corrente 12m (% PIB)", "Saldo em transações correntes acumulado em 12 meses em proporção do PIB", True),
    SGSSeriesSpec("reservas_int", 3546, "extra", "D", "US$ mi", "Reservas Internacionais", "Reservas internacionais do Brasil no conceito liquidez (BCB)", True),
    SGSSeriesSpec("ic_br", 27574, "extra", "M", "Índice", "Índice Commodities Brasil (IC-Br)", "Índice de commodities relevantes para a inflação e termos de troca do Brasil (em BRL)", True),
)

SGS_BY_NAME: dict[str, SGSSeriesSpec] = {s.name: s for s in SGS_SERIES}

# ATENÇÃO: ExpectativaMercadoMensais é SINGULAR em "Expectativa" na API Olinda do BCB.
# Usar "ExpectativasMercadoMensais" (plural) provoca ODataError: Invalid name.
FOCUS_ENDPOINTS: tuple[FocusEndpointSpec, ...] = (
    FocusEndpointSpec(
        endpoint="ExpectativasMercadoAnuais",
        indicators=("IPCA", "Selic", "PIB Total", "Câmbio", "Dívida bruta do governo geral", "Resultado primário"),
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
    # EUA — Curva, política monetária e risco
    FredSeriesSpec("DGS10", "Treasury 10Y (EUA)", "% a.a.", "Rendimento dos títulos do Tesouro dos EUA de 10 anos"),
    FredSeriesSpec("DGS5", "Treasury 5Y (EUA)", "% a.a.", "Rendimento dos títulos do Tesouro dos EUA de 5 anos (par de prazo do spread soberano BR–EUA 5a)"),
    FredSeriesSpec("DGS2", "Treasury 2Y (EUA)", "% a.a.", "Rendimento dos títulos do Tesouro dos EUA de 2 anos"),
    FredSeriesSpec("T10Y2Y", "Spread 10Y - 2Y (EUA)", "p.p.", "Inclinação da curva soberana norte-americana"),
    FredSeriesSpec("DFII10", "Treasury Real 10Y / TIPS (EUA)", "% a.a.", "Juro real de 10 anos nos EUA (principal driver do Ouro)"),
    FredSeriesSpec("T5YIE", "Breakeven Inflação 5Y (EUA)", "% a.a.", "Expectativa implícita de inflação de 5 anos nos EUA"),
    FredSeriesSpec("T10YIE", "Breakeven Inflação 10Y (EUA)", "% a.a.", "Expectativa implícita de inflação de 10 anos nos EUA"),
    FredSeriesSpec("FEDFUNDS", "Fed Funds Rate", "% a.a.", "Taxa básica efetiva do Federal Reserve"),
    FredSeriesSpec("BAMLH0A0HYM2", "Spread High Yield (EUA)", "p.p.", "Prêmio de risco de crédito corporativo high yield EUA (ICE BofA)"),
    FredSeriesSpec("BAMLC0A0CM", "Spread Crédito IG (EUA)", "p.p.", "Prêmio de risco de crédito grau de investimento EUA (ICE BofA OAS)"),
    FredSeriesSpec("BAMLEMCBPIOAS", "Spread Crédito Emergentes (EM OAS)", "p.p.", "ICE BofA Emerging Markets Corporate Plus Index OAS em USD sobre Treasuries (base do proxy Risco-País pós-07/2024)"),
    FredSeriesSpec("NFCI", "Condições Financeiras EUA (NFCI)", "z-score", "Chicago Fed National Financial Conditions Index (positivo = mais restritivo)"),
    FredSeriesSpec("VIXCLS", "VIX", "pts", "Volatilidade implícita de 30 dias do S&P 500"),
    FredSeriesSpec("VXEWZCLS", "Volatilidade ETF Brasil (VXEWZ)", "pts", "CBOE Brazil ETF Volatility Index — volatilidade implícita 30d do EWZ (aversão a risco Brasil no proxy pós-07/2024)"),
    FredSeriesSpec("DTWEXBGS", "Dólar Global (Broad)", "Índice", "Índice amplo do dólar americano ponderado pelo comércio"),
    # EUA — Inflação, atividade e emprego
    FredSeriesSpec("CPIAUCSL", "CPI Total (EUA)", "Índice", "Índice de preços ao consumidor EUA (base YoY)"),
    FredSeriesSpec("CPILFESL", "Core CPI (EUA)", "Índice", "Núcleo do CPI EUA ex-alimentos e energia (base YoY)"),
    FredSeriesSpec("PCEPILFE", "Core PCE (EUA)", "Índice", "Medida preferida de inflação subjacente do Federal Reserve"),
    FredSeriesSpec("INDPRO", "Produção Industrial (EUA)", "Índice", "Índice de produção industrial dos EUA (dessaz.)"),
    FredSeriesSpec("RSXFS", "Vendas no Varejo ex-Auto (EUA)", "US$ mi", "Consumo nominal no varejo norte-americano ex-veículos"),
    FredSeriesSpec("PAYEMS", "Payroll Não Agrícola (EUA)", "mil", "Empregos não agrícolas totais nos EUA (variação m/m = criação de vagas)"),
    FredSeriesSpec("UNRATE", "Taxa de Desemprego (EUA)", "%", "Taxa de desemprego civil norte-americana"),
    # Global — Zona do Euro & China
    FredSeriesSpec("CP0000EZ19M086NEST", "HICP Zona do Euro", "Índice", "Índice harmonizado de preços ao consumidor da Zona do Euro"),
    FredSeriesSpec("CHNCPIALLMINMEI", "CPI China", "Índice", "Índice de preços ao consumidor da China (OCDE)"),
    # Commodities globais (FMI) — Energia, industriais e alimentos/agrícolas
    FredSeriesSpec("DCOILBRENTEU", "Petróleo Brent", "US$/bbl", "Preço spot do barril Brent"),
    FredSeriesSpec("PALLFNFINDEXM", "Índice Global Commodities (FMI)", "Índice", "Índice global de todas as commodities primárias do FMI (2016=100)"),
    FredSeriesSpec("PCOPPUSDM", "Cobre Global (FMI)", "US$/t", "Preço médio mensal do cobre (termômetro industrial global/China)"),
    FredSeriesSpec("PIORECRUSDM", "Minério de Ferro (FMI)", "US$/t", "Preço médio mensal do minério de ferro (China e exportações BR)"),
    FredSeriesSpec("PFOODINDEXM", "Índice Alimentos / Agrícolas (FMI)", "Índice", "Índice global de commodities alimentícias/agrárias do FMI (2016=100)"),
)

MARKET_TICKERS: tuple[MarketTickerSpec, ...] = (
    # Brasil
    MarketTickerSpec("^BVSP", "Ibovespa", "Renda Variável BR", "BRL"),
    MarketTickerSpec("USDBRL=X", "USD/BRL Spot", "Câmbio", "BRL"),
    MarketTickerSpec("BOVA11.SA", "BOVA11", "ETF Ibovespa", "BRL"),
    MarketTickerSpec("SMAL11.SA", "SMAL11", "ETF Small Caps", "BRL"),
    MarketTickerSpec("IVVB11.SA", "IVVB11", "ETF S&P 500 (BRL)", "BRL"),
    MarketTickerSpec("IMAB11.SA", "IMAB11", "ETF IMA-B", "BRL"),
    MarketTickerSpec("B5P211.SA", "B5P211", "ETF IMA-B 5", "BRL"),
    MarketTickerSpec("IRFM11.SA", "IRFM11", "ETF Prefixados", "BRL"),
    MarketTickerSpec("LFTB11.SA", "LFTB11", "ETF Tesouro Selic", "BRL"),
    # Global / Regiões e proxies longas para covariância
    MarketTickerSpec("^GSPC", "S&P 500", "Renda Variável EUA", "USD"),
    MarketTickerSpec("QQQ", "ETF Nasdaq-100 (QQQ)", "Renda Variável EUA", "USD"),
    MarketTickerSpec("VT", "ETF Ações Globais (VT)", "Renda Variável Global", "USD"),
    MarketTickerSpec("EMB", "ETF Dívida Soberana EM (EMB)", "Renda Fixa EM", "USD"),
    MarketTickerSpec("BTC-USD", "Bitcoin (USD)", "Criptoativos", "USD"),
    MarketTickerSpec("EURUSD=X", "EUR/USD", "Câmbio Global", "USD"),
    MarketTickerSpec("FXI", "ETF China (FXI)", "Renda Variável Global", "USD"),
    MarketTickerSpec("EZU", "ETF Zona do Euro (EZU)", "Renda Variável Global", "USD"),
    MarketTickerSpec("EEM", "ETF Emergentes (EEM)", "Renda Variável Global", "USD"),
    # Ouro & Metais
    MarketTickerSpec("GC=F", "Ouro Futuros", "Ouro & Metais", "USD"),
    MarketTickerSpec("GLD", "ETF Ouro (GLD)", "Ouro & Metais", "USD"),
    MarketTickerSpec("SI=F", "Prata Futuros", "Ouro & Metais", "USD"),
    MarketTickerSpec("HG=F", "Cobre Futuros", "Commodities Industriais", "USD"),
    # Energia, Cesta Ampla & Agrícolas
    MarketTickerSpec("BZ=F", "Brent Futuros", "Commodities Energia", "USD"),
    MarketTickerSpec("DBC", "ETF Commodities Amplas (DBC)", "Commodities", "USD"),
    MarketTickerSpec("DBA", "ETF Commodities Agrárias (DBA)", "Commodities Agrárias", "USD"),
    MarketTickerSpec("ZS=F", "Soja Futuros", "Commodities Agrárias", "USD"),
    MarketTickerSpec("ZC=F", "Milho Futuros", "Commodities Agrárias", "USD"),
    MarketTickerSpec("KC=F", "Café Futuros", "Commodities Agrárias", "USD"),
    MarketTickerSpec("SB=F", "Açúcar Futuros", "Commodities Agrárias", "USD"),
    # Portfólio Brasil — ETFs, FIIs e FI-Infras adicionais
    MarketTickerSpec("DEBB11.SA", "DEBB11", "ETF Debêntures DI", "BRL"),
    MarketTickerSpec("LFIN11.SA", "LFIN11", "ETF Letras Financeiras", "BRL"),
    MarketTickerSpec("KNCR11.SA", "KNCR11", "FII Papel CDI+", "BRL"),
    MarketTickerSpec("KDIF11.SA", "KDIF11", "FI-Infra IPCA+", "BRL"),
    MarketTickerSpec("JURO11.SA", "JURO11", "FI-Infra IPCA+", "BRL"),
    MarketTickerSpec("USDB11.SA", "USDB11", "ETF Dólar", "BRL"),
    MarketTickerSpec("WRLD11.SA", "WRLD11", "ETF Ações Globais (BRL)", "BRL"),
    MarketTickerSpec("NASD11.SA", "NASD11", "ETF Nasdaq-100 (BRL)", "BRL"),
    MarketTickerSpec("DIVO11.SA", "DIVO11", "ETF Dividendos BR", "BRL"),
    MarketTickerSpec("NDIV11.SA", "NDIV11", "ETF Nu IDIV", "BRL"),
    MarketTickerSpec("IB5M11.SA", "IB5M11", "ETF IMA-B 5+", "BRL"),
    MarketTickerSpec("GOLD11.SA", "GOLD11", "ETF Ouro (BRL)", "BRL"),
    MarketTickerSpec("CMDB11.SA", "CMDB11", "ETF Commodities (BRL)", "BRL"),
    MarketTickerSpec("AGRI11.SA", "AGRI11", "ETF Agronegócio (BRL)", "BRL"),
    MarketTickerSpec("HASH11.SA", "HASH11", "ETF Cripto (BRL)", "BRL"),
)

IPEADATA_SERIES: tuple[IpeadataSeriesSpec, ...] = (
    IpeadataSeriesSpec(
        name="embi_brasil",
        sercodigo="JPM366_EMBI366",
        frequency="D",
        unit="bps",
        label_pt="Risco-País EMBI+ Brasil (histórico até 07/2024 · estendido via FRED)",
        description=(
            "Spread soberano EMBI+ Brasil (J.P. Morgan via Ipeadata, encerrado em 30/07/2024); "
            "a partir de 31/07/2024 a série analítica é estendida causalmente via proxy FRED "
            "(BAMLEMCBPIOAS + VXEWZCLS + spread soberano Pre 5a − DGS5)"
        ),
        discontinued_after="2024-07-30",
    ),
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

TESOURO_PORTAL_INVESTIR_CSV_URL = (
    "https://www.tesourodireto.com.br/documents/d/guest/rendimento-investir-csv?download=true"
)
TESOURO_PORTAL_RESGATAR_CSV_URL = (
    "https://www.tesourodireto.com.br/documents/d/guest/rendimento-resgatar-csv?download=true"
)

# Endpoint JSON legado descontinuado pela B3/Tesouro Direto (HTTP 410 Gone); mantido apenas para compatibilidade
TESOURO_API_URL = (
    "https://www.tesourodireto.com.br/json/br/com/b3/tesourodireto/"
    "service/api/treasurybondsinfo.json"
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
