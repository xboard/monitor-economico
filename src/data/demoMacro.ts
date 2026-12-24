export interface KpiMetric {
  id: string;
  label: string;
  category: string;
  unit: string;
  value: number;
  delta1m: number;
  delta12m: number;
  ytd: number;
  pct5y: number;
  zScore: number;
  signal: 'Favorável' | 'Atenção' | 'Alerta' | 'Neutro';
  decimals?: number;
  spark: number[];
}

export interface MonthlyPoint {
  month: string;
  ipca12m: number;
  nucleos12m: number;
  difusao: number;
  igpm: number;
  selic: number;
  cdi: number;
  juroRealExAnte: number;
  ibcbr: number;
  dbgg: number;
  balanca12m: number;
  ptax: number;
  dgs10: number;
  t10y2y: number;
  vix: number;
  dxy: number;
  brent: number;
  growthScore: number;
  inflationScore: number;
  regime: string;
}

export interface ScenarioForecastRow {
  variable: string;
  label: string;
  horizonDu: 63 | 252;
  targetDate: string;
  scenario: 'pessimista' | 'base' | 'otimista';
  probability: number;
  point: number;
  low80: number;
  high80: number;
  focusRef: number | null;
  unit: string;
  decimals: number;
}

export interface HistoryRow {
  runId: string;
  asOfDate: string;
  targetDate: string;
  runType: 'live' | 'backfill_walk_forward';
  variable: string;
  horizonDu: 63 | 252;
  forecast: number;
  low80: number;
  high80: number;
  focusRef: number;
  realized: number | null;
  error: number | null;
  pctError: number | null;
  inside80: 'Sim' | 'Não' | '—';
  closestScenario: string;
  status: 'fechado' | 'pendente';
  pPess: number;
  pBase: number;
  pOpt: number;
}

