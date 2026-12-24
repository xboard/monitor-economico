document.addEventListener('DOMContentLoaded', async () => {
  const data = await BRMM.fetchJson('data/historico.json');
  const labels = data.target_labels || {};
  const varSel = document.getElementById('hist-var-select');
  const horSel = document.getElementById('hist-horizon-select');
  const typeSel = document.getElementById('hist-type-select');
  const runSel = document.getElementById('hist-run-select');

  const vars = Object.keys(labels);
  varSel.innerHTML = vars.map((v) => `<option value="${v}">${labels[v]}</option>`).join('');
  runSel.innerHTML = (data.runs || []).map((r) => `<option value="${r.run_id}">${r.as_of_date} (${r.run_type})</option>`).join('');

  const auditTable = BRMM.createInteractiveTable('hist-table-wrap', {
    rows: [],
    searchInputId: 'hist-search',
    exportBtnId: 'hist-export',
    csvName: 'historico_previsto_vs_real.csv',
    columns: [
      { key: 'as_of_date', label: 'Data Previsão' },
      { key: 'target_date', label: 'Data-Alvo' },
      { key: 'run_type', label: 'Tipo' },
      { key: 'forecast_value', label: 'Base Prev.', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'focus_ref_value', label: 'Focus Época', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'realized_value', label: 'Realizado', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'signed_error', label: 'Erro', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'pct_error', label: 'Erro %', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
      { key: 'inside_80', label: 'Banda 80%?', render: (v) => (v === 1 ? 'Sim' : v === 0 ? 'Não' : '—') },
      { key: 'status', label: 'Status' },
    ],
  });

  const renderReplay = () => {
    const rid = runSel.value;
    const run = (data.runs || []).find((r) => r.run_id === rid);
    if (!run) { document.getElementById('replay-body').textContent = 'Nenhum run disponível.'; return; }
    const fcs = (data.forecasts || []).filter((f) => f.run_id === rid && f.horizon_du === Number(horSel.value) && f.scenario === 'base');
    document.getElementById('replay-body').innerHTML = `
      <p><strong>${run.as_of_date}</strong> · Origem: ${run.run_type} · Regime: <strong>${run.regime_label}</strong></p>
      <p>${run.regime_summary}</p>
      <p><strong>Projeções registradas:</strong> ${fcs.map((f) => `${labels[f.target_variable] || f.target_variable}: ${BRMM.fmtNum(f.point_forecast)}`).join(' · ') || '—'}</p>`;
  };

  const renderAll = () => {
    const p = BRMM.themePalette();
    const v = varSel.value;
    const h = Number(horSel.value);
    const rt = typeSel.value;

    const metric = (data.metrics || []).find((m) => m.run_type === rt && m.target_variable === v && m.horizon_du === h);
    const mc = document.getElementById('metrics-cards');
    const items = metric ? [
      ['MAE', BRMM.fmtNum(metric.mae)],
      ['RMSE', BRMM.fmtNum(metric.rmse)],
      ['Viés (Bias)', BRMM.fmtNum(metric.bias)],
      ['Hit Rate', BRMM.fmtPct(metric.hit_rate, 1)],
      ['Cobertura 80%', BRMM.fmtPct(metric.cov_80, 1)],
      ['Cobertura 95%', BRMM.fmtPct(metric.cov_95, 1)],
      ['Skill vs Focus', BRMM.fmtNum(metric.skill_vs_focus, 3)],
      ['Skill vs Naive', BRMM.fmtNum(metric.skill_vs_naive, 3)],
    ] : [['Observações fechadas', '0']];
    mc.innerHTML = items.map(([lbl, val]) => `<div class="kpi-card"><div class="kpi-label">${lbl}</div><div class="kpi-value">${val}</div></div>`).join('');

    const rowsBase = (data.realized || []).filter((r) =>
      r.target_variable === v && r.horizon_du === h && r.scenario === 'base' && (rt === 'all' || r.run_type === rt)
    ).sort((a, b) => a.target_date.localeCompare(b.target_date));
    auditTable.update(rowsBase);

    const mlRowsBase = (data.ml_realized || []).filter((r) =>
      r.target_variable === v && r.horizon_du === h && (rt === 'all' || r.run_type === rt)
    );
    const mlByTarget = {};
    mlRowsBase.forEach((r) => { mlByTarget[r.target_date] = r; });

    const mlMetric = (data.ml_metrics || []).find((m) => m.run_type === rt && m.target_variable === v && m.horizon_du === h);
    const cmpRows = [];
    if (metric) {
      cmpRows.push({
        model: 'Regra (Base + Focus)',
        n_obs: metric.n_obs,
        mae: metric.mae,
        rmse: metric.rmse,
        bias: metric.bias,
        hit_rate: metric.hit_rate,
        cov_80: metric.cov_80,
        cov_95: metric.cov_95,
        skill_vs_naive: metric.skill_vs_naive,
      });
    }
    if (mlMetric) {
      cmpRows.push({
        model: 'ML (Ridge + Conformal)',
        n_obs: mlMetric.n_obs,
        mae: mlMetric.mae,
        rmse: mlMetric.rmse,
        bias: mlMetric.bias,
        hit_rate: mlMetric.hit_rate,
        cov_80: mlMetric.cov_80,
        cov_95: mlMetric.cov_95,
        skill_vs_naive: mlMetric.skill_vs_naive,
      });
    }
    BRMM.createInteractiveTable('ml-compare-table', {
      rows: cmpRows,
      pageSize: 10,
      columns: [
        { key: 'model', label: 'Modelo' },
        { key: 'n_obs', label: 'Obs. Fechadas', numeric: true, render: (val) => BRMM.fmtNum(val, 0) },
        { key: 'mae', label: 'MAE', numeric: true, render: (val) => BRMM.fmtNum(val) },
        { key: 'rmse', label: 'RMSE', numeric: true, render: (val) => BRMM.fmtNum(val) },
        { key: 'bias', label: 'Viés', numeric: true, render: (val) => BRMM.fmtNum(val) },
        { key: 'hit_rate', label: 'Hit Rate', numeric: true, render: (val) => BRMM.fmtPct(val, 1) },
        { key: 'cov_80', label: 'Cob. 80%', numeric: true, render: (val) => BRMM.fmtPct(val, 1) },
        { key: 'cov_95', label: 'Cob. 95%', numeric: true, render: (val) => BRMM.fmtPct(val, 1) },
        { key: 'skill_vs_naive', label: 'Skill vs Naive', numeric: true, render: (val) => BRMM.fmtNum(val, 3) },
      ],
    });

    const tDates = rowsBase.map((r) => r.target_date);
    BRMM.createChart('chart-hist-compare')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: p.muted } },
      grid: { left: 48, right: 20, top: 34, bottom: 38 },
      xAxis: { type: 'category', data: tDates, axisLabel: { color: p.muted } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      series: [
        { name: 'Realizado', type: 'line', data: rowsBase.map((r) => r.realized_value), lineStyle: { color: p.ok, width: 2.2 } },
        { name: 'Previsto (Base)', type: 'line', data: rowsBase.map((r) => r.forecast_value), lineStyle: { color: p.primary, width: 2, type: 'dashed' } },
        { name: 'ML (Ridge)', type: 'line', data: tDates.map((d) => (mlByTarget[d] ? mlByTarget[d].forecast_value : null)), lineStyle: { color: p.warn, width: 2 } },
        { name: 'Sup. 80%', type: 'line', data: rowsBase.map((r) => r.upper_80), showSymbol: false, lineStyle: { color: p.muted, width: 1, type: 'dotted' } },
        { name: 'Inf. 80%', type: 'line', data: rowsBase.map((r) => r.lower_80), showSymbol: false, lineStyle: { color: p.muted, width: 1, type: 'dotted' } },
      ],
    });

    const closed = rowsBase.filter((r) => r.realized_value !== null);
    const pts = closed.map((r) => [r.realized_value, r.forecast_value]);
    const allV = pts.flat();
    const minV = allV.length ? Math.min(...allV) : 0;
    const maxV = allV.length ? Math.max(...allV) : 1;
    BRMM.createChart('chart-hist-scatter')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'item', formatter: (par) => `Real: ${BRMM.fmtNum(par.value[0])}<br/>Prev: ${BRMM.fmtNum(par.value[1])}` },
      grid: { left: 48, right: 20, top: 24, bottom: 40 },
      xAxis: { name: 'Realizado', nameLocation: 'middle', nameGap: 24, min: minV, max: maxV, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      yAxis: { name: 'Previsto', min: minV, max: maxV, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      series: [
        { type: 'scatter', data: pts, symbolSize: 9, itemStyle: { color: p.primary } },
        { type: 'line', data: [[minV, minV], [maxV, maxV]], showSymbol: false, lineStyle: { color: p.muted, type: 'dashed' } },
      ],
    });

    // Drift chart
    const fcAll = (data.forecasts || []).filter((f) => f.target_variable === v && f.horizon_du === h && f.scenario === 'base' && (rt === 'all' || f.run_type === rt));
    BRMM.createChart('chart-hist-drift')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: p.muted } },
      grid: { left: 48, right: 20, top: 34, bottom: 32 },
      xAxis: { type: 'category', data: fcAll.map((r) => r.as_of_date), axisLabel: { color: p.muted } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      series: [
        { name: 'Modelo (Base)', type: 'line', data: fcAll.map((r) => r.point_forecast), lineStyle: { color: p.primary, width: 2 } },
        { name: 'Focus na época', type: 'line', data: fcAll.map((r) => r.focus_median_ref), lineStyle: { color: p.warn, type: 'dashed', width: 1.8 } },
      ],
    });

    // Stacked probabilities over time
    const byDate = {};
    (data.forecasts || []).filter((f) => f.target_variable === v && f.horizon_du === h && (rt === 'all' || f.run_type === rt)).forEach((f) => {
      byDate[f.as_of_date] = byDate[f.as_of_date] || {};
      byDate[f.as_of_date][f.scenario] = Number((f.probability * 100).toFixed(1));
    });
    const pDates = Object.keys(byDate).sort();
    BRMM.createChart('chart-hist-probs')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: p.muted } },
      grid: { left: 48, right: 20, top: 34, bottom: 32 },
      xAxis: { type: 'category', data: pDates, axisLabel: { color: p.muted } },
      yAxis: { type: 'value', max: 100, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      series: [
        { name: 'Pessimista', type: 'line', stack: 'p', areaStyle: {}, data: pDates.map((d) => byDate[d].pessimista || 0), itemStyle: { color: p.err } },
        { name: 'Base', type: 'line', stack: 'p', areaStyle: {}, data: pDates.map((d) => byDate[d].base || 0), itemStyle: { color: p.primary } },
        { name: 'Otimista', type: 'line', stack: 'p', areaStyle: {}, data: pDates.map((d) => byDate[d].otimista || 0), itemStyle: { color: p.ok } },
      ],
    });

    BRMM.createChart('chart-hist-errors')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      grid: { left: 48, right: 20, top: 20, bottom: 32 },
      xAxis: { type: 'category', data: closed.map((r) => r.target_date), axisLabel: { color: p.muted } },
      yAxis: { type: 'value', axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      series: [{ name: 'Erro (Prev - Real)', type: 'bar', data: closed.map((r) => r.signed_error), itemStyle: { color: (par) => (par.value >= 0 ? p.warn : p.primary) } }],
    });

    renderReplay();
  };

  [varSel, horSel, typeSel].forEach((el) => el.addEventListener('change', renderAll));
  runSel.addEventListener('change', renderReplay);
  document.addEventListener('brmm:themechange', renderAll);
  renderAll();
});
