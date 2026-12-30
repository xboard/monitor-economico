document.addEventListener('DOMContentLoaded', async () => {
  try {
    const data = await BRMM.fetchJson('data/portfolio.json');
    const meta = data.meta || {};
    const opts = data.options || {};
    const configs = data.configs || {};
    const configsNet = data.configs_net || {};
    const assetScenarios = data.asset_scenarios || [];
    const assetScenariosNet = data.asset_scenarios_net || null;

    const scSel = document.getElementById('pf-scenario-mode');
    const tgtSel = document.getElementById('pf-target-mode');
    const confSel = document.getElementById('pf-conf-mode');
    const capSel = document.getElementById('pf-cap-mode');
    const taxSel = document.getElementById('pf-tax-mode');

    const tauRange = document.getElementById('pf-tau-range');
    const tauInput = document.getElementById('pf-tau-input');
    const confRange = document.getElementById('pf-conf-range');
    const confInput = document.getElementById('pf-conf-input');
    const capRange = document.getElementById('pf-cap-range');
    const capInput = document.getElementById('pf-cap-input');
    const engineSel = document.getElementById('pf-engine-mode');
    const compareChk = document.getElementById('pf-compare-toggle');
    const resetBtn = document.getElementById('pf-reset-params');
    const engineStatusEl = document.getElementById('pf-engine-status');
    const parityPanel = document.getElementById('pf-parity-panel');
    const paritySummary = document.getElementById('pf-parity-summary');
    const parityNote = document.getElementById('pf-parity-note');
    const paritySub = document.getElementById('pf-parity-sub');
    const assumptionsBtn = document.getElementById('pf-assumptions-btn');
    const assumptionsClose = document.getElementById('pf-assumptions-close');
    const assumptionsPanel = document.getElementById('pf-assumptions-panel');
    const initStateGrid = document.getElementById('pf-init-state-grid');
    const macroScensNote = document.getElementById('pf-macro-scens-note');
    const detailAssetSel = document.getElementById('pf-detail-asset');
    const detailScenSel = document.getElementById('pf-detail-scenario');
    const assetSummaryGrid = document.getElementById('pf-asset-summary-grid');
    const assetFormulaBox = document.getElementById('pf-asset-formula-box');

    const engine = window.BRMMPortfolioEngine || null;
    const jsInputs = engine ? engine.extractInputs(data) : null;
    const pricingInputs = engine && engine.extractPricingInputs ? engine.extractPricingInputs(data) : null;
    const minCapPct = jsInputs && jsInputs.tickers.length ? Math.ceil(100 / jsInputs.tickers.length) : 5;
    if (capRange) capRange.min = String(minCapPct);
    if (capInput) capInput.min = String(minCapPct);

    const getTaxMode = () => (taxSel && taxSel.value === 'liquido_ir' ? 'liquido_ir' : 'bruto');
    const isNetTax = () => getTaxMode() === 'liquido_ir';
    const taxBadgeLabel = () => (isNetTax() ? 'Líquido de IR (PF · 252 DU)' : 'Bruto (antes de IR)');
    const getTaxRateForTicker = (tk) => {
      if (jsInputs && Array.isArray(jsInputs.tickers) && Array.isArray(jsInputs.tax_rates)) {
        const idx = jsInputs.tickers.indexOf(tk);
        if (idx >= 0) return Number(jsInputs.tax_rates[idx]);
      }
      if (engine && engine.ASSET_TAX_DEFAULTS && Object.prototype.hasOwnProperty.call(engine.ASSET_TAX_DEFAULTS, tk)) {
        return engine.ASSET_TAX_DEFAULTS[tk];
      }
      return 0.15;
    };
    const getActiveAssetScenarios = () => {
      if (!isNetTax()) return assetScenarios;
      if (Array.isArray(assetScenariosNet) && assetScenariosNet.length) return assetScenariosNet;
      const scenKeys = ['regra_pess', 'regra_base', 'regra_opt', 'ml_pess', 'ml_mid', 'ml_opt', 'bvar_pess', 'bvar_mid', 'bvar_opt'];
      return assetScenarios.map((row) => {
        const taxR = getTaxRateForTicker(row.ticker);
        const out = { ...row, tax_rate_ir_pct: Number((taxR * 100).toFixed(1)) };
        scenKeys.forEach((k) => {
          if (row[k] !== null && row[k] !== undefined && Number.isFinite(Number(row[k]))) {
            const v = Number(row[k]);
            out[k] = Number((v > 0 ? v * (1 - taxR) : v).toFixed(2));
          }
        });
        return out;
      });
    };

    const btChkTsmad = document.getElementById('bt-show-tsmad');
    const btChkBl = document.getElementById('bt-show-bl');
    const btChkCons = document.getElementById('bt-show-consenso');
    const btChkMkt = document.getElementById('bt-show-mercado');
    const btChkBench = document.getElementById('bt-show-bench');
    const hasBacktestField = Object.prototype.hasOwnProperty.call(data || {}, 'backtest_6m');
    const btData = data.backtest_6m || { available: false };

    const fillSelect = (el, items, allowCustom = false) => {
      if (!el) return;
      const list = (items || []).slice();
      if (allowCustom && !list.some((it) => it.id === 'custom')) {
        list.push({ id: 'custom', label: 'Personalizado (valor livre)' });
      }
      el.innerHTML = list.map((it) => `<option value="${it.id}">${it.label}</option>`).join('');
    };
    const scenarioModeOpts = (opts.scenario_modes || []).slice();
    const extraRegraModes = [
      { id: 'regra_pess', label: 'Apenas Cenário Pessimista (Regra 100%)' },
      { id: 'regra_base', label: 'Apenas Cenário Base (Regra 100%)' },
      { id: 'regra_opt', label: 'Apenas Cenário Otimista (Regra 100%)' },
    ];
    const regraIdx = scenarioModeOpts.findIndex((it) => it.id === 'regra');
    let insertAt = regraIdx >= 0 ? regraIdx + 1 : scenarioModeOpts.length;
    extraRegraModes.forEach((item) => {
      if (!scenarioModeOpts.some((it) => it.id === item.id)) {
        scenarioModeOpts.splice(insertAt, 0, item);
        insertAt += 1;
      }
    });
    fillSelect(scSel, scenarioModeOpts, false);
    fillSelect(tgtSel, opts.target_modes, Boolean(jsInputs));
    fillSelect(confSel, opts.confidence_modes, Boolean(jsInputs));
    fillSelect(capSel, opts.cap_modes, Boolean(jsInputs));
    if (taxSel && Array.isArray(opts.tax_modes) && opts.tax_modes.length) {
      fillSelect(taxSel, opts.tax_modes, false);
    }

    if (!jsInputs && engineSel) {
      engineSel.value = 'python';
    }

    const clampNum = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));

    const presetTargetPct = (mode) => {
      const tgtMap = (isNetTax() && jsInputs && jsInputs.target_values_net)
        ? jsInputs.target_values_net
        : (jsInputs && jsInputs.target_values);
      if (tgtMap && tgtMap[mode] !== undefined) {
        return Number((tgtMap[mode] * 100).toFixed(2));
      }
      if (mode === 'nominal_0') return 0;
      if (mode === 'ipca') return Number((meta.ipca_0_pct ?? 4.5).toFixed(2));
      const baseSelic = Number(meta.selic_0_pct ?? meta.risk_free_pct ?? 12.0);
      return Number((isNetTax() ? baseSelic * (1 - 0.175) : baseSelic).toFixed(2));
    };

    const presetCapPct = (mode) => {
      if (jsInputs && jsInputs.cap_values && jsInputs.cap_values[mode] !== undefined) {
        return Math.round(jsInputs.cap_values[mode] * 100);
      }
      return mode === 'flexivel' ? 60 : 35;
    };

    const presetConfPct = (mode) => {
      if (mode === 'baixa') return 25;
      if (mode === 'alta') return 85;
      if (jsInputs && engine) {
        const mat = (isNetTax() && jsInputs.ret_matrix_net) ? jsInputs.ret_matrix_net : jsInputs.ret_matrix;
        const auto = engine.computeAutoConfidence(
          mat,
          jsInputs.scen_order,
          scSel.value,
          jsInputs.regra_probs,
          jsInputs.vols,
        );
        const avg = auto.reduce((s, x) => s + x, 0) / auto.length;
        return Number((avg * 100).toFixed(1));
      }
      const cfgMap = isNetTax() ? configsNet : configs;
      const pyCfg = cfgMap[`${scSel.value}|${tgtSel.value}|calibrada|${capSel.value}`];
      return pyCfg ? Number(pyCfg.avg_confidence_pct) : 50;
    };

    const syncInputPair = (rangeEl, numEl, val) => {
      if (numEl) numEl.value = String(val);
      if (rangeEl) {
        const rMin = Number(rangeEl.min);
        const rMax = Number(rangeEl.max);
        rangeEl.value = String(clampNum(Number(val), rMin, rMax));
      }
    };

    const syncControlsFromPresets = () => {
      if (tgtSel.value !== 'custom') syncInputPair(tauRange, tauInput, presetTargetPct(tgtSel.value));
      if (capSel.value !== 'custom') syncInputPair(capRange, capInput, presetCapPct(capSel.value));
      if (confSel.value !== 'custom') syncInputPair(confRange, confInput, presetConfPct(confSel.value));
    };
    syncControlsFromPresets();

    const covLabel = meta.cov_method === 'empirica_shrinkage'
      ? `Empírica + shrinkage (${meta.cov_obs_months || 0} meses)`
      : `Estrutural (${meta.cov_method || 'fallback'})`;
    const rfNetMeta = meta.risk_free_net_pct !== undefined
      ? meta.risk_free_net_pct
      : Number(((meta.risk_free_pct ?? 12.0) * (1 - 0.175)).toFixed(2));
    const embiMetaStr = meta.embi_0_bps !== undefined ? ` · EMBI+: ${BRMM.fmtNum(meta.embi_0_bps, 0)} bps` : '';
    document.getElementById('portfolio-meta').textContent =
      `Run: ${meta.run_id || '—'} · Base: ${meta.as_of_date || '—'} · Regime: ${meta.regime_label || '—'} · Selic (r_f): ${BRMM.fmtPct(meta.risk_free_pct)} (líq. IR: ${BRMM.fmtPct(rfNetMeta)})${embiMetaStr} · δ = ${BRMM.fmtNum(meta.delta_risk_aversion, 1)} · τ_BL = ${BRMM.fmtNum(meta.tau_bl, 2)} · Cov.: ${covLabel}`;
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
      pageSize: 20,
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
        { key: 'tax_rate_ir_pct', label: 'IR PF', numeric: true, render: (v) => (v === null || v === undefined ? '—' : (Number(v) <= 0 ? '<span class="sig-ok">Isento</span>' : BRMM.fmtPct(v, 0))) },
        { key: 'proxy_note', label: 'Proxy / Premissa' },
      ],
    });

    const fmtDiffPp = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : `${v >= 0 ? '+' : ''}${BRMM.fmtNum(v, 2)}`);
    const parityTable = BRMM.createInteractiveTable('pf-parity-table', {
      rows: [],
      pageSize: 20,
      columns: [
        { key: 'ticker', label: 'Ativo' },
        { key: 'tsmad_js', label: 'Semi-MAD JS (%)', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'tsmad_py', label: 'Semi-MAD PY (%)', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'd_tsmad', label: 'Δ Semi-MAD', numeric: true, render: fmtDiffPp },
        { key: 'bl_js', label: 'BL JS (%)', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'bl_py', label: 'BL PY (%)', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'd_bl', label: 'Δ BL', numeric: true, render: fmtDiffPp },
        { key: 'mu_js', label: 'μ_BL JS (%)', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'mu_py', label: 'μ_BL PY (%)', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'd_mu', label: 'Δ μ_BL', numeric: true, render: fmtDiffPp },
      ],
    });

    const fmtSignedPct = (v, d = 2) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : `${Number(v) >= 0 ? '+' : ''}${BRMM.fmtNum(v, d)}%`);
    const fmtSignedNum = (v, d = 2) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : `${Number(v) >= 0 ? '+' : ''}${BRMM.fmtNum(v, d)}`);

    const macroScensTable = BRMM.createInteractiveTable('pf-macro-scens-table', {
      rows: [],
      pageSize: 15,
      columns: [
        { key: 'label', label: 'Cenário' },
        { key: 'prob_pct', label: 'π ativo (%)', numeric: true, render: (v) => (v > 0 ? `<strong>${BRMM.fmtPct(v, 1)}</strong>` : '—') },
        { key: 'selic_t', label: 'Selic 252 DU', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'ipca_t', label: 'IPCA 12m', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'ptax_t', label: 'PTAX (R$)', numeric: true, render: (v) => BRMM.fmtNum(v, 2) },
        { key: 'bvsp_t', label: 'BVSP (pts)', numeric: true, render: (v) => BRMM.fmtNum(v, 0) },
        { key: 'dbgg_t', label: 'DBGG/PIB', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
        { key: 'g_ibc_pct', label: 'IBC-Br 12m', numeric: true, render: (v) => fmtSignedPct(v) },
        { key: 'r_fx_pct', label: 'r_fx', numeric: true, render: (v) => fmtSignedPct(v) },
        { key: 'r_bvsp_pct', label: 'r_bvsp', numeric: true, render: (v) => fmtSignedPct(v) },
        { key: 'dy_pre_pct', label: 'Δy_pré', numeric: true, render: (v) => `${fmtSignedNum(v, 2)} p.p.` },
        { key: 'dy_real_m_pct', label: 'Δy_real (M)', numeric: true, render: (v) => `${fmtSignedNum(v, 2)} p.p.` },
        { key: 'd_credit', label: 'Δcrédito', numeric: true, render: (v) => fmtSignedNum(v) },
        { key: 'd_risk', label: 'Δrisco ext.', numeric: true, render: (v) => fmtSignedNum(v) },
      ],
    });

    const assetScenDetailTable = BRMM.createInteractiveTable('pf-asset-scen-detail-table', {
      rows: [],
      pageSize: 15,
      columns: [
        { key: 'label', label: 'Cenário' },
        { key: 'prob_pct', label: 'π ativo (%)', numeric: true, render: (v) => (v > 0 ? `<strong>${BRMM.fmtPct(v, 1)}</strong>` : '—') },
        { key: 'carry_pct', label: 'Base / Carrego / USD', numeric: true, render: (v) => fmtSignedPct(v) },
        { key: 'effect_label', label: 'Componente principal' },
        { key: 'effect_pct', label: 'Impacto', numeric: true, render: (v) => fmtSignedPct(v) },
        { key: 'spread_pct', label: 'Spread típico', numeric: true, render: (v) => (v === null || v === undefined || Math.abs(Number(v)) < 1e-6 ? '—' : fmtSignedPct(v)) },
        { key: 'fee_pct', label: 'Taxa anual', numeric: true, render: (v) => fmtSignedPct(v) },
        { key: 'tax_impact_pct', label: 'IR PF', numeric: true, render: (v) => (v === null || v === undefined || Math.abs(Number(v)) < 1e-6 ? '—' : fmtSignedPct(v)) },
        {
          key: 'ret_pct',
          label: 'Retorno 252 DU',
          numeric: true,
          render: (v, r) => {
            const txt = BRMM.fmtPct(v, 2);
            const clip = r && r.clipped ? ' *' : '';
            return v < activeTauForMatrix ? `<span class="sig-err">${txt}${clip}</span>` : `<strong>${txt}${clip}</strong>`;
          },
        },
      ],
    });

    const assumptionsAllTable = BRMM.createInteractiveTable('pf-assumptions-all-table', {
      rows: [],
      pageSize: 22,
      exportBtnId: 'pf-assumptions-export',
      csvName: 'portfolio_premissas_22_ativos_252du.csv',
      columns: [
        { key: 'ticker', label: 'Ativo' },
        { key: 'asset_class', label: 'Classe' },
        { key: 'method', label: 'Método de Precificação' },
        { key: 'duration_mod', label: 'Dur. (a)', numeric: true, render: (v) => BRMM.fmtNum(v, 2) },
        { key: 'convexity', label: 'Conv.', numeric: true, render: (v) => BRMM.fmtNum(v, 1) },
        { key: 'annual_fee_pct', label: 'Taxa (% a.a.)', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'tax_rate_ir_pct', label: 'IR PF', numeric: true, render: (v) => (Number(v) <= 0 ? '<span class="sig-ok">Isento</span>' : BRMM.fmtPct(v, 0)) },
        { key: 'vol_pct', label: 'Vol. (% a.a.)', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'mkt_weight_pct', label: 'w_mkt (%)', numeric: true, render: (v) => BRMM.fmtPct(v, 1) },
        { key: 'q_pct', label: 'μ Esp. / Q', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'mu_bl_pct', label: 'μ_BL Post.', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'formula', label: 'Fórmula Estrutural' },
        { key: 'proxy_note', label: 'Proxy / Premissa' },
      ],
    });

    if (pricingInputs && detailAssetSel) {
      detailAssetSel.innerHTML = pricingInputs.asset_specs
        .map((a) => `<option value="${a.ticker}">${a.ticker} — ${a.label_pt}</option>`)
        .join('');
    }
    if (pricingInputs && detailScenSel) {
      detailScenSel.innerHTML = pricingInputs.scen_order
        .map((sc) => `<option value="${sc}"${sc === 'regra_base' ? ' selected' : ''}>${pricingInputs.scen_labels[sc] || sc}</option>`)
        .join('');
    }

    const scenTable = BRMM.createInteractiveTable('pf-scen-table', {
      rows: assetScenarios,
      pageSize: 22,
      exportBtnId: 'pf-scen-export',
      csvName: 'portfolio_retornos_cenarios_252du.csv',
      columns: [
        { key: 'ticker', label: 'Ativo' },
        { key: 'asset_class', label: 'Classe' },
        { key: 'duration_mod', label: 'Dur. (a)', numeric: true, render: (v) => BRMM.fmtNum(v, 2) },
        { key: 'tax_rate_ir_pct', label: 'IR PF', numeric: true, render: (v) => (v === null || v === undefined ? '—' : (Number(v) <= 0 ? '<span class="sig-ok">Isento</span>' : BRMM.fmtPct(v, 0))) },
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

    const fmtMatrixCell = (tauPct) => (v, r) => {
      if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
      const txt = BRMM.fmtPct(v, 2);
      if (r && r.is_expected) return `<strong>${txt}</strong>`;
      return v < tauPct ? `<span class="sig-err">${txt}</span>` : txt;
    };
    let activeTauForMatrix = 0;
    const retMatrixTickers = (data.assets || []).map((a) => a.ticker);
    const fallbackTickers = [
      'LFTB11', 'LFIN11', 'DEBB11', 'KNCR11', 'KDIF11', 'JURO11',
      'IRFM11', 'B5P211', 'IMAB11', 'IB5M11', 'DIVO11', 'NDIV11',
      'USDB11', 'WRLD11', 'IVVB11', 'NASD11', 'GOLD11', 'HASH11',
    ];
    const matrixTickers = retMatrixTickers.length ? retMatrixTickers : fallbackTickers;
    const retMatrixTable = BRMM.createInteractiveTable('pf-ret-matrix-table', {
      rows: [],
      pageSize: 15,
      exportBtnId: 'pf-ret-matrix-export',
      csvName: 'portfolio_matriz_retornos_etapa2.csv',
      columns: [
        { key: 'label', label: 'Cenário', render: (v, r) => (r && r.is_expected ? `<strong>${v}</strong>` : v) },
        { key: 'source', label: 'Fonte' },
        { key: 'prob_pct', label: 'Prob. π (%)', numeric: true, render: (v, r) => (r && r.is_expected ? `<strong>${BRMM.fmtPct(v, 1)}</strong>` : BRMM.fmtPct(v, 1)) },
        ...matrixTickers.map((tk) => ({
          key: tk,
          label: tk,
          numeric: true,
          render: (v, r) => fmtMatrixCell(activeTauForMatrix)(v, r),
        })),
      ],
    });

    const btBenchLabel = btData.benchmark_label || 'CDI/SELIC';
    const btSummaryTable = BRMM.createInteractiveTable('pf-bt-summary-table', {
      rows: [],
      pageSize: 10,
      columns: [
        { key: 'name', label: 'Carteira' },
        { key: 'cum_pct', label: 'Ret. 6m', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'excess_pp', label: `vs. ${btBenchLabel} (p.p.)`, numeric: true, render: (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : `${v >= 0 ? '+' : ''}${BRMM.fmtNum(v, 2)}`) },
        { key: 'pct_bench', label: `% do ${btBenchLabel}`, numeric: true, render: (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : BRMM.fmtPct(v, 1)) },
        { key: 'max_m_pct', label: 'Máx. Mensal', numeric: true, render: (v, r) => `${BRMM.fmtPct(v, 2)}${r.max_m_lbl ? ` (${r.max_m_lbl})` : ''}` },
        { key: 'min_m_pct', label: 'Mín. Mensal', numeric: true, render: (v, r) => `${BRMM.fmtPct(v, 2)}${r.min_m_lbl ? ` (${r.min_m_lbl})` : ''}` },
        { key: 'max_dd_pct', label: 'Maior Drawdown', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'vol_ann_pct', label: 'Vol. Anual', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'sharpe', label: 'Sharpe', numeric: true, render: (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : BRMM.fmtNum(v, 2)) },
      ],
    });

    const fmtDeltaPp = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : `${v >= 0 ? '+' : ''}${BRMM.fmtNum(v, 2)} p.p.`);
    const btMonthlyTable = BRMM.createInteractiveTable('pf-bt-monthly-table', {
      rows: [],
      pageSize: 10,
      exportBtnId: 'pf-bt-export',
      csvName: 'portfolio_backtest_6m_mensal.csv',
      columns: [
        { key: 'month', label: 'Mês' },
        { key: 'tsmad_pct', label: 'Semi-MAD', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'bl_pct', label: 'BL Idzorek', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'consenso_pct', label: 'Consenso', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'mercado_pct', label: 'Equilíbrio', numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'bench_pct', label: btBenchLabel, numeric: true, render: (v) => BRMM.fmtPct(v, 2) },
        { key: 'ex_tsmad_pp', label: 'Δ Semi-MAD', numeric: true, render: fmtDeltaPp },
        { key: 'ex_bl_pp', label: 'Δ BL', numeric: true, render: fmtDeltaPp },
        { key: 'ex_cons_pp', label: 'Δ Consenso', numeric: true, render: fmtDeltaPp },
      ],
    });

    const stdSample = (arr) => {
      if (arr.length < 2) return 0;
      const mean = arr.reduce((s, x) => s + x, 0) / arr.length;
      const v = arr.reduce((s, x) => s + (x - mean) ** 2, 0) / (arr.length - 1);
      return Math.sqrt(Math.max(0, v));
    };

    const simulatePortfolio = (weightsByTicker, isBenchmark = false, applyTax = false) => {
      const dates = btData.dates || [];
      const dMonths = btData.date_months || [];
      const months = btData.months || [];
      const dailyMap = btData.daily_returns || {};
      const benchDaily = btData.benchmark_daily || [];
      const tickers = btData.tickers || [];

      // Alíquota efetiva PF na janela de 6 meses (~180 dias corridos):
      // CDI/SELIC paga 20% (faixa 181–360d regressiva); ETFs pagam 15% e FII/FI-Infra 0%.
      const benchTaxRate = applyTax ? 0.20 : 0.0;
      let effTaxRate = 0.0;
      if (applyTax) {
        if (isBenchmark) {
          effTaxRate = benchTaxRate;
        } else {
          let wSum = 0.0;
          let wTax = 0.0;
          tickers.forEach((tk) => {
            const w = weightsByTicker[tk] || 0.0;
            wSum += w;
            wTax += w * getTaxRateForTicker(tk);
          });
          effTaxRate = wSum > 1e-8 ? wTax / wSum : 0.15;
        }
      }

      const dailyRet = [];
      const equity = [];
      const drawdown = [];
      const monthlyEq = {};
      months.forEach((m) => { monthlyEq[m] = 1.0; });

      // Simulação com rebalanceamento mensal (mantém pesos-alvo no início de cada mês)
      let curMonth = null;
      let curWeights = { ...weightsByTicker };
      let eqGross = 100.0;
      let prevEqNet = 100.0;
      let peak = 100.0;
      let maxDd = 0.0;

      for (let t = 0; t < dates.length; t += 1) {
        const m = dMonths[t];
        if (!isBenchmark && m !== curMonth) {
          curMonth = m;
          curWeights = { ...weightsByTicker };
        }
        let rPort = 0.0;
        if (isBenchmark) {
          rPort = benchDaily[t] || 0.0;
        } else {
          let totalAfter = 0.0;
          const nextW = {};
          for (let i = 0; i < tickers.length; i += 1) {
            const tk = tickers[i];
            const w = curWeights[tk] || 0.0;
            const rA = (dailyMap[tk] && dailyMap[tk][t]) || 0.0;
            const grown = w * (1.0 + rA);
            nextW[tk] = grown;
            totalAfter += grown;
          }
          rPort = totalAfter - 1.0;
          if (totalAfter > 1e-8) {
            for (let i = 0; i < tickers.length; i += 1) {
              const tk = tickers[i];
              curWeights[tk] = nextW[tk] / totalAfter;
            }
          }
        }
        eqGross *= (1.0 + rPort);
        const eqVal = (applyTax && eqGross > 100.0)
          ? 100.0 + (eqGross - 100.0) * (1.0 - effTaxRate)
          : eqGross;
        const rEff = prevEqNet > 1e-8 ? (eqVal / prevEqNet) - 1.0 : rPort;
        prevEqNet = eqVal;

        dailyRet.push(rEff);
        if (eqVal > peak) peak = eqVal;
        const dd = (eqVal / peak) - 1.0;
        if (dd < maxDd) maxDd = dd;
        equity.push(Number(eqVal.toFixed(2)));
        drawdown.push(Number((dd * 100.0).toFixed(2)));
        if (monthlyEq[m] !== undefined) monthlyEq[m] *= (1.0 + rEff);
      }

      const monthlyPct = months.map((m) => Number(((monthlyEq[m] - 1.0) * 100.0).toFixed(2)));
      let maxM = -Infinity, minM = Infinity, maxMLbl = '', minMLbl = '';
      monthlyPct.forEach((val, idx) => {
        if (val > maxM) { maxM = val; maxMLbl = months[idx]; }
        if (val < minM) { minM = val; minMLbl = months[idx]; }
      });

      const finalEq = equity.length ? equity[equity.length - 1] : 100.0;
      const cumPct = finalEq - 100.0;
      const benchGrossCum = benchDaily.reduce((acc, r) => acc * (1.0 + r), 1.0) * 100.0 - 100.0;
      const benchCumPct = (applyTax && benchGrossCum > 0) ? benchGrossCum * (1.0 - benchTaxRate) : benchGrossCum;
      const volAnn = stdSample(dailyRet) * Math.sqrt(252.0) * 100.0;

      let sharpe = null;
      if (!isBenchmark && volAnn > 0.05) {
        const excessDaily = dailyRet.map((r, i) => r - ((benchDaily[i] || 0.0) * (1.0 - benchTaxRate)));
        const meanEx = excessDaily.reduce((s, x) => s + x, 0) / excessDaily.length;
        sharpe = Number(((meanEx * 252.0) / (volAnn / 100.0)).toFixed(2));
      }

      const excessPp = isBenchmark ? null : Number((cumPct - benchCumPct).toFixed(2));
      const pctBench = (!isBenchmark && Math.abs(benchCumPct) > 0.05)
        ? Number(((cumPct / benchCumPct) * 100.0).toFixed(1))
        : null;

      return {
        equity,
        drawdown,
        monthlyPct,
        cum_pct: Number(cumPct.toFixed(2)),
        excess_pp: excessPp,
        pct_bench: pctBench,
        max_m_pct: Number.isFinite(maxM) ? maxM : 0,
        max_m_lbl: maxMLbl,
        min_m_pct: Number.isFinite(minM) ? minM : 0,
        min_m_lbl: minMLbl,
        max_dd_pct: Number((maxDd * 100.0).toFixed(2)),
        vol_ann_pct: Number(volAnn.toFixed(2)),
        sharpe,
      };
    };

    const buildFallbackScenarioMatrix = (mode) => {
      const rp = meta.regra_probs || { pessimista: 24, base: 55, otimista: 21 };
      const pSum = (rp.pessimista || 0) + (rp.base || 0) + (rp.otimista || 0) || 100;
      const pP = (rp.pessimista || 24) / pSum;
      const pB = (rp.base || 55) / pSum;
      const pO = (rp.otimista || 21) / pSum;
      const defs = [
        ['regra_pess', 'Regra — Pessimista', 'Regra', mode === 'regra_pess' ? 1.0 : (mode === 'regra' ? pP : (mode === 'combinado' ? 0.5 * pP : 0))],
        ['regra_base', 'Regra — Base', 'Regra', mode === 'regra_base' ? 1.0 : (mode === 'regra' ? pB : (mode === 'combinado' ? 0.5 * pB : 0))],
        ['regra_opt', 'Regra — Otimista', 'Regra', mode === 'regra_opt' ? 1.0 : (mode === 'regra' ? pO : (mode === 'combinado' ? 0.5 * pO : 0))],
        ['ml_pess', 'ML Ridge — Estresse (IC 80%)', 'ML (Ridge)', mode === 'ml_bvar' ? 0.10 : (mode === 'combinado' ? 0.05 : 0)],
        ['ml_mid', 'ML Ridge — Central', 'ML (Ridge)', mode === 'ml_bvar' ? 0.30 : (mode === 'combinado' ? 0.15 : 0)],
        ['ml_opt', 'ML Ridge — Favorável (IC 80%)', 'ML (Ridge)', mode === 'ml_bvar' ? 0.10 : (mode === 'combinado' ? 0.05 : 0)],
        ['bvar_pess', 'BVAR — Estresse (IC 80%)', 'BVAR (Minnesota)', mode === 'ml_bvar' ? 0.10 : (mode === 'combinado' ? 0.05 : 0)],
        ['bvar_mid', 'BVAR — Central', 'BVAR (Minnesota)', mode === 'ml_bvar' ? 0.30 : (mode === 'combinado' ? 0.15 : 0)],
        ['bvar_opt', 'BVAR — Favorável (IC 80%)', 'BVAR (Minnesota)', mode === 'ml_bvar' ? 0.10 : (mode === 'combinado' ? 0.05 : 0)],
      ].filter((d) => d[3] > 0);
      const activeScens = getActiveAssetScenarios();
      const byTk = Object.fromEntries(activeScens.map((a) => [a.ticker, a]));
      const expected = {};
      matrixTickers.forEach((tk) => {
        expected[tk] = Number(defs.reduce((acc, [id, , , w]) => acc + w * ((byTk[tk] && byTk[tk][id]) || 0), 0).toFixed(2));
      });
      return {
        tickers: matrixTickers,
        rows: defs.map(([id, label, source, w]) => ({
          scenario_id: id,
          label,
          source,
          prob_pct: Number((w * 100).toFixed(2)),
          returns_pct: Object.fromEntries(matrixTickers.map((tk) => [tk, (byTk[tk] && byTk[tk][id]) ?? null])),
        })),
        expected_pct: expected,
      };
    };

    const renderReturnMatrix = (cfg) => {
      const p = BRMM.themePalette();
      const c = pfColors();
      const mode = scSel.value;
      const matMap = isNetTax() ? data.scenario_matrices_net : data.scenario_matrices;
      const mat = cfg.scenario_matrix || (matMap && matMap[mode]) || buildFallbackScenarioMatrix(mode);
      const rows = mat.rows || [];
      const tickers = mat.tickers || matrixTickers;
      activeTauForMatrix = Number(cfg.target_pct ?? 0);

      const stateParts = [
        `Regime: ${taxBadgeLabel()}`,
        `Fonte: ${mode}`,
        `Alvo τ = ${BRMM.fmtPct(activeTauForMatrix, 2)}`,
        `Selic₀ = ${BRMM.fmtPct(meta.selic_0_pct, 2)}`,
        `IPCA₀ = ${BRMM.fmtPct(meta.ipca_0_pct, 2)}`,
        `PTAX₀ = R$ ${BRMM.fmtNum(meta.ptax_0, 2)}`,
        `BVSP₀ = ${BRMM.fmtNum(meta.bvsp_0, 0)}`,
      ];
      if (meta.dbgg_0_pct !== undefined) stateParts.push(`DBGG₀ = ${BRMM.fmtPct(meta.dbgg_0_pct, 1)}`);
      if (meta.embi_0_bps !== undefined) stateParts.push(`EMBI+₀ = ${BRMM.fmtNum(meta.embi_0_bps, 0)} bps`);
      if (meta.y_pre_long_0_pct !== undefined) stateParts.push(`y_pré = ${BRMM.fmtPct(meta.y_pre_long_0_pct, 2)}`);
      if (meta.y_real_short_0_pct !== undefined) stateParts.push(`y_real curta = ${BRMM.fmtPct(meta.y_real_short_0_pct, 2)}`);
      if (meta.y_real_long_0_pct !== undefined) stateParts.push(`y_real longa = ${BRMM.fmtPct(meta.y_real_long_0_pct, 2)}`);
      const subEl = document.getElementById('pf-rmat-sub');
      if (subEl) subEl.textContent = `Premissas iniciais da Etapa 2 · ${stateParts.join(' · ')}`;

      const tableRows = rows.map((r) => ({
        label: r.label,
        source: r.source,
        prob_pct: r.prob_pct,
        is_expected: false,
        ...Object.fromEntries(tickers.map((tk) => [tk, r.returns_pct ? r.returns_pct[tk] : null])),
      }));
      tableRows.push({
        label: 'μ = πᵀR (Retorno Esperado)',
        source: 'Média pond.',
        prob_pct: 100.0,
        is_expected: true,
        ...Object.fromEntries(tickers.map((tk) => [tk, mat.expected_pct ? mat.expected_pct[tk] : null])),
      });
      retMatrixTable.update(tableRows);

      const yLabels = [...rows.map((r) => `${r.label} (${BRMM.fmtPct(r.prob_pct, 0)})`), 'μ = πᵀR'].reverse();
      const heatRows = [...rows, { label: 'μ = πᵀR', returns_pct: mat.expected_pct || {} }].reverse();
      const heatData = [];
      let minVal = 0;
      let maxVal = 20;
      let first = true;
      heatRows.forEach((row, yi) => {
        tickers.forEach((tk, xi) => {
          const val = row.returns_pct ? Number(row.returns_pct[tk]) : NaN;
          if (!Number.isNaN(val)) {
            heatData.push([xi, yi, val]);
            if (first) { minVal = val; maxVal = val; first = false; }
            else {
              if (val < minVal) minVal = val;
              if (val > maxVal) maxVal = val;
            }
          }
        });
      });
      const vSpan = Math.max(2, maxVal - minVal);
      BRMM.createChart('chart-pf-ret-matrix')?.setOption({
        backgroundColor: 'transparent',
        tooltip: {
          position: 'top',
          formatter: (par) => {
            const val = par.value[2];
            const flag = val < activeTauForMatrix ? ' <span class="sig-err">(abaixo de τ)</span>' : '';
            return `${yLabels[par.value[1]]}<br/><strong>${tickers[par.value[0]]}</strong>: <strong>${BRMM.fmtPct(val, 2)}</strong>${flag}`;
          },
        },
        grid: { left: 215, right: 20, top: 18, bottom: 56 },
        xAxis: { type: 'category', data: tickers, axisLabel: { color: p.muted, fontWeight: 600, fontSize: 10, rotate: tickers.length > 10 ? 35 : 0, interval: 0 } },
        yAxis: { type: 'category', data: yLabels, axisLabel: { color: p.muted, fontSize: 10.5 } },
        visualMap: {
          min: minVal - vSpan * 0.05,
          max: maxVal + vSpan * 0.05,
          show: false,
          inRange: { color: [c.red, p.grid, c.tsmad] },
        },
        series: [{
          type: 'heatmap',
          data: heatData,
          label: { show: tickers.length <= 12, formatter: (par) => `${BRMM.fmtNum(par.value[2], 1)}%`, fontSize: 10, color: p.text },
          itemStyle: { borderColor: p.dark ? '#0b1120' : '#ffffff', borderWidth: 1 },
        }],
      });
    };

    const renderBacktest = (cfg) => {
      const unavail = document.getElementById('pf-bt-unavailable');
      const content = document.getElementById('pf-bt-content');
      const btMeta = document.getElementById('pf-bt-meta');
      if (!unavail || !content || !btMeta) return;
      try {
        if (!btData || !btData.available || !(btData.dates || []).length) {
          unavail.hidden = false;
          content.hidden = true;
          unavail.textContent = !hasBacktestField
            ? 'O arquivo data/portfolio.json publicado ainda não contém os dados do backtest de 6 meses (backtest_6m). Execute o workflow de atualização (pode marcar skip_ingest: true) e recarregue com Ctrl+Shift+R.'
            : (btData?.reason || 'Dados insuficientes para backtest de 6 meses.');
          btMeta.textContent = 'Indisponível';
          return;
        }
        unavail.hidden = true;
        content.hidden = false;
        const netBt = isNetTax();
        btMeta.textContent =
          `Janela: ${btData.start_date} a ${btData.end_date} (${btData.trading_days} pregões) · Benchmark: ${btBenchLabel}${netBt ? ' · Líquido de IR PF (resgate 6m: ETFs 15%, FII/FI-Infra 0%, CDI 20%)' : ' · Bruto'}`;
        document.getElementById('pf-bt-curve-sub').textContent =
          `Base 100 em ${btData.start_date} · rebalanceamento mensal${netBt ? ' · líquido de IR PF no resgate' : ''}`;

        const srcEntries = Object.entries(btData.asset_sources || {});
        document.getElementById('pf-bt-sources').textContent =
          `Séries utilizadas no backtest: ${srcEntries.map(([tk, s]) => `${tk}: ${s}`).join(' · ')}.`;

      const allocs = cfg.allocations || [];
      const wMap = (field) => {
        const out = {};
        allocs.forEach((a) => { out[a.ticker] = (a[field] || 0) / 100.0; });
        return out;
      };

      const simTsmad = simulatePortfolio(wMap('tsmad_pct'), false, netBt);
      const simBl = simulatePortfolio(wMap('bl_pct'), false, netBt);
      const simCons = simulatePortfolio(wMap('consenso_pct'), false, netBt);
      const simMkt = simulatePortfolio(wMap('mercado_pct'), false, netBt);
      const simBench = simulatePortfolio({}, true, netBt);

      btSummaryTable.update([
        { name: 'Target Semi-MAD', ...simTsmad },
        { name: 'Black–Litterman (Idzorek)', ...simBl },
        { name: 'Consenso (50/50)', ...simCons },
        { name: 'Equilíbrio de Mercado', ...simMkt },
        { name: `Benchmark (${btBenchLabel}${netBt ? ' líq. IR' : ''})`, ...simBench },
      ]);

      const months = btData.months || [];
      const mRows = months.map((m, idx) => ({
        month: m,
        tsmad_pct: simTsmad.monthlyPct[idx],
        bl_pct: simBl.monthlyPct[idx],
        consenso_pct: simCons.monthlyPct[idx],
        mercado_pct: simMkt.monthlyPct[idx],
        bench_pct: simBench.monthlyPct[idx],
        ex_tsmad_pp: Number((simTsmad.monthlyPct[idx] - simBench.monthlyPct[idx]).toFixed(2)),
        ex_bl_pp: Number((simBl.monthlyPct[idx] - simBench.monthlyPct[idx]).toFixed(2)),
        ex_cons_pp: Number((simCons.monthlyPct[idx] - simBench.monthlyPct[idx]).toFixed(2)),
      }));
      btMonthlyTable.update(mRows);

      const p = BRMM.themePalette();
      const c = pfColors();
      const dates = btData.dates || [];

      const eqSeries = [];
      const mSeries = [];
      const ddSeries = [];
        const addPf = (chk, name, sim, color, dashed = false) => {
          if (chk && !chk.checked) return;
        eqSeries.push({
          name,
          type: 'line',
          data: sim.equity,
          showSymbol: false,
          lineStyle: { color, width: dashed ? 2 : 2.4, type: dashed ? 'dashed' : 'solid' },
          itemStyle: { color },
        });
        mSeries.push({
          name,
          type: 'bar',
          data: sim.monthlyPct,
          itemStyle: { color },
        });
        if (name !== btBenchLabel) {
          ddSeries.push({
            name,
            type: 'line',
            data: sim.drawdown,
            showSymbol: false,
            lineStyle: { color, width: 2 },
            itemStyle: { color },
            areaStyle: { color: BRMM.hexToRgba(color, 0.08) },
          });
        }
      };

      addPf(btChkTsmad, 'Target Semi-MAD', simTsmad, c.tsmad);
      addPf(btChkBl, 'BL (Idzorek)', simBl, c.bl);
      addPf(btChkCons, 'Consenso (50/50)', simCons, c.consenso);
      addPf(btChkMkt, 'Equilíbrio', simMkt, c.mercado);
      addPf(btChkBench, btBenchLabel, simBench, c.amber, true);

      BRMM.createChart('chart-pf-bt-curve')?.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', valueFormatter: (v) => BRMM.fmtNum(v, 2) },
        legend: { top: 0, textStyle: { color: p.muted } },
        grid: { left: 54, right: 22, top: 44, bottom: 38 },
        xAxis: { type: 'category', data: dates, axisLabel: { color: p.muted } },
        yAxis: { type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
        series: eqSeries,
      });

      BRMM.createChart('chart-pf-bt-monthly')?.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', valueFormatter: (v) => BRMM.fmtPct(v, 2) },
        legend: { top: 0, textStyle: { color: p.muted } },
        grid: { left: 52, right: 16, top: 44, bottom: 36 },
        xAxis: { type: 'category', data: months, axisLabel: { color: p.muted } },
        yAxis: { type: 'value', axisLabel: { color: p.muted, formatter: '{value}%' }, splitLine: { lineStyle: { color: p.grid } } },
        series: mSeries,
      });

        BRMM.createChart('chart-pf-bt-dd')?.setOption({
          backgroundColor: 'transparent',
          tooltip: { trigger: 'axis', valueFormatter: (v) => BRMM.fmtPct(v, 2) },
          legend: { top: 0, textStyle: { color: p.muted } },
          grid: { left: 52, right: 16, top: 44, bottom: 36 },
          xAxis: { type: 'category', data: dates, axisLabel: { color: p.muted } },
          yAxis: { type: 'value', max: 0, axisLabel: { color: p.muted, formatter: '{value}%' }, splitLine: { lineStyle: { color: p.grid } } },
          series: ddSeries,
        });
      } catch (btErr) {
        unavail.hidden = false;
        content.hidden = true;
        unavail.textContent = `Erro ao renderizar backtest de 6 meses: ${btErr.message}`;
        btMeta.textContent = 'Erro';
      }
    };

    const renderScenarioOverview = () => {
      const p = BRMM.themePalette();
      const mp = BRMM.modelPalette();
      const activeScens = getActiveAssetScenarios();
      const scenSubEl = document.getElementById('pf-scen-sub');
      if (scenSubEl) {
        scenSubEl.textContent = isNetTax()
          ? 'Retornos líquidos de IR (PF · 252 DU: 0% FII/FI-Infra, 15% ETFs sobre ganhos positivos)'
          : 'Retornos brutos (antes de IR) projetados em 252 DU';
      }
      scenTable.update(activeScens);

      // Retornos projetados por cenário/modelo (barras agrupadas)
      const tickers = activeScens.map((a) => a.ticker);
      BRMM.createChart('chart-pf-scenarios')?.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', valueFormatter: (v) => BRMM.fmtPct(v, 2) },
        legend: { top: 0, textStyle: { color: p.muted } },
        grid: { left: 54, right: 20, top: 44, bottom: 56 },
        xAxis: { type: 'category', data: tickers, axisLabel: { color: p.muted, rotate: tickers.length > 10 ? 35 : 0, interval: 0, fontSize: 10 } },
        yAxis: { type: 'value', axisLabel: { color: p.muted, formatter: '{value}%' }, splitLine: { lineStyle: { color: p.grid } } },
        series: [
          { name: 'Regra Pessimista', type: 'bar', data: activeScens.map((a) => a.regra_pess), itemStyle: { color: mp.regraPess } },
          { name: 'Regra Base', type: 'bar', data: activeScens.map((a) => a.regra_base), itemStyle: { color: mp.regra } },
          { name: 'Regra Otimista', type: 'bar', data: activeScens.map((a) => a.regra_opt), itemStyle: { color: mp.regraOpt } },
          { name: 'ML (Ridge)', type: 'bar', data: activeScens.map((a) => a.ml_mid), itemStyle: { color: mp.ml } },
          { name: 'BVAR (Minnesota)', type: 'bar', data: activeScens.map((a) => a.bvar_mid), itemStyle: { color: mp.bvar } },
        ],
      });
    };

    const renderStaticCharts = () => {
      const p = BRMM.themePalette();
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
        grid: { left: 68, right: 18, top: 12, bottom: 62 },
        xAxis: { type: 'category', data: corr.tickers, axisLabel: { color: p.muted, rotate: 45, fontSize: 9.5, interval: 0 } },
        yAxis: { type: 'category', data: corr.tickers, axisLabel: { color: p.muted, fontSize: 9.5, interval: 0 } },
        visualMap: {
          min: -1,
          max: 1,
          show: false,
          inRange: { color: [c.red, p.grid, c.consenso] },
        },
        series: [{
          type: 'heatmap',
          data: heatData,
          label: { show: corr.tickers.length <= 12, formatter: (par) => BRMM.fmtNum(par.value[2], 1), fontSize: 10, color: p.text },
        }],
      });

      renderScenarioOverview();
    };

    const computeParityStats = (jsCfg, pyCfg) => {
      if (!jsCfg || !pyCfg) return null;
      const pyByTk = Object.fromEntries((pyCfg.allocations || []).map((a) => [a.ticker, a]));
      let maxDTsmad = 0;
      let maxDBl = 0;
      let maxDMu = 0;
      const rows = (jsCfg.allocations || []).map((a) => {
        const b = pyByTk[a.ticker] || {};
        const dTsmad = Number((a.tsmad_pct - (b.tsmad_pct ?? 0)).toFixed(2));
        const dBl = Number((a.bl_pct - (b.bl_pct ?? 0)).toFixed(2));
        const dMu = Number((a.mu_bl_pct - (b.mu_bl_pct ?? 0)).toFixed(2));
        if (Math.abs(dTsmad) > maxDTsmad) maxDTsmad = Math.abs(dTsmad);
        if (Math.abs(dBl) > maxDBl) maxDBl = Math.abs(dBl);
        if (Math.abs(dMu) > maxDMu) maxDMu = Math.abs(dMu);
        return {
          ticker: a.ticker,
          tsmad_js: a.tsmad_pct,
          tsmad_py: b.tsmad_pct ?? 0,
          d_tsmad: dTsmad,
          bl_js: a.bl_pct,
          bl_py: b.bl_pct ?? 0,
          d_bl: dBl,
          mu_js: a.mu_bl_pct,
          mu_py: b.mu_bl_pct ?? 0,
          d_mu: dMu,
        };
      });
      return {
        maxDTsmad: Number(maxDTsmad.toFixed(2)),
        maxDBl: Number(maxDBl.toFixed(2)),
        maxDMu: Number(maxDMu.toFixed(2)),
        maxOverall: Number(Math.max(maxDTsmad, maxDBl, maxDMu).toFixed(2)),
        rows,
      };
    };

    const renderParityPanel = (jsCfg, pyCfg, isCustom) => {
      if (!parityPanel) return;
      const show = Boolean(compareChk && compareChk.checked);
      parityPanel.hidden = !show;
      if (!show) return;

      if (!jsCfg || !pyCfg) {
        if (paritySummary) paritySummary.innerHTML = '';
        if (parityNote) {
          parityNote.hidden = false;
          parityNote.textContent = isCustom
            ? 'Os parâmetros atuais são personalizados (fora da grade pré-computada em Python). Restaure os presets para comparar lado a lado JS × Python.'
            : 'Dados comparativos indisponíveis para esta combinação.';
        }
        if (paritySub) paritySub.textContent = isCustom ? 'Parâmetro livre — apenas motor JS' : 'Sem referência Python';
        parityTable.update([]);
        return;
      }

      const parity = computeParityStats(jsCfg, pyCfg);
      if (parityNote) {
        parityNote.hidden = parity.maxDTsmad <= 0.15;
        parityNote.textContent = parity.maxDTsmad > 0.15
          ? 'Nota: no Target Semi-MAD (LP), dois vértices distintos podem produzir o mesmo risco/retorno ótimo em cenários degenerados — compare também E[R] e Semi-MAD nos cartões acima.'
          : '';
      }
      if (paritySub) {
        paritySub.textContent = `Preset: ${scSel.value} | ${tgtSel.value} | ${confSel.value} | ${capSel.value} | ${taxBadgeLabel()} · JS ${BRMM.fmtNum(jsCfg.elapsed_ms, 1)} ms`;
      }
      if (paritySummary) {
        paritySummary.innerHTML = [
          ['Δ máx. Semi-MAD', `${BRMM.fmtNum(parity.maxDTsmad, 2)} p.p.`],
          ['Δ máx. Black–Litterman', `${BRMM.fmtNum(parity.maxDBl, 2)} p.p.`],
          ['Δ máx. μ_BL', `${BRMM.fmtNum(parity.maxDMu, 2)} p.p.`],
          ['Tempo de execução (JS)', `${BRMM.fmtNum(jsCfg.elapsed_ms, 1)} ms`],
        ].map(([lbl, val]) => `
          <div class="pf-parity-stat">
            <div class="pf-parity-stat-lbl">${lbl}</div>
            <div class="pf-parity-stat-val">${val}</div>
          </div>`).join('');
      }
      parityTable.update(parity.rows);
    };

    const renderActive = () => {
      const p = BRMM.themePalette();
      const c = pfColors();
      const scMode = scSel.value;
      const tmMode = tgtSel.value;
      const cmMode = confSel.value;
      const cpMode = capSel.value;
      const taxMode = getTaxMode();
      const isCustom = tmMode === 'custom' || cmMode === 'custom' || cpMode === 'custom';
      const key = `${scMode}|${tmMode}|${cmMode}|${cpMode}`;
      const activePyConfigs = taxMode === 'liquido_ir' ? configsNet : configs;
      const pyCfg = isCustom ? null : (activePyConfigs[key] || null);

      const tauPct = Number.isFinite(Number(tauInput?.value)) ? clampNum(Number(tauInput.value), -20, 40) : presetTargetPct(tmMode);
      const capPct = Number.isFinite(Number(capInput?.value)) ? clampNum(Number(capInput.value), minCapPct, 100) : presetCapPct(cpMode);
      const confPct = Number.isFinite(Number(confInput?.value)) ? clampNum(Number(confInput.value), 1, 99) : presetConfPct(cmMode);

      const preferJs = !engineSel || engineSel.value === 'js';
      let jsCfg = null;
      if (jsInputs && engine && (preferJs || isCustom || (compareChk && compareChk.checked) || pyCfg || taxMode === 'liquido_ir')) {
        jsCfg = engine.computeConfig(jsInputs, {
          scenarioMode: scMode,
          targetTau: tauPct / 100.0,
          wMax: capPct / 100.0,
          confMode: cmMode,
          confAvg: cmMode === 'custom' ? confPct / 100.0 : null,
          taxMode,
        });
      }

      let cfg = null;
      let usedEngine = 'python';
      if ((preferJs || isCustom || !pyCfg) && jsCfg) {
        cfg = jsCfg;
        usedEngine = 'js';
      } else if (pyCfg) {
        cfg = pyCfg;
        usedEngine = 'python';
      }

      if (!cfg) {
        const btMeta = document.getElementById('pf-bt-meta');
        if (btMeta) btMeta.textContent = 'Configuração não encontrada';
        return;
      }

      if (engineStatusEl) {
        const taxTag = taxMode === 'liquido_ir' ? ' · Líq. IR PF' : ' · Bruto';
        if (usedEngine === 'js') {
          const srcTag = jsInputs && jsInputs.source === 'reconstructed' ? ' (insumos reconstruídos de legado)' : '';
          if (pyCfg && jsCfg) {
            const parity = computeParityStats(jsCfg, pyCfg);
            engineStatusEl.textContent = `JS dinâmico${taxTag}${srcTag} · ${BRMM.fmtNum(jsCfg.elapsed_ms, 1)} ms · Δ máx. BL vs PY: ${BRMM.fmtNum(parity.maxDBl, 2)} p.p. · Semi-MAD: ${BRMM.fmtNum(parity.maxDTsmad, 2)} p.p.`;
          } else {
            engineStatusEl.textContent = `JS dinâmico${taxTag}${srcTag} · ${BRMM.fmtNum(jsCfg.elapsed_ms, 1)} ms · τ=${BRMM.fmtNum(cfg.target_pct, 2)}% · w_max=${BRMM.fmtNum(cfg.w_max_pct, 0)}% · conf=${BRMM.fmtNum(cfg.avg_confidence_pct, 1)}%`;
          }
        } else {
          engineStatusEl.textContent = `Python pré-computado (SciPy HiGHS / SLSQP)${taxTag} · preset ${key}`;
        }
      }
      renderParityPanel(jsCfg, pyCfg, isCustom);

      const renderAssumptionsPanel = () => {
        if (!assumptionsPanel || assumptionsPanel.hidden || !pricingInputs) return;
        activeTauForMatrix = Number(cfg.target_pct ?? 0);
        const st = pricingInputs.initial_state || {};
        if (initStateGrid) {
          initStateGrid.innerHTML = [
            ['Selic₀ (meta)', BRMM.fmtPct(st.selic_0, 2)],
            ['IPCA₀ (12m) / BE 2a₀', `${BRMM.fmtPct(st.ipca_0, 2)} / ${BRMM.fmtPct(st.be_2y_0 ?? st.ipca_0, 2)}`],
            ['PTAX₀', `R$ ${BRMM.fmtNum(st.ptax_0, 2)}`],
            ['Ibovespa₀ / IBC-Br₀', `${BRMM.fmtNum(st.bvsp_0, 0)} pts / ${BRMM.fmtNum(st.ibcbr_0 ?? 100, 1)}`],
            ['DBGG₀ / PIB', BRMM.fmtPct(st.dbgg_0, 1)],
            ['EMBI+ Brasil₀ (risco-país)', `${BRMM.fmtNum(st.embi_0 ?? 220, 0)} bps (z=${fmtSignedNum(st.embi_z_0 ?? 0, 2)})`],
            ['Juro EUA (us_rf₀)', BRMM.fmtPct((st.us_rf_0 ?? 0.04) * 100, 2)],
            ['Risco Recessão EUA₀ / FCI', `${BRMM.fmtPct((st.us_rec_prob_0 ?? 0.25) * 100, 0)} / ${fmtSignedNum(st.global_fci_0 ?? 0, 2)}`],
            ['y_pré (2a / 3a / 5a)', `${BRMM.fmtNum((st.y_pre_short_0 ?? 0) * 100, 2)}% / ${BRMM.fmtNum((st.y_pre_mid_0 ?? 0) * 100, 2)}% / ${BRMM.fmtNum((st.y_pre_long_0 ?? 0) * 100, 2)}%`],
            ['y_real (2a / 5a / 10a)', `${BRMM.fmtNum((st.y_real_short_0 ?? 0) * 100, 2)}% / ${BRMM.fmtNum((st.y_real_mid_0 ?? 0) * 100, 2)}% / ${BRMM.fmtNum((st.y_real_long_0 ?? 0) * 100, 2)}%`],
            ['Tributação (PF) / Alvo τ', `${taxBadgeLabel()} · ${BRMM.fmtPct(cfg.target_pct, 2)}`],
            ['Covariância / δ / τ_BL', `${covLabel} · δ=${BRMM.fmtNum(meta.delta_risk_aversion, 1)}`],
          ].map(([lbl, val]) => `
            <div class="pf-parity-stat">
              <div class="pf-parity-stat-lbl">${lbl}</div>
              <div class="pf-parity-stat-val" style="font-size:0.86rem;">${val}</div>
            </div>`).join('');
        }

        const matMap = taxMode === 'liquido_ir' ? data.scenario_matrices_net : data.scenario_matrices;
        const activeMat = cfg.scenario_matrix || (matMap && matMap[scMode]) || buildFallbackScenarioMatrix(scMode);
        const activeProbBySc = Object.fromEntries((activeMat.rows || []).map((r) => [r.scenario_id, Number(r.prob_pct || 0)]));

        if (pricingInputs.has_full_macros && engine && engine.computeMacroFactors) {
          if (macroScensNote) macroScensNote.hidden = true;
          const mRows = pricingInputs.scen_order.map((sc) => {
            const mTarget = pricingInputs.macro_scenarios[sc] || {};
            const f = engine.computeMacroFactors(mTarget, st);
            return {
              label: pricingInputs.scen_labels[sc] || sc,
              prob_pct: activeProbBySc[sc] || 0,
              selic_t: f.selicT,
              ipca_t: f.ipcaT,
              ptax_t: f.ptaxT,
              bvsp_t: f.bvspT,
              dbgg_t: f.dbggT,
              g_ibc_pct: f.gIbc * 100,
              r_fx_pct: f.rFx * 100,
              r_bvsp_pct: f.rBvsp * 100,
              dy_pre_pct: f.dyPreM * 100,
              dy_real_m_pct: f.dyRealM * 100,
              d_credit: f.dCredit,
              d_risk: f.dRiskGlobal,
            };
          });
          macroScensTable.update(mRows);
        } else {
          if (macroScensNote) {
            macroScensNote.hidden = false;
            macroScensNote.textContent = 'O arquivo data/portfolio.json publicado ainda não contém o bloco pricing_inputs com os 9 vetores macro exatos. Execute o workflow de atualização para ver os choques derivados completos; abaixo são exibidas as fórmulas estruturais e os retornos já publicados.';
          }
          macroScensTable.update([]);
        }

        const allocByTk = Object.fromEntries((cfg.allocations || []).map((a) => [a.ticker, a]));
        const scenByTk = Object.fromEntries(getActiveAssetScenarios().map((a) => [a.ticker, a]));
        const selTk = (detailAssetSel && detailAssetSel.value) || (pricingInputs.asset_specs[0] && pricingInputs.asset_specs[0].ticker) || 'LFTB11';
        const selSc = (detailScenSel && detailScenSel.value) || 'regra_base';
        const spec = pricingInputs.asset_specs.find((a) => a.ticker === selTk) || pricingInputs.asset_specs[0];
        const al = allocByTk[selTk] || {};
        const scObj = scenByTk[selTk] || {};

        if (assetSummaryGrid && spec) {
          const irLabel = Number(spec.tax_rate_ir_pct ?? 15) <= 0 ? '0% (Isento PF)' : `${BRMM.fmtPct(spec.tax_rate_ir_pct, 0)}`;
          assetSummaryGrid.innerHTML = [
            ['Classe / Duração', `${spec.asset_class} · ${BRMM.fmtNum(spec.duration_mod, 2)} a`],
            ['Convexidade / Taxa / IR PF', `${BRMM.fmtNum(spec.convexity, 1)} · ${BRMM.fmtPct(spec.annual_fee_pct, 2)} · ${irLabel}`],
            ['Vol. / Peso Equilíbrio', `${BRMM.fmtPct(al.vol_pct ?? spec.default_vol_pct, 2)} · ${BRMM.fmtPct(al.mercado_pct, 1)}`],
            ['Pesos atuais (SM / BL / Cons.)', `${BRMM.fmtPct(al.tsmad_pct, 1)} / ${BRMM.fmtPct(al.bl_pct, 1)} / ${BRMM.fmtPct(al.consenso_pct, 1)}`],
            ['Ret. Equilíbrio Π', BRMM.fmtPct(al.pi_pct, 2)],
            ['View Q (μ = πᵀR)', BRMM.fmtPct(al.q_pct, 2)],
            ['Posterior μ_BL', BRMM.fmtPct(al.mu_bl_pct, 2)],
            ['Confiança Idzorek (c_k)', `${BRMM.fmtPct(al.conf_pct, 0)} (√Ω ${BRMM.fmtPct(al.omega_std_pct, 2)})`],
          ].map(([lbl, val]) => `
            <div class="pf-parity-stat">
              <div class="pf-parity-stat-lbl">${lbl}</div>
              <div class="pf-parity-stat-val" style="font-size:0.86rem;">${val}</div>
            </div>`).join('');
        }

        if (assetFormulaBox && spec) {
          let stepsHtml = '';
          if (pricingInputs.has_full_macros && engine && engine.decomposeAssetScenario) {
            const dec = engine.decomposeAssetScenario(selTk, pricingInputs.macro_scenarios[selSc] || {}, st, taxMode);
            const scLbl = pricingInputs.scen_labels[selSc] || selSc;
            stepsHtml = `
              <div style="margin-top:8px;"><strong>Substituição numérica — ${scLbl} (252 DU · ${taxBadgeLabel()}):</strong></div>
              <ol class="pf-steps-list">${dec.steps.map((line) => `<li>${line}</li>`).join('')}</ol>
            `;
            const detailRows = pricingInputs.scen_order.map((sc) => {
              const d = engine.decomposeAssetScenario(selTk, pricingInputs.macro_scenarios[sc] || {}, st, taxMode);
              return {
                label: pricingInputs.scen_labels[sc] || sc,
                prob_pct: activeProbBySc[sc] || 0,
                carry_pct: Number(d.carry_pct.toFixed(2)),
                effect_label: d.effect_label,
                effect_pct: Number(d.effect_pct.toFixed(2)),
                spread_pct: Number(d.spread_pct.toFixed(2)),
                fee_pct: Number(d.fee_pct.toFixed(2)),
                tax_impact_pct: Number((d.tax_impact_pct || 0).toFixed(2)),
                ret_pct: Number(d.ret_pct.toFixed(2)),
                clipped: d.clipped,
              };
            });
            assetScenDetailTable.update(detailRows);
          } else {
            const fallbackRows = pricingInputs.scen_order.map((sc) => ({
              label: pricingInputs.scen_labels[sc] || sc,
              prob_pct: activeProbBySc[sc] || 0,
              carry_pct: null,
              effect_label: spec.method,
              effect_pct: null,
              spread_pct: null,
              fee_pct: -spec.annual_fee_pct,
              tax_impact_pct: null,
              ret_pct: scObj[sc] ?? null,
              clipped: false,
            }));
            assetScenDetailTable.update(fallbackRows);
          }

          assetFormulaBox.innerHTML = `
            <div><strong>${spec.ticker} — ${spec.label_pt}</strong> · <em>${spec.method}</em></div>
            <code class="pf-formula-code">${spec.formula}</code>
            <div class="page-meta" style="margin-top:6px;">${spec.proxy_note}${spec.tax_note_pt ? ` · <strong>IR PF:</strong> ${spec.tax_note_pt}` : ''}</div>
            ${stepsHtml}
          `;
        }

        const allRows = pricingInputs.asset_specs.map((a) => {
          const alRow = allocByTk[a.ticker] || {};
          return {
            ticker: a.ticker,
            asset_class: a.asset_class,
            method: a.method,
            duration_mod: a.duration_mod,
            convexity: a.convexity,
            annual_fee_pct: a.annual_fee_pct,
            tax_rate_ir_pct: a.tax_rate_ir_pct ?? Number((getTaxRateForTicker(a.ticker) * 100).toFixed(1)),
            vol_pct: alRow.vol_pct ?? a.default_vol_pct,
            mkt_weight_pct: alRow.mercado_pct ?? 0,
            q_pct: alRow.q_pct ?? null,
            mu_bl_pct: alRow.mu_bl_pct ?? null,
            formula: a.formula,
            proxy_note: a.proxy_note,
          };
        });
        assumptionsAllTable.update(allRows);
      };
      renderAssumptionsPanel();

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
          `Carteira neutra de referência (<em>prior</em> <code>w<sub>mkt</sub></code>), sem incorporar visões de cenário: ${(data.assets || []).map((a) => `${a.ticker} ${BRMM.fmtNum(a.mkt_weight_pct, 0)}%`).join(', ')}. Serve como ponto de partida do Black–Litterman e benchmark de comparação.`,
          'info-tip-right',
        ],
      ];
      document.getElementById('pf-kpi-grid').innerHTML = kpiCards.map(([title, st, info, alignCls]) => {
        if (!st) return '';
        return `
          <div class="kpi-card">
            <div class="kpi-label-row">
              <div class="kpi-label">${title}${taxMode === 'liquido_ir' ? ' · Líq. IR' : ''}</div>
              <button type="button" class="info-tip ${alignCls}" aria-label="Definição de ${title}">i<span class="info-tip-box">${info}</span></button>
            </div>
            <div class="kpi-value">${BRMM.fmtPct(st.exp_return_pct, 2)}</div>
            <div class="kpi-delta">Vol: ${BRMM.fmtPct(st.volatility_pct, 1)} · Sharpe: ${BRMM.fmtNum(st.sharpe, 2)}</div>
            <div class="kpi-delta">Semi-MAD: ${BRMM.fmtPct(st.target_semi_mad_pct, 2)} · P(≥τ): ${BRMM.fmtPct(st.prob_beat_target_pct, 0)}</div>
          </div>`;
      }).join('');

      document.getElementById('pf-alloc-sub').textContent =
        `${taxBadgeLabel()} · Alvo τ = ${BRMM.fmtPct(cfg.target_pct, 2)} · Teto = ${BRMM.fmtPct(cfg.w_max_pct, 0)} · Confiança média Idzorek = ${BRMM.fmtPct(cfg.avg_confidence_pct, 1)}`;
      document.getElementById('pf-idzorek-sub').textContent =
        `${taxBadgeLabel()} · Confiança média calibrada: ${BRMM.fmtPct(cfg.avg_confidence_pct, 1)} (0% = Π mercado, 100% = Q projeção)`;

      const allocs = cfg.allocations || [];
      allocTable.update(allocs);
      const tickers = allocs.map((a) => a.ticker);

      // 1. Alocação agrupada (Target Semi-MAD vs BL Idzorek vs Consenso vs Equilíbrio)
      BRMM.createChart('chart-pf-alloc')?.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', valueFormatter: (v) => BRMM.fmtPct(v, 1) },
        legend: { top: 0, textStyle: { color: p.muted } },
        grid: { left: 54, right: 20, top: 44, bottom: 56 },
        xAxis: { type: 'category', data: tickers, axisLabel: { color: p.muted, rotate: tickers.length > 10 ? 35 : 0, interval: 0, fontSize: 10 } },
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
        grid: { left: 54, right: 20, top: 44, bottom: 56 },
        xAxis: { type: 'category', data: tickers, axisLabel: { color: p.muted, rotate: tickers.length > 10 ? 35 : 0, interval: 0, fontSize: 10 } },
        yAxis: { type: 'value', axisLabel: { color: p.muted, formatter: '{value}%' }, splitLine: { lineStyle: { color: p.grid } } },
        series: [
          { name: 'Equilíbrio Π', type: 'bar', data: allocs.map((a) => a.pi_pct), itemStyle: { color: c.mercado } },
          { name: 'View Q (Modelos)', type: 'bar', data: allocs.map((a) => a.q_pct), itemStyle: { color: c.amber } },
          { name: 'Posterior μ_BL', type: 'bar', data: allocs.map((a) => a.mu_bl_pct), itemStyle: { color: c.bl } },
        ],
      });

      // 3. Fronteira Eficiente Target Semi-MAD
      const frontierPts = (cfg.frontier || []).map((pt) => [pt.tsmad_pct, pt.exp_return_pct]);
      const uniquePts = new Set(frontierPts.map((pt) => `${pt[0]}|${pt[1]}`));
      const isDegenerate = Boolean(cfg.frontier_degenerate) || uniquePts.size <= 1;
      const assetPts = (cfg.asset_points || []).map((ap) => ({
        name: ap.ticker,
        value: [ap.tsmad_pct, ap.exp_return_pct],
      }));
      const borderCol = p.dark ? '#0b1120' : '#ffffff';
      const markers = [
        { name: 'Equilíbrio', value: [pfs.mercado.target_semi_mad_pct, pfs.mercado.exp_return_pct], symbol: 'rect', symbolSize: 12, itemStyle: { color: c.mercado, borderColor: borderCol, borderWidth: 1.5 } },
        { name: 'Consenso', value: [pfs.consenso.target_semi_mad_pct, pfs.consenso.exp_return_pct], symbol: 'triangle', symbolSize: 14, itemStyle: { color: c.consenso, borderColor: borderCol, borderWidth: 1.5 } },
        { name: 'BL (Idzorek)', value: [pfs.bl.target_semi_mad_pct, pfs.bl.exp_return_pct], symbol: 'diamond', symbolSize: 16, itemStyle: { color: c.bl, borderColor: borderCol, borderWidth: 1.5 } },
        { name: 'Target Semi-MAD', value: [pfs.tsmad.target_semi_mad_pct, pfs.tsmad.exp_return_pct], symbol: 'circle', symbolSize: 11, itemStyle: { color: c.tsmad, borderColor: borderCol, borderWidth: 1.5 } },
      ];
      const frontierSub = document.getElementById('pf-frontier-sub');
      const frontierNote = document.getElementById('pf-frontier-note');
      if (frontierSub) {
        frontierSub.textContent = isDegenerate
          ? `Ponto único dominante (τ = ${BRMM.fmtPct(cfg.target_pct, 2)} · Semi-MAD mínimo = ${BRMM.fmtPct(frontierPts[0]?.[0] ?? 0, 2)})`
          : 'Retorno Esperado × Risco de Baixa abaixo de τ (%)';
      }
      if (frontierNote) {
        frontierNote.hidden = !isDegenerate;
        frontierNote.textContent = isDegenerate
          ? `Com τ = ${BRMM.fmtPct(cfg.target_pct, 2)} e teto ${BRMM.fmtPct(cfg.w_max_pct, 0)}%, a carteira de maior retorno esperado já atinge o menor Target Semi-MAD possível (${BRMM.fmtPct(frontierPts[0]?.[0] ?? 0, 2)}), colapsando a fronteira eficiente em um único ponto dominante. Mude o alvo τ para "Bater Selic/CDI esperada" ou observe os ativos individuais (pontos cinza) abaixo para ver o risco-retorno de cada papel.`
          : '';
      }
      BRMM.createChart('chart-pf-frontier')?.setOption({
        backgroundColor: 'transparent',
        tooltip: {
          trigger: 'item',
          formatter: (par) => {
            if (!par.value) return '';
            const lbl = par.seriesName === 'Carteiras' || par.seriesName === 'Ativos individuais' ? par.data.name : 'Fronteira';
            return `<strong>${lbl}</strong><br/>Semi-MAD: ${BRMM.fmtPct(par.value[0], 2)}<br/>E[R]: ${BRMM.fmtPct(par.value[1], 2)}`;
          },
        },
        legend: { top: 0, textStyle: { color: p.muted } },
        grid: { left: 56, right: 28, top: 44, bottom: 44 },
        xAxis: {
          name: 'Target Semi-MAD (%)',
          nameLocation: 'middle',
          nameGap: 26,
          type: 'value',
          min: (v) => (v.min <= 0.05 ? -0.15 : Math.max(0, Number((v.min - 0.15).toFixed(2)))),
          axisLabel: { color: p.muted, formatter: (v) => (v < 0 ? '' : `${BRMM.fmtNum(v, 1)}`) },
          splitLine: { lineStyle: { color: p.grid } },
        },
        yAxis: { name: 'E[R] (%)', type: 'value', scale: true, axisLabel: { color: p.muted }, splitLine: { lineStyle: { color: p.grid } } },
        series: [
          {
            name: 'Fronteira Semi-MAD',
            type: 'line',
            smooth: true,
            data: frontierPts,
            lineStyle: { color: c.tsmad, width: 2, type: 'dashed' },
            itemStyle: { color: c.tsmad },
            symbolSize: isDegenerate ? 9 : 5,
            z: 2,
          },
          {
            name: 'Ativos individuais',
            type: 'scatter',
            data: assetPts,
            symbol: 'circle',
            symbolSize: 7,
            itemStyle: { color: BRMM.hexToRgba(p.muted, 0.55) },
            label: { show: true, position: 'right', formatter: (par) => par.data.name, color: p.muted, fontSize: 10 },
            z: 3,
          },
          {
            name: 'Carteiras',
            type: 'scatter',
            data: markers,
            z: 5,
          },
        ],
      });

      // 4. Donut por Classe (Consenso 50/50)
      const byClass = {};
      allocs.forEach((a) => {
        byClass[a.asset_class] = (byClass[a.asset_class] || 0) + a.consenso_pct;
      });
      const classPalette = [c.consenso, c.tsmad, c.bl, c.amber, c.cyan, c.red, '#6366f1', '#ec4899', '#14b8a6'];
      const classEntries = Object.entries(byClass).map(([name, value], idx) => ({
        name,
        value: Number(value.toFixed(1)),
        itemStyle: { color: classPalette[idx % classPalette.length] },
      }));
      BRMM.createChart('chart-pf-classes')?.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'item', formatter: '{b}: <strong>{c}%</strong>' },
        legend: { bottom: 0, type: 'scroll', textStyle: { color: p.muted, fontSize: 10.5 } },
        series: [{
          type: 'pie',
          radius: ['44%', '68%'],
          center: ['50%', '43%'],
          data: classEntries,
          label: { color: p.text, formatter: '{b}\n{c}%', fontSize: 10 },
        }],
      });

      renderReturnMatrix(cfg);
      renderBacktest(cfg);
    };

    const bindRangeAndInput = (rangeEl, numEl, selEl, lo, hi, decimals) => {
      if (!rangeEl || !numEl) return;
      const applyValue = (rawVal, rewriteNumInput) => {
        if (rawVal === '' || rawVal === '-') return;
        const num = Number(rawVal);
        if (!Number.isFinite(num)) return;
        if (!rewriteNumInput && (num < lo || num > hi)) return;
        const clamped = Number(clampNum(num, lo, hi).toFixed(decimals));
        if (rewriteNumInput) {
          syncInputPair(rangeEl, numEl, clamped);
        } else {
          rangeEl.value = String(clampNum(clamped, Number(rangeEl.min), Number(rangeEl.max)));
        }
        if (selEl && jsInputs) selEl.value = 'custom';
        renderActive();
      };
      rangeEl.addEventListener('input', (ev) => applyValue(ev.target.value, true));
      numEl.addEventListener('input', (ev) => applyValue(ev.target.value, false));
      numEl.addEventListener('change', (ev) => applyValue(ev.target.value, true));
    };

    bindRangeAndInput(tauRange, tauInput, tgtSel, -20, 40, 2);
    bindRangeAndInput(confRange, confInput, confSel, 1, 99, 1);
    bindRangeAndInput(capRange, capInput, capSel, minCapPct, 100, 0);

    [scSel, tgtSel, confSel, capSel].filter(Boolean).forEach((el) => {
      el.addEventListener('change', () => {
        syncControlsFromPresets();
        renderActive();
      });
    });

    if (taxSel) {
      taxSel.addEventListener('change', () => {
        syncControlsFromPresets();
        renderScenarioOverview();
        renderActive();
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        if (scSel) scSel.value = 'combinado';
        if (tgtSel) tgtSel.value = 'selic';
        if (confSel) confSel.value = 'calibrada';
        if (capSel) capSel.value = 'diversificado';
        if (taxSel) taxSel.value = 'bruto';
        syncControlsFromPresets();
        renderScenarioOverview();
        renderActive();
      });
    }

    const toggleAssumptions = (forceOpen) => {
      if (!assumptionsPanel || !assumptionsBtn) return;
      const open = typeof forceOpen === 'boolean' ? forceOpen : assumptionsPanel.hidden;
      assumptionsPanel.hidden = !open;
      assumptionsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      assumptionsBtn.classList.toggle('pf-btn-active', open);
      if (open) {
        renderActive();
        if (typeof assumptionsPanel.scrollIntoView === 'function') {
          assumptionsPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    };
    if (assumptionsBtn) assumptionsBtn.addEventListener('click', () => toggleAssumptions());
    if (assumptionsClose) assumptionsClose.addEventListener('click', () => toggleAssumptions(false));
    if (detailAssetSel) detailAssetSel.addEventListener('change', renderActive);
    if (detailScenSel) detailScenSel.addEventListener('change', renderActive);

    [engineSel, compareChk, btChkTsmad, btChkBl, btChkCons, btChkMkt, btChkBench]
      .filter(Boolean)
      .forEach((el) => el.addEventListener('change', renderActive));
    document.addEventListener('brmm:themechange', () => {
      renderStaticCharts();
      renderActive();
    });
    // Suporte a toque/clique nos balões "i" (além de hover e foco por teclado)
    document.addEventListener('click', (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('.info-tip') : null;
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
