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

  // ---- Sinais da Curva do Tesouro Direto ----
  const tdSignals = data.tesouro_curve_signals || [];
  const tdSubEl = document.getElementById('td-curve-signals-sub');
  const tdTableEl = document.getElementById('td-curve-signals-table');
  const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  if (tdTableEl) {
    if (!tdSignals.length) {
      tdTableEl.innerHTML = '<div class="chart-error">Aguardando série histórica do Tesouro Direto (execute coleta com skip_ingest: false).</div>';
    } else {
      const refMonths = tdSignals.map((s) => s.ref_month).filter(Boolean).sort();
      if (tdSubEl && refMonths.length) {
        tdSubEl.textContent = `Sinais causais que alimentam o modelo de Regra e o ML (Ridge) · ref. ${refMonths[refMonths.length - 1]}.`;
      }
      BRMM.createInteractiveTable('td-curve-signals-table', {
        rows: tdSignals,
        pageSize: 10,
        columns: [
          {
            key: 'label_pt',
            label: 'Sinal da Curva',
            render: (v, r) => `${escHtml(v)}${r.tooltip_pt ? `<div class="panel-sub" style="margin-top:2px;font-size:0.75rem;">${escHtml(r.tooltip_pt)}</div>` : ''}`,
          },
          { key: 'ref_month', label: 'Ref.' },
          { key: 'value', label: 'Valor', numeric: true, render: (v, r) => (v === null || v === undefined ? '—' : `${BRMM.fmtNum(v, 2)} ${escHtml(r.unit || '')}`) },
          { key: 'reading', label: 'Leitura', render: (v) => escHtml(v || '—') },
        ],
      });
    }
  }

  // ---- Panorama Global, Recessão EUA & Inferências para Portfólio Global ----
  const go = data.global_outlook || {};
  const rec = go.us_recession || {};
  const greg = go.global_regime || {};
  const snap = go.snapshot || {};
  const gScens = go.global_scenarios || [];
  const gAssets = go.asset_inferences || [];
  const gCorr = go.correlation || { labels: [], matrix: [], n_months: 0 };

  const metaEl = document.getElementById('cenarios-meta');
  if (metaEl && rec.available && greg.label) {
    metaEl.textContent += ` · Regime EUA: ${greg.label} · Recessão EUA 12m: ${BRMM.fmtNum(rec.prob_pct, 1)}%`;
  }

  const recProbEl = document.getElementById('cen-rec-prob');
  const recLvlEl = document.getElementById('cen-rec-level');
  const recSumEl = document.getElementById('cen-rec-summary');
  if (rec.available && rec.prob_pct !== null && rec.prob_pct !== undefined) {
    if (recProbEl) {
      recProbEl.textContent = `${BRMM.fmtNum(rec.prob_pct, 1)}%`;
      recProbEl.className = `recession-prob ${rec.signal_class || ''}`;
    }
    if (recLvlEl) {
      recLvlEl.textContent = `Risco ${rec.risk_level || '—'}${rec.ref_month ? ` · ref. ${rec.ref_month}` : ''}${rec.weight_coverage_pct ? ` · cob. ${BRMM.fmtNum(rec.weight_coverage_pct, 0)}%` : ''}`;
    }
    if (recSumEl) recSumEl.textContent = rec.summary || '';
  } else {
    if (recProbEl) recProbEl.textContent = '—';
    if (recLvlEl) recLvlEl.textContent = 'Aguardando coleta externa';
    if (recSumEl) recSumEl.textContent = rec.summary || 'Execute o workflow com skip_ingest: false para coletar séries EUA/globais.';
  }

  const usRegEl = document.getElementById('cen-us-regime');
  const fedEl = document.getElementById('cen-fed-reading');
  const snapList = document.getElementById('cen-global-snap-list');
  if (usRegEl) usRegEl.textContent = greg.label || 'Indefinido';
  if (fedEl) fedEl.textContent = snap.fed_reading || '—';
  if (snapList) {
    const items = [
      ['CPI / Core PCE EUA', `${BRMM.fmtNum(snap.us_cpi_yoy, 1)}% / ${BRMM.fmtNum(snap.us_core_pce_yoy, 1)}%`],
      ['Fed Funds / Juro Real', `${BRMM.fmtNum(snap.fedfunds, 2)}% / ${BRMM.fmtNum(snap.us_real_policy, 2)} p.p.`],
      ['TIPS 10Y / Breakeven 5Y', `${BRMM.fmtNum(snap.dfii10, 2)}% / ${BRMM.fmtNum(snap.t5yie, 2)}%`],
      ['Curva 10Y−2Y / HY Spread', `${BRMM.fmtNum(snap.t10y2y, 2)} / ${BRMM.fmtNum(snap.hy_spread, 2)} p.p.`],
      ['HICP Euro / CPI China', `${BRMM.fmtNum(snap.ez_hicp_yoy, 1)}% / ${BRMM.fmtNum(snap.cn_cpi_yoy, 1)}%`],
    ];
    snapList.innerHTML = items.map(([k, v]) => `<li><span class="kpi-label">${escHtml(k)}</span><strong>${escHtml(v)}</strong></li>`).join('');
  }

  const gScEl = document.getElementById('cen-global-scenarios');
  if (gScEl) {
    gScEl.innerHTML = gScens.map((sc) => {
      const cls = sc.id === 'recessao_eua' ? 'is-rec' : sc.id === 'pouso_suave' ? 'is-soft' : '';
      return `
        <div>
          <div class="scenario-head" style="font-size:0.83rem;">
            <span>${escHtml(sc.label)}</span>
            <span>${BRMM.fmtNum(sc.probability_pct, 1)}%</span>
          </div>
          <div class="global-bar-track"><div class="global-bar-fill ${cls}" style="width:${Math.min(100, Math.max(0, sc.probability_pct || 0))}%;"></div></div>
        </div>`;
    }).join('');
  }

  const renderGlobalCharts = () => {
    const p = BRMM.themePalette();

    // 1. Histórico Recessão EUA
    const recHist = rec.history || [];
    const recChart = BRMM.createChart('chart-us-recession-hist');
    if (recChart) {
      if (!recHist.length) {
        document.getElementById('chart-us-recession-hist').innerHTML = '<div class="chart-error">Sem histórico externo suficiente (execute coleta com skip_ingest: false).</div>';
      } else {
        recChart.setOption({
          backgroundColor: 'transparent',
          tooltip: {
            trigger: 'axis',
            formatter: (params) => {
              const i = params[0]?.dataIndex ?? 0;
              const row = recHist[i] || {};
              return [
                `<strong>${escHtml(row.ref_month)}</strong>`,
                `Prob. Recessão 12m: <strong>${BRMM.fmtNum(row.prob_pct, 1)}%</strong>`,
                `Curva 10Y−2Y: ${BRMM.fmtNum(row.t10y2y, 2)} p.p.`,
                `Regra de Sahm: ${BRMM.fmtNum(row.sahm, 2)} p.p.`,
                `HY Spread: ${BRMM.fmtNum(row.hy_spread, 2)} p.p.`,
              ].join('<br/>');
            },
          },
          grid: { left: 48, right: 24, top: 24, bottom: 48 },
          xAxis: { type: 'category', data: recHist.map((h) => h.ref_month), axisLabel: { color: p.muted } },
          yAxis: { type: 'value', min: 0, max: 90, axisLabel: { color: p.muted, formatter: '{value}%' }, splitLine: { lineStyle: { color: p.grid } } },
          dataZoom: [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 8 }],
          series: [{
            name: 'Prob. Recessão EUA (%)',
            type: 'line',
            smooth: true,
            showSymbol: false,
            data: recHist.map((h) => h.prob_pct),
            lineStyle: { color: p.err, width: 2.2 },
            areaStyle: { color: BRMM.hexToRgba(p.err, 0.14) },
            markLine: {
              silent: true,
              symbol: 'none',
              lineStyle: { type: 'dashed', color: p.muted, width: 1 },
              data: [
                { yAxis: 20, label: { formatter: '20% Mod.', color: p.muted } },
                { yAxis: 35, label: { formatter: '35% Elev.', color: p.warn } },
                { yAxis: 55, label: { formatter: '55% Alto', color: p.err } },
              ],
            },
          }],
        });
      }
    }

    // 2. Decomposição dos Drivers da Recessão
    const comps = (rec.components || []).filter((c) => c.active);
    const drvChart = BRMM.createChart('chart-us-recession-drivers');
    if (drvChart) {
      if (!comps.length) {
        document.getElementById('chart-us-recession-drivers').innerHTML = '<div class="chart-error">Drivers externos ainda não coletados.</div>';
      } else {
        drvChart.setOption({
          backgroundColor: 'transparent',
          tooltip: {
            trigger: 'axis',
            axisPointer: { type: 'shadow' },
            formatter: (params) => {
              const i = params[0]?.dataIndex ?? 0;
              const c = comps[i] || {};
              return `<strong>${escHtml(c.label)}</strong><br/>Sinal: <strong>${BRMM.fmtNum(c.signal_prob_pct, 1)}%</strong><br/>Valor atual: ${BRMM.fmtNum(c.raw_value, 2)} ${escHtml(c.unit)}<br/>Peso base: ${BRMM.fmtNum(c.weight_pct, 0)}%`;
            },
          },
          grid: { left: 165, right: 28, top: 18, bottom: 28 },
          xAxis: { type: 'value', min: 0, max: 100, axisLabel: { color: p.muted, formatter: '{value}%' }, splitLine: { lineStyle: { color: p.grid } } },
          yAxis: { type: 'category', data: comps.map((c) => `${c.label} (${c.weight_pct}%)`), axisLabel: { color: p.muted } },
          series: [{
            type: 'bar',
            barWidth: 18,
            data: comps.map((c) => ({
              value: c.signal_prob_pct,
              itemStyle: { color: c.signal_prob_pct >= 55 ? p.err : c.signal_prob_pct >= 30 ? p.warn : p.ok },
            })),
          }],
        });
      }
    }

    // 3. Quadrante EUA
    const usTraj = greg.trajectory || [];
    const usQChart = BRMM.createChart('chart-us-regime');
    if (usQChart) {
      if (!usTraj.length) {
        document.getElementById('chart-us-regime').innerHTML = '<div class="chart-error">Sem histórico suficiente dos scores EUA.</div>';
      } else {
        const pts = usTraj.map((r) => [r.growth_score, r.inflation_score, r.ref_month, r.regime_label]);
        usQChart.setOption({
          backgroundColor: 'transparent',
          tooltip: {
            trigger: 'item',
            formatter: (par) => `${escHtml(par.value[2])}<br/>${escHtml(par.value[3])}<br/>Cresc. EUA: ${BRMM.fmtNum(par.value[0])} · Infl. EUA: ${BRMM.fmtNum(par.value[1])}`,
          },
          grid: { left: 48, right: 24, top: 24, bottom: 40 },
          xAxis: { name: 'Crescimento EUA (z)', nameLocation: 'middle', nameGap: 24, min: -2.5, max: 2.5, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
          yAxis: { name: 'Inflação EUA (z)', min: -2.5, max: 2.5, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
          series: [{
            type: 'line',
            data: pts,
            smooth: true,
            symbolSize: (_, idx) => (idx.dataIndex === pts.length - 1 ? 13 : 6),
            lineStyle: { color: p.primary, width: 2 },
            itemStyle: { color: (par) => (par.dataIndex === pts.length - 1 ? p.err : p.primary) },
            markLine: { silent: true, lineStyle: { color: p.muted, type: 'dashed' }, data: [{ xAxis: 0 }, { yAxis: 0 }] },
          }],
        });
      }
    }

    // 4. Matriz de Correlação Global × Brasil
    const corrSub = document.getElementById('global-corr-sub');
    if (corrSub && gCorr.n_months) {
      corrSub.textContent = `Amostra: ${gCorr.n_months} meses de retornos simultâneos`;
    }
    const corrChart = BRMM.createChart('chart-global-corr');
    if (corrChart) {
      const cLabels = gCorr.labels || [];
      if (cLabels.length < 3) {
        document.getElementById('chart-global-corr').innerHTML = '<div class="chart-error">Amostra insuficiente para correlação global.</div>';
      } else {
        const heatData = [];
        for (let i = 0; i < cLabels.length; i += 1) {
          for (let j = 0; j < cLabels.length; j += 1) {
            const v = gCorr.matrix?.[i]?.[j];
            heatData.push([j, i, v === null || v === undefined ? '-' : Number(v.toFixed(2))]);
          }
        }
        corrChart.setOption({
          backgroundColor: 'transparent',
          tooltip: {
            position: 'top',
            formatter: (par) => `${escHtml(cLabels[par.value[1]])} × ${escHtml(cLabels[par.value[0]])}: <strong>${par.value[2]}</strong>`,
          },
          grid: { left: 96, right: 20, top: 14, bottom: 72 },
          xAxis: { type: 'category', data: cLabels, axisLabel: { color: p.muted, rotate: 30, fontSize: 10 } },
          yAxis: { type: 'category', data: cLabels, axisLabel: { color: p.muted, fontSize: 10 } },
          visualMap: { min: -1, max: 1, calculable: false, orient: 'horizontal', left: 'center', bottom: 4, itemWidth: 12, itemHeight: 110, textStyle: { color: p.muted }, inRange: { color: ['#b91c1c', '#f3f4f6', '#1e3a8a'] } },
          series: [{
            type: 'heatmap',
            data: heatData,
            label: { show: cLabels.length <= 9, fontSize: 9, color: '#111827' },
          }],
        });
      }
    }
  };
  renderGlobalCharts();
  document.addEventListener('brmm:themechange', renderGlobalCharts);

  BRMM.createInteractiveTable('global-assets-table', {
    rows: gAssets,
    pageSize: 10,
    exportBtnId: 'global-assets-export',
    csvName: 'inferencias_ativos_globais.csv',
    columns: [
      { key: 'label', label: 'Ativo / Classe' },
      { key: 'asset_class', label: 'Categoria' },
      { key: 'bias', label: 'Viés', render: (v, r) => `<span class="${r.bias_class || ''}">${escHtml(v)}</span>` },
      { key: 'score', label: 'Score (−2/+2)', numeric: true, render: (v) => BRMM.fmtNum(v, 2) },
      { key: 'ret_12m_pct', label: 'Ret. 12m Real.', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
      { key: 'vol_ann_pct', label: 'Vol. Anual.', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
      { key: 'exp_soft_pct', label: 'Pouso Suave', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
      { key: 'exp_base_pct', label: 'Base', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
      { key: 'exp_rec_pct', label: 'Recessão', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
      { key: 'exp_weighted_pct', label: 'E[R] Pond.', numeric: true, render: (v) => `<strong>${BRMM.fmtPct(v, 1)}</strong>` },
      { key: 'drivers', label: 'Principais Drivers' },
    ],
  });

  const gTrigEl = document.getElementById('global-triggers-list');
  if (gTrigEl) {
    gTrigEl.innerHTML = (go.triggers || []).map((gt) => `
      <div class="trigger-box">
        <h3>${escHtml(gt.title)}</h3>
        <ul>${(gt.items || []).map((it) => `<li>${escHtml(it)}</li>`).join('')}</ul>
      </div>`).join('');
  }
});