// Dados de referência ilustrativos usados no preview visual quando a coleta live externa não está disponível.
export const MONTHLY_SERIES: MonthlyPoint[] = [
  { month: '2024-07', ipca12m: 4.50, nucleos12m: 3.92, difusao: 58.2, igpm: 0.61, selic: 10.50, cdi: 10.40, juroRealExAnte: 6.12, ibcbr: 104.2, dbgg: 76.4, balanca12m: 89200, ptax: 5.56, dgs10: 4.25, t10y2y: -0.22, vix: 16.4, dxy: 123.1, brent: 85.1, growthScore: 0.85, inflationScore: 0.55, regime: 'Superaquecimento / Aperto' },
  { month: '2024-08', ipca12m: 4.24, nucleos12m: 3.85, difusao: 54.8, igpm: 0.29, selic: 10.50, cdi: 10.40, juroRealExAnte: 6.45, ibcbr: 104.6, dbgg: 76.8, balanca12m: 85100, ptax: 5.65, dgs10: 3.91, t10y2y: -0.02, vix: 15.0, dxy: 122.4, brent: 80.3, growthScore: 0.90, inflationScore: 0.42, regime: 'Superaquecimento / Aperto' },
  { month: '2024-09', ipca12m: 4.42, nucleos12m: 3.98, difusao: 59.5, igpm: 0.62, selic: 10.75, cdi: 10.65, juroRealExAnte: 6.80, ibcbr: 105.1, dbgg: 77.2, balanca12m: 81400, ptax: 5.45, dgs10: 3.79, t10y2y: 0.14, vix: 16.7, dxy: 121.8, brent: 74.2, growthScore: 0.95, inflationScore: 0.60, regime: 'Superaquecimento / Aperto' },
  { month: '2024-10', ipca12m: 4.76, nucleos12m: 4.18, difusao: 62.1, igpm: 1.52, selic: 10.75, cdi: 10.65, juroRealExAnte: 7.15, ibcbr: 105.0, dbgg: 77.6, balanca12m: 78900, ptax: 5.77, dgs10: 4.28, t10y2y: 0.11, vix: 20.3, dxy: 124.2, brent: 75.6, growthScore: 0.72, inflationScore: 0.88, regime: 'Superaquecimento / Aperto' },
  { month: '2024-11', ipca12m: 4.87, nucleos12m: 4.30, difusao: 63.4, igpm: 1.30, selic: 11.25, cdi: 11.15, juroRealExAnte: 7.55, ibcbr: 105.3, dbgg: 77.9, balanca12m: 76500, ptax: 5.99, dgs10: 4.18, t10y2y: 0.05, vix: 14.1, dxy: 126.1, brent: 74.0, growthScore: 0.64, inflationScore: 0.95, regime: 'Superaquecimento / Aperto' },
  { month: '2024-12', ipca12m: 4.83, nucleos12m: 4.38, difusao: 61.9, igpm: 0.94, selic: 12.25, cdi: 12.15, juroRealExAnte: 8.20, ibcbr: 105.1, dbgg: 76.5, balanca12m: 74600, ptax: 6.19, dgs10: 4.57, t10y2y: 0.33, vix: 17.4, dxy: 128.4, brent: 73.8, growthScore: 0.45, inflationScore: 0.84, regime: 'Superaquecimento / Aperto' },
  { month: '2025-01', ipca12m: 4.56, nucleos12m: 4.25, difusao: 57.6, igpm: 0.27, selic: 13.25, cdi: 13.15, juroRealExAnte: 8.45, ibcbr: 105.4, dbgg: 76.1, balanca12m: 72100, ptax: 5.84, dgs10: 4.54, t10y2y: 0.34, vix: 16.4, dxy: 127.6, brent: 76.5, growthScore: 0.30, inflationScore: 0.58, regime: 'Superaquecimento / Aperto' },
  { month: '2025-02', ipca12m: 5.06, nucleos12m: 4.44, difusao: 64.0, igpm: 1.06, selic: 13.25, cdi: 13.15, juroRealExAnte: 8.38, ibcbr: 105.2, dbgg: 76.8, balanca12m: 70400, ptax: 5.89, dgs10: 4.21, t10y2y: 0.22, vix: 19.6, dxy: 126.8, brent: 74.9, growthScore: 0.12, inflationScore: 0.92, regime: 'Superaquecimento / Aperto' },
  { month: '2025-03', ipca12m: 5.48, nucleos12m: 4.62, difusao: 66.2, igpm: -0.34, selic: 14.25, cdi: 14.15, juroRealExAnte: 8.75, ibcbr: 105.0, dbgg: 77.1, balanca12m: 69800, ptax: 5.71, dgs10: 4.23, t10y2y: 0.32, vix: 22.3, dxy: 125.0, brent: 72.6, growthScore: -0.18, inflationScore: 1.15, regime: 'Estagflação' },
  { month: '2025-04', ipca12m: 5.53, nucleos12m: 4.70, difusao: 62.5, igpm: 0.24, selic: 14.25, cdi: 14.15, juroRealExAnte: 8.65, ibcbr: 104.8, dbgg: 77.5, balanca12m: 69100, ptax: 5.66, dgs10: 4.17, t10y2y: 0.56, vix: 24.7, dxy: 122.9, brent: 66.9, growthScore: -0.34, inflationScore: 1.02, regime: 'Estagflação' },
  { month: '2025-05', ipca12m: 5.32, nucleos12m: 4.55, difusao: 59.1, igpm: -0.49, selic: 14.75, cdi: 14.65, juroRealExAnte: 8.90, ibcbr: 104.5, dbgg: 77.9, balanca12m: 68500, ptax: 5.68, dgs10: 4.41, t10y2y: 0.51, vix: 18.6, dxy: 122.1, brent: 64.4, growthScore: -0.42, inflationScore: 0.72, regime: 'Estagflação' },
  { month: '2025-06', ipca12m: 5.15, nucleos12m: 4.40, difusao: 56.4, igpm: -0.22, selic: 14.75, cdi: 14.65, juroRealExAnte: 8.98, ibcbr: 104.7, dbgg: 78.2, balanca12m: 70200, ptax: 5.58, dgs10: 4.30, t10y2y: 0.54, vix: 17.2, dxy: 121.3, brent: 67.8, growthScore: -0.20, inflationScore: 0.45, regime: 'Estagflação' },
  { month: '2025-07', ipca12m: 4.92, nucleos12m: 4.24, difusao: 54.0, igpm: 0.10, selic: 14.75, cdi: 14.65, juroRealExAnte: 8.82, ibcbr: 105.0, dbgg: 78.4, balanca12m: 71900, ptax: 5.54, dgs10: 4.22, t10y2y: 0.49, vix: 15.8, dxy: 120.8, brent: 69.2, growthScore: 0.08, inflationScore: 0.18, regime: 'Superaquecimento / Aperto' },
  { month: '2025-08', ipca12m: 4.68, nucleos12m: 4.08, difusao: 52.3, igpm: 0.18, selic: 14.50, cdi: 14.40, juroRealExAnte: 8.55, ibcbr: 105.3, dbgg: 78.5, balanca12m: 73400, ptax: 5.49, dgs10: 4.15, t10y2y: 0.45, vix: 14.9, dxy: 120.2, brent: 68.5, growthScore: 0.24, inflationScore: -0.05, regime: 'Desinflação' },
  { month: '2025-09', ipca12m: 4.46, nucleos12m: 3.95, difusao: 51.0, igpm: 0.25, selic: 14.25, cdi: 14.15, juroRealExAnte: 8.20, ibcbr: 105.5, dbgg: 78.6, balanca12m: 74800, ptax: 5.45, dgs10: 4.08, t10y2y: 0.42, vix: 14.4, dxy: 119.8, brent: 70.1, growthScore: 0.35, inflationScore: -0.28, regime: 'Desinflação' },
  { month: '2025-10', ipca12m: 4.28, nucleos12m: 3.84, difusao: 49.6, igpm: 0.31, selic: 13.75, cdi: 13.65, juroRealExAnte: 7.85, ibcbr: 105.8, dbgg: 78.7, balanca12m: 76100, ptax: 5.42, dgs10: 4.02, t10y2y: 0.40, vix: 14.1, dxy: 119.5, brent: 69.8, growthScore: 0.44, inflationScore: -0.45, regime: 'Desinflação' },
];

