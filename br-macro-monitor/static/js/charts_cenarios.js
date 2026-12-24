document.addEventListener('DOMContentLoaded', async () => {
  const data = await BRMM.fetchJson('data/cenarios.json');
  const lr = data.latest_run || {};
  const labels = data.target_labels || {};
  const forecasts = data.forecasts || [];
  const mlForecasts = data.ml_forecasts || [];
  const trajectories = data.trajectories || [];

  document.getElementById('cenarios-meta').textContent =
    `Run: ${lr.run_id || '—'} · Data base: ${lr.as_of_date || '—'} · Regime: ${lr.regime_label || '—'}`;

  const vars = [...new Set(forecasts.map((f) => f.target_variable))];
  const sel = document.getElementById('fan-var-select');
  sel.innerHTML = vars.map((v) => `<option value="${v}">${labels[v] || v}</option>`).join('');

  const renderDonut = () => {
    const p = BRMM.themePalette();
    const s252 = forecasts.filter((f) => f.horizon_du === 252 && f.target_variable === (vars[0] || 'ipca_12m'));
    BRMM.createChart('chart-prob-donut')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'item', formatter: '{b}: {c}%' },
      series: [{
        type: 'pie',
        radius: ['52%', '76%'],
        data: s252.map((r) => ({
          name: r.scenario.charAt(0).toUpperCase() + r.scenario.slice(1),
          value: Number((r.probability * 100).toFixed(1)),
          itemStyle: { color: r.scenario === 'pessimista' ? p.err : r.scenario === 'otimista' ? p.ok : p.primary },
        })),
      }],
    });
  };

  const renderFan = () => {
    const p = BRMM.themePalette();
    const v = sel.value;
    const hist = (data.history_monthly || []).slice(-18);
    const histDates = hist.map((r) => r.ref_date);
    const histVals = hist.map((r) => r[v]);

    const tFor = (sc) => trajectories.filter((t) => t.target_variable === v && t.scenario === sc);
    const tBase = tFor('base'), tPess = tFor('pessimista'), tOpt = tFor('otimista');
    const allDates = [...histDates, ...tBase.map((t) => t.step_date)];
    const pad = new Array(histDates.length).fill(null);
    const joinLast = histVals[histVals.length - 1];

    const series = [
      { name: 'Realizado', type: 'line', data: [...histVals, ...new Array(tBase.length).fill(null)], showSymbol: false, lineStyle: { color: p.neutral, width: 2 } },
      { name: 'Base', type: 'line', data: [...pad.slice(0, -1), joinLast, ...tBase.map((t) => t.value)], lineStyle: { color: p.primary, width: 2.4 } },
      { name: 'Pessimista', type: 'line', data: [...pad.slice(0, -1), joinLast, ...tPess.map((t) => t.value)], lineStyle: { color: p.err, width: 1.6, type: 'dashed' } },
      { name: 'Otimista', type: 'line', data: [...pad.slice(0, -1), joinLast, ...tOpt.map((t) => t.value)], lineStyle: { color: p.ok, width: 1.6, type: 'dashed' } },
    ];
    const ml252 = mlForecasts.find((m) => m.target_variable === v && m.horizon_du === 252);
    if (ml252 && tBase.length > 0) {
      const mlData = new Array(allDates.length).fill(null);
      mlData[allDates.length - 1] = ml252.point_forecast;
      series.push({
        name: 'ML (Ridge)',
        type: 'scatter',
        data: mlData,
        symbol: 'diamond',
        symbolSize: 12,
        itemStyle: { color: p.warn },
      });
    }
    BRMM.createChart('chart-fan')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: p.muted } },
      grid: { left: 48, right: 20, top: 34, bottom: 32 },
      xAxis: { type: 'category', data: allDates, axisLabel: { color: p.muted } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      series,
    });
  };

  sel.addEventListener('change', renderFan);
  document.addEventListener('brmm:themechange', () => { renderDonut(); renderFan(); });
  renderDonut();
  renderFan();

  BRMM.createInteractiveTable('cen-table-wrap', {
    rows: forecasts,
    exportBtnId: 'cen-export',
    csvName: 'cenarios_atuais.csv',
    columns: [
      { key: 'target_variable', label: 'Variável', render: (v) => labels[v] || v },
      { key: 'horizon_du', label: 'Horizonte (DU)', numeric: true },
      { key: 'target_date', label: 'Data-Alvo' },
      { key: 'scenario', label: 'Cenário' },
      { key: 'probability', label: 'Prob.', numeric: true, render: (v) => BRMM.fmtPct(v * 100, 0) },
      { key: 'point_forecast', label: 'Projeção', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'lower_80', label: 'Inf. 80%', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'upper_80', label: 'Sup. 80%', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'focus_median_ref', label: 'Focus Ref.', numeric: true, render: (v) => BRMM.fmtNum(v) },
    ],
  });

  const baseMap = {};
  forecasts.filter((f) => f.scenario === 'base').forEach((f) => {
    baseMap[`${f.target_variable}|${f.horizon_du}`] = f;
  });
  const mlRows = mlForecasts.map((m) => {
    const b = baseMap[`${m.target_variable}|${m.horizon_du}`];
    return {
      ...m,
      rule_base: b ? b.point_forecast : null,
      focus_ref: b ? b.focus_median_ref : null,
      features_text: (m.features || []).join(', '),
    };
  });
  BRMM.createInteractiveTable('ml-table-wrap', {
    rows: mlRows,
    exportBtnId: 'ml-export',
    csvName: 'previsoes_ml_ridge.csv',
    columns: [
      { key: 'target_variable', label: 'Variável', render: (v) => labels[v] || v },
      { key: 'horizon_du', label: 'DU', numeric: true },
      { key: 'target_date', label: 'Data-Alvo' },
      { key: 'rule_base', label: 'Regra (Base)', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'point_forecast', label: 'ML (Ridge)', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'lower_80', label: 'Inf. 80%', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'upper_80', label: 'Sup. 80%', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'lower_95', label: 'Inf. 95%', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'upper_95', label: 'Sup. 95%', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'best_alpha', label: 'α L2', numeric: true, render: (v) => BRMM.fmtNum(v, 1) },
      { key: 'shrink_weight', label: 'Peso ML', numeric: true, render: (v) => BRMM.fmtNum(v, 2) },
      { key: 'cv_skill_vs_naive', label: 'Skill CV', numeric: true, render: (v) => BRMM.fmtNum(v, 3) },
      { key: 'cv_cov_80', label: 'Cob. CV 80%', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
      { key: 'ci_method', label: 'Método IC' },
      { key: 'features_text', label: 'Features Ativas' },
    ],
  });

  const base252 = forecasts.filter((f) => f.horizon_du === 252 && f.scenario === 'base');
  document.getElementById('triggers-list').innerHTML = base252.map((f) => `
    <div class="trigger-box">
      <h3>${labels[f.target_variable] || f.target_variable}</h3>
      <ul>${(f.triggers || []).map((t) => `<li>${t}</li>`).join('')}</ul>
    </div>`).join('');
});
