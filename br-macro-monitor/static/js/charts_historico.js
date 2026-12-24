document.addEventListener('DOMContentLoaded', async () => {
  const data = await BRMM.fetchJson('data/historico.json');
  const labels = data.target_labels || {};
  const varSel = document.getElementById('hist-var-select');
  const horSel = document.getElementById('hist-horizon-select');
  const typeSel = document.getElementById('hist-type-select');
  const runSel = document.getElementById('hist-run-select');

  const chkReal = document.getElementById('show-realized');
  const chkRegra = document.getElementById('show-regra');
  const chkMl = document.getElementById('show-ml');
  const chkBvar = document.getElementById('show-bvar');
  const chkFocus = document.getElementById('show-focus');
  const bandSel = document.getElementById('hist-band-select');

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
      { key: 'forecast_value', label: 'Regra (Base)', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'ml_val', label: 'ML (Ridge)', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'bvar_val', label: 'BVAR', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'focus_ref_value', label: 'Focus Época', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'realized_value', label: 'Realizado', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'signed_error', label: 'Erro Regra', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'inside_80', label: 'Regra IC80?', render: (v) => (v === 1 ? 'Sim' : v === 0 ? 'Não' : '—') },
      { key: 'status', label: 'Status' },
    ],
  });

  const renderReplay = () => {
    const rid = runSel.value;
    const h = Number(horSel.value);
    const run = (data.runs || []).find((r) => r.run_id === rid);
    if (!run) { document.getElementById('replay-body').textContent = 'Nenhum run disponível.'; return; }
    const fcs = (data.forecasts || []).filter((f) => f.run_id === rid && f.horizon_du === h && f.scenario === 'base');
    const mls = (data.ml_forecasts || []).filter((f) => f.run_id === rid && f.horizon_du === h);
    const bvs = (data.bvar_forecasts || []).filter((f) => f.run_id === rid && f.horizon_du === h);
    document.getElementById('replay-body').innerHTML = `
      <p><strong>${run.as_of_date}</strong> · Origem: ${run.run_type} · Regime: <strong>${run.regime_label}</strong></p>
      <p>${run.regime_summary}</p>
      <p><strong>Regra (Base):</strong> ${fcs.map((f) => `${labels[f.target_variable] || f.target_variable}: ${BRMM.fmtNum(f.point_forecast)}`).join(' · ') || '—'}</p>
      <p><strong>ML (Ridge):</strong> ${mls.map((f) => `${labels[f.target_variable] || f.target_variable}: ${BRMM.fmtNum(f.point_forecast)}`).join(' · ') || '—'}</p>
      <p><strong>BVAR (Minnesota):</strong> ${bvs.map((f) => `${labels[f.target_variable] || f.target_variable}: ${BRMM.fmtNum(f.point_forecast)}`).join(' · ') || '—'}</p>`;
  };

  const buildBandSeries = (name, lowArr, highArr, color) => {
    const stackName = `band_${name}`;
    const baseData = lowArr.map((l, i) => (l !== null && highArr[i] !== null ? l : null));
    const spanData = lowArr.map((l, i) => (l !== null && highArr[i] !== null ? Number((highArr[i] - l).toFixed(4)) : null));
    return [
      {
        name: `${name}__base`,
        type: 'line',
        stack: stackName,
        data: baseData,
        showSymbol: false,
        lineStyle: { opacity: 0 },
        itemStyle: { opacity: 0 },
        tooltip: { show: false },
        silent: true,
      },
      {
        name,
        type: 'line',
        stack: stackName,
        data: spanData,
        showSymbol: false,
        lineStyle: { opacity: 0 },
        itemStyle: { color },
        areaStyle: { color: BRMM.hexToRgba(color, 0.16) },
        tooltip: { show: false },
      },
    ];
  };

  const bandLabels = {
    none: 'Nenhuma banda 80% ativa',
    regra: 'Banda 80% — Regra (Base)',
    ml: 'Banda 80% — ML (Conformal)',
    bvar: 'Banda 80% — BVAR (Posterior MC)',
  };

  const renderAll = () => {
    const p = BRMM.themePalette();
    const mp = BRMM.modelPalette();
    const v = varSel.value;
    const h = Number(horSel.value);
    const rt = typeSel.value;

    const metric = (data.metrics || []).find((m) => m.run_type === rt && m.target_variable === v && m.horizon_du === h);
    const mlMetric = (data.ml_metrics || []).find((m) => m.run_type === rt && m.target_variable === v && m.horizon_du === h);
    const bvMetric = (data.bvar_metrics || []).find((m) => m.run_type === rt && m.target_variable === v && m.horizon_du === h);

    const mc = document.getElementById('metrics-cards');
    const items = metric ? [
      ['MAE (Regra)', BRMM.fmtNum(metric.mae)],
      ['RMSE (Regra)', BRMM.fmtNum(metric.rmse)],
      ['Viés (Regra)', BRMM.fmtNum(metric.bias)],
      ['Hit Rate (Regra)', BRMM.fmtPct(metric.hit_rate, 1)],
      ['Cob. 80% (Regra)', BRMM.fmtPct(metric.cov_80, 1)],
      ['Cob. 95% (Regra)', BRMM.fmtPct(metric.cov_95, 1)],
      ['Skill vs Focus', BRMM.fmtNum(metric.skill_vs_focus, 3)],
      ['Skill vs Naive', BRMM.fmtNum(metric.skill_vs_naive, 3)],
    ] : [['Observações fechadas', '0']];
    mc.innerHTML = items.map(([lbl, val]) => `<div class="kpi-card"><div class="kpi-label">${lbl}</div><div class="kpi-value">${val}</div></div>`).join('');

    const rowsBase = (data.realized || []).filter((r) =>
      r.target_variable === v && r.horizon_du === h && r.scenario === 'base' && (rt === 'all' || r.run_type === rt)
    ).sort((a, b) => a.target_date.localeCompare(b.target_date));
    const mlRowsBase = (data.ml_realized || []).filter((r) =>
      r.target_variable === v && r.horizon_du === h && (rt === 'all' || r.run_type === rt)
    );
    const bvRowsBase = (data.bvar_realized || []).filter((r) =>
      r.target_variable === v && r.horizon_du === h && (rt === 'all' || r.run_type === rt)
    );

    const regraByTarget = {};
    rowsBase.forEach((r) => { regraByTarget[r.target_date] = r; });
    const mlByTarget = {};
    mlRowsBase.forEach((r) => { mlByTarget[r.target_date] = r; });
    const bvByTarget = {};
    bvRowsBase.forEach((r) => { bvByTarget[r.target_date] = r; });

    const enrichedAudit = rowsBase.map((r) => ({
      ...r,
      ml_val: mlByTarget[r.target_date]?.forecast_value ?? null,
      bvar_val: bvByTarget[r.target_date]?.forecast_value ?? null,
    }));
    auditTable.update(enrichedAudit);

    const cmpRows = [];
    const pushMetricRow = (name, m) => {
      if (!m) return;
      cmpRows.push({
        model: name,
        n_obs: m.n_obs,
        mae: m.mae,
        rmse: m.rmse,
        bias: m.bias,
        hit_rate: m.hit_rate,
        cov_80: m.cov_80,
        cov_95: m.cov_95,
        skill_vs_naive: m.skill_vs_naive,
      });
    };
    pushMetricRow('Regra (Base + Focus)', metric);
    pushMetricRow('ML (Ridge + Conformal)', mlMetric);
    pushMetricRow('BVAR (Minnesota Prior)', bvMetric);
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

    // 1. Previsto × Realizado ao Longo do Tempo (com banda 80% explícita)
    const tDates = [...new Set([
      ...rowsBase.map((r) => r.target_date),
      ...mlRowsBase.map((r) => r.target_date),
      ...bvRowsBase.map((r) => r.target_date),
    ])].sort();

    const bandChoice = bandSel.value;
    const bandLabel = bandLabels[bandChoice] || bandLabels.none;
    const bandSourceMap = bandChoice === 'regra' ? regraByTarget : bandChoice === 'ml' ? mlByTarget : bandChoice === 'bvar' ? bvByTarget : null;
    const bandColor = bandChoice === 'regra' ? mp.regra : bandChoice === 'ml' ? mp.ml : mp.bvar;
    document.getElementById('hist-compare-sub').textContent =
      `${bandLabel}. Use os controles acima para ligar/desligar modelos e trocar a origem da banda de 80%.`;

    const cmpSeries = [];
    if (bandSourceMap) {
      const lows = tDates.map((d) => bandSourceMap[d]?.lower_80 ?? null);
      const highs = tDates.map((d) => bandSourceMap[d]?.upper_80 ?? null);
      cmpSeries.push(...buildBandSeries(bandLabel, lows, highs, bandColor));
    }
    if (chkReal.checked) {
      cmpSeries.push({
        name: 'Realizado',
        type: 'line',
        data: tDates.map((d) => (regraByTarget[d]?.realized_value ?? mlByTarget[d]?.realized_value ?? bvByTarget[d]?.realized_value ?? null)),
        symbolSize: 6,
        lineStyle: { color: mp.realized, width: 2.6 },
        itemStyle: { color: mp.realized },
      });
    }
    if (chkRegra.checked) {
      cmpSeries.push({
        name: 'Regra (Base)',
        type: 'line',
        data: tDates.map((d) => regraByTarget[d]?.forecast_value ?? null),
        symbolSize: 6,
        lineStyle: { color: mp.regra, width: 2.2, type: 'dashed' },
        itemStyle: { color: mp.regra },
      });
    }
    if (chkMl.checked) {
      cmpSeries.push({
        name: 'ML (Ridge)',
        type: 'line',
        data: tDates.map((d) => mlByTarget[d]?.forecast_value ?? null),
        symbol: 'triangle',
        symbolSize: 6,
        lineStyle: { color: mp.ml, width: 2.2 },
        itemStyle: { color: mp.ml },
      });
    }
    if (chkBvar.checked) {
      cmpSeries.push({
        name: 'BVAR (Minnesota)',
        type: 'line',
        data: tDates.map((d) => bvByTarget[d]?.forecast_value ?? null),
        symbol: 'diamond',
        symbolSize: 6,
        lineStyle: { color: mp.bvar, width: 2.2 },
        itemStyle: { color: mp.bvar },
      });
    }
    if (chkFocus.checked) {
      cmpSeries.push({
        name: 'Mediana Focus',
        type: 'line',
        data: tDates.map((d) => regraByTarget[d]?.focus_ref_value ?? null),
        showSymbol: false,
        lineStyle: { color: mp.focus, width: 1.8, type: 'dotted' },
        itemStyle: { color: mp.focus },
      });
    }

    const cmpBoundVals = [];
    const pushCmpNums = (arr) => arr.forEach((x) => { if (typeof x === 'number' && Number.isFinite(x)) cmpBoundVals.push(x); });
    if (bandSourceMap) {
      pushCmpNums(tDates.map((d) => bandSourceMap[d]?.lower_80 ?? null));
      pushCmpNums(tDates.map((d) => bandSourceMap[d]?.upper_80 ?? null));
    }
    cmpSeries.forEach((s) => {
      if (!s.name.endsWith('__base') && !s.name.startsWith('Banda 80%')) pushCmpNums(s.data);
    });
    const cmpYAxis = { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } };
    if (cmpBoundVals.length) {
      const bMin = Math.min(...cmpBoundVals);
      const bMax = Math.max(...cmpBoundVals);
      const pad = (bMax - bMin) * 0.08 || Math.abs(bMax) * 0.02 || 0.5;
      cmpYAxis.min = Number((bMin - pad).toFixed(4));
      cmpYAxis.max = Number((bMax + pad).toFixed(4));
    }

    const cmpLegend = cmpSeries.map((s) => s.name).filter((n) => !n.endsWith('__base'));
    BRMM.createChart('chart-hist-compare')?.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        formatter: (params) => {
          const dt = params[0]?.axisValue || '';
          const lines = [`<strong>Data-alvo: ${dt}</strong>`];
          params.forEach((pt) => {
            if (!pt.seriesName || pt.seriesName.endsWith('__base') || pt.seriesName.startsWith('Banda 80%')) return;
            if (pt.value === null || pt.value === undefined) return;
            lines.push(`${pt.marker}${pt.seriesName}: <strong>${BRMM.fmtNum(pt.value)}</strong>`);
          });
          if (bandSourceMap && bandSourceMap[dt]) {
            lines.push(`${bandLabel}: [${BRMM.fmtNum(bandSourceMap[dt].lower_80)}; ${BRMM.fmtNum(bandSourceMap[dt].upper_80)}]`);
          }
          return lines.join('<br/>');
        },
      },
      legend: { top: 0, data: cmpLegend, textStyle: { color: p.muted } },
      grid: { left: 56, right: 24, top: 44, bottom: 42 },
      xAxis: { type: 'category', data: tDates, axisLabel: { color: p.muted } },
      yAxis: cmpYAxis,
      series: cmpSeries,
    });

    // 2. Dispersão Previsto × Real (multi-modelo)
    const closedRegra = rowsBase.filter((r) => r.realized_value !== null);
    const closedMl = mlRowsBase.filter((r) => r.realized_value !== null);
    const closedBv = bvRowsBase.filter((r) => r.realized_value !== null);
    const scatterSeries = [];
    const allVals = [];
    if (chkRegra.checked && closedRegra.length) {
      const pts = closedRegra.map((r) => [r.realized_value, r.forecast_value]);
      allVals.push(...pts.flat());
      scatterSeries.push({ name: 'Regra (Base)', type: 'scatter', data: pts, symbol: 'circle', symbolSize: 9, itemStyle: { color: mp.regra } });
    }
    if (chkMl.checked && closedMl.length) {
      const pts = closedMl.map((r) => [r.realized_value, r.forecast_value]);
      allVals.push(...pts.flat());
      scatterSeries.push({ name: 'ML (Ridge)', type: 'scatter', data: pts, symbol: 'triangle', symbolSize: 10, itemStyle: { color: mp.ml } });
    }
    if (chkBvar.checked && closedBv.length) {
      const pts = closedBv.map((r) => [r.realized_value, r.forecast_value]);
      allVals.push(...pts.flat());
      scatterSeries.push({ name: 'BVAR (Minnesota)', type: 'scatter', data: pts, symbol: 'diamond', symbolSize: 10, itemStyle: { color: mp.bvar } });
    }
    const minV = allVals.length ? Math.min(...allVals) : 0;
    const maxV = allVals.length ? Math.max(...allVals) : 1;
    scatterSeries.push({ name: 'Diagonal 45°', type: 'line', data: [[minV, minV], [maxV, maxV]], showSymbol: false, lineStyle: { color: mp.focus, type: 'dashed', width: 1.5 }, tooltip: { show: false } });
    BRMM.createChart('chart-hist-scatter')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'item', formatter: (par) => `<strong>${par.seriesName}</strong><br/>Real: ${BRMM.fmtNum(par.value[0])}<br/>Prev: ${BRMM.fmtNum(par.value[1])}` },
      legend: { top: 0, textStyle: { color: p.muted } },
      grid: { left: 54, right: 20, top: 40, bottom: 44 },
      xAxis: { name: 'Realizado', nameLocation: 'middle', nameGap: 26, min: minV, max: maxV, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      yAxis: { name: 'Previsto', min: minV, max: maxV, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      series: scatterSeries,
    });

    // 3. Drift chart multi-modelo (por as_of_date)
    const fcRegra = (data.forecasts || []).filter((f) => f.target_variable === v && f.horizon_du === h && f.scenario === 'base' && (rt === 'all' || f.run_type === rt));
    const fcMl = (data.ml_forecasts || []).filter((f) => f.target_variable === v && f.horizon_du === h && (rt === 'all' || f.run_type === rt));
    const fcBv = (data.bvar_forecasts || []).filter((f) => f.target_variable === v && f.horizon_du === h && (rt === 'all' || f.run_type === rt));
    const rAsOf = {}, mAsOf = {}, bAsOf = {};
    fcRegra.forEach((r) => { rAsOf[r.as_of_date] = r; });
    fcMl.forEach((r) => { mAsOf[r.as_of_date] = r; });
    fcBv.forEach((r) => { bAsOf[r.as_of_date] = r; });
    const dDates = [...new Set([...Object.keys(rAsOf), ...Object.keys(mAsOf), ...Object.keys(bAsOf)])].sort();
    const driftSeries = [];
    if (chkRegra.checked) {
      driftSeries.push({ name: 'Regra (Base)', type: 'line', data: dDates.map((d) => rAsOf[d]?.point_forecast ?? null), lineStyle: { color: mp.regra, width: 2.2 }, itemStyle: { color: mp.regra } });
    }
    if (chkMl.checked) {
      driftSeries.push({ name: 'ML (Ridge)', type: 'line', data: dDates.map((d) => mAsOf[d]?.point_forecast ?? null), lineStyle: { color: mp.ml, width: 2.2 }, itemStyle: { color: mp.ml } });
    }
    if (chkBvar.checked) {
      driftSeries.push({ name: 'BVAR (Minnesota)', type: 'line', data: dDates.map((d) => bAsOf[d]?.point_forecast ?? null), lineStyle: { color: mp.bvar, width: 2.2 }, itemStyle: { color: mp.bvar } });
    }
    if (chkFocus.checked) {
      driftSeries.push({ name: 'Mediana Focus', type: 'line', data: dDates.map((d) => rAsOf[d]?.focus_median_ref ?? null), showSymbol: false, lineStyle: { color: mp.focus, type: 'dashed', width: 1.8 }, itemStyle: { color: mp.focus } });
    }
    BRMM.createChart('chart-hist-drift')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: p.muted } },
      grid: { left: 54, right: 20, top: 40, bottom: 38 },
      xAxis: { type: 'category', data: dDates, axisLabel: { color: p.muted } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      series: driftSeries,
    });

    // 4. Erros agrupados por modelo (Previsto - Realizado)
    const errDates = [...new Set([
      ...closedRegra.map((r) => r.target_date),
      ...closedMl.map((r) => r.target_date),
      ...closedBv.map((r) => r.target_date),
    ])].sort();
    const errSeries = [];
    if (chkRegra.checked) {
      errSeries.push({ name: 'Erro Regra', type: 'bar', data: errDates.map((d) => regraByTarget[d]?.signed_error ?? null), itemStyle: { color: mp.regra } });
    }
    if (chkMl.checked) {
      errSeries.push({ name: 'Erro ML (Ridge)', type: 'bar', data: errDates.map((d) => mlByTarget[d]?.signed_error ?? null), itemStyle: { color: mp.ml } });
    }
    if (chkBvar.checked) {
      errSeries.push({ name: 'Erro BVAR', type: 'bar', data: errDates.map((d) => bvByTarget[d]?.signed_error ?? null), itemStyle: { color: mp.bvar } });
    }
    BRMM.createChart('chart-hist-errors')?.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: p.muted } },
      grid: { left: 56, right: 24, top: 40, bottom: 38 },
      xAxis: { type: 'category', data: errDates, axisLabel: { color: p.muted } },
      yAxis: { type: 'value', axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      series: errSeries,
    });

    // 5. Probabilidades empilhadas (exclusivo do modelo Regra)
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
      grid: { left: 56, right: 24, top: 38, bottom: 36 },
      xAxis: { type: 'category', data: pDates, axisLabel: { color: p.muted } },
      yAxis: { type: 'value', max: 100, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
      series: [
        { name: 'Pessimista', type: 'line', stack: 'p', areaStyle: {}, data: pDates.map((d) => byDate[d].pessimista || 0), itemStyle: { color: mp.regraPess } },
        { name: 'Base', type: 'line', stack: 'p', areaStyle: {}, data: pDates.map((d) => byDate[d].base || 0), itemStyle: { color: mp.regra } },
        { name: 'Otimista', type: 'line', stack: 'p', areaStyle: {}, data: pDates.map((d) => byDate[d].otimista || 0), itemStyle: { color: mp.regraOpt } },
      ],
    });

    renderReplay();
  };

  [varSel, horSel, typeSel, chkReal, chkRegra, chkMl, chkBvar, chkFocus, bandSel].forEach((el) => el.addEventListener('change', renderAll));
  runSel.addEventListener('change', renderReplay);
  document.addEventListener('brmm:themechange', renderAll);
  renderAll();
});