export const KPI_LIST: KpiMetric[] = [
  { id: 'selic_meta', label: 'Selic Meta', category: 'Juros', unit: '% a.a.', value: 13.75, delta1m: -0.50, delta12m: 3.00, ytd: 1.50, pct5y: 92.4, zScore: 1.18, signal: 'Atenção', spark: MONTHLY_SERIES.map((m) => m.selic) },
  { id: 'real_rate_ex_ante', label: 'Juro Real ex-ante', category: 'Juros', unit: '% a.a.', value: 7.85, delta1m: -0.35, delta12m: 0.70, ytd: -0.35, pct5y: 86.2, zScore: 0.94, signal: 'Neutro', spark: MONTHLY_SERIES.map((m) => m.juroRealExAnte) },
  { id: 'ipca_12m', label: 'IPCA 12m', category: 'Inflação', unit: '%', value: 4.28, delta1m: -0.18, delta12m: -0.48, ytd: -0.55, pct5y: 44.5, zScore: -0.22, signal: 'Favorável', spark: MONTHLY_SERIES.map((m) => m.ipca12m) },
  { id: 'cores_mean_12m_est', label: 'Média dos Núcleos', category: 'Inflação', unit: '% 12m est.', value: 3.84, delta1m: -0.11, delta12m: -0.34, ytd: -0.54, pct5y: 38.0, zScore: -0.38, signal: 'Favorável', spark: MONTHLY_SERIES.map((m) => m.nucleos12m) },
  { id: 'ptax_venda', label: 'Dólar PTAX', category: 'Câmbio', unit: 'R$/US$', value: 5.42, delta1m: -0.03, delta12m: -0.35, ytd: -0.77, pct5y: 68.5, zScore: 0.35, signal: 'Neutro', spark: MONTHLY_SERIES.map((m) => m.ptax) },
  { id: 'ibcbr_sa', label: 'IBC-Br (dessaz.)', category: 'Atividade', unit: 'pts', value: 105.8, delta1m: 0.30, delta12m: 0.80, ytd: 0.70, pct5y: 88.3, zScore: 0.92, signal: 'Favorável', spark: MONTHLY_SERIES.map((m) => m.ibcbr) },
  { id: 'dbgg_pib', label: 'DBGG / PIB', category: 'Fiscal', unit: '% PIB', value: 78.7, delta1m: 0.10, delta12m: 1.10, ytd: 2.20, pct5y: 94.0, zScore: 1.32, signal: 'Alerta', decimals: 1, spark: MONTHLY_SERIES.map((m) => m.dbgg) },
  { id: 'bvsp', label: 'Ibovespa', category: 'Mercado', unit: 'pts', value: 136450, delta1m: 2840, delta12m: 6720, ytd: 16170, pct5y: 91.5, zScore: 1.05, signal: 'Favorável', decimals: 0, spark: [127600, 136000, 131800, 129700, 125600, 120280, 126100, 122800, 130260, 135090, 137020, 138850, 133070, 134100, 133610, 136450] },
];

