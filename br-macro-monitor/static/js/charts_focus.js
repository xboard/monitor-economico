document.addEventListener('DOMContentLoaded', async () => {
  const data = await BRMM.fetchJson('data/focus.json');
  const indSel = document.getElementById('focus-ind-select');
  const yrSel = document.getElementById('focus-year-select');

  const years = [...new Set((data.annual || []).map((r) => r.ref_period))].sort();
  yrSel.innerHTML = years.map((y) => `<option value="${y}">${y}</option>`).join('');

  const renderEvolution = () => {
    const p = BRMM.themePalette();
    const ind = indSel.value;
    const yr = yrSel.value;
    const rows = (data.annual || []).filter((r) => r.indicator === ind && r.ref_period === yr);
    const t5Rows = (data.top5 || []).filter((r) => r.indicator === ind && r.ref_period === yr);
    const dates = rows.map((r) => r.survey_date);
    const t5Map = Object.fromEntries(t5Rows.map((r) => [r.survey_date, r.median]));

    BRMM.createChart('chart-focus-evolution')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: p.muted } },
      grid: { left: 48, right: 24, top: 36, bottom: 52 },
      xAxis: { type: 'category', data: dates, axisLabel: { color: p.muted } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 8 }],
      series: [
        { name: 'Máximo', type: 'line', data: rows.map((r) => r.max_val), showSymbol: false, lineStyle: { width: 1, type: 'dotted', color: p.muted } },
        { name: 'Mínimo', type: 'line', data: rows.map((r) => r.min_val), showSymbol: false, lineStyle: { width: 1, type: 'dotted', color: p.muted } },
        { name: 'Mediana Mercado', type: 'line', data: rows.map((r) => r.median), showSymbol: false, lineStyle: { width: 2.2, color: p.primary } },
        { name: 'Mediana Top 5', type: 'line', data: dates.map((d) => t5Map[d] ?? null), showSymbol: false, lineStyle: { width: 2, type: 'dashed', color: p.warn } },
      ],
    });
  };

  const renderAux = () => {
    const p = BRMM.themePalette();
    const sm = data.selic_meetings || [];
    BRMM.createChart('chart-focus-selic')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      grid: { left: 48, right: 20, top: 20, bottom: 38 },
      xAxis: { type: 'category', data: sm.map((r) => r.ref_period), axisLabel: { color: p.muted } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      series: [{ name: 'Selic Copom', type: 'line', step: 'end', data: sm.map((r) => r.median), lineStyle: { color: p.primary, width: 2 } }],
    });

    const cm = data.cambio_monthly || [];
    BRMM.createChart('chart-focus-cambio')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      grid: { left: 48, right: 20, top: 20, bottom: 38 },
      xAxis: { type: 'category', data: cm.map((r) => r.ref_period), axisLabel: { color: p.muted } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      series: [{ name: 'Câmbio Mensal', type: 'line', smooth: true, data: cm.map((r) => r.median), lineStyle: { color: p.ok, width: 2 } }],
    });
  };

  indSel.addEventListener('change', renderEvolution);
  yrSel.addEventListener('change', renderEvolution);
  document.addEventListener('brmm:themechange', () => { renderEvolution(); renderAux(); });

  renderEvolution();
  renderAux();

  BRMM.createInteractiveTable('focus-rev-table', {
    rows: data.revisions || [],
    exportBtnId: 'focus-export',
    csvName: 'focus_revisoes.csv',
    columns: [
      { key: 'indicator', label: 'Indicador' },
      { key: 'ref_period', label: 'Ano' },
      { key: 'median', label: 'Mediana', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'rev_1w', label: 'Δ 1s', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'rev_4w', label: 'Δ 4s', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'rev_13w', label: 'Δ 13s', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'top5_median', label: 'Top 5', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'div_top5', label: 'Top 5 − Merc.', numeric: true, render: (v) => BRMM.fmtNum(v) },
    ],
  });
});
