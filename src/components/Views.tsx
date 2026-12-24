import { useMemo, useState } from 'react';
import type { EChartsOption, SeriesOption } from 'echarts';
import { EChartBox, getChartPalette } from './EChartBox';
import { InteractiveTable } from './InteractiveTable';
import {
  FOCUS_REVISIONS,
  HISTORY_REALIZED,
  KPI_LIST,
  MONTHLY_SERIES,
  SCENARIO_ROWS,
  type HistoryRow,
  type KpiMetric,
} from '../data/demoMacro';
import { fmtNum, fmtPct } from '../lib/format';

function Sparkline({ values, color }: { values: number[]; color: string }) {
  if (values.length < 2) return null;
  const w = 160;
  const h = 28;
  const pad = 2;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values
    .map((v, i) => {
      const x = pad + (i / (values.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - min) / span) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="mt-2 h-7 w-full" preserveAspectRatio="none" aria-hidden="true">
      <polyline fill="none" stroke={color} strokeWidth="1.75" points={pts} />
    </svg>
  );
}

export function OverviewView({ isDark, liveSelic, liveIpca }: { isDark: boolean; liveSelic?: number | null; liveIpca?: number | null }) {
  const p = getChartPalette(isDark);
  const kpis = useMemo<KpiMetric[]>(() => {
    return KPI_LIST.map((k) => {
      if (k.id === 'selic_meta' && liveSelic != null) return { ...k, value: liveSelic };
      if (k.id === 'ipca_12m' && liveIpca != null) return { ...k, value: liveIpca };
      return k;
    });
  }, [liveSelic, liveIpca]);

  const regimeOption = useMemo(() => {
    const pts = MONTHLY_SERIES.map((m) => [m.growthScore, m.inflationScore, m.month, m.regime]);
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'item' as const,
        formatter: (raw: unknown) => {
          const par = raw as { value?: [number, number, string, string] };
          if (!par.value) return '';
          return `${par.value[2]}<br/>Regime: <b>${par.value[3]}</b><br/>Cresc.: ${fmtNum(par.value[0])} · Inflação: ${fmtNum(par.value[1])}`;
        },
      },
      grid: { left: 48, right: 24, top: 24, bottom: 42 },
      xAxis: {
        name: 'Crescimento (z-score IBC-Br)',
        nameLocation: 'middle' as const,
        nameGap: 26,
        min: -1.5,
        max: 1.5,
        axisLabel: { color: p.muted },
        splitLine: { lineStyle: { color: p.grid } },
      },
      yAxis: {
        name: 'Inflação (score)',
        min: -1.5,
        max: 1.5,
        axisLabel: { color: p.muted },
        splitLine: { lineStyle: { color: p.grid } },
      },
      series: [
        {
          type: 'line' as const,
          data: pts,
          smooth: true,
          lineStyle: { color: p.primary, width: 2 },
          symbolSize: (_v: unknown, params: { dataIndex: number }) =>
            params.dataIndex === pts.length - 1 ? 13 : 6,
          itemStyle: {
            color: (params: { dataIndex: number }) =>
              params.dataIndex === pts.length - 1 ? p.ok : p.primary,
          },
          markLine: {
            silent: true,
            lineStyle: { color: p.muted, type: 'dashed' as const },
            data: [{ xAxis: 0 }, { yAxis: 0 }],
          },
        },
      ],
    };
  }, [p]);

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-5 dark:border-slate-800">
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Boletim Institucional · Visão Executiva · Regime atual: Desinflação
        </p>
        <h1 className="mt-1 font-serif text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
          Regime Macroeconômico & Panorama Atual
        </h1>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 md:col-span-7">
          <h2 className="text-xs font-semibold text-[#1E3A8A] dark:text-blue-400">Resumo em 30 segundos</h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            A economia brasileira encontra-se em transição para regime de Desinflação, com atividade resiliente
            (IBC-Br em 105,8 pts), IPCA 12m arrefecendo para {fmtNum(kpis.find((k) => k.id === 'ipca_12m')?.value)}%
            e média dos núcleos em 3,84%. A Selic meta de {fmtNum(kpis.find((k) => k.id === 'selic_meta')?.value)}% a.a.
            sustenta juro real ex-ante restritivo de 7,85% a.a., enquanto o foco fiscal permanece sobre a trajetória da DBGG/PIB (78,7%).
          </p>
        </div>
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 md:col-span-5">
          <h2 className="text-xs font-semibold text-[#1E3A8A] dark:text-blue-400">O que mudou desde a última execução</h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            Regime mantido em Desinflação. Probabilidade do cenário base para 252 DU avançou +2,0 p.p. (para 54%),
            com revisão baixista marginal no IPCA 12m (−0,18 p.p. em 1 mês) e acomodação do câmbio PTAX para R$ 5,42.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {kpis.map((k) => (
          <div key={k.id} className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {k.label} · {k.unit}
            </p>
            <p className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums dark:text-slate-100">
              {fmtNum(k.value, k.decimals ?? 2)}
            </p>
            <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
              Δ1m {k.delta1m >= 0 ? '+' : ''}{fmtNum(k.delta1m, k.decimals ?? 2)} · Δ12m {k.delta12m >= 0 ? '+' : ''}{fmtNum(k.delta12m, k.decimals ?? 2)}
            </p>
            <Sparkline values={k.spark} color={p.primary} />
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Quadrante de Regime Macro (Crescimento × Inflação)
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">Últimos 16 meses</span>
          </div>
          <EChartBox option={regimeOption} height={310} />
          <details className="mt-3 border-t border-slate-100 pt-2.5 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <summary className="cursor-pointer font-medium text-slate-700 dark:text-slate-300">Como ler este gráfico</summary>
            <p className="mt-1.5 leading-relaxed">
              O eixo horizontal mede o desvio do IBC-Br em relação à média móvel de 36 meses; o eixo vertical pondera
              o hiato do IPCA 12m frente à meta contínua de 3,0% e a aceleração trimestral. O marcador verde destaca a leitura mais recente.
            </p>
          </details>
        </div>

        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-5">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Cenários Calibrados (252 DU)</h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">Soma = 100%</span>
          </div>
          <div className="space-y-3">
            {(['pessimista', 'base', 'otimista'] as const).map((sc) => {
              const items = SCENARIO_ROWS.filter((r) => r.horizonDu === 252 && r.scenario === sc);
              const prob = (items[0]?.probability ?? 0) * 100;
              const getV = (v: string) => {
                const row = items.find((r) => r.variable === v);
                return row ? fmtNum(row.point, row.decimals) : '—';
              };
              const title = sc === 'pessimista' ? 'Pessimista' : sc === 'base' ? 'Base' : 'Otimista';
              return (
                <div key={sc} className="rounded-md border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                  <div className="flex items-center justify-between text-sm font-semibold">
                    <span>Cenário {title}</span>
                    <span className="font-mono tabular-nums">{fmtNum(prob, 0)}%</span>
                  </div>
                  <p className="mt-1.5 font-mono text-xs text-slate-600 tabular-nums dark:text-slate-400">
                    IPCA {getV('ipca_12m')}% · Selic {getV('selic_meta')}% · PTAX R$ {getV('ptax_venda')} · Ibov {getV('bvsp')}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-4 text-base font-semibold text-slate-900 dark:text-slate-100">Tabela Consolidada de Indicadores</h2>
        <InteractiveTable
          rows={kpis as unknown as Record<string, unknown>[]}
          csvFilename="indicadores_resumo.csv"
          columns={[
            { key: 'label', label: 'Indicador' },
            { key: 'category', label: 'Categoria' },
            { key: 'unit', label: 'Unidade' },
            { key: 'value', label: 'Atual', numeric: true, render: (v) => fmtNum(v as number) },
            { key: 'delta1m', label: 'Δ 1m', numeric: true, render: (v) => fmtNum(v as number) },
            { key: 'delta12m', label: 'Δ 12m', numeric: true, render: (v) => fmtNum(v as number) },
            { key: 'ytd', label: 'YTD', numeric: true, render: (v) => fmtNum(v as number) },
            { key: 'pct5y', label: 'Pct. 5a', numeric: true, render: (v) => fmtPct(v as number, 1) },
            { key: 'zScore', label: 'Z-score', numeric: true, render: (v) => fmtNum(v as number) },
            {
              key: 'signal',
              label: 'Sinal',
              render: (v) => {
                const s = String(v);
                const cls = s === 'Favorável' ? 'text-emerald-700 dark:text-emerald-400' : s === 'Alerta' ? 'text-red-700 dark:text-red-400' : 'text-amber-700 dark:text-amber-400';
                return <span className={`font-medium ${cls}`}>{s}</span>;
              },
            },
          ]}
        />
      </div>
    </div>
  );
}

export function IndicadoresView({ isDark }: { isDark: boolean }) {
  const [tab, setTab] = useState<'inflacao' | 'juros' | 'atividade' | 'global'>('inflacao');
  const p = getChartPalette(isDark);
  const months = MONTHLY_SERIES.map((m) => m.month);

  const baseOpt = (series: SeriesOption[]): EChartsOption => ({
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis' },
    legend: { top: 0, textStyle: { color: p.muted } },
    grid: { left: 48, right: 24, top: 34, bottom: 52 },
    xAxis: { type: 'category', data: months, axisLabel: { color: p.muted } },
    yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 8 }],
    series,
  });

  const tabs = [
    { id: 'inflacao', label: 'Inflação' },
    { id: 'juros', label: 'Juros & Curva' },
    { id: 'atividade', label: 'Atividade & Fiscal' },
    { id: 'global', label: 'Global & Câmbio' },
  ] as const;

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-5 dark:border-slate-800">
        <p className="text-xs text-slate-500 dark:text-slate-400">Painel Macroeconômico Completo</p>
        <h1 className="mt-1 font-serif text-2xl font-semibold text-slate-900 dark:text-slate-100 sm:text-3xl">
          Inflação, Juros, Atividade, Fiscal & Global
        </h1>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`whitespace-nowrap rounded-md border px-3.5 py-2 text-xs font-medium transition-colors ${
              tab === t.id
                ? 'border-[#1E3A8A] bg-[#1E3A8A] text-white dark:border-blue-500 dark:bg-blue-500 dark:text-slate-950'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'inflacao' && (
        <div className="space-y-4">
          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-base font-semibold">IPCA 12m vs. Média dos Núcleos (EX0, MS, EX2)</h2>
            <EChartBox option={baseOpt([
              { name: 'IPCA 12m', type: 'line', data: MONTHLY_SERIES.map((m) => m.ipca12m), smooth: true, lineStyle: { color: p.primary, width: 2.2 } },
              { name: 'Média Núcleos (12m est.)', type: 'line', data: MONTHLY_SERIES.map((m) => m.nucleos12m), smooth: true, lineStyle: { color: p.warn, width: 1.8, type: 'dashed' } },
            ])} height={320} />
          </div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="mb-3 text-sm font-semibold">Difusão do IPCA (%)</h2>
              <EChartBox option={baseOpt([{ name: 'Difusão', type: 'bar', data: MONTHLY_SERIES.map((m) => m.difusao), itemStyle: { color: p.primary } }])} height={250} />
            </div>
            <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="mb-3 text-sm font-semibold">IGP-M mensal (%)</h2>
              <EChartBox option={baseOpt([{ name: 'IGP-M m/m', type: 'bar', data: MONTHLY_SERIES.map((m) => m.igpm), itemStyle: { color: p.warn } }])} height={250} />
            </div>
          </div>
        </div>
      )}

      {tab === 'juros' && (
        <div className="space-y-4">
          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-base font-semibold">Selic Meta, CDI e Juro Real ex-ante</h2>
            <EChartBox option={baseOpt([
              { name: 'Selic Meta', type: 'line', step: 'end', data: MONTHLY_SERIES.map((m) => m.selic), lineStyle: { color: p.primary, width: 2.2 } },
              { name: 'CDI Anual', type: 'line', data: MONTHLY_SERIES.map((m) => m.cdi), lineStyle: { color: p.neutral, width: 1.4 } },
              { name: 'Juro Real ex-ante', type: 'line', data: MONTHLY_SERIES.map((m) => m.juroRealExAnte), lineStyle: { color: p.ok, width: 1.8 } },
            ])} height={320} />
          </div>
          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-base font-semibold">Curva Tesouro Prefixado (Atual vs. 1 semana vs. 1 mês)</h2>
            <EChartBox option={{
              backgroundColor: 'transparent',
              tooltip: { trigger: 'axis' },
              legend: { top: 0, textStyle: { color: p.muted } },
              grid: { left: 48, right: 24, top: 34, bottom: 32 },
              xAxis: { type: 'category', data: ['2027', '2028', '2029', '2031', '2032', '2035'], axisLabel: { color: p.muted } },
              yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
              series: [
                { name: 'Atual', type: 'line', smooth: true, data: [12.62, 12.88, 13.05, 13.28, 13.36, 13.42], lineStyle: { color: p.primary, width: 2.4 } },
                { name: '1 semana atrás', type: 'line', smooth: true, data: [12.78, 13.01, 13.18, 13.44, 13.52, 13.58], lineStyle: { color: p.warn, width: 1.6, type: 'dashed' } },
                { name: '1 mês atrás', type: 'line', smooth: true, data: [13.05, 13.26, 13.42, 13.68, 13.79, 13.86], lineStyle: { color: p.muted, width: 1.4, type: 'dotted' } },
              ],
            }} height={280} />
          </div>
        </div>
      )}

      {tab === 'atividade' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold">IBC-Br (dessaz.)</h2>
            <EChartBox option={baseOpt([{ name: 'IBC-Br', type: 'line', data: MONTHLY_SERIES.map((m) => m.ibcbr), lineStyle: { color: p.primary, width: 2 } }])} height={260} />
          </div>
          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold">DBGG / PIB (%)</h2>
            <EChartBox option={baseOpt([{ name: 'DBGG/PIB', type: 'line', data: MONTHLY_SERIES.map((m) => m.dbgg), lineStyle: { color: p.err, width: 2 } }])} height={260} />
          </div>
          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
            <h2 className="mb-3 text-sm font-semibold">Balança Comercial acumulada 12m (US$ mi)</h2>
            <EChartBox option={baseOpt([{ name: 'Balança 12m', type: 'bar', data: MONTHLY_SERIES.map((m) => m.balanca12m), itemStyle: { color: p.ok } }])} height={250} />
          </div>
        </div>
      )}

      {tab === 'global' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold">Treasury 10Y (EUA) & VIX</h2>
            <EChartBox option={baseOpt([
              { name: 'Treasury 10Y', type: 'line', data: MONTHLY_SERIES.map((m) => m.dgs10), lineStyle: { color: p.primary, width: 2 } },
              { name: 'Spread 10Y-2Y', type: 'line', data: MONTHLY_SERIES.map((m) => m.t10y2y), lineStyle: { color: p.ok, width: 1.6 } },
            ])} height={260} />
          </div>
          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold">Câmbio PTAX (R$/US$) & Brent (US$)</h2>
            <EChartBox option={baseOpt([
              { name: 'PTAX', type: 'line', data: MONTHLY_SERIES.map((m) => m.ptax), lineStyle: { color: p.warn, width: 2 } },
            ])} height={260} />
          </div>
        </div>
      )}
    </div>
  );
}

export function FocusView({ isDark }: { isDark: boolean }) {
  const p = getChartPalette(isDark);
  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-5 dark:border-slate-800">
        <p className="text-xs text-slate-500 dark:text-slate-400">Expectativas de Mercado · Boletim Focus & Top 5</p>
        <h1 className="mt-1 font-serif text-2xl font-semibold text-slate-900 dark:text-slate-100 sm:text-3xl">
          Focus, Top 5 e Calor das Revisões
        </h1>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-base font-semibold">Curva Selic esperada por reunião do Copom</h2>
          <EChartBox option={{
            backgroundColor: 'transparent',
            tooltip: { trigger: 'axis' },
            grid: { left: 48, right: 20, top: 20, bottom: 32 },
            xAxis: { type: 'category', data: ['R8/25', 'R1/26', 'R2/26', 'R3/26', 'R4/26', 'R5/26', 'R6/26'], axisLabel: { color: p.muted } },
            yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
            series: [{ name: 'Mediana Focus', type: 'line', step: 'end', data: [13.75, 13.25, 12.75, 12.50, 12.25, 12.00, 12.00], lineStyle: { color: p.primary, width: 2.2 } }],
          }} height={270} />
        </div>
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-base font-semibold">Câmbio mensal esperado (ExpectativaMercadoMensais)</h2>
          <EChartBox option={{
            backgroundColor: 'transparent',
            tooltip: { trigger: 'axis' },
            grid: { left: 48, right: 20, top: 20, bottom: 32 },
            xAxis: { type: 'category', data: ['11/25', '12/25', '01/26', '02/26', '03/26', '04/26'], axisLabel: { color: p.muted } },
            yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
            series: [{ name: 'Câmbio Mediana', type: 'line', smooth: true, data: [5.46, 5.50, 5.52, 5.55, 5.58, 5.60], lineStyle: { color: p.ok, width: 2.2 } }],
          }} height={270} />
        </div>
      </div>

      <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-4 text-base font-semibold">Calor das Revisões (1s, 4s e 13s)</h2>
        <InteractiveTable
          rows={FOCUS_REVISIONS as unknown as Record<string, unknown>[]}
          csvFilename="focus_revisoes.csv"
          columns={[
            { key: 'indicator', label: 'Indicador' },
            { key: 'year', label: 'Ano' },
            { key: 'median', label: 'Mediana', numeric: true, render: (v) => fmtNum(v as number) },
            { key: 'rev1w', label: 'Δ 1s', numeric: true, render: (v) => fmtNum(v as number) },
            { key: 'rev4w', label: 'Δ 4s', numeric: true, render: (v) => fmtNum(v as number) },
            { key: 'rev13w', label: 'Δ 13s', numeric: true, render: (v) => fmtNum(v as number) },
            { key: 'top5', label: 'Top 5', numeric: true, render: (v) => fmtNum(v as number | null) },
            { key: 'divTop5', label: 'Top 5 − Merc.', numeric: true, render: (v) => fmtNum(v as number | null) },
          ]}
        />
      </div>
    </div>
  );
}

export function CenariosView({ isDark }: { isDark: boolean }) {
  const p = getChartPalette(isDark);
  const fanOpt = {
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis' as const },
    legend: { top: 0, textStyle: { color: p.muted } },
    grid: { left: 48, right: 20, top: 34, bottom: 32 },
    xAxis: { type: 'category' as const, data: ['2025-07', '2025-08', '2025-09', '2025-10', '2025-12', '2026-03', '2026-06', '2026-10'], axisLabel: { color: p.muted } },
    yAxis: { type: 'value' as const, scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
    series: [
      { name: 'Realizado', type: 'line' as const, data: [4.92, 4.68, 4.46, 4.28, null, null, null, null], lineStyle: { color: p.neutral, width: 2 } },
      { name: 'Base (54%)', type: 'line' as const, data: [null, null, null, 4.28, 4.21, 4.10, 4.00, 3.92], lineStyle: { color: p.primary, width: 2.4 } },
      { name: 'Pessimista (24%)', type: 'line' as const, data: [null, null, null, 4.28, 4.48, 4.68, 4.82, 4.95], lineStyle: { color: p.err, width: 1.6, type: 'dashed' as const } },
      { name: 'Otimista (22%)', type: 'line' as const, data: [null, null, null, 4.28, 4.02, 3.74, 3.40, 3.12], lineStyle: { color: p.ok, width: 1.6, type: 'dashed' as const } },
    ],
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-5 dark:border-slate-800">
        <p className="text-xs text-slate-500 dark:text-slate-400">Projeções Transparentes · 63 DU & 252 DU</p>
        <h1 className="mt-1 font-serif text-2xl font-semibold text-slate-900 dark:text-slate-100 sm:text-3xl">
          Cenários Pessimista, Base e Otimista
        </h1>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-4">
          <h2 className="mb-3 text-base font-semibold">Probabilidades (252 DU)</h2>
          <EChartBox option={{
            backgroundColor: 'transparent',
            tooltip: { trigger: 'item', formatter: '{b}: {c}%' },
            series: [{
              type: 'pie',
              radius: ['52%', '76%'],
              label: { color: p.text },
              data: [
                { name: 'Pessimista', value: 24, itemStyle: { color: p.err } },
                { name: 'Base', value: 54, itemStyle: { color: p.primary } },
                { name: 'Otimista', value: 22, itemStyle: { color: p.ok } },
              ],
            }],
          }} height={270} />
        </div>
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-8">
          <h2 className="mb-3 text-base font-semibold">Fan Chart — IPCA 12m (%)</h2>
          <EChartBox option={fanOpt} height={270} />
        </div>
      </div>

      <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-4 text-base font-semibold">Matriz Comparativa</h2>
        <InteractiveTable
          rows={SCENARIO_ROWS as unknown as Record<string, unknown>[]}
          csvFilename="cenarios_252du.csv"
          columns={[
            { key: 'label', label: 'Variável' },
            { key: 'horizonDu', label: 'Horizonte (DU)', numeric: true },
            { key: 'targetDate', label: 'Data-Alvo' },
            { key: 'scenario', label: 'Cenário' },
            { key: 'probability', label: 'Prob.', numeric: true, render: (v) => fmtPct((v as number) * 100, 0) },
            { key: 'point', label: 'Projeção', numeric: true, render: (v, r) => fmtNum(v as number, (r as { decimals?: number }).decimals ?? 2) },
            { key: 'low80', label: 'Inf. 80%', numeric: true, render: (v, r) => fmtNum(v as number, (r as { decimals?: number }).decimals ?? 2) },
            { key: 'high80', label: 'Sup. 80%', numeric: true, render: (v, r) => fmtNum(v as number, (r as { decimals?: number }).decimals ?? 2) },
            { key: 'focusRef', label: 'Focus Ref.', numeric: true, render: (v, r) => fmtNum(v as number | null, (r as { decimals?: number }).decimals ?? 2) },
          ]}
        />
      </div>
    </div>
  );
}

export function HistoricoView({ isDark }: { isDark: boolean }) {
  const [variable, setVariable] = useState<'ipca_12m' | 'selic_meta' | 'ptax_venda'>('ipca_12m');
  const [horizon, setHorizon] = useState<63 | 252>(63);
  const [origin, setOrigin] = useState<'all' | 'live' | 'backfill_walk_forward'>('all');
  const p = getChartPalette(isDark);

  const filtered = useMemo<HistoryRow[]>(() => {
    return HISTORY_REALIZED.filter(
      (r) => r.variable === variable && r.horizonDu === horizon && (origin === 'all' || r.runType === origin),
    );
  }, [variable, horizon, origin]);

  const closed = filtered.filter((r) => r.realized !== null && r.error !== null);
  const mae = closed.length ? closed.reduce((acc, r) => acc + Math.abs(r.error ?? 0), 0) / closed.length : null;
  const rmse = closed.length ? Math.sqrt(closed.reduce((acc, r) => acc + (r.error ?? 0) ** 2, 0) / closed.length) : null;
  const bias = closed.length ? closed.reduce((acc, r) => acc + (r.error ?? 0), 0) / closed.length : null;
  const cov80 = closed.length ? (closed.filter((r) => r.inside80 === 'Sim').length / closed.length) * 100 : null;

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-5 dark:border-slate-800">
        <p className="text-xs text-slate-500 dark:text-slate-400">Auditoria Quantitativa & Reconciliação</p>
        <h1 className="mt-1 font-serif text-2xl font-semibold text-slate-900 dark:text-slate-100 sm:text-3xl">
          Histórico, Evolução dos Cenários & Previsto × Real
        </h1>
      </div>

      <div className="flex flex-wrap gap-3 rounded-md border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
          Variável
          <select value={variable} onChange={(e) => setVariable(e.target.value as 'ipca_12m' | 'selic_meta' | 'ptax_venda')} className="h-9 rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100">
            <option value="ipca_12m">IPCA 12m (%)</option>
            <option value="selic_meta">Selic Meta (% a.a.)</option>
            <option value="ptax_venda">Câmbio PTAX (R$/US$)</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
          Horizonte
          <select value={horizon} onChange={(e) => setHorizon(Number(e.target.value) as 63 | 252)} className="h-9 rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100">
            <option value={63}>63 DU (~3 meses)</option>
            <option value={252}>252 DU (~12 meses)</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
          Origem
          <select value={origin} onChange={(e) => setOrigin(e.target.value as 'all' | 'live' | 'backfill_walk_forward')} className="h-9 rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100">
            <option value="all">Todos</option>
            <option value="live">Ao vivo (live)</option>
            <option value="backfill_walk_forward">Backfill walk-forward</option>
          </select>
        </label>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ['MAE', fmtNum(mae)],
          ['RMSE', fmtNum(rmse)],
          ['Viés (Bias)', fmtNum(bias)],
          ['Cobertura 80%', fmtPct(cov80, 1)],
        ].map(([label, val]) => (
          <div key={label} className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">{val}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-sm font-semibold">Previsto × Realizado (com banda 80%)</h2>
          <EChartBox option={{
            backgroundColor: 'transparent',
            tooltip: { trigger: 'axis' },
            legend: { top: 0, textStyle: { color: p.muted } },
            grid: { left: 48, right: 20, top: 34, bottom: 32 },
            xAxis: { type: 'category', data: filtered.map((r) => r.targetDate), axisLabel: { color: p.muted } },
            yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
            series: [
              { name: 'Realizado', type: 'line', data: filtered.map((r) => r.realized), lineStyle: { color: p.ok, width: 2.2 } },
              { name: 'Previsto Base', type: 'line', data: filtered.map((r) => r.forecast), lineStyle: { color: p.primary, width: 2, type: 'dashed' } },
              { name: 'Sup. 80%', type: 'line', data: filtered.map((r) => r.high80), showSymbol: false, lineStyle: { color: p.muted, width: 1, type: 'dotted' } },
              { name: 'Inf. 80%', type: 'line', data: filtered.map((r) => r.low80), showSymbol: false, lineStyle: { color: p.muted, width: 1, type: 'dotted' } },
            ],
          }} height={270} />
        </div>

        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-sm font-semibold">Evolução das Probabilidades dos Cenários (100%)</h2>
          <EChartBox option={{
            backgroundColor: 'transparent',
            tooltip: { trigger: 'axis' },
            legend: { top: 0, textStyle: { color: p.muted } },
            grid: { left: 48, right: 20, top: 34, bottom: 32 },
            xAxis: { type: 'category', data: filtered.map((r) => r.asOfDate), axisLabel: { color: p.muted } },
            yAxis: { type: 'value', max: 100, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
            series: [
              { name: 'Pessimista', type: 'line', stack: 'p', areaStyle: {}, data: filtered.map((r) => r.pPess), itemStyle: { color: p.err } },
              { name: 'Base', type: 'line', stack: 'p', areaStyle: {}, data: filtered.map((r) => r.pBase), itemStyle: { color: p.primary } },
              { name: 'Otimista', type: 'line', stack: 'p', areaStyle: {}, data: filtered.map((r) => r.pOpt), itemStyle: { color: p.ok } },
            ],
          }} height={270} />
        </div>
      </div>

      <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-4 text-base font-semibold">Tabela Auditável Previsto × Real</h2>
        <InteractiveTable
          rows={filtered as unknown as Record<string, unknown>[]}
          csvFilename={`historico_${variable}_${horizon}du.csv`}
          columns={[
            { key: 'asOfDate', label: 'Data Previsão' },
            { key: 'targetDate', label: 'Data-Alvo' },
            { key: 'runType', label: 'Tipo' },
            { key: 'forecast', label: 'Base', numeric: true, render: (v) => fmtNum(v as number) },
            { key: 'focusRef', label: 'Focus', numeric: true, render: (v) => fmtNum(v as number) },
            { key: 'realized', label: 'Realizado', numeric: true, render: (v) => fmtNum(v as number | null) },
            { key: 'error', label: 'Erro', numeric: true, render: (v) => fmtNum(v as number | null) },
            { key: 'inside80', label: 'Banda 80%?' },
            { key: 'closestScenario', label: 'Mais Próximo' },
            { key: 'status', label: 'Status' },
          ]}
        />
      </div>
    </div>
  );
}

export function MetodologiaView() {
  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-5 dark:border-slate-800">
        <p className="text-xs text-slate-500 dark:text-slate-400">Transparência & Arquitetura</p>
        <h1 className="mt-1 font-serif text-2xl font-semibold text-slate-900 dark:text-slate-100 sm:text-3xl">
          Metodologia, Fontes Oficiais & Estratégia SQLite
        </h1>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-3 rounded-md border border-slate-200 bg-white p-5 text-sm leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Decisões de Engenharia</h2>
          <p><strong>SQLite compacto no Git:</strong> execução local em <code className="font-mono text-xs">WAL</code> com <code className="font-mono text-xs">UPSERT</code> idempotente; antes de commitar, roda <code className="font-mono text-xs">wal_checkpoint(TRUNCATE)</code>, conversão para <code className="font-mono text-xs">DELETE</code>, <code className="font-mono text-xs">VACUUM</code>, <code className="font-mono text-xs">ANALYZE</code> e <code className="font-mono text-xs">integrity_check</code>.</p>
          <p><strong>Zero look-ahead bias:</strong> tanto os painéis analíticos quanto o <code className="font-mono text-xs">backfill-history</code> filtram estritamente <code className="font-mono text-xs">ref_date &lt;= as_of_date</code>, sem preenchimento retroativo (<code className="font-mono text-xs">bfill</code>).</p>
          <p><strong>Endpoint singular Focus:</strong> utiliza explicitamente <code className="font-mono text-xs">ExpectativaMercadoMensais</code> (sem o “s”) e validação defensiva contra <code className="font-mono text-xs">Expectativas().describe()</code>.</p>
          <p><strong>JSONs otimizados:</strong> o GitHub Pages serve apenas JSONs leves em <code className="font-mono text-xs">site/data/*.json</code>, sem exigir download do banco SQLite no navegador.</p>
        </div>

        <div className="space-y-3 rounded-md border border-slate-200 bg-white p-5 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Catálogo de Códigos Principais</h2>
          <ul className="space-y-1.5 font-mono text-xs">
            <li>BCB SGS Core: 432, 1178, 4389, 1, 13522, 24364, 13762</li>
            <li>BCB SGS Extras: 21379, 11427, 4466, 27838, 189, 22707</li>
            <li>Focus Anuais / Top 5 / 12m / Selic Copom</li>
            <li>Focus Câmbio Mensal: ExpectativaMercadoMensais</li>
            <li>FRED: DGS10, DGS2, T10Y2Y, FEDFUNDS, VIXCLS, DTWEXBGS, DCOILBRENTEU</li>
            <li>yfinance: ^BVSP, USDBRL=X, BOVA11.SA, SMAL11.SA, IVVB11.SA, IMAB11.SA, B5P211.SA, IRFM11.SA, LFTB11.SA, ^GSPC, BZ=F</li>
          </ul>
          <p className="pt-2 text-xs text-slate-500 dark:text-slate-400">
            Nota: conteúdo estritamente educacional e informativo. Não constitui recomendação de investimento.
          </p>
        </div>
      </div>
    </div>
  );
}