export const SCENARIO_ROWS: ScenarioForecastRow[] = [
  { variable: 'ipca_12m', label: 'IPCA 12m', horizonDu: 63, targetDate: '2026-01-30', scenario: 'pessimista', probability: 0.24, point: 4.72, low80: 4.18, high80: 5.26, focusRef: 4.35, unit: '%', decimals: 2 },
  { variable: 'ipca_12m', label: 'IPCA 12m', horizonDu: 63, targetDate: '2026-01-30', scenario: 'base', probability: 0.54, point: 4.18, low80: 3.68, high80: 4.68, focusRef: 4.35, unit: '%', decimals: 2 },
  { variable: 'ipca_12m', label: 'IPCA 12m', horizonDu: 63, targetDate: '2026-01-30', scenario: 'otimista', probability: 0.22, point: 3.66, low80: 3.12, high80: 4.20, focusRef: 4.35, unit: '%', decimals: 2 },
  { variable: 'ipca_12m', label: 'IPCA 12m', horizonDu: 252, targetDate: '2026-10-30', scenario: 'pessimista', probability: 0.24, point: 4.95, low80: 4.02, high80: 5.88, focusRef: 4.10, unit: '%', decimals: 2 },
  { variable: 'ipca_12m', label: 'IPCA 12m', horizonDu: 252, targetDate: '2026-10-30', scenario: 'base', probability: 0.54, point: 3.92, low80: 3.05, high80: 4.79, focusRef: 4.10, unit: '%', decimals: 2 },
  { variable: 'ipca_12m', label: 'IPCA 12m', horizonDu: 252, targetDate: '2026-10-30', scenario: 'otimista', probability: 0.22, point: 3.12, low80: 2.25, high80: 3.99, focusRef: 4.10, unit: '%', decimals: 2 },
  { variable: 'selic_meta', label: 'Selic Meta', horizonDu: 252, targetDate: '2026-10-30', scenario: 'pessimista', probability: 0.24, point: 13.75, low80: 12.60, high80: 14.90, focusRef: 12.00, unit: '% a.a.', decimals: 2 },
  { variable: 'selic_meta', label: 'Selic Meta', horizonDu: 252, targetDate: '2026-10-30', scenario: 'base', probability: 0.54, point: 12.00, low80: 10.90, high80: 13.10, focusRef: 12.00, unit: '% a.a.', decimals: 2 },
  { variable: 'selic_meta', label: 'Selic Meta', horizonDu: 252, targetDate: '2026-10-30', scenario: 'otimista', probability: 0.22, point: 10.50, low80: 9.45, high80: 11.55, focusRef: 12.00, unit: '% a.a.', decimals: 2 },
  { variable: 'ptax_venda', label: 'Dólar PTAX', horizonDu: 252, targetDate: '2026-10-30', scenario: 'pessimista', probability: 0.24, point: 6.08, low80: 5.58, high80: 6.58, focusRef: 5.65, unit: 'R$/US$', decimals: 2 },
  { variable: 'ptax_venda', label: 'Dólar PTAX', horizonDu: 252, targetDate: '2026-10-30', scenario: 'base', probability: 0.54, point: 5.58, low80: 5.12, high80: 6.04, focusRef: 5.65, unit: 'R$/US$', decimals: 2 },
  { variable: 'ptax_venda', label: 'Dólar PTAX', horizonDu: 252, targetDate: '2026-10-30', scenario: 'otimista', probability: 0.22, point: 5.12, low80: 4.65, high80: 5.59, focusRef: 5.65, unit: 'R$/US$', decimals: 2 },
  { variable: 'bvsp', label: 'Ibovespa', horizonDu: 252, targetDate: '2026-10-30', scenario: 'pessimista', probability: 0.24, point: 121500, low80: 109000, high80: 134000, focusRef: null, unit: 'pts', decimals: 0 },
  { variable: 'bvsp', label: 'Ibovespa', horizonDu: 252, targetDate: '2026-10-30', scenario: 'base', probability: 0.54, point: 145800, low80: 132400, high80: 159200, focusRef: null, unit: 'pts', decimals: 0 },
  { variable: 'bvsp', label: 'Ibovespa', horizonDu: 252, targetDate: '2026-10-30', scenario: 'otimista', probability: 0.22, point: 164200, low80: 150200, high80: 178200, focusRef: null, unit: 'pts', decimals: 0 },
];

