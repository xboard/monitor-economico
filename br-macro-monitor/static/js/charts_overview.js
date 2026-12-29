document.addEventListener('DOMContentLoaded', async () => {
  try {
    const data = await BRMM.fetchJson('data/overview.json');
    const meta = data.meta || {};
    const lr = meta.latest_run || {};

    document.getElementById('overview-meta').textContent =
      `Atualizado em ${meta.generated_at || '—'} · Regime: ${lr.regime_label || '—'} · SQLite: ${BRMM.fmtNum(meta.db_size_mb, 2)} MB · Runs históricos: ${meta.total_runs || 0}`;
    document.getElementById('summary-30s').textContent = meta.summary_30s || '—';
    document.getElementById('changes-prev').textContent = lr.changes_from_prev || 'Primeira execução registrada.';

    // KPI Cards
    const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const primaryIds = [
      'selic_meta', 'real_rate_ex_ante', 'ipca_12m', 'cores_mean_12m_est', 'ptax_venda',
      'tesouro_be_2y', 'tesouro_be_5y', 'ibcbr_sa', 'dbgg_pib', 'bvsp',
    ];
    const kpiTips = {
      tesouro_be_2y: 'Inflação implícita de 2 anos (equação de Fisher entre Tesouro Prefixado 2a e IPCA+ 2a bullet). Incorpora expectativa de inflação + prêmio de risco.',
      tesouro_be_5y: 'Inflação implícita de 5 anos (equação de Fisher entre Tesouro Prefixado 5a e IPCA+ 5a bullet). Mede ancoragem inflacionária e prêmio fiscal de médio prazo.',
    };
    const kpis = data.kpis || [];
    const ordered = primaryIds.map((id) => kpis.find((k) => k.indicator_id === id)).filter(Boolean);
    const pal = BRMM.themePalette();
    document.getElementById('kpi-grid').innerHTML = ordered.map((k, idx) => {
      const tip = kpiTips[k.indicator_id];
      const align = idx % 5 === 0 ? 'info-tip-left' : idx % 5 === 4 ? 'info-tip-right' : '';
      const labelHtml = tip
        ? `<div class="kpi-label-row"><div class="kpi-label">${escHtml(k.label_pt)} · ${escHtml(k.unit)}</div><button type="button" class="info-tip ${align}" aria-label="Definição de ${escHtml(k.label_pt)}">i<span class="info-tip-box">${escHtml(tip)}</span></button></div>`
        : `<div class="kpi-label">${escHtml(k.label_pt)} · ${escHtml(k.unit)}</div>`;
      return `
      <div class="kpi-card">
        ${labelHtml}
        <div class="kpi-value">${BRMM.fmtNum(k.current_value, k.indicator_id === 'bvsp' ? 0 : 2)}</div>
        <div class="kpi-delta">Δ1m: ${BRMM.fmtNum(k.delta_1m, 2)} · Δ12m: ${BRMM.fmtNum(k.delta_12m, 2)}</div>
        ${BRMM.renderSparklineSvg(k.sparkline, pal.primary)}
      </div>`;
    }).join('');

    // External Scores Strip
    const extGrid = document.getElementById('ext-scores-band-grid');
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
              <button type="button" class="info-tip ${align}" aria-label="Definição de ${escHtml(s.label_pt)}">i
                <span class="info-tip-box">${escHtml(s.tooltip_pt)}</span>
              </button>
            </div>
            <div class="kpi-value ${cls}">${BRMM.fmtNum(s.value, 2)}</div>
            <div class="kpi-delta">${escHtml(s.reading)}${s.ref_month ? ` · ${escHtml(s.ref_month)}` : ''}</div>
            ${BRMM.renderSparklineSvg(s.sparkline || [], pal.primary)}
          </div>`;
      }).join('');
    }

    // US Recession 12m Banner
    const rec = data.us_recession || {};
    const greg = data.global_regime || {};
    const recProbEl = document.getElementById('ov-rec-prob');
    const recLvlEl = document.getElementById('ov-rec-level');
    const recSumEl = document.getElementById('ov-rec-summary');
    const recDrvEl = document.getElementById('ov-rec-drivers');
    const recRegEl = document.getElementById('ov-global-regime');
    const recSparkEl = document.getElementById('ov-rec-spark');
    if (recRegEl) recRegEl.textContent = `Regime EUA: ${greg.label || 'Indefinido'}`;
    if (rec.available && rec.prob_pct !== null && rec.prob_pct !== undefined) {
      const colorHex = rec.prob_pct >= 55 ? pal.err : rec.prob_pct >= 20 ? pal.warn : pal.ok;
      if (recProbEl) {
        recProbEl.textContent = `${BRMM.fmtNum(rec.prob_pct, 1)}%`;
        recProbEl.className = `recession-prob ${rec.signal_class || ''}`;
      }
      if (recLvlEl) recLvlEl.textContent = `Risco ${rec.risk_level || '—'}${rec.ref_month ? ` · ${rec.ref_month}` : ''}`;
      if (recSumEl) recSumEl.textContent = rec.summary || greg.summary || '—';
      const rm = rec.metrics || {};
      const drvParts = [];
      if (rm.t10y2y_pp !== null && rm.t10y2y_pp !== undefined) drvParts.push(`10Y−2Y: ${BRMM.fmtNum(rm.t10y2y_pp, 2)} p.p.`);
      if (rm.sahm_pp !== null && rm.sahm_pp !== undefined) drvParts.push(`Sahm: ${BRMM.fmtNum(rm.sahm_pp, 2)} p.p.`);
      if (rm.hy_spread_pp !== null && rm.hy_spread_pp !== undefined) drvParts.push(`HY: ${BRMM.fmtNum(rm.hy_spread_pp, 2)} p.p.`);
      if (recDrvEl) recDrvEl.textContent = drvParts.join(' · ');
      if (recSparkEl) recSparkEl.innerHTML = BRMM.renderSparklineSvg(rec.sparkline || [], colorHex);
    } else {
      if (recProbEl) recProbEl.textContent = '—';
      if (recLvlEl) recLvlEl.textContent = 'Sem dados externos';
      if (recSumEl) recSumEl.textContent = rec.summary || 'Execute a coleta (skip_ingest: false) para estimar o risco de recessão nos EUA.';
      if (recDrvEl) recDrvEl.textContent = '';
      if (recSparkEl) recSparkEl.innerHTML = '';
    }

    // Scenario Cards (252 DU)
    const scs = data.latest_scenarios || [];
    const scNames = ['pessimista', 'base', 'otimista'];
    document.getElementById('scenarios-cards').innerHTML = scNames.map((sc) => {
      const subset = scs.filter((r) => r.scenario === sc);
      if (!subset.length) return '';
      const prob = subset[0].probability * 100;
      const pick = (v) => {
        const x = subset.find((r) => r.target_variable === v);
        return x ? BRMM.fmtNum(x.point_forecast, v === 'bvsp' ? 0 : 2) : '—';
      };
      return `
        <div class="scenario-item">
          <div class="scenario-head"><span>Cenário ${sc.charAt(0).toUpperCase() + sc.slice(1)}</span><span>${BRMM.fmtNum(prob, 0)}%</span></div>
          <div class="scenario-metrics">IPCA: ${pick('ipca_12m')}% · Selic: ${pick('selic_meta')}% · PTAX: R$ ${pick('ptax_venda')} · Ibov: ${pick('bvsp')}</div>
        </div>`;
    }).join('');

    const renderRegimeChart = () => {
      const p = BRMM.themePalette();
      const chart = BRMM.createChart('chart-regime');
      if (!chart) return;
      const pts = (data.regime_trajectory || []).map((r) => [r.growth_score, r.inflation_score, r.ref_month, r.regime_label]);
      chart.setOption({
        backgroundColor: 'transparent',
        tooltip: {
          trigger: 'item',
          formatter: (par) => `${par.value[2]}<br/>Regime: ${par.value[3]}<br/>Cresc.: ${BRMM.fmtNum(par.value[0])} · Inflação: ${BRMM.fmtNum(par.value[1])}`,
        },
        grid: { left: 48, right: 24, top: 24, bottom: 40 },
        xAxis: { name: 'Crescimento (z)', nameLocation: 'middle', nameGap: 24, min: -2.5, max: 2.5, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
        yAxis: { name: 'Inflação (score)', min: -2.5, max: 2.5, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
        series: [{
          type: 'line',
          data: pts,
          smooth: true,
          symbolSize: (v, idx) => (idx.dataIndex === pts.length - 1 ? 14 : 7),
          lineStyle: { color: p.primary, width: 2 },
          itemStyle: { color: (par) => (par.dataIndex === pts.length - 1 ? p.err : p.primary) },
          markLine: { silent: true, lineStyle: { color: p.muted, type: 'dashed' }, data: [{ xAxis: 0 }, { yAxis: 0 }] },
        }],
      });
    };
    const renderBreakevenChart = () => {
      const p = BRMM.themePalette();
      const el = document.getElementById('chart-overview-breakeven');
      const hist = data.breakeven_history || [];
      if (!el) return;
      if (!hist.length) {
        el.innerHTML = '<div class="chart-error">Aguardando série histórica de taxas do Tesouro Direto (execute coleta com skip_ingest: false).</div>';
        return;
      }
      const chart = BRMM.createChart('chart-overview-breakeven');
      if (!chart) return;
      chart.setOption({
        backgroundColor: 'transparent',
        tooltip: {
          trigger: 'axis',
          valueFormatter: (v) => (v === null || v === undefined ? '—' : `${BRMM.fmtNum(v, 2)}%`),
        },
        legend: { top: 0, textStyle: { color: p.muted } },
        grid: { left: 48, right: 24, top: 36, bottom: 48 },
        xAxis: { type: 'category', data: hist.map((r) => r.ref_month), axisLabel: { color: p.muted } },
        yAxis: {
          type: 'value',
          scale: true,
          axisLabel: { color: p.muted, formatter: '{value}%' },
          splitLine: { lineStyle: { color: p.grid } },
        },
        dataZoom: [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 8 }],
        series: [
          {
            name: 'Inflação Implícita 2a (%)',
            type: 'line',
            data: hist.map((r) => r.tesouro_be_2y),
            smooth: true,
            showSymbol: false,
            lineStyle: { color: p.primary, width: 2.2 },
            itemStyle: { color: p.primary },
            markLine: {
              silent: true,
              symbol: 'none',
              lineStyle: { color: p.muted, type: 'dashed', width: 1 },
              data: [{ yAxis: 3.0, label: { formatter: 'Meta 3%', color: p.muted } }],
            },
          },
          {
            name: 'Inflação Implícita 5a (%)',
            type: 'line',
            data: hist.map((r) => r.tesouro_be_5y),
            smooth: true,
            showSymbol: false,
            lineStyle: { color: p.warn, width: 2.2 },
            itemStyle: { color: p.warn },
          },
          {
            name: 'Focus IPCA 12m (%)',
            type: 'line',
            data: hist.map((r) => r.focus_ipca_12m),
            smooth: true,
            showSymbol: false,
            lineStyle: { color: p.ok, width: 1.7, type: 'dashed' },
            itemStyle: { color: p.ok },
          },
          {
            name: 'IPCA 12m (%)',
            type: 'line',
            data: hist.map((r) => r.ipca_12m),
            smooth: true,
            showSymbol: false,
            lineStyle: { color: p.neutral, width: 1.4, type: 'dotted' },
            itemStyle: { color: p.neutral },
          },
        ],
      });
    };

    renderRegimeChart();
    renderBreakevenChart();
    document.addEventListener('brmm:themechange', () => {
      renderRegimeChart();
      renderBreakevenChart();
    });

    BRMM.createInteractiveTable('ind-table-wrap', {
      rows: kpis,
      searchInputId: 'ind-search',
      exportBtnId: 'ind-export',
      csvName: 'indicadores_resumo.csv',
      columns: [
        { key: 'label_pt', label: 'Indicador' },
        { key: 'category', label: 'Categoria' },
        { key: 'current_value', label: 'Atual', numeric: true, render: (v) => BRMM.fmtNum(v) },
        { key: 'delta_1m', label: 'Δ 1m', numeric: true, render: (v) => BRMM.fmtNum(v) },
        { key: 'delta_12m', label: 'Δ 12m', numeric: true, render: (v) => BRMM.fmtNum(v) },
        { key: 'delta_ytd', label: 'YTD', numeric: true, render: (v) => BRMM.fmtNum(v) },
        { key: 'pct_rank_5y', label: 'Pct. 5a', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
        { key: 'z_score', label: 'Z-score', numeric: true, render: (v) => BRMM.fmtNum(v) },
        { key: 'signal', label: 'Sinal', render: (v) => `<span class="${v === 'favoravel' ? 'sig-ok' : v === 'alerta' ? 'sig-err' : 'sig-warn'}">${v}</span>` },
      ],
    });
  } catch (err) {
    document.getElementById('overview-meta').textContent = `Erro ao carregar dados: ${err.message}`;
  }
});
