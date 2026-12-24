document.addEventListener('DOMContentLoaded', async () => {
  const buttons = document.querySelectorAll('.tab-btn');
  const panels = document.querySelectorAll('.tab-panel');
  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-tab');
      buttons.forEach((b) => b.classList.toggle('active', b === btn));
      panels.forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));
      setTimeout(() => window.dispatchEvent(new Event('resize')), 50);
    });
  });

  const data = await BRMM.fetchJson('data/indicadores.json');
  const monthly = data.monthly || [];
  const daily = data.daily || [];
  const months = monthly.map((r) => r.ref_month);
  const dates = daily.map((r) => r.ref_date);

  const lineOpt = (xData, series, extra = {}) => {
    const p = BRMM.themePalette();
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: p.muted } },
      grid: { left: 48, right: 24, top: 36, bottom: 52 },
      xAxis: { type: 'category', data: xData, axisLabel: { color: p.muted } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 8 }],
      series,
      ...extra,
    };
  };

  const renderAll = () => {
    const p = BRMM.themePalette();

    BRMM.createChart('chart-ipca-nucleos')?.setOption(lineOpt(months, [
      { name: 'IPCA 12m', type: 'line', data: monthly.map((r) => r.ipca_12m), smooth: true, lineStyle: { color: p.primary, width: 2.2 }, showSymbol: false },
      { name: 'Média Núcleos (12m est.)', type: 'line', data: monthly.map((r) => r.cores_mean_12m_est), smooth: true, lineStyle: { color: p.warn, width: 1.8, type: 'dashed' }, showSymbol: false },
    ]));

    BRMM.createChart('chart-difusao')?.setOption(lineOpt(months, [
      { name: 'Difusão (%)', type: 'bar', data: monthly.map((r) => r.ipca_difusao), itemStyle: { color: p.primary } },
    ]));

    BRMM.createChart('chart-igpm')?.setOption(lineOpt(months, [
      { name: 'IGP-M m/m', type: 'bar', data: monthly.map((r) => r.igpm_mensal), itemStyle: { color: p.warn } },
    ]));

    BRMM.createChart('chart-juros')?.setOption(lineOpt(dates, [
      { name: 'Selic Meta', type: 'line', data: daily.map((r) => r.selic_meta), step: 'end', lineStyle: { color: p.primary, width: 2 }, showSymbol: false },
      { name: 'CDI Anual', type: 'line', data: daily.map((r) => r.cdi_anual), showSymbol: false, lineStyle: { color: p.neutral, width: 1.3 } },
      { name: 'Juro Real ex-ante', type: 'line', data: daily.map((r) => r.real_rate_ex_ante), showSymbol: false, lineStyle: { color: p.ok, width: 1.8 } },
    ]));

    const snaps = (data.tesouro_curves && data.tesouro_curves.snapshots) || [];
    const curveSeries = snaps.map((s, idx) => {
      const pre = s.bonds.filter((b) => b.bond_type.startsWith('Tesouro Prefixado'));
      return {
        name: `${s.label} (${s.ref_date})`,
        type: 'line',
        smooth: true,
        lineStyle: { width: idx === 0 ? 2.4 : 1.5, type: idx === 0 ? 'solid' : 'dashed' },
        data: pre.map((b) => [b.maturity_date, b.buy_rate ?? b.sell_rate]),
      };
    });
    BRMM.createChart('chart-curva-td')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: p.muted } },
      grid: { left: 48, right: 24, top: 36, bottom: 36 },
      xAxis: { type: 'category', axisLabel: { color: p.muted } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      series: curveSeries,
    });

    BRMM.createChart('chart-ibcbr')?.setOption(lineOpt(months, [
      { name: 'IBC-Br dessaz.', type: 'line', data: monthly.map((r) => r.ibcbr_sa), showSymbol: false, lineStyle: { color: p.primary, width: 2 } },
    ]));
    BRMM.createChart('chart-dbgg')?.setOption(lineOpt(months, [
      { name: 'DBGG / PIB (%)', type: 'line', data: monthly.map((r) => r.dbgg_pib), showSymbol: false, lineStyle: { color: p.err, width: 2 } },
    ]));
    BRMM.createChart('chart-balanca')?.setOption(lineOpt(months, [
      { name: 'Balança 12m (US$ mi)', type: 'bar', data: monthly.map((r) => r.balanca_12m), itemStyle: { color: p.ok } },
    ]));
    BRMM.createChart('chart-ptax')?.setOption(lineOpt(dates, [
      { name: 'PTAX (R$/US$)', type: 'line', data: daily.map((r) => r.ptax_venda), showSymbol: false, lineStyle: { color: p.primary, width: 1.8 } },
    ]));
    BRMM.createChart('chart-global-rates')?.setOption(lineOpt(dates, [
      { name: 'Treasury 10Y', type: 'line', data: daily.map((r) => r.dgs10), showSymbol: false },
      { name: 'Spread 10Y-2Y', type: 'line', data: daily.map((r) => r.t10y2y), showSymbol: false },
      { name: 'VIX', type: 'line', data: daily.map((r) => r.vix), showSymbol: false },
    ]));
    BRMM.createChart('chart-global-fx')?.setOption(lineOpt(dates, [
      { name: 'Dólar Global', type: 'line', data: daily.map((r) => r.dtwexbgs), showSymbol: false },
      { name: 'Brent (US$)', type: 'line', data: daily.map((r) => r.brent_spot), showSymbol: false },
    ]));

    const b100 = data.asset_base100 || { dates: [], series: {} };
    const bSeries = Object.entries(b100.series || {}).map(([name, vals]) => ({
      name: name.toUpperCase(),
      type: 'line',
      showSymbol: false,
      data: vals,
    }));
    BRMM.createChart('chart-base100')?.setOption(lineOpt(b100.dates, bSeries));
  };

  renderAll();
  document.addEventListener('brmm:themechange', renderAll);
});