export const HISTORY_REALIZED: HistoryRow[] = [
  { runId: 'bt_2024-07-31', asOfDate: '2024-07-31', targetDate: '2024-10-29', runType: 'backfill_walk_forward', variable: 'ipca_12m', horizonDu: 63, forecast: 4.38, low80: 3.92, high80: 4.84, focusRef: 4.25, realized: 4.76, error: -0.38, pctError: 7.98, inside80: 'Sim', closestScenario: 'pessimista', status: 'fechado', pPess: 28, pBase: 54, pOpt: 18 },
  { runId: 'bt_2024-09-30', asOfDate: '2024-09-30', targetDate: '2024-12-30', runType: 'backfill_walk_forward', variable: 'ipca_12m', horizonDu: 63, forecast: 4.62, low80: 4.10, high80: 5.14, focusRef: 4.38, realized: 4.83, error: -0.21, pctError: 4.35, inside80: 'Sim', closestScenario: 'base', status: 'fechado', pPess: 31, pBase: 52, pOpt: 17 },
  { runId: 'bt_2024-11-29', asOfDate: '2024-11-29', targetDate: '2025-02-28', runType: 'backfill_walk_forward', variable: 'ipca_12m', horizonDu: 63, forecast: 4.92, low80: 4.35, high80: 5.49, focusRef: 4.84, realized: 5.06, error: -0.14, pctError: 2.77, inside80: 'Sim', closestScenario: 'base', status: 'fechado', pPess: 34, pBase: 51, pOpt: 15 },
  { runId: 'bt_2025-01-31', asOfDate: '2025-01-31', targetDate: '2025-05-02', runType: 'backfill_walk_forward', variable: 'ipca_12m', horizonDu: 63, forecast: 5.18, low80: 4.62, high80: 5.74, focusRef: 5.51, realized: 5.32, error: -0.14, pctError: 2.63, inside80: 'Sim', closestScenario: 'base', status: 'fechado', pPess: 33, pBase: 52, pOpt: 15 },
  { runId: 'bt_2025-03-31', asOfDate: '2025-03-31', targetDate: '2025-06-30', runType: 'backfill_walk_forward', variable: 'ipca_12m', horizonDu: 63, forecast: 5.29, low80: 4.74, high80: 5.84, focusRef: 5.65, realized: 5.15, error: 0.14, pctError: 2.72, inside80: 'Sim', closestScenario: 'base', status: 'fechado', pPess: 36, pBase: 50, pOpt: 14 },
  { runId: 'bt_2025-05-30', asOfDate: '2025-05-30', targetDate: '2025-08-29', runType: 'backfill_walk_forward', variable: 'ipca_12m', horizonDu: 63, forecast: 4.82, low80: 4.28, high80: 5.36, focusRef: 5.12, realized: 4.68, error: 0.14, pctError: 2.99, inside80: 'Sim', closestScenario: 'base', status: 'fechado', pPess: 32, pBase: 52, pOpt: 16 },
  { runId: 'bt_2025-07-31', asOfDate: '2025-07-31', targetDate: '2025-10-30', runType: 'backfill_walk_forward', variable: 'ipca_12m', horizonDu: 63, forecast: 4.44, low80: 3.94, high80: 4.94, focusRef: 4.58, realized: 4.28, error: 0.16, pctError: 3.74, inside80: 'Sim', closestScenario: 'base', status: 'fechado', pPess: 27, pBase: 54, pOpt: 19 },
  { runId: 'live_2025-10-31', asOfDate: '2025-10-31', targetDate: '2026-01-30', runType: 'live', variable: 'ipca_12m', horizonDu: 63, forecast: 4.18, low80: 3.68, high80: 4.68, focusRef: 4.35, realized: null, error: null, pctError: null, inside80: '—', closestScenario: '—', status: 'pendente', pPess: 24, pBase: 54, pOpt: 22 },
  { runId: 'bt_2024-10-31', asOfDate: '2024-10-31', targetDate: '2025-10-30', runType: 'backfill_walk_forward', variable: 'ipca_12m', horizonDu: 252, forecast: 4.46, low80: 3.60, high80: 5.32, focusRef: 4.02, realized: 4.28, error: 0.18, pctError: 4.21, inside80: 'Sim', closestScenario: 'base', status: 'fechado', pPess: 31, pBase: 52, pOpt: 17 },
  { runId: 'bt_2024-08-30', asOfDate: '2024-08-30', targetDate: '2025-08-29', runType: 'backfill_walk_forward', variable: 'ipca_12m', horizonDu: 252, forecast: 4.20, low80: 3.32, high80: 5.08, focusRef: 3.95, realized: 4.68, error: -0.48, pctError: 10.26, inside80: 'Sim', closestScenario: 'pessimista', status: 'fechado', pPess: 29, pBase: 53, pOpt: 18 },
  { runId: 'live_2025-10-31', asOfDate: '2025-10-31', targetDate: '2026-10-30', runType: 'live', variable: 'ipca_12m', horizonDu: 252, forecast: 3.92, low80: 3.05, high80: 4.79, focusRef: 4.10, realized: null, error: null, pctError: null, inside80: '—', closestScenario: '—', status: 'pendente', pPess: 24, pBase: 54, pOpt: 22 },
  { runId: 'bt_2025-01-31', asOfDate: '2025-01-31', targetDate: '2025-05-02', runType: 'backfill_walk_forward', variable: 'selic_meta', horizonDu: 63, forecast: 14.50, low80: 13.75, high80: 15.25, focusRef: 14.75, realized: 14.75, error: -0.25, pctError: 1.69, inside80: 'Sim', closestScenario: 'base', status: 'fechado', pPess: 33, pBase: 52, pOpt: 15 },
  { runId: 'bt_2025-05-30', asOfDate: '2025-05-30', targetDate: '2025-08-29', runType: 'backfill_walk_forward', variable: 'selic_meta', horizonDu: 63, forecast: 14.50, low80: 13.65, high80: 15.35, focusRef: 14.75, realized: 14.50, error: 0.00, pctError: 0.00, inside80: 'Sim', closestScenario: 'base', status: 'fechado', pPess: 32, pBase: 52, pOpt: 16 },
  { runId: 'bt_2025-07-31', asOfDate: '2025-07-31', targetDate: '2025-10-30', runType: 'backfill_walk_forward', variable: 'selic_meta', horizonDu: 63, forecast: 14.00, low80: 13.20, high80: 14.80, focusRef: 14.25, realized: 13.75, error: 0.25, pctError: 1.82, inside80: 'Sim', closestScenario: 'base', status: 'fechado', pPess: 27, pBase: 54, pOpt: 19 },
  { runId: 'bt_2025-05-30', asOfDate: '2025-05-30', targetDate: '2025-08-29', runType: 'backfill_walk_forward', variable: 'ptax_venda', horizonDu: 63, forecast: 5.62, low80: 5.26, high80: 5.98, focusRef: 5.75, realized: 5.49, error: 0.13, pctError: 2.37, inside80: 'Sim', closestScenario: 'base', status: 'fechado', pPess: 32, pBase: 52, pOpt: 16 },
  { runId: 'bt_2025-07-31', asOfDate: '2025-07-31', targetDate: '2025-10-30', runType: 'backfill_walk_forward', variable: 'ptax_venda', horizonDu: 63, forecast: 5.51, low80: 5.18, high80: 5.84, focusRef: 5.60, realized: 5.42, error: 0.09, pctError: 1.66, inside80: 'Sim', closestScenario: 'base', status: 'fechado', pPess: 27, pBase: 54, pOpt: 19 },
];

