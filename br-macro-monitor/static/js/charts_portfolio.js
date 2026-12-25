document.addEventListener('DOMContentLoaded', async () => {
  try {
    const data = await BRMM.fetchJson('data/portfolio.json');
    const meta = data.meta || {};
    const opts = data.options || {};
    const configs = data.configs || {};
    const assetScenarios = data.asset_scenarios || [];

    const scSel = document.getElementById('pf-scenario-mode');
    const tgtSel = document.getElementById('pf-target-mode');
    const confSel = document.getElementById('pf-conf-mode');
    const capSel = document.getElementById('pf-cap-mode');

    const fillSelect = (el, items) => {
      el.innerHTML = (items || []).map((it) => `<option value="${it.id}">${it.label}</option>`).join('');
    };
    fillSelect(scSel, opts.scenario_modes);
    fillSelect(tgtSel, opts.target_modes);
    fillSelect(confSel, opts.confidence_modes);
    fillSelect(capSel, opts.cap_modes);

    const covLabel = meta.cov_method === 'empirica_shrinkage'
      ? `Empírica + shrinkage (${meta.cov_obs_months || 0} meses)`
      : `Estrutural (${meta.cov_method || 'fallback'})`;
    document.getElementById('portfolio-meta').textContent =
      `Run: ${meta.run_id || '—'} · Base: ${meta.as_of_date || '—'} · Regime: ${meta.regime_label || '—'} · Selic (r_f): ${BRMM.fmtPct(meta.risk_free_pct)} · δ = ${BRMM.fmtNum(meta.delta_risk_aversion, 1)} · τ_BL = ${BRMM.fmtNum(meta.tau_bl, 2)} · Cov.: ${covLabel}`;
    document.getElementById('pf-corr-sub').textContent = covLabel;

    // Paleta de alto contraste própria para os métodos de portfólio (consistente claro/escuro)
    const pfColors = () => {
      const dark = document.documentElement.classList.contains('dark');
      return {
        tsmad: dark ? '#22c55e' : '#15803d',    // Verde esmeralda
        bl: dark ? '#e879f9' : '#c026d3',       // Magenta / fúcsia
        consenso: dark ? '#3b82f6' : '#1d4ed8', // Azul royal
        mercado: dark ? '#a3a3a3' : '#525252',  // Cinza neutro
        amber: dark ? '#facc15' : '#d97706',    // Âmbar / ouro
        red: dark ? '#ef4444' : '#dc2626',      // Vermelho
        cyan: dark ? '#22d3ee' : '#0891b2',     // Ciano
      };
    };

    const allocTable = BRMM.createInteractiveTable('pf-alloc-table', {
      rows: [],
      pageSize: 12,
      exportBtnId: 'pf-alloc-export',
      csvName: 'portfolio_alocacao_otima.csv',
      columns: [
        { key: 'ticker', label: 'Ativo' },
        { key: 'asset_class', label: 'Classe' },
        { key: 'tsmad_pct', label: 'Semi-MAD (%)', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
        { key: 'bl_pct', label: 'BL Idzorek (%)', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
        { key: 'consenso_pct', label: 'Consenso (%)', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
        { key: 'mercado_pct', label: 'Equilíbrio (%)', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
        { key: 'pi_pct', label: 'Π Equil.', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'q_pct', label: 'Q View', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'mu_bl_pct', label: 'μ_BL Post.', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'conf_pct', label: 'Conf. Idzorek', numeric: true, render: (v) => BRMM.fmtPct(v, 0) },
        { key: 'omega_std_pct', label: '√Ω (incert.)', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'vol_pct', label: 'Vol. Anual', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
        { key: 'proxy_note', label: 'Proxy / Premissa' },
      ],
    });

    BRMM.createInteractiveTable('pf-scen-table', {
      rows: assetScenarios,
      pageSize: 12,
      exportBtnId: 'pf-scen-export',
      csvName: 'portfolio_retornos_cenarios_252du.csv',
      columns: [
        { key: 'ticker', label: 'Ativo' },
        { key: 'asset_class', label: 'Classe' },
        { key: 'duration_mod', label: 'Dur. (a)', numeric: true, render: (v) => BRMM.fmtNum(v, 2) },
        { key: 'regra_pess', label: 'Regra Pess.', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'regra_base', label: 'Regra Base', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'regra_opt', label: 'Regra Otim.', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'ml_pess', label: 'ML Estr.', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'ml_mid', label: 'ML Ridge', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'ml_opt', label: 'ML Fav.', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'bvar_pess', label: 'BVAR Estr.', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'bvar_mid', label: 'BVAR', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'bvar_opt', label: 'BVAR Fav.', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
      ],
    });

    const renderStaticCharts = () => {
      const p = BRMM.themePalette();
      const mp = BRMM.modelPalette();
      const c = pfColors();

      // Matriz de correlação
      const corr = data.correlation || { tickers: [], matrix: [] };
      const heatData = [];
      corr.matrix.forEach((row, i) => {
        row.forEach((val, j) => {
          heatData.push([j, i, val]);
        });
      });
      BRMM.createChart('chart-pf-corr')?.setOption({
        backgroundColor: 'transparent',
        tooltip: {
          position: 'top',
          formatter: (par) => `${corr.tickers[par.value[1]]} × ${corr.tickers[par.value[0]]}: <strong>${BRMM.fmtNum(par.value[2], 2)}</strong>`,
        },
        grid: { left: 66, right: 20, top: 14, bottom: 52 },
        xAxis: { type: 'category', data: corr.tickers, axisLabel: { color: p.muted, rotate: 30, fontSize: 11 } },
        yAxis: { type: 'category', data: corr.tickers, axisLabel: { color: p.muted, fontSize: 11 } },
        visualMap: {
          min: -1,
          max: 1,
          show: false,
          inRange: { color: [c.red, p.grid, c.consenso] },
        },
        series: [{
          type: 'heatmap',
          data: heatData,
          label: { show: true, formatter: (par) => BRMM.fmtNum(par.value[2], 1), fontSize: 10, color: p.text },
        }],
      });

      // Retornos projetados por cenário/modelo (barras agrupadas)
      const tickers = assetScenarios.map((a) => a.ticker);
      BRMM.createChart('chart-pf-scenarios')?.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', valueFormatter: (v) => BRMM.fmtPct(v, 2) },
        legend: { top: 0, textStyle: { color: p.muted } },
        grid: { left: 54, right: 20, top: 44, bottom: 38 },
        xAxis: { type: 'category', data: tickers, axisLabel: { color: p.muted } },
        yAxis: { type: 'value', axisLabel: { color: p.muted, formatter: '{value}%' }, splitLine: { lineStyle: { color: p.grid } } },
        series: [
          { name: 'Regra Pessimista', type: 'bar', data: assetScenarios.map((a) => a.regra_pess), itemStyle: { color: mp.regraPess } },
          { name: 'Regra Base', type: 'bar', data: assetScenarios.map((a) => a.regra_base), itemStyle: { color: mp.regra } },
          { name: 'Regra Otimista', type: 'bar', data: assetScenarios.map((a) => a.regra_opt), itemStyle: { color: mp.regraOpt } },
          { name: 'ML (Ridge)', type: 'bar', data: assetScenarios.map((a) => a.ml_mid), itemStyle: { color: mp.ml } },
          { name: 'BVAR (Minnesota)', type: 'bar', data: assetScenarios.map((a) => a.bvar_mid), itemStyle: { color: mp.bvar } },
        ],
      });
    };

    const renderActive = () => {
      const p = BRMM.themePalette();
      const c = pfColors();
      const key = `${scSel.value}|${tgtSel.value}|${confSel.value}|${capSel.value}`;
      const cfg = configs[key];
      if (!cfg) return;

      const pfs = cfg.portfolios || {};
      const kpiCards = [
        [
          'Target Semi-MAD',
          pfs.tsmad,
          'Carteira obtida via Programação Linear exata (HiGHS) que minimiza a média ponderada das perdas abaixo do alvo τ (<code>max(0, τ − R<sub>p</sub>)</code>) e seleciona o melhor ponto da razão <code>(E[R] − τ) / Semi-MAD</code> na fronteira eficiente.',
          '',
        ],
        [
          'Black–Litterman (Idzorek)',
          pfs.bl,
          'Combina o equilíbrio de mercado (<code>Π = δ·Σ·w<sub>mkt</sub></code>) com as projeções dos modelos (<strong>Q</strong>) usando a calibração diagonal de Idzorek (2004). Maximiza a utilidade média-variância posterior <code>μ<sub>BL</sub>ᵀw − (δ/2)wᵀΣ<sub>BL</sub>w</code> (<em>long-only</em>).',
          '',
        ],
        [
          'Consenso (50/50)',
          pfs.consenso,
          'Média simples entre as duas abordagens otimizadas: <code>w<sub>cons</sub> = 0,5 × w<sub>Semi-MAD</sub> + 0,5 × w<sub>BL</sub></code>. Equilibra a proteção de cauda do Target Semi-MAD com a ancoragem de mercado e covariância do Black–Litterman.',
          '',
        ],
        [
          'Equilíbrio de Mercado',
          pfs.mercado,
          'Carteira neutra de referência (<em>prior</em> <code>w<sub>mkt</sub></code>), sem incorporar visões de cenário: SELIC 18%, LFTB11 16%, B5P211 15%, IMAB11 14%, BOVA11 12%, NTNF11 10%, USD 8% e NTFB11 7%. Serve como ponto de partida do Black–Litterman e benchmark de comparação.',
          'info-tip-right',
        ],
      ];
      document.getElementById('pf-kpi-grid').innerHTML = kpiCards.map(([title, st, info, alignCls]) => {
        if (!st) return '';
        return `
          <div class="kpi-card">
            <div class="kpi-label-row">
              <div class="kpi-label">${title}</div>
              <button type="button" class="info-tip ${alignCls}" aria-label="Definição de ${title}">i<span class="info-tip-box">${info}</span></button>
            </div>
            <div class="kpi-value">${BRMM.fmtPct(st.exp_return_pct, 2)}</div>
            <div class="kpi-delta">Vol: ${BRMM.fmtPct(st.volatility_pct, 1)} · Sharpe: ${BRMM.fmtNum(st.sharpe, 2)}</div>
            <div class="kpi-delta">Semi-MAD: ${BRMM.fmtPct(st.target_semi_mad_pct, 2)} · P(≥τ): ${BRMM.fmtPct(st.prob_beat_target_pct, 0)}</div>
          </div>`;
      }).join('');

      document.getElementById('pf-alloc-sub').textContent =
        `Alvo τ = ${BRMM.fmtPct(cfg.target_pct, 2)} · Teto = ${BRMM.fmtPct(cfg.w_max_pct, 0)} · Confiança média Idzorek = ${BRMM.fmtPct(cfg.avg_confidence_pct, 1)}`;
      document.getElementById('pf-idzorek-sub').textContent =
        `Confiança média calibrada: ${BRMM.fmtPct(cfg.avg_confidence_pct, 1)} (0% = Π mercado, 100% = Q projeção)`;

      const allocs = cfg.allocations || [];
      allocTable.update(allocs);
      const tickers = allocs.map((a) => a.ticker);

      // 1. Alocação agrupada (Target Semi-MAD vs BL Idzorek vs Consenso vs Equilíbrio)
      BRMM.createChart('chart-pf-alloc')?.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', valueFormatter: (v) => BRMM.fmtPct(v, 1) },
        legend: { top: 0, textStyle: { color: p.muted } },
        grid: { left: 54, right: 20, top: 44, bottom: 38 },
        xAxis: { type: 'category', data: tickers, axisLabel: { color: p.muted } },
        yAxis: { type: 'value', max: (val) => Math.max(40, Math.ceil(val.max / 10) * 10), axisLabel: { color: p.muted, formatter: '{value}%' }, splitLine: { lineStyle: { color: p.grid } } },
        series: [
          { name: 'Target Semi-MAD', type: 'bar', data: allocs.map((a) => a.tsmad_pct), itemStyle: { color: c.tsmad } },
          { name: 'Black–Litterman (Idzorek)', type: 'bar', data: allocs.map((a) => a.bl_pct), itemStyle: { color: c.bl } },
          { name: 'Consenso (50/50)', type: 'bar', data: allocs.map((a) => a.consenso_pct), itemStyle: { color: c.consenso } },
          { name: 'Equilíbrio de Mercado', type: 'bar', data: allocs.map((a) => a.mercado_pct), itemStyle: { color: c.mercado } },
        ],
      });

      // 2. Calibração de Idzorek (Pi -> Q -> Mu_BL)
      BRMM.createChart('chart-pf-idzorek')?.setOption({
        backgroundColor: 'transparent',
        tooltip: {
          trigger: 'axis',
          formatter: (params) => {
            const idx = params[0]?.dataIndex ?? 0;
            const al = allocs[idx];
            if (!al) return '';
            return [
              `<strong>${al.ticker}</strong> (Conf. Idzorek: <strong>${BRMM.fmtPct(al.conf_pct, 0)}</strong>)`,
              `Equilíbrio Π: ${BRMM.fmtPct(al.pi_pct, 2)}`,
              `View Q (modelos): ${BRMM.fmtPct(al.q_pct, 2)}`,
              `Posterior μ_BL: <strong>${BRMM.fmtPct(al.mu_bl_pct, 2)}</strong>`,
            ].join('<br/>');
          },
        },
        legend: { top: 0, textStyle: { color: p.muted } },
        grid: { left: 54, right: 20, top: 44, bottom: 38 },
        xAxis: { type: 'category', data: tickers, axisLabel: { color: p.muted } },
        yAxis: { type: 'value', axisLabel: { color: p.muted, formatter: '{value}%' }, splitLine: { lineStyle: { color: p.grid } } },
        series: [
          { name: 'Equilíbrio Π', type: 'bar', data: allocs.map((a) => a.pi_pct), itemStyle: { color: c.mercado } },
          { name: 'View Q (Modelos)', type: 'bar', data: allocs.map((a) => a.q_pct), itemStyle: { color: c.amber } },
          { name: 'Posterior μ_BL', type: 'bar', data: allocs.map((a) => a.mu_bl_pct), itemStyle: { color: c.bl } },
        ],
      });

      // 3. Fronteira Eficiente Target Semi-MAD
      const frontierPts = (cfg.frontier || []).map((pt) => [pt.tsmad_pct, pt.exp_return_pct]);
      const markers = [
        { name: 'Target Semi-MAD', value: [pfs.tsmad.target_semi_mad_pct, pfs.tsmad.exp_return_pct], itemStyle: { color: c.tsmad } },
        { name: 'BL (Idzorek)', value: [pfs.bl.target_semi_mad_pct, pfs.bl.exp_return_pct], itemStyle: { color: c.bl } },
        { name: 'Consenso', value: [pfs.consenso.target_semi_mad_pct, pfs.consenso.exp_return_pct], itemStyle: { color: c.consenso } },
        { name: 'Equilíbrio', value: [pfs.mercado.target_semi_mad_pct, pfs.mercado.exp_return_pct], itemStyle: { color: c.mercado } },
      ];
      BRMM.createChart('chart-pf-frontier')?.setOption({
        backgroundColor: 'transparent',
        tooltip: {
          trigger: 'item',
          formatter: (par) => {
            if (!par.value) return '';
            const lbl = par.seriesName === 'Carteiras' ? par.data.name : 'Fronteira';
            return `<strong>${lbl}</strong><br/>Semi-MAD: ${BRMM.fmtPct(par.value[0], 2)}<br/>E[R]: ${BRMM.fmtPct(par.value[1], 2)}`;
          },
        },
        legend: { top: 0, textStyle: { color: p.muted } },
        grid: { left: 56, right: 24, top: 44, bottom: 44 },
        xAxis: { name: 'Target Semi-MAD (%)', nameLocation: 'middle', nameGap: 26, type: 'value', axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
        yAxis: { name: 'E[R] (%)', type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
        series: [
          { name: 'Fronteira Semi-MAD', type: 'line', smooth: true, data: frontierPts, lineStyle: { color: c.tsmad, width: 2, type: 'dashed' }, itemStyle: { color: c.tsmad }, symbolSize: 5 },
          { name: 'Carteiras', type: 'scatter', data: markers, symbolSize: 13 },
        ],
      });

      // 4. Donut por Classe (Consenso 50/50)
      const byClass = {};
      allocs.forEach((a) => {
        byClass[a.asset_class] = (byClass[a.asset_class] || 0) + a.consenso_pct;
      });
      const classPalette = [c.consenso, c.tsmad, c.bl, c.amber, c.cyan, c.red];
      const classEntries = Object.entries(byClass).map(([name, value], idx) => ({
        name,
        value: Number(value.toFixed(1)),
        itemStyle: { color: classPalette[idx % classPalette.length] },
      }));
      BRMM.createChart('chart-pf-classes')?.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'item', formatter: '{b}: <strong>{c}%</strong>' },
        legend: { bottom: 0, textStyle: { color: p.muted, fontSize: 11 } },
        series: [{
          type: 'pie',
          radius: ['46%', '72%'],
          center: ['50%', '44%'],
          data: classEntries,
          label: { color: p.text, formatter: '{b}\n{c}%', fontSize: 11 },
        }],
      });
    };

    [scSel, tgtSel, confSel, capSel].forEach((el) => el.addEventListener('change', renderActive));
    document.addEventListener('brmm:themechange', () => {
      renderStaticCharts();
      renderActive();
    });
    // Suporte a toque/clique nos balões "i" (além de hover e foco por teclado)
    document.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.info-tip');
      document.querySelectorAll('.info-tip.is-open').forEach((openBtn) => {
        if (openBtn !== btn) openBtn.classList.remove('is-open');
      });
      if (btn) {
        ev.preventDefault();
        btn.classList.toggle('is-open');
      }
    });
    renderStaticCharts();
    renderActive();
  } catch (err) {
    document.getElementById('portfolio-meta').textContent = `Erro ao carregar dados de portfólio: ${err.message}`;
  }
});
