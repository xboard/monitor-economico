document.addEventListener('DOMContentLoaded', async () => {
  const data = await BRMM.fetchJson('data/cenarios.json');
  const lr = data.latest_run || {};
  const labels = data.target_labels || {};
  const forecasts = data.forecasts || [];
  const mlForecasts = data.ml_forecasts || [];
  const bvarForecasts = data.bvar_forecasts || [];
  const bvarTrajectories = data.bvar_trajectories || [];
  const trajectories = data.trajectories || [];

  document.getElementById('cenarios-meta').textContent =
    `Run: ${lr.run_id || '—'} · Data base: ${lr.as_of_date || '—'} · Regime: ${lr.regime_label || '—'}`;

  const vars = [...new Set(forecasts.map((f) => f.target_variable))];
  const sel = document.getElementById('fan-var-select');
  sel.innerHTML = vars.map((v) => `<option value="${v}">${labels[v] || v}</option>`).join('');

  const chkRegra = document.getElementById('cen-show-regra');
  const chkRegraSc = document.getElementById('cen-show-regra-sc');
  const chkBvar = document.getElementById('cen-show-bvar');
  const chkMl = document.getElementById('cen-show-ml');
  const bandSel = document.getElementById('cen-band-select');

  const bandMeta = {
    none: { label: 'Nenhuma banda 80%', key: null },
    regra: { label: 'Banda 80% — Regra (Base)', key: 'regra' },
    bvar: { label: 'Banda 80% — BVAR (Posterior MC)', key: 'bvar' },
  };

  const renderDonut = () => {
    const p = BRMM.themePalette();
    const mp = BRMM.modelPalette();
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
          itemStyle: { color: r.scenario === 'pessimista' ? mp.regraPess : r.scenario === 'otimista' ? mp.regraOpt : mp.regra },
        })),
      }],
    });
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

  const renderFan = () => {
    const p = BRMM.themePalette();
    const mp = BRMM.modelPalette();
    const v = sel.value;
    const hist = (data.history_monthly || []).slice(-18);
    const histDates = hist.map((r) => r.ref_date);
    const histVals = hist.map((r) => r[v]);

    const tFor = (sc) => trajectories.filter((t) => t.target_variable === v && t.scenario === sc);
    const tBase = tFor('base'), tPess = tFor('pessimista'), tOpt = tFor('otimista');
    const bTraj = bvarTrajectories.filter((t) => t.target_variable === v);
    const futureDates = [...new Set([...tBase.map((t) => t.step_date), ...bTraj.map((t) => t.step_date)])].sort();
    const allDates = [...histDates, ...futureDates];
    const joinLast = histVals.length ? histVals[histVals.length - 1] : null;
    const lastHistIdx = histDates.length - 1;

    const mapFutureLine = (items, valueKey) => {
      const byDate = {};
      items.forEach((it) => { byDate[it.step_date] = it[valueKey]; });
      return allDates.map((d, idx) => {
        if (idx === lastHistIdx) return joinLast;
        if (idx < lastHistIdx) return null;
        return byDate[d] !== undefined ? byDate[d] : null;
      });
    };

    const series = [
      {
        name: 'Realizado',
        type: 'line',
        data: allDates.map((_, idx) => (idx < histVals.length ? histVals[idx] : null)),
        showSymbol: false,
        lineStyle: { color: mp.realized, width: 2.6 },
        itemStyle: { color: mp.realized },
      },
    ];

    const bandChoice = bandSel.value;
    const bm = bandMeta[bandChoice] || bandMeta.none;
    const bandLowByDate = {};
    const bandHighByDate = {};
    if (bm.key === 'regra') {
      tBase.forEach((t) => { bandLowByDate[t.step_date] = t.lower_80; bandHighByDate[t.step_date] = t.upper_80; });
      const lows = mapFutureLine(tBase, 'lower_80');
      const highs = mapFutureLine(tBase, 'upper_80');
      series.push(...buildBandSeries(bm.label, lows, highs, mp.regra));
    } else if (bm.key === 'bvar') {
      bTraj.forEach((t) => { bandLowByDate[t.step_date] = t.lower_80; bandHighByDate[t.step_date] = t.upper_80; });
      const lows = mapFutureLine(bTraj, 'lower_80');
      const highs = mapFutureLine(bTraj, 'upper_80');
      series.push(...buildBandSeries(bm.label, lows, highs, mp.bvar));
    }

    if (chkRegra.checked) {
      series.push({
        name: 'Regra (Base)',
        type: 'line',
        data: mapFutureLine(tBase, 'value'),
        symbolSize: 6,
        lineStyle: { color: mp.regra, width: 2.6 },
        itemStyle: { color: mp.regra },
      });
    }
    if (chkRegraSc.checked) {
      series.push(
        {
          name: 'Regra (Pessimista)',
          type: 'line',
          data: mapFutureLine(tPess, 'value'),
          showSymbol: false,
          lineStyle: { color: mp.regraPess, width: 1.8, type: 'dashed' },
          itemStyle: { color: mp.regraPess },
        },
        {
          name: 'Regra (Otimista)',
          type: 'line',
          data: mapFutureLine(tOpt, 'value'),
          showSymbol: false,
          lineStyle: { color: mp.regraOpt, width: 1.8, type: 'dashed' },
          itemStyle: { color: mp.regraOpt },
        },
      );
    }
    if (chkBvar.checked && bTraj.length) {
      series.push({
        name: 'BVAR (Minnesota)',
        type: 'line',
        data: mapFutureLine(bTraj, 'value'),
        symbol: 'diamond',
        symbolSize: 7,
        lineStyle: { color: mp.bvar, width: 2.4, type: 'solid' },
        itemStyle: { color: mp.bvar },
      });
    }
    const ml252 = mlForecasts.find((m) => m.target_variable === v && m.horizon_du === 252);
    if (chkMl.checked && ml252 && futureDates.length > 0) {
      const mlData = new Array(allDates.length).fill(null);
      mlData[allDates.length - 1] = ml252.point_forecast;
      series.push({
        name: 'ML (Ridge 252 DU)',
        type: 'scatter',
        data: mlData,
        symbol: 'triangle',
        symbolSize: 14,
        itemStyle: { color: mp.ml },
      });
    }

    document.getElementById('fan-title').textContent = `Fan Chart — ${labels[v] || v}`;
    document.getElementById('fan-sub').textContent =
      `Banda sombreada ativa: ${bm.label}. Use as caixas abaixo para isolar ou comparar modelos.`;

    const boundVals = [];
    const pushNums = (arr) => arr.forEach((x) => { if (typeof x === 'number' && Number.isFinite(x)) boundVals.push(x); });
    pushNums(histVals);
    if (bm.key === 'regra') {
      pushNums(mapFutureLine(tBase, 'lower_80'));
      pushNums(mapFutureLine(tBase, 'upper_80'));
    } else if (bm.key === 'bvar') {
      pushNums(mapFutureLine(bTraj, 'lower_80'));
      pushNums(mapFutureLine(bTraj, 'upper_80'));
    }
    if (chkRegra.checked) pushNums(mapFutureLine(tBase, 'value'));
    if (chkRegraSc.checked) {
      pushNums(mapFutureLine(tPess, 'value'));
      pushNums(mapFutureLine(tOpt, 'value'));
    }
    if (chkBvar.checked && bTraj.length) pushNums(mapFutureLine(bTraj, 'value'));
    if (chkMl.checked && ml252 && futureDates.length > 0) pushNums([ml252.point_forecast]);
    const yAxisCfg = { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } };
    if (boundVals.length) {
      const bMin = Math.min(...boundVals);
      const bMax = Math.max(...boundVals);
      const pad = (bMax - bMin) * 0.08 || Math.abs(bMax) * 0.02 || 0.5;
      yAxisCfg.min = Number((bMin - pad).toFixed(4));
      yAxisCfg.max = Number((bMax + pad).toFixed(4));
    }

    const legendNames = series.map((s) => s.name).filter((n) => !n.endsWith('__base'));
    BRMM.createChart('chart-fan')?.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        formatter: (params) => {
          const dt = params[0]?.axisValue || '';
          const lines = [`<strong>${dt}</strong>`];
          params.forEach((pt) => {
            if (!pt.seriesName || pt.seriesName.endsWith('__base') || pt.seriesName.startsWith('Banda 80%')) return;
            if (pt.value === null || pt.value === undefined) return;
            lines.push(`${pt.marker}${pt.seriesName}: <strong>${BRMM.fmtNum(pt.value)}</strong>`);
          });
          if (bm.key && bandLowByDate[dt] !== undefined) {
            lines.push(`${bm.label}: [${BRMM.fmtNum(bandLowByDate[dt])}; ${BRMM.fmtNum(bandHighByDate[dt])}]`);
          }
          return lines.join('<br/>');
        },
      },
      legend: { top: 0, data: legendNames, textStyle: { color: p.muted } },
      grid: { left: 56, right: 24, top: 44, bottom: 38 },
      xAxis: { type: 'category', data: allDates, axisLabel: { color: p.muted } },
      yAxis: yAxisCfg,
      series,
    });
  };

  [sel, chkRegra, chkRegraSc, chkBvar, chkMl, bandSel].forEach((el) => el.addEventListener('change', renderFan));
  document.addEventListener('brmm:themechange', () => { renderDonut(); renderFan(); });
  renderDonut();
  renderFan();

  const base252Map = {};
  forecasts.filter((f) => f.horizon_du === 252 && f.scenario === 'base').forEach((f) => { base252Map[f.target_variable] = f; });
  const ml252Map = {};
  mlForecasts.filter((m) => m.horizon_du === 252).forEach((m) => { ml252Map[m.target_variable] = m; });
  const bv252Map = {};
  bvarForecasts.filter((b) => b.horizon_du === 252).forEach((b) => { bv252Map[b.target_variable] = b; });
  const summaryRows = vars.map((v) => ({
    var_name: labels[v] || v,
    regra: base252Map[v]?.point_forecast ?? null,
    ml: ml252Map[v]?.point_forecast ?? null,
    bvar: bv252Map[v]?.point_forecast ?? null,
    focus: base252Map[v]?.focus_median_ref ?? null,
  }));
  BRMM.createInteractiveTable('model-summary-table', {
    rows: summaryRows,
    pageSize: 10,
    columns: [
      { key: 'var_name', label: 'Variável' },
      { key: 'regra', label: 'Regra (Base)', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'ml', label: 'ML (Ridge)', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'bvar', label: 'BVAR', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'focus', label: 'Focus Ref.', numeric: true, render: (v) => BRMM.fmtNum(v) },
    ],
  });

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

  const bvRows = bvarForecasts.map((b) => {
    const rb = baseMap[`${b.target_variable}|${b.horizon_du}`];
    return {
      ...b,
      rule_base: rb ? rb.point_forecast : null,
      sys_text: (b.system_vars || []).join(', '),
    };
  });
  BRMM.createInteractiveTable('bvar-table-wrap', {
    rows: bvRows,
    exportBtnId: 'bvar-export',
    csvName: 'previsoes_bvar.csv',
    columns: [
      { key: 'target_variable', label: 'Variável', render: (v) => labels[v] || v },
      { key: 'horizon_du', label: 'DU', numeric: true },
      { key: 'target_date', label: 'Data-Alvo' },
      { key: 'rule_base', label: 'Regra (Base)', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'point_forecast', label: 'BVAR', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'lower_80', label: 'Inf. 80%', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'upper_80', label: 'Sup. 80%', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'lower_95', label: 'Inf. 95%', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'upper_95', label: 'Sup. 95%', numeric: true, render: (v) => BRMM.fmtNum(v) },
      { key: 'lambda_tightness', label: 'λ Prior', numeric: true, render: (v) => BRMM.fmtNum(v, 2) },
      { key: 'lags', label: 'Lags', numeric: true },
      { key: 'train_n', label: 'Treino (m)', numeric: true },
      { key: 'cv_rmse_std', label: 'RMSE Pad. CV', numeric: true, render: (v) => BRMM.fmtNum(v, 3) },
      { key: 'n_draws', label: 'Draws MC', numeric: true },
      { key: 'sys_text', label: 'Variáveis no Sistema' },
    ],
  });

  const base252 = forecasts.filter((f) => f.horizon_du === 252 && f.scenario === 'base');
  document.getElementById('triggers-list').innerHTML = base252.map((f) => `
    <div class="trigger-box">
      <h3>${labels[f.target_variable] || f.target_variable}</h3>
      <ul>${(f.triggers || []).map((t) => `<li>${t}</li>`).join('')}</ul>
    </div>`).join('');
});