export const FOCUS_REVISIONS = [
  { indicator: 'IPCA', year: '2025', median: 4.55, rev1w: -0.06, rev4w: -0.22, rev13w: -0.58, top5: 4.48, divTop5: -0.07 },
  { indicator: 'IPCA', year: '2026', median: 4.10, rev1w: -0.03, rev4w: -0.14, rev13w: -0.35, top5: 3.98, divTop5: -0.12 },
  { indicator: 'Selic', year: '2025', median: 13.75, rev1w: 0.00, rev4w: -0.25, rev13w: -0.75, top5: 13.50, divTop5: -0.25 },
  { indicator: 'Selic', year: '2026', median: 12.00, rev1w: -0.13, rev4w: -0.50, rev13w: -0.75, top5: 11.75, divTop5: -0.25 },
  { indicator: 'PIB Total', year: '2025', median: 2.15, rev1w: 0.02, rev4w: 0.08, rev13w: 0.14, top5: null, divTop5: null },
  { indicator: 'PIB Total', year: '2026', median: 1.85, rev1w: 0.00, rev4w: 0.05, rev13w: 0.10, top5: null, divTop5: null },
  { indicator: 'Câmbio', year: '2025', median: 5.50, rev1w: -0.04, rev4w: -0.12, rev13w: -0.30, top5: null, divTop5: null },
  { indicator: 'Câmbio', year: '2026', median: 5.65, rev1w: -0.02, rev4w: -0.08, rev13w: -0.20, top5: null, divTop5: null },
];
