document.addEventListener('DOMContentLoaded', async () => {
  const buttons = document.querySelectorAll('.tab-btn');
  const panels = document.querySelectorAll('.tab-panel');
  const activateTab = (target) => {
    const matched = [...buttons].some((b) => b.getAttribute('data-tab') === target);
    if (!matched) return;
    buttons.forEach((b) => b.classList.toggle('active', b.getAttribute('data-tab') === target));
    panels.forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));
    setTimeout(() => window.dispatchEvent(new Event('resize')), 50);
  };
  buttons.forEach((btn) => {
    btn.addEventListener('click', () => activateTab(btn.getAttribute('data-tab')));
  });
  if (window.location.hash) {
    activateTab(window.location.hash.replace(/^#/, ''));
  }

  const data = await BRMM.fetchJson('data/indicadores.json');
  const monthly = data.monthly || [];
  const daily = data.daily || [];
  const months = monthly.map((r) => r.ref_month);
  const dates = daily.map((r) => r.ref_date);
  const beFreqSel = document.getElementById('be-freq-select');
  const embiFreqSel = document.getElementById('embi-freq-select');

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

  const dualAxisOpt = (xData, series, leftName, rightName) => {
    const p = BRMM.themePalette();
    return {
      ...lineOpt(xData, series),
      grid: { left: 52, right: 52, top: 38, bottom: 52 },
      yAxis: [
        { type: 'value', name: leftName, scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
        { type: 'value', name: rightName, scale: true, axisLabel: { color: p.muted }, splitLine: { show: false } },
      ],
    };
  };

  const renderEmbiSpread = () => {
    const el = document.getElementById('chart-embi-spread');
    if (!el) return;
    const p = BRMM.themePalette();
    const mode = embiFreqSel ? embiFreqSel.value : 'monthly';
    const src = mode === 'daily' ? daily : monthly;
    const xKey = mode === 'daily' ? 'ref_date' : 'ref_month';
    const hasAny = src.some((r) => (
      (r.embi_brasil !== null && r.embi_brasil !== undefined)
      || (r.tesouro_br_us_spread_5y !== null && r.tesouro_br_us_spread_5y !== undefined)
      || (r.tesouro_ipca_5y !== null && r.tesouro_ipca_5y !== undefined)
    ));
    if (!hasAny) {
      if (typeof window.echarts !== 'undefined') {
        const existing = window.echarts.getInstanceByDom(el);
        if (existing) existing.dispose();
      }
      el.innerHTML = '<div class="chart-error">Aguardando coleta do Risco-País (Ipeadata / Proxy FRED) e curva do Tesouro Direto.</div>';
      return;
    }
    el.innerHTML = '';
    const xVals = src.map((r) => r[xKey]);
    const hasProxy = src.some((r) => r.embi_is_proxy === 1 && r.embi_brasil !== null && r.embi_brasil !== undefined);
    const hasOfficial = src.some((r) => r.embi_is_proxy !== 1 && r.embi_brasil !== null && r.embi_brasil !== undefined);
    const embiSeries = [];
    if (hasOfficial) {
      embiSeries.push({
        name: hasProxy ? 'EMBI+ Brasil (oficial até 07/2024, bps)' : 'EMBI+ Brasil (bps)',
        type: 'line',
        yAxisIndex: 0,
        data: src.map((r) => (r.embi_is_proxy === 1 ? null : r.embi_brasil)),
        showSymbol: false,
        lineStyle: { color: p.err, width: 2.2 },
      });
    }
    if (hasProxy) {
      embiSeries.push({
        name: 'Risco-País Proxy FRED (EM OAS + VXEWZ, bps)',
        type: 'line',
        yAxisIndex: 0,
        data: src.map((r, i) => {
          if (r.embi_is_proxy === 1) return r.embi_brasil;
          if (i + 1 < src.length && src[i + 1].embi_is_proxy === 1 && r.embi_brasil !== null && r.embi_brasil !== undefined) {
            return r.embi_brasil;
          }
          return null;
        }),
        showSymbol: false,
        lineStyle: { color: p.err, width: 2.2, type: [5, 3] },
      });
    }
    embiSeries.push(
      { name: 'Spread BR–EUA 5a (Pre 5a − UST 5Y, p.p.)', type: 'line', yAxisIndex: 1, data: src.map((r) => r.tesouro_br_us_spread_5y), showSymbol: false, lineStyle: { color: p.primary, width: 1.8 } },
      { name: 'Tesouro IPCA+ 5a (% a.a.)', type: 'line', yAxisIndex: 1, data: src.map((r) => r.tesouro_ipca_5y), showSymbol: false, lineStyle: { color: p.warn, width: 1.6, type: 'dashed' } },
    );
    BRMM.createChart('chart-embi-spread')?.setOption(dualAxisOpt(xVals, embiSeries, 'bps', 'p.p. / %'));
  };

  const renderAll = () => {
    const p = BRMM.themePalette();

    BRMM.createChart('chart-ipca-nucleos')?.setOption(lineOpt(months, [
      { name: 'IPCA 12m', type: 'line', data: monthly.map((r) => r.ipca_12m), smooth: true, lineStyle: { color: p.primary, width: 2.2 }, showSymbol: false },
      { name: 'Média Núcleos (12m est.)', type: 'line', data: monthly.map((r) => r.cores_mean_12m_est), smooth: true, lineStyle: { color: p.warn, width: 1.8, type: 'dashed' }, showSymbol: false },
    ]));

    renderBreakeven();

    BRMM.createChart('chart-ipca-servicos')?.setOption(lineOpt(months, [
      { name: 'IPCA-15 (% m/m)', type: 'line', data: monthly.map((r) => r.ipca_15), showSymbol: false, lineStyle: { color: p.primary, width: 2 } },
      { name: 'Serviços Subjacentes (% m/m)', type: 'line', data: monthly.map((r) => r.ipca_servicos_sub), showSymbol: false, lineStyle: { color: p.err, width: 2 } },
      { name: 'Média Núcleos (% m/m)', type: 'line', data: monthly.map((r) => r.cores_mean), showSymbol: false, lineStyle: { color: p.warn, width: 1.6, type: 'dashed' } },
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

    renderEmbiSpread();

    BRMM.createChart('chart-ibcbr')?.setOption(dualAxisOpt(months, [
      { name: 'IBC-Br dessaz.', type: 'line', yAxisIndex: 0, data: monthly.map((r) => r.ibcbr_sa), showSymbol: false, lineStyle: { color: p.primary, width: 2 } },
      { name: 'IBC-Br YoY (%)', type: 'bar', yAxisIndex: 1, data: monthly.map((r) => r.ibcbr_yoy), itemStyle: { color: p.ok, opacity: 0.45 } },
    ], 'Índice', 'YoY %'));
    BRMM.createChart('chart-dbgg')?.setOption(lineOpt(months, [
      { name: 'DBGG / PIB (%)', type: 'line', data: monthly.map((r) => r.dbgg_pib), showSymbol: false, lineStyle: { color: p.err, width: 2 } },
      { name: 'Focus DBGG/PIB (ano atual)', type: 'line', data: monthly.map((r) => r.focus_dbgg_y0), showSymbol: false, lineStyle: { color: p.warn, width: 1.6, type: 'dashed' } },
    ]));
    BRMM.createChart('chart-atividade-setores')?.setOption(dualAxisOpt(months, [
      { name: 'Indústria PIM-PF YoY (%)', type: 'line', yAxisIndex: 0, data: monthly.map((r) => r.pim_yoy), showSymbol: false, lineStyle: { color: p.primary, width: 2 } },
      { name: 'Varejo PMC YoY (%)', type: 'line', yAxisIndex: 0, data: monthly.map((r) => r.pmc_yoy), showSymbol: false, lineStyle: { color: p.ok, width: 1.8 } },
      { name: 'Desocupação PNAD (%)', type: 'line', yAxisIndex: 1, data: monthly.map((r) => r.desocupacao_pnad), showSymbol: false, lineStyle: { color: p.err, width: 1.6, type: 'dashed' } },
    ], 'YoY %', '%'));
    BRMM.createChart('chart-fiscal-primario')?.setOption(lineOpt(months, [
      {
        name: 'Primário 12m (% PIB, −NFSP)',
        type: 'bar',
        data: monthly.map((r) => (r.nfsp_primario_pib !== null && r.nfsp_primario_pib !== undefined ? Number((-r.nfsp_primario_pib).toFixed(2)) : null)),
        itemStyle: { color: (par) => (par.value !== null && par.value < 0 ? p.err : p.ok) },
      },
      { name: 'Focus Primário (ano atual)', type: 'line', data: monthly.map((r) => r.focus_primario_y0), showSymbol: false, lineStyle: { color: p.warn, width: 1.8, type: 'dashed' } },
    ]));
    BRMM.createChart('chart-balanca')?.setOption(lineOpt(months, [
      { name: 'Balança 12m (US$ mi)', type: 'bar', data: monthly.map((r) => r.balanca_12m), itemStyle: { color: p.ok } },
    ]));
    BRMM.createChart('chart-ptax')?.setOption(lineOpt(dates, [
      { name: 'PTAX (R$/US$)', type: 'line', data: daily.map((r) => r.ptax_venda), showSymbol: false, lineStyle: { color: p.primary, width: 1.8 } },
    ]));
    BRMM.createChart('chart-externo-br')?.setOption(dualAxisOpt(months, [
      { name: 'Conta Corrente 12m (% PIB)', type: 'line', yAxisIndex: 0, data: monthly.map((r) => r.conta_corrente_pib), showSymbol: false, lineStyle: { color: p.primary, width: 2 } },
      {
        name: 'Reservas Internacionais (US$ bi)',
        type: 'line',
        yAxisIndex: 1,
        data: monthly.map((r) => (r.reservas_int !== null && r.reservas_int !== undefined ? Number((r.reservas_int / 1000).toFixed(1)) : null)),
        showSymbol: false,
        lineStyle: { color: p.ok, width: 1.8, type: 'dashed' },
      },
    ], '% PIB', 'US$ bi'));
    BRMM.createChart('chart-icbr')?.setOption(dualAxisOpt(months, [
      { name: 'IC-Br (BRL)', type: 'line', yAxisIndex: 0, data: monthly.map((r) => r.ic_br), showSymbol: false, lineStyle: { color: p.warn, width: 2 } },
      { name: 'IC-Br YoY (%)', type: 'bar', yAxisIndex: 1, data: monthly.map((r) => r.ic_br_yoy), itemStyle: { color: p.primary, opacity: 0.45 } },
    ], 'Índice', 'YoY %'));
    BRMM.createChart('chart-global-rates')?.setOption(lineOpt(dates, [
      { name: 'Treasury 10Y', type: 'line', data: daily.map((r) => r.dgs10), showSymbol: false },
      { name: 'Spread 10Y-2Y', type: 'line', data: daily.map((r) => r.t10y2y), showSymbol: false },
      { name: 'VIX', type: 'line', data: daily.map((r) => r.vix), showSymbol: false },
    ]));
    BRMM.createChart('chart-global-fx')?.setOption(lineOpt(dates, [
      { name: 'Dólar Global', type: 'line', data: daily.map((r) => r.dtwexbgs), showSymbol: false },
      { name: 'Brent (US$)', type: 'line', data: daily.map((r) => r.brent_spot), showSymbol: false },
    ]));
    BRMM.createChart('chart-fci-credito')?.setOption(dualAxisOpt(months, [
      { name: 'NFCI (Fed Chicago)', type: 'line', yAxisIndex: 0, data: monthly.map((r) => r.nfci), showSymbol: false, lineStyle: { color: p.primary, width: 2 } },
      { name: 'Global FCI (z)', type: 'line', yAxisIndex: 0, data: monthly.map((r) => r.global_fci), showSymbol: false, lineStyle: { color: p.neutral, width: 1.5, type: 'dashed' } },
      { name: 'High Yield EUA (p.p.)', type: 'line', yAxisIndex: 1, data: monthly.map((r) => r.hy_spread), showSymbol: false, lineStyle: { color: p.err, width: 1.8 } },
      { name: 'Crédito IG EUA (p.p.)', type: 'line', yAxisIndex: 1, data: monthly.map((r) => r.ig_spread), showSymbol: false, lineStyle: { color: p.warn, width: 1.6 } },
    ], 'FCI / z', 'p.p.'));

    const b100 = data.asset_base100 || { dates: [], series: {} };
    const bSeries = Object.entries(b100.series || {}).map(([name, vals]) => ({
      name: name.toUpperCase(),
      type: 'line',
      showSymbol: false,
      data: vals,
    }));
    BRMM.createChart('chart-base100')?.setOption(lineOpt(b100.dates, bSeries));

    // ---- Aba EUA, Global, Ouro & Agro ----
    const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const extGrid = document.getElementById('ext-scores-grid');
    const extScores = data.external_scores || [];
    if (extGrid) {
      const riskUpIds = new Set(['us_inflation_score', 'gold_demand_score']);
      extGrid.innerHTML = extScores.map((s, idx) => {
        const align = idx === 0 ? 'info-tip-left' : idx === extScores.length - 1 ? 'info-tip-right' : '';
        const isRiskUp = riskUpIds.has(s.id);
        const cls = s.value === null || s.value === undefined ? ''
          : s.value >= 0.6 ? (isRiskUp ? 'sig-warn' : 'sig-ok')
          : s.value <= -0.6 ? (isRiskUp ? 'sig-ok' : 'sig-err')
          : '';
        return `
          <div class="kpi-card">
            <div class="kpi-label-row">
              <div class="kpi-label">${escHtml(s.label_pt)}</div>
              <button type="button" class="info-tip ${align}" aria-label="Explicação ${escHtml(s.label_pt)}">i
                <span class="info-tip-box">${escHtml(s.tooltip_pt)}</span>
              </button>
            </div>
            <div class="kpi-value ${cls}">${BRMM.fmtNum(s.value, 2)}</div>
            <div class="kpi-delta">${escHtml(s.reading)}${s.ref_month ? ` · ${escHtml(s.ref_month)}` : ''}</div>
            ${BRMM.renderSparklineSvg(s.sparkline || [], p.primary)}
          </div>`;
      }).join('') || '<p class="page-meta">Execute a coleta (skip_ingest: false) para popular as séries externas.</p>';
    }

    BRMM.createChart('chart-us-inflation')?.setOption(lineOpt(months, [
      { name: 'CPI EUA YoY (%)', type: 'line', data: monthly.map((r) => r.us_cpi_yoy), showSymbol: false, lineStyle: { color: p.err, width: 2 } },
      { name: 'Core PCE YoY (%)', type: 'line', data: monthly.map((r) => r.us_core_pce_yoy), showSymbol: false, lineStyle: { color: p.primary, width: 2 } },
      { name: 'Breakeven 5Y (%)', type: 'line', data: monthly.map((r) => r.t5yie), showSymbol: false, lineStyle: { color: p.warn, width: 1.6, type: 'dashed' } },
      { name: 'TIPS Real 10Y (%)', type: 'line', data: monthly.map((r) => r.dfii10), showSymbol: false, lineStyle: { color: p.ok, width: 1.6 } },
    ]));

    BRMM.createChart('chart-us-activity')?.setOption(dualAxisOpt(months, [
      { name: 'Prod. Industrial YoY (%)', type: 'line', yAxisIndex: 0, data: monthly.map((r) => r.us_indpro_yoy), showSymbol: false, lineStyle: { color: p.primary, width: 2 } },
      { name: 'Varejo ex-Auto YoY (%)', type: 'line', yAxisIndex: 0, data: monthly.map((r) => r.us_retail_yoy), showSymbol: false, lineStyle: { color: p.ok, width: 1.6 } },
      { name: 'Desemprego (%)', type: 'line', yAxisIndex: 1, data: monthly.map((r) => r.us_unrate), showSymbol: false, lineStyle: { color: p.err, width: 1.6, type: 'dashed' } },
    ], 'YoY %', '%'));

    BRMM.createChart('chart-global-macro')?.setOption(dualAxisOpt(months, [
      { name: 'HICP Zona do Euro YoY (%)', type: 'line', yAxisIndex: 0, data: monthly.map((r) => r.ez_hicp_yoy), showSymbol: false, lineStyle: { color: p.primary, width: 2 } },
      { name: 'CPI China YoY (%)', type: 'line', yAxisIndex: 0, data: monthly.map((r) => r.cn_cpi_yoy), showSymbol: false, lineStyle: { color: p.warn, width: 1.8 } },
      { name: 'High Yield Spread (p.p.)', type: 'line', yAxisIndex: 1, data: monthly.map((r) => r.hy_spread), showSymbol: false, lineStyle: { color: p.err, width: 1.5, type: 'dashed' } },
    ], 'YoY %', 'p.p.'));

    BRMM.createChart('chart-copper-gold')?.setOption(dualAxisOpt(dates, [
      { name: 'Cobre/Ouro (×100)', type: 'line', yAxisIndex: 0, data: daily.map((r) => r.copper_gold_ratio), showSymbol: false, lineStyle: { color: p.primary, width: 2 } },
      { name: 'Ouro/Prata', type: 'line', yAxisIndex: 1, data: daily.map((r) => r.gold_silver_ratio), showSymbol: false, lineStyle: { color: p.warn, width: 1.8 } },
    ], 'Cu/Au', 'Au/Ag'));

    BRMM.createChart('chart-gold-drivers')?.setOption(dualAxisOpt(dates, [
      { name: 'Ouro Futuros (US$/oz)', type: 'line', yAxisIndex: 0, data: daily.map((r) => r.gold_fut), showSymbol: false, lineStyle: { color: p.warn, width: 2 } },
      { name: 'GLD (US$)', type: 'line', yAxisIndex: 0, data: daily.map((r) => r.gld), showSymbol: false, lineStyle: { color: p.neutral, width: 1.4, type: 'dotted' } },
      { name: 'TIPS Real 10Y (%)', type: 'line', yAxisIndex: 1, data: daily.map((r) => r.dfii10), showSymbol: false, lineStyle: { color: p.primary, width: 1.7 } },
    ], 'US$', '%'));

    BRMM.createChart('chart-comm-indices')?.setOption(lineOpt(months, [
      { name: 'Commodities Total FMI YoY (%)', type: 'line', data: monthly.map((r) => r.imf_comm_all_yoy), showSymbol: false, lineStyle: { color: p.primary, width: 2 } },
      { name: 'Cobre FMI YoY (%)', type: 'line', data: monthly.map((r) => r.imf_copper_yoy), showSymbol: false, lineStyle: { color: p.warn, width: 1.6 } },
      { name: 'Minério Ferro FMI YoY (%)', type: 'line', data: monthly.map((r) => r.imf_iron_ore_yoy), showSymbol: false, lineStyle: { color: p.err, width: 1.6 } },
      { name: 'Alimentos/Agro FMI YoY (%)', type: 'line', data: monthly.map((r) => r.imf_food_yoy), showSymbol: false, lineStyle: { color: p.ok, width: 1.8 } },
    ]));

    const extLabelMap = {
      gold_fut: 'Ouro',
      silver_fut: 'Prata',
      copper_fut: 'Cobre',
      dbc: 'DBC (Amplo)',
      dba: 'DBA (Agro)',
      soy_fut: 'Soja',
      corn_fut: 'Milho',
      coffee_fut: 'Café',
      sugar_fut: 'Açúcar',
      fxi: 'FXI (China)',
      ezu: 'EZU (Euro)',
      eem: 'EEM (EM)',
      emb: 'EMB (Dívida EM)',
      qqq: 'QQQ (Nasdaq-100)',
      vt: 'VT (Ações Globais)',
    };
    const eb100 = data.externo_base100 || { dates: [], series: {} };
    const ebSeries = Object.entries(eb100.series || {}).map(([name, vals]) => ({
      name: extLabelMap[name] || name.toUpperCase(),
      type: 'line',
      showSymbol: false,
      data: vals,
    }));
    BRMM.createChart('chart-agri-futures')?.setOption(lineOpt(eb100.dates, ebSeries));

    BRMM.createChart('chart-ext-scores')?.setOption(lineOpt(months, [
      { name: 'Crescimento EUA', type: 'line', data: monthly.map((r) => r.us_growth_score), showSymbol: false, lineStyle: { width: 1.8 } },
      { name: 'Inflação EUA', type: 'line', data: monthly.map((r) => r.us_inflation_score), showSymbol: false, lineStyle: { width: 1.8 } },
      { name: 'Demanda Global', type: 'line', data: monthly.map((r) => r.global_demand_score), showSymbol: false, lineStyle: { width: 2 } },
      { name: 'Demanda Ouro', type: 'line', data: monthly.map((r) => r.gold_demand_score), showSymbol: false, lineStyle: { width: 1.8, type: 'dashed' } },
      { name: 'Demanda Agrária', type: 'line', data: monthly.map((r) => r.agri_demand_score), showSymbol: false, lineStyle: { width: 1.8 } },
    ]));
  };

  const renderBreakeven = () => {
    const el = document.getElementById('chart-inflacao-implicita');
    if (!el) return;
    const mode = beFreqSel ? beFreqSel.value : 'monthly';
    const src = mode === 'daily' ? daily : monthly;
    const firstIdx = src.findIndex((r) => (r.tesouro_be_2y !== null && r.tesouro_be_2y !== undefined) || (r.tesouro_be_5y !== null && r.tesouro_be_5y !== undefined));
    if (firstIdx < 0) {
      if (typeof window.echarts !== 'undefined') {
        const existing = window.echarts.getInstanceByDom(el);
        if (existing) existing.dispose();
      }
      el.innerHTML = '<div class="chart-error">Sem histórico de inflação implícita do Tesouro Direto disponível (execute a coleta com skip_ingest: false).</div>';
      return;
    }
    el.innerHTML = '';
    const slice = src.slice(firstIdx);
    BRMM.createChart('chart-inflacao-implicita')?.setOption(
      BRMM.buildBreakevenChartOption(slice, {
        xKey: mode === 'daily' ? 'ref_date' : 'ref_month',
        includeIpca: mode === 'monthly',
      }),
    );
  };

  if (beFreqSel) beFreqSel.addEventListener('change', renderBreakeven);
  if (embiFreqSel) embiFreqSel.addEventListener('change', renderEmbiSpread);
  renderAll();
  document.addEventListener('brmm:themechange', renderAll);
});
