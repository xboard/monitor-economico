/* Interface interativa do submenu Tesouro Direto em Calculadora. */
(function () {
  'use strict';

  const { fetchJson, fmtNum, fmtPct, createChart, themePalette, hexToRgba, exportCsv } = window.BRMM;
  const ENGINE = window.TesouroEngine;

  let tdData = null;
  let tdLoaded = false;
  let tdLoading = false;
  let activeTopTab = 'portfolio';
  let charts = {};

  const state = {
    curveTab: 'ipca',
    statusFilter: 'all',
    familyFilter: 'all',
    valuationFilter: 'all',
    valuationThresholdPct: loadValuationThreshold(),
    searchQuery: '',
    sortKey: 'maturity_date',
    sortDir: 'asc',
    simMode: 'individual', // 'individual' | 'comparator' | 'basket'

    // Premissas & choques globais
    baseSelicPct: 12.5,
    baseIpcaPct: 4.5,
    brokerFeePctAa: 0.0,
    minWageBrl: 1518,
    shockSelicBps: 0,
    shockNomBps: 0,
    shockRealBps: 0,
    shockIpcaPp: 0,
    shockTwistBps: 0,
    shockLftBps: 0,
    reinvestRatePct: null, // null = acompanha Selic efetiva
    transmitSelic: true,
    shockProfile: 'instant', // 'instant' | 'gradual'

    // Modo 1: Individual
    indBondId: null,
    indAmount: 10000,
    indExitPreset: '1y',
    indExitDate: null,
    heatmapAxes: 'horizon_shock',
    heatmapMetric: 'netPct',

    // Modo 2: Comparador
    cmpAmount: 10000,
    cmpHorizon: '2y',
    cmpBondIds: [],

    // Modo 3: Cesta
    basketHorizon: '1y',
    basketItems: [], // [{ bondId, amountBrl }]
  };

  let lastIndSim = null;
  let lastBasketSim = null;
  let lastCatalogRows = [];
  let valuationBundle = { map: {}, counts: { barato: 0, neutro: 0, caro: 0, sem_base: 0, shortHistory: 0 }, thresholdPct: 20, cheapCutoff: 80, expensiveCutoff: 20 };

  function loadValuationThreshold() {
    try {
      const raw = Number(window.localStorage.getItem('brmm_td_val_threshold'));
      if (Number.isFinite(raw) && raw >= 10 && raw <= 40) return Math.round(raw / 5) * 5;
    } catch (_) {}
    return 20;
  }

  function saveValuationThreshold(val) {
    try {
      window.localStorage.setItem('brmm_td_val_threshold', String(val));
    } catch (_) {}
  }

  function recomputeValuations() {
    if (!tdData || !tdData.bonds || !ENGINE || typeof ENGINE.computeAllValuations !== 'function') return;
    valuationBundle = ENGINE.computeAllValuations(
      tdData.bonds,
      tdData.curves || [],
      tdData.ref_date,
      state.valuationThresholdPct,
    );
  }

  function getValuation(bondId) {
    return (valuationBundle && valuationBundle.map && valuationBundle.map[bondId]) || null;
  }

  function valuationColorToken(key, pal) {
    if (key === 'barato') return pal.ok || '#16a34a';
    if (key === 'caro') return pal.err || '#dc2626';
    if (key === 'neutro') return pal.warn || pal.muted;
    return pal.muted;
  }

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtBrl(v, decimals = 2) {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
    return Number(v).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL',
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }

  function fmtSignedPct(v, decimals = 2) {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
    const n = Number(v);
    return `${n >= 0 ? '+' : ''}${fmtNum(n, decimals)}%`;
  }

  function fmtSignedBps(v) {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
    const n = Math.round(Number(v));
    return `${n >= 0 ? '+' : ''}${n} bps`;
  }

  function fmtDateBr(iso) {
    if (!iso || String(iso).length < 10) return '—';
    const s = String(iso).slice(0, 10);
    return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
  }

  function fmtRateWithIndexer(bond, rateVal) {
    if (rateVal === null || rateVal === undefined || !Number.isFinite(Number(rateVal))) return '—';
    if (bond.family === 'selic') return `SELIC + ${fmtPct(rateVal, 4)}`;
    if (bond.family === 'prefixado') return `${fmtPct(rateVal, 2)} a.a.`;
    if (bond.family === 'igpm') return `IGP-M + ${fmtPct(rateVal, 2)}`;
    return `IPCA + ${fmtPct(rateVal, 2)}`;
  }

  function getBondById(id) {
    if (!tdData || !tdData.bonds) return null;
    return tdData.bonds.find((b) => b.id === id) || null;
  }

  function getHorizonExitDate(bond, preset, refIso) {
    if (!bond) return ENGINE.addDaysIso(refIso, 365);
    if (preset === 'maturity') return bond.maturity_date;
    const daysMap = { '1m': 30, '6m': 181, '1y': 365, '2y': 721, '3y': 1096, '5y': 1826 };
    const d = ENGINE.addDaysIso(refIso, daysMap[preset] || 365);
    return d > bond.maturity_date ? bond.maturity_date : d;
  }

  function getCommonParams(refIso, exitIso, investAmount) {
    return {
      refDateIso: refIso,
      exitDateIso: exitIso,
      investAmount: Number(investAmount || 10000),
      baseSelicPct: state.baseSelicPct,
      baseIpcaPct: state.baseIpcaPct,
      brokerFeePctAa: state.brokerFeePctAa,
      minWageBrl: state.minWageBrl,
      selicShockBps: state.shockSelicBps,
      parallelNomBps: state.shockNomBps,
      realRateBps: state.shockRealBps,
      ipcaShockPp: state.shockIpcaPp,
      twistBps: state.shockTwistBps,
      selicSpreadBps: state.shockLftBps,
      reinvestRatePct: state.reinvestRatePct,
      transmitSelic: state.transmitSelic,
      shockProfile: state.shockProfile,
      curves: (tdData && tdData.curves) || [],
    };
  }

  function makeSelicBenchBond(refIso, targetExitIso) {
    const allSelic = (tdData && tdData.bonds ? tdData.bonds.filter((b) => b.family === 'selic') : [])
      .slice()
      .sort((a, b) => String(a.maturity_date || '').localeCompare(String(b.maturity_date || '')));
    const buyableSelic = allSelic.filter((b) => b.available_buy);
    const pool = buyableSelic.length ? buyableSelic : allSelic;
    const needDate = targetExitIso || refIso;

    if (pool.length) {
      // Prefere o Tesouro Selic real aberto p/ compra que cubra toda a janela até targetExitIso
      const covering = pool.find((b) => b.maturity_date >= needDate);
      if (covering) return covering;
      // Para horizontes além do vencimento da LFT mais longa (ex.: IPCA+ 2035 / RendA+ 2060),
      // rola a LFT de referência até targetExitIso para evitar achatamento da curva benchmark.
      const longest = pool[pool.length - 1];
      return Object.assign({}, longest, {
        id: `${longest.id}_rolled`,
        display_name: `${longest.display_name} (rolado)`,
        maturity_date: needDate,
        _rolledBenchmark: true,
      });
    }
    const fallbackMat = ENGINE.addDaysIso(refIso, 3650);
    const virtMat = targetExitIso && targetExitIso > fallbackMat ? targetExitIso : fallbackMat;
    return {
      id: 'selic_ref_virtual',
      display_name: 'Referência Selic',
      family: 'selic',
      cashflow_type: 'bullet',
      maturity_date: virtMat,
      ref_date: refIso,
      available_buy: false,
      sell_pu: 15000,
      sell_rate: 0.0,
    };
  }

  function resizeVisibleCharts() {
    Object.values(charts).forEach((c) => {
      if (c && !c.isDisposed()) {
        try { c.resize(); } catch (_) {}
      }
    });
  }

  /* ── Submenu Portfólio | Tesouro Direto ── */
  function setTopTab(tab, updateHash) {
    activeTopTab = tab === 'tesouro' ? 'tesouro' : 'portfolio';
    const btnP = document.getElementById('calc-tab-portfolio');
    const btnT = document.getElementById('calc-tab-tesouro');
    const panP = document.getElementById('calc-panel-portfolio');
    const panT = document.getElementById('calc-panel-tesouro');
    const kicker = document.getElementById('calc-page-kicker');
    const title = document.getElementById('calc-page-title');

    if (btnP && btnT) {
      btnP.classList.toggle('is-active', activeTopTab === 'portfolio');
      btnP.setAttribute('aria-selected', String(activeTopTab === 'portfolio'));
      btnT.classList.toggle('is-active', activeTopTab === 'tesouro');
      btnT.setAttribute('aria-selected', String(activeTopTab === 'tesouro'));
    }
    if (panP) panP.hidden = activeTopTab !== 'portfolio';
    if (panT) panT.hidden = activeTopTab !== 'tesouro';

    if (activeTopTab === 'tesouro') {
      if (kicker) kicker.textContent = 'Fontes Oficiais · Tesouro Transparente & API Tesouro Direto (252 DU)';
      if (title) title.textContent = 'Calculadora & Risco — Tesouro Direto';
      if (updateHash && window.location.hash !== '#tesouro') {
        try { window.history.replaceState(null, '', '#tesouro'); } catch (_) {}
      }
      ensureTesouroLoaded().then(() => {
        setTimeout(() => {
          resizeVisibleCharts();
          if (tdLoaded && tdData && tdData.available) renderActiveSimView();
        }, 40);
      });
    } else {
      if (kicker) kicker.textContent = 'Simulador Client-Side · Retornos Previstos Livres & Histórico Mensal (máx. 10 anos)';
      if (title) title.textContent = 'Calculadora de Portfólio Ótimo TS-MAD';
      if (updateHash && window.location.hash === '#tesouro') {
        try { window.history.replaceState(null, '', '#portfolio'); } catch (_) {}
      }
      setTimeout(() => {
        window.dispatchEvent(new Event('resize'));
      }, 40);
    }
  }

  function bindTopSubmenu() {
    document.querySelectorAll('[data-calc-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setTopTab(btn.getAttribute('data-calc-tab'), true);
      });
    });
    window.addEventListener('hashchange', () => {
      const h = (window.location.hash || '').toLowerCase();
      if (h === '#tesouro' && activeTopTab !== 'tesouro') setTopTab('tesouro', false);
      else if (h === '#portfolio' && activeTopTab !== 'portfolio') setTopTab('portfolio', false);
    });
    if ((window.location.hash || '').toLowerCase() === '#tesouro') {
      setTopTab('tesouro', false);
    }
  }

  async function ensureTesouroLoaded() {
    if (tdLoaded || tdLoading) return;
    tdLoading = true;
    const unavail = document.getElementById('td-unavailable');
    const unavailMsg = document.getElementById('td-unavailable-msg');
    const ws = document.getElementById('td-workspace');
    const metaEl = document.getElementById('calc-meta');

    if (!ENGINE || typeof ENGINE.simulateHolding !== 'function') {
      if (ws) ws.hidden = true;
      if (unavail) unavail.hidden = false;
      if (unavailMsg) unavailMsg.textContent = 'Motor tesouro_engine.js não carregado.';
      tdLoading = false;
      return;
    }

    try {
      tdData = await fetchJson('data/tesouro_direto.json');
    } catch (err) {
      if (ws) ws.hidden = true;
      if (unavail) unavail.hidden = false;
      if (unavailMsg) unavailMsg.textContent = `data/tesouro_direto.json indisponível (${err.message}). Execute o pipeline oficial do Tesouro.`;
      tdLoading = false;
      return;
    }

    if (!tdData || !tdData.available || !tdData.bonds || !tdData.bonds.length) {
      if (ws) ws.hidden = true;
      if (unavail) unavail.hidden = false;
      if (unavailMsg) unavailMsg.textContent = (tdData && tdData.reason) || 'Nenhum título vigente disponível na base oficial.';
      tdLoading = false;
      return;
    }

    tdLoaded = true;
    tdLoading = false;
    if (unavail) unavail.hidden = true;
    if (ws) ws.hidden = false;

    // Inicializa premissas padrão derivadas da curva oficial e da base macro do Monitor
    const sum = tdData.summary || {};
    let fallbackIpca = 4.5;
    if (sum.implied_ipca_2y_pct !== null && sum.implied_ipca_2y_pct !== undefined) {
      fallbackIpca = Math.max(0, Math.min(15, Number(sum.implied_ipca_2y_pct)));
    }
    let fallbackSelic = 12.5;
    if (sum.max_pre_rate_pct && sum.max_pre_rate_pct > 4) {
      const preShort = tdData.bonds.find((b) => b.family === 'prefixado' && b.available_buy);
      if (preShort && preShort.buy_rate) {
        fallbackSelic = Math.round(Math.max(4, Math.min(20, Number(preShort.buy_rate) - 0.5)) * 4) / 4;
      }
    }

    // Fallback para builds legados onde tesouro_direto.json ainda não contém macro_scenarios
    if (!tdData.macro_scenarios || !tdData.macro_scenarios.scenarios_252du || !Object.keys(tdData.macro_scenarios.scenarios_252du).length) {
      try {
        const cen = await fetchJson('data/cenarios.json');
        const built = buildMacroScenariosFromCenarios(cen, fallbackSelic, fallbackIpca);
        if (built) tdData.macro_scenarios = built;
      } catch (_) {}
    }

    const ms = tdData.macro_scenarios || null;
    if (ms && Number.isFinite(Number(ms.selic_0_pct))) {
      state.baseSelicPct = Math.max(2, Math.min(22, Number(ms.selic_0_pct)));
    } else {
      state.baseSelicPct = fallbackSelic;
    }
    if (ms && Number.isFinite(Number(ms.ipca_0_pct))) {
      state.baseIpcaPct = Math.max(0, Math.min(15, Number(ms.ipca_0_pct)));
    } else {
      state.baseIpcaPct = fallbackIpca;
    }
    if (tdData.custody_rules && tdData.custody_rules.ref_min_wage_brl) {
      state.minWageBrl = Number(tdData.custody_rules.ref_min_wage_brl);
    }

    // Título padrão: primeiro IPCA+ aberto para compra (ou primeiro título)
    const defaultBond = tdData.bonds.find((b) => b.family === 'ipca' && b.cashflow_type === 'bullet' && b.available_buy)
      || tdData.bonds.find((b) => b.available_buy)
      || tdData.bonds[0];
    state.indBondId = defaultBond.id;
    state.indExitDate = getHorizonExitDate(defaultBond, state.indExitPreset, tdData.ref_date);

    // Comparador padrão: 1 Selic (mais longo aberto p/ compra) + 1 Prefixado + 1 IPCA+ curto/médio + 1 IPCA+ longo
    const selicBuy = tdData.bonds.filter((b) => b.family === 'selic' && b.available_buy);
    const selicAll = tdData.bonds.filter((b) => b.family === 'selic');
    const bSel = (selicBuy.length ? selicBuy[selicBuy.length - 1] : (selicAll.length ? selicAll[selicAll.length - 1] : null));
    const bPre = tdData.bonds.find((b) => b.family === 'prefixado' && b.cashflow_type === 'bullet' && b.available_buy) || tdData.bonds.find((b) => b.family === 'prefixado');
    const ipcas = tdData.bonds.filter((b) => b.family === 'ipca' && b.cashflow_type === 'bullet');
    const bIpS = ipcas[0] || null;
    const bIpL = ipcas.length >= 2 ? ipcas[ipcas.length - 1] : null;
    state.cmpBondIds = [bSel, bPre, bIpS, bIpL].filter(Boolean).map((b) => b.id);

    // Cesta padrão: Escada equilibrada
    applyBasketPreset('ladder', false);

    if (metaEl && activeTopTab === 'tesouro') {
      const modeLabel = tdData.source_mode === 'api_e_csv'
        ? 'CSV Tesouro Transparente + API oficial Tesouro Direto'
        : 'CSV oficial Tesouro Transparente (fallback)';
      metaEl.textContent = `Referência oficial: ${fmtDateBr(tdData.ref_date)} · ${sum.total_bonds} títulos vigentes (${sum.buyable_bonds} abertos p/ compra) · Fonte: ${modeLabel}.`;
    }

    syncMonitorPresetButtons();
    syncParamInputsToState();
    populateSelectors();
    bindTesouroControls();
    renderAll();
  }

  function buildMacroScenariosFromCenarios(cen, fallbackSelic, fallbackIpca) {
    if (!cen || !Array.isArray(cen.forecasts) || !cen.forecasts.length) return null;
    const hist = Array.isArray(cen.history_monthly) ? cen.history_monthly : [];
    const lastNum = (key) => {
      for (let i = hist.length - 1; i >= 0; i -= 1) {
        const v = hist[i] && hist[i][key];
        if (v !== null && v !== undefined && Number.isFinite(Number(v))) return Number(v);
      }
      return null;
    };
    const s0 = lastNum('selic_meta') ?? fallbackSelic;
    const i0 = lastNum('ipca_12m') ?? fallbackIpca;
    const d0 = lastNum('dbgg_pib') ?? 78.0;
    const asOfMonth = hist.length ? (hist[hist.length - 1].ref_month || hist[hist.length - 1].ref_date || null) : null;

    const bySc = {};
    const probs = {};
    cen.forecasts.forEach((row) => {
      if (Number(row.horizon_du) !== 252) return;
      const sc = String(row.scenario || '').trim().toLowerCase();
      const varName = String(row.target_variable || '').trim();
      const pt = Number(row.point_forecast);
      if (!['pessimista', 'base', 'otimista'].includes(sc) || !Number.isFinite(pt)) return;
      if (!bySc[sc]) bySc[sc] = {};
      bySc[sc][varName] = pt;
      if (row.probability !== null && row.probability !== undefined && Number.isFinite(Number(row.probability))) {
        probs[sc] = Number(row.probability);
      }
    });

    const labels = { pessimista: 'Pessimista', base: 'Base', otimista: 'Otimista' };
    const scenMap = {};
    ['pessimista', 'base', 'otimista'].forEach((sc) => {
      const vals = bySc[sc];
      if (!vals) return;
      const scSelic = Number.isFinite(vals.selic_meta) ? vals.selic_meta : s0;
      const scIpca = Number.isFinite(vals.ipca_12m) ? vals.ipca_12m : i0;
      const scDbgg = Number.isFinite(vals.dbgg_pib) ? vals.dbgg_pib : d0;
      const dSelic = scSelic - s0;
      const dIpca = scIpca - i0;
      const dDbgg = scDbgg - d0;
      const parNomBps = Math.max(-600, Math.min(600, Math.round((0.50 * dSelic + 0.22 * dIpca + 0.06 * dDbgg) * 100)));
      const realBps = Math.max(-500, Math.min(500, Math.round((0.42 * (dSelic - 0.50 * dIpca) + 0.08 * dDbgg) * 100)));
      const fiscNomBps = Math.max(-300, Math.min(300, Math.round(0.06 * dDbgg * 100)));
      const fiscRealBps = Math.max(-300, Math.min(300, Math.round(0.08 * dDbgg * 100)));
      scenMap[sc] = {
        label: labels[sc],
        probability_pct: probs[sc] !== undefined ? Number((probs[sc] * 100).toFixed(1)) : null,
        selic_pct: Number(scSelic.toFixed(2)),
        ipca_pct: Number(scIpca.toFixed(2)),
        dbgg_pct: Number(scDbgg.toFixed(2)),
        selic_shock_bps: Math.round(dSelic * 100),
        ipca_shock_pp: Number(dIpca.toFixed(2)),
        dbgg_delta_pp: Number(dDbgg.toFixed(2)),
        parallel_nom_bps: parNomBps,
        real_rate_bps: realBps,
        fiscal_nom_bps: fiscNomBps,
        fiscal_real_bps: fiscRealBps,
      };
    });

    if (!Object.keys(scenMap).length) return null;
    return {
      as_of_month: asOfMonth,
      selic_0_pct: Number(s0.toFixed(2)),
      ipca_0_pct: Number(i0.toFixed(2)),
      dbgg_0_pct: Number(d0.toFixed(2)),
      scenarios_252du: scenMap,
    };
  }

  function defaultReplayNoteText() {
    const sr = (tdData && tdData.stress_replays) || {};
    const ip1 = sr.ipca && sr.ipca['1m'] ? `IPCA+ 1m: +${Math.round(sr.ipca['1m'].bps)}bp` : null;
    const pr1 = sr.prefixado && sr.prefixado['1m'] ? `Pre 1m: +${Math.round(sr.prefixado['1m'].bps)}bp` : null;
    return [ip1, pr1].filter(Boolean).join(' · ') || 'Sem replay histórico';
  }

  function syncMonitorPresetButtons() {
    const scMap = (tdData && tdData.macro_scenarios && tdData.macro_scenarios.scenarios_252du) || {};
    const defs = [
      { id: 'td-preset-mon-pess', key: 'pessimista', fallback: 'Monitor: Pessimista' },
      { id: 'td-preset-mon-base', key: 'base', fallback: 'Monitor: Base' },
      { id: 'td-preset-mon-opt', key: 'otimista', fallback: 'Monitor: Otimista' },
    ];
    defs.forEach((d) => {
      const btn = document.getElementById(d.id);
      if (!btn) return;
      const sc = scMap[d.key];
      if (!sc) {
        btn.hidden = true;
        return;
      }
      btn.hidden = false;
      const pTxt = sc.probability_pct !== null && sc.probability_pct !== undefined ? ` (${Math.round(sc.probability_pct)}%)` : '';
      btn.textContent = `Monitor: ${sc.label}${pTxt}`;
      btn.title = `Cenário ${sc.label} (252 DU) · Selic: ${fmtPct(sc.selic_pct, 2)} (${fmtSignedBps(sc.selic_shock_bps)}) · IPCA: ${fmtPct(sc.ipca_pct, 2)} (${fmtSignedPct(sc.ipca_shock_pp, 2)} p.p.) · DBGG: ${fmtPct(sc.dbgg_pct, 1)}`;
    });
  }

  function renderSourceAndKpis() {
    recomputeValuations();
    const srcEl = document.getElementById('td-source-summary');
    const sum = tdData.summary || {};
    if (srcEl) {
      const srcDesc = tdData.source_mode === 'api_e_csv'
        ? `Fontes oficiais: Tesouro Transparente (CSV) + API Tesouro Direto${tdData.api_timestamp ? ` (${tdData.api_timestamp.replace('T', ' ').slice(0, 16)})` : ''}`
        : 'Fonte oficial: Tesouro Transparente (precotaxatesourodireto.csv) · API indisponível no build (status derivado do CSV)';
      srcEl.textContent = `${srcDesc} · Data base: ${fmtDateBr(tdData.ref_date)}`;
    }

    const kpiEl = document.getElementById('td-summary-kpis');
    if (!kpiEl) return;
    const vc = valuationBundle.counts || { barato: 0, neutro: 0, caro: 0, shortHistory: 0 };
    const cards = [
      {
        label: 'Títulos vigentes',
        value: `${sum.total_bonds ?? 0}`,
        sub: `${sum.buyable_bonds ?? 0} compra e resgate · ${sum.redemption_only_bonds ?? 0} apenas resgate`,
      },
      {
        label: 'Maior taxa Prefixado',
        value: sum.max_pre_rate_pct !== null ? fmtPct(sum.max_pre_rate_pct, 2) : '—',
        sub: 'Títulos abertos para compra (% a.a. bruta)',
      },
      {
        label: 'Maior taxa real IPCA+',
        value: sum.max_ipca_rate_pct !== null ? `IPCA + ${fmtPct(sum.max_ipca_rate_pct, 2)}` : '—',
        sub: 'Juro real anual contratado até o vencimento',
      },
      {
        label: 'Inflação implícita (2a / 5a)',
        value: `${sum.implied_ipca_2y_pct !== null ? fmtPct(sum.implied_ipca_2y_pct, 2) : '—'} / ${sum.implied_ipca_5y_pct !== null ? fmtPct(sum.implied_ipca_5y_pct, 2) : '—'}`,
        sub: 'Breakeven Fisher (Prefixado vs. IPCA+)',
      },
      {
        label: 'Valuation (Bar · Neu · Car)',
        isHtml: true,
        valueHtml: `<span class="td-val-barato">${vc.barato}</span> <span class="td-kpi-sep">·</span> <span class="td-val-neutro">${vc.neutro}</span> <span class="td-kpi-sep">·</span> <span class="td-val-caro">${vc.caro}</span>`,
        sub: `Extremos ${valuationBundle.thresholdPct}% (≥${valuationBundle.cheapCutoff} / ≤${valuationBundle.expensiveCutoff})${vc.shortHistory ? ` · ${vc.shortHistory} hist. curto` : ''}`,
      },
    ];
    kpiEl.innerHTML = cards.map((c) => `
      <div class="kpi-card">
        <span class="kpi-label">${escHtml(c.label)}</span>
        <strong class="kpi-value">${c.isHtml ? c.valueHtml : escHtml(c.value)}</strong>
        <span class="kpi-sub">${escHtml(c.sub)}</span>
      </div>`).join('');

    const replayNote = document.getElementById('td-replay-note');
    if (replayNote) {
      replayNote.textContent = defaultReplayNoteText();
    }
  }

  function renderCurvesChart() {
    const pal = themePalette();
    const chart = createChart('chart-td-curves');
    if (!chart) return;
    charts.curves = chart;

    if (state.curveTab === 'breakeven') {
      const be = tdData.breakevens || [];
      if (!be.length) {
        chart.setOption({ title: { text: 'Breakeven indisponível (curvas insuficientes)', left: 'center', top: 'middle', textStyle: { color: pal.muted, fontSize: 13 } } });
        return;
      }
      chart.setOption({
        backgroundColor: 'transparent',
        tooltip: {
          trigger: 'axis',
          formatter: (params) => {
            const p = params[0];
            const row = be[p.dataIndex];
            return `<strong>${row.years} ano(s)</strong><br/>Inflação implícita: <b>${fmtPct(row.breakeven_pct, 2)}</b><br/>Prefixado: ${fmtPct(row.pre_rate_pct, 2)}<br/>IPCA+: ${fmtPct(row.ipca_rate_pct, 2)}`;
          },
        },
        grid: { left: 48, right: 20, top: 28, bottom: 38 },
        xAxis: { type: 'category', data: be.map((r) => `${r.years}a`), axisLabel: { color: pal.muted }, axisLine: { lineStyle: { color: pal.grid } } },
        yAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${fmtNum(v, 1)}%` }, splitLine: { lineStyle: { color: pal.grid } } },
        series: [{
          name: 'Inflação implícita',
          type: 'line',
          smooth: true,
          symbolSize: 8,
          data: be.map((r) => r.breakeven_pct),
          lineStyle: { width: 2.5, color: pal.warn },
          itemStyle: { color: pal.warn },
          areaStyle: { color: hexToRgba(pal.warn, 0.12) },
        }],
      });
      return;
    }

    const snaps = tdData.curves || [];
    const key = state.curveTab === 'prefixado' ? 'prefixado' : 'ipca';
    const colors = [pal.primary, pal.muted, pal.warn];
    const dash = ['solid', 'dashed', 'dotted'];
    const famName = key;
    const findCurveBond = (pt) => (tdData.bonds || []).find(
      (b) => b.family === famName && b.maturity_date === pt.maturity_date && b.cashflow_type === pt.cashflow_type,
    );
    const series = snaps.map((sn, idx) => {
      const pts = (sn[key] || []).filter((p) => p.cashflow_type === 'bullet');
      const usePts = pts.length >= 2 ? pts : (sn[key] || []);
      const data = usePts.map((p) => {
        if (idx !== 0) return [p.years, p.rate_pct, p.name, null];
        const b = findCurveBond(p);
        const v = b ? getValuation(b.id) : null;
        return {
          value: [p.years, p.rate_pct, p.name, v ? v.bondId : null],
          symbolSize: 10,
          itemStyle: {
            color: v ? valuationColorToken(v.key, pal) : pal.primary,
            borderColor: pal.bg || '#ffffff',
            borderWidth: 1.5,
          },
        };
      });
      return {
        name: `${sn.label} (${fmtDateBr(sn.ref_date)})`,
        type: 'line',
        smooth: true,
        symbolSize: idx === 0 ? 9 : 5,
        lineStyle: { width: idx === 0 ? 2.5 : 1.5, type: dash[idx] || 'dotted', color: colors[idx] || pal.muted },
        itemStyle: { color: colors[idx] || pal.muted },
        data,
      };
    });

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'item',
        formatter: (p) => {
          const arr = Array.isArray(p.data) ? p.data : (p.data && p.data.value) || [];
          const name = escHtml(arr[2] || p.seriesName);
          const yrs = arr[0];
          const rate = arr[1];
          const bId = arr[3];
          const v = bId ? getValuation(bId) : null;
          let extra = '';
          if (v) {
            const scTxt = v.score !== null ? `${v.score}/100` : '—';
            const cvTxt = v.curveDiffBps !== null ? `<br/>Curva: ${fmtSignedBps(v.curveDiffBps)}` : '';
            const prTxt = v.pctRank !== null ? `<br/>Percentil hist.: ${Math.round(v.pctRank)}%` : '';
            const shTxt = v.shortHistory ? '<br/><em>Histórico curto (&lt;180d)</em>' : '';
            extra = `<br/>Valuation: <b>${escHtml(v.marker)} ${escHtml(v.label)} (${scTxt})</b>${cvTxt}${prTxt}${shTxt}`;
          }
          return `<strong>${name}</strong><br/>Prazo: ${fmtNum(yrs, 2)} anos<br/>Taxa venda: <b>${fmtPct(rate, 2)}</b>${extra}<br/><span style="opacity:.8">${escHtml(p.seriesName)}</span>`;
        },
      },
      legend: { bottom: 0, textStyle: { color: pal.muted, fontSize: 11 } },
      grid: { left: 48, right: 20, top: 20, bottom: 52 },
      xAxis: { type: 'value', name: 'Anos', nameLocation: 'middle', nameGap: 24, nameTextStyle: { color: pal.muted, fontSize: 11 }, axisLabel: { color: pal.muted }, splitLine: { lineStyle: { color: pal.grid } } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: pal.muted, formatter: (v) => `${fmtNum(v, 1)}%` }, splitLine: { lineStyle: { color: pal.grid } } },
      series,
    });
  }

  function renderHistoryChart() {
    const pal = themePalette();
    const chart = createChart('chart-td-history');
    if (!chart) return;
    charts.history = chart;
    const bond = getBondById(state.indBondId);
    const titleEl = document.getElementById('td-hist-title');
    const subEl = document.getElementById('td-hist-sub');
    if (!bond || !bond.hist_points || !bond.hist_points.length) {
      if (titleEl) titleEl.textContent = 'Histórico de Taxa e PU';
      if (subEl) subEl.textContent = 'Sem histórico armazenado para este título';
      chart.setOption({ title: { text: 'Sem pontos históricos suficientes', left: 'center', top: 'middle', textStyle: { color: pal.muted, fontSize: 13 } } });
      return;
    }

    if (titleEl) titleEl.textContent = `Histórico: ${bond.display_name}`;
    const pctTxt = bond.rate_pct_rank !== null ? `Percentil ${fmtNum(bond.rate_pct_rank, 0)}%` : '—';
    const rangeTxt = bond.rate_min_hist !== null ? `Mín ${fmtPct(bond.rate_min_hist, 2)} · Med ${fmtPct(bond.rate_median_hist, 2)} · Máx ${fmtPct(bond.rate_max_hist, 2)}` : '';
    if (subEl) subEl.textContent = `${pctTxt}${rangeTxt ? ` · ${rangeTxt}` : ''}`;

    const dates = bond.hist_points.map((p) => p[0]);
    const rates = bond.hist_points.map((p) => p[1]);
    const pus = bond.hist_points.map((p) => p[2]);

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        formatter: (params) => {
          const dt = fmtDateBr(params[0].axisValue);
          const lines = params.map((p) => `${p.marker} ${p.seriesName}: <b>${p.seriesIndex === 0 ? fmtPct(p.data, 2) : fmtBrl(p.data)}</b>`);
          return `<strong>${dt}</strong><br/>${lines.join('<br/>')}`;
        },
      },
      legend: { bottom: 0, textStyle: { color: pal.muted, fontSize: 11 } },
      grid: { left: 48, right: 62, top: 20, bottom: 48 },
      xAxis: { type: 'category', data: dates, axisLabel: { color: pal.muted, formatter: (v) => v.slice(2, 7) }, axisLine: { lineStyle: { color: pal.grid } } },
      yAxis: [
        { type: 'value', scale: true, axisLabel: { color: pal.primary, formatter: (v) => `${fmtNum(v, 1)}%` }, splitLine: { lineStyle: { color: pal.grid } } },
        { type: 'value', scale: true, axisLabel: { color: pal.muted, formatter: (v) => `R$${Math.round(v)}` }, splitLine: { show: false } },
      ],
      series: [
        { name: 'Taxa venda', type: 'line', showSymbol: false, yAxisIndex: 0, data: rates, lineStyle: { width: 2, color: pal.primary }, itemStyle: { color: pal.primary } },
        { name: 'PU venda', type: 'line', showSymbol: false, yAxisIndex: 1, data: pus, lineStyle: { width: 1.5, type: 'dashed', color: pal.muted }, itemStyle: { color: pal.muted } },
      ],
    });
  }

  function renderValuationDetail() {
    const titleEl = document.getElementById('td-val-detail-title');
    const subEl = document.getElementById('td-val-detail-sub');
    const bodyEl = document.getElementById('td-val-detail-body');
    if (!bodyEl || !tdData) return;

    const bond = getBondById(state.indBondId) || tdData.bonds[0];
    if (!bond) {
      bodyEl.innerHTML = '<p class="page-meta">Selecione um título para visualizar o diagnóstico de valuation.</p>';
      return;
    }
    const v = getValuation(bond.id);
    if (!v) {
      bodyEl.innerHTML = '<p class="page-meta">Valuation indisponível para este título.</p>';
      return;
    }

    if (titleEl) titleEl.textContent = `Diagnóstico de Valuation — ${bond.display_name}`;
    if (subEl) subEl.textContent = `Faixas ativas: Caro ≤ ${v.expensiveCutoff} · Neutro ${v.expensiveCutoff + 1}–${v.cheapCutoff - 1} · Barato ≥ ${v.cheapCutoff}`;

    const clsMap = { barato: 'td-val-barato', neutro: 'td-val-neutro', caro: 'td-val-caro', sem_base: 'td-val-sem-base' };
    const sigCls = clsMap[v.key] || 'td-val-sem-base';
    const scoreTxt = v.score !== null ? `${v.score}` : '—';
    const posPct = v.score !== null ? Math.max(0, Math.min(100, v.score)) : 50;

    const notes = [];
    if (v.isSelicSpreadRule) {
      notes.push('Regra dedicada do Tesouro Selic: avaliado exclusivamente pelo ágio/deságio (spread LFT), sem usar nível absoluto da Selic.');
    }
    if (v.shortHistory) {
      notes.push(`Aviso de histórico curto: apenas ${v.historyDays} dias corridos (${v.obsCount} obs.) armazenados; o componente histórico tem peso reduzido até completar 180 dias.`);
    }

    const expW = v.expensiveCutoff;
    const neuW = Math.max(0, v.cheapCutoff - v.expensiveCutoff);
    const barW = Math.max(0, 100 - v.cheapCutoff);

    const compHtml = v.components.length
      ? v.components.map((c) => `
        <div class="td-val-comp-row">
          <div class="td-val-comp-info">
            <span class="td-val-comp-label">${escHtml(c.label)}</span>
            <span class="td-val-comp-detail">${escHtml(c.detail)}</span>
          </div>
          <div class="td-val-comp-weight">${fmtNum(c.weightPct, 0)}%</div>
          <div class="td-val-comp-bar-wrap">
            <div class="td-val-comp-track">
              <div class="td-val-comp-fill" style="width:${Math.max(2, Math.min(100, Math.round(c.score)))}%"></div>
            </div>
            <span class="td-val-comp-score">${Math.round(c.score)}</span>
          </div>
        </div>`).join('')
      : '<p class="page-meta">Sem componentes suficientes para decompor a nota deste título.</p>';

    const histRange = bond.rate_min_hist !== null
      ? `Mín. ${fmtPct(bond.rate_min_hist, bond.family === 'selic' ? 4 : 2)} · Mediana ${fmtPct(bond.rate_median_hist, bond.family === 'selic' ? 4 : 2)} · Máx. ${fmtPct(bond.rate_max_hist, bond.family === 'selic' ? 4 : 2)}`
      : 'Sem faixa histórica registrada';

    bodyEl.innerHTML = `
      <div class="td-val-detail-grid">
        <div class="td-val-detail-summary">
          <div class="td-val-verdict-row">
            <span class="td-val-verdict ${sigCls}">${escHtml(v.marker)} ${escHtml(v.label)}</span>
            <span class="td-val-score-big">${scoreTxt}<span class="td-val-score-den">/100</span></span>
          </div>
          <p class="td-val-reason">${escHtml(v.summaryReason)}</p>
          <p class="td-val-hist-range">${escHtml(histRange)}</p>
          ${notes.length ? `<div class="td-val-notes">${notes.map((n) => `<p>${escHtml(n)}</p>`).join('')}</div>` : ''}

          <div class="td-val-scale" aria-label="Escala de valuation de 0 a 100">
            <div class="td-val-scale-bar">
              <div class="td-val-zone-caro" style="width:${expW}%"></div>
              <div class="td-val-zone-neutro" style="width:${neuW}%"></div>
              <div class="td-val-zone-barato" style="width:${barW}%"></div>
              ${v.score !== null ? `<div class="td-val-marker" style="left:${posPct}%" title="Score ${v.score}/100"></div>` : ''}
            </div>
            <div class="td-val-scale-labels">
              <span>0 · Caro (≤${v.expensiveCutoff})</span>
              <span>Neutro</span>
              <span>Barato (≥${v.cheapCutoff}) · 100</span>
            </div>
          </div>
        </div>

        <div class="td-val-comps">
          <div class="td-val-comp-head">
            <span>Componente (fonte oficial Tesouro)</span>
            <span>Peso</span>
            <span>Nota</span>
          </div>
          ${compHtml}
        </div>
      </div>
      <p class="page-meta td-val-disclaimer">Sinal relativo educacional construído apenas com séries e curvas oficiais do Tesouro Nacional (sem fontes externas). Um título "barato" pode abrir ainda mais taxa em ciclos de estresse; não representa recomendação de compra ou venda.</p>`;
  }

  function refreshValuationViews() {
    recomputeValuations();
    syncValuationControls();
    renderSourceAndKpis();
    renderCurvesChart();
    renderCatalog();
    renderValuationDetail();
  }

  function syncValuationControls() {
    const rng = document.getElementById('td-val-threshold-range');
    if (rng) rng.value = String(state.valuationThresholdPct);
    const lbl = document.getElementById('td-val-cutoff-label');
    if (lbl) lbl.textContent = `Barato ≥ ${100 - state.valuationThresholdPct} · Caro ≤ ${state.valuationThresholdPct}`;
    document.querySelectorAll('[data-td-val-preset]').forEach((b) => {
      const on = Number(b.getAttribute('data-td-val-preset')) === state.valuationThresholdPct;
      b.classList.toggle('is-on', on);
    });
    document.querySelectorAll('[data-td-val-filter]').forEach((b) => {
      const on = b.getAttribute('data-td-val-filter') === state.valuationFilter;
      b.classList.toggle('is-active', on);
    });
  }

  function renderCatalog() {
    const wrap = document.getElementById('td-catalog-table');
    const foot = document.getElementById('td-catalog-foot');
    if (!wrap || !tdData) return;

    const q = state.searchQuery.trim().toLowerCase();
    const rows = tdData.bonds.map((b) => {
      const risk = ENGINE.computeRiskMetrics(b, 10000, tdData.ref_date);
      const val = getValuation(b.id) || { key: 'sem_base', label: 'Sem base', marker: '○', score: null, shortHistory: false, isSelicSpreadRule: false, summaryReason: '' };
      const rankMap = { barato: 3, neutro: 2, caro: 1, sem_base: 0 };
      return Object.assign({}, b, {
        eff_dur: risk.effDuration,
        convexity: risk.convexity,
        dv01_unit: risk.dv01Unit,
        val_key: val.key,
        val_label: val.label,
        val_marker: val.marker,
        val_score: val.score,
        val_rank: rankMap[val.key] ?? 0,
        val_short_hist: val.shortHistory ? 'Sim (<180d)' : 'Não',
        val_short_bool: Boolean(val.shortHistory),
        val_selic_rule: Boolean(val.isSelicSpreadRule),
        val_reason: val.summaryReason || '',
      });
    }).filter((b) => {
      if (state.statusFilter !== 'all' && b.status !== state.statusFilter) return false;
      if (state.familyFilter !== 'all' && b.family !== state.familyFilter) return false;
      if (state.valuationFilter !== 'all' && b.val_key !== state.valuationFilter) return false;
      if (q) {
        const hay = `${b.display_name} ${b.bond_type} ${b.maturity_date} ${b.isin_code || ''} ${b.family_label} ${b.val_label}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const dir = state.sortDir === 'asc' ? 1 : -1;
    const sk = state.sortKey;
    rows.sort((a, b) => {
      const va = a[sk];
      const vb = b[sk];
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
      return String(va).localeCompare(String(vb), 'pt-BR') * dir;
    });
    lastCatalogRows = rows;

    const cols = [
      { key: 'display_name', label: 'Título' },
      { key: 'family_label', label: 'Tipo' },
      { key: 'val_rank', label: 'Valuation' },
      { key: 'val_score', label: 'Score', num: true },
      { key: 'status', label: 'Status' },
      { key: 'maturity_date', label: 'Vencimento' },
      { key: 'du_remaining', label: 'DU', num: true },
      { key: 'buy_rate', label: 'Taxa compra', num: true },
      { key: 'sell_rate', label: 'Taxa mercado', num: true },
      { key: 'buy_pu', label: 'PU compra', num: true },
      { key: 'sell_pu', label: 'PU venda', num: true },
      { key: 'spread_bps', label: 'Spread', num: true },
      { key: 'min_inv_amt', label: 'Mín. R$', num: true },
      { key: 'ret_12m_pct', label: 'Ret. 12m', num: true },
      { key: 'vol_12m_pct', label: 'Vol. 12m', num: true },
      { key: 'max_dd_12m_pct', label: 'Max DD', num: true },
      { key: 'eff_dur', label: 'Dur.', num: true },
      { key: 'dv01_unit', label: 'DV01', num: true },
      { key: 'ir_maturity_pct', label: 'IR venc.', num: true },
      { key: 'actions', label: 'Ações' },
    ];

    if (!rows.length) {
      wrap.innerHTML = '<p class="page-meta">Nenhum título corresponde aos filtros atuais.</p>';
      if (foot) foot.textContent = '0 títulos exibidos.';
      return;
    }

    const ths = cols.map((c) => {
      if (c.key === 'actions') return '<th>Ações</th>';
      const arrow = sk === c.key ? (state.sortDir === 'asc' ? ' ↑' : ' ↓') : '';
      return `<th data-td-sort="${c.key}"${c.num ? ' class="num"' : ''}>${c.label}${arrow}</th>`;
    }).join('');

    const trs = rows.map((b) => {
      const selCls = b.id === state.indBondId ? ' class="td-row-selected"' : '';
      const statusTxt = b.available_buy ? '<span class="td-status-buy">Compra</span>' : '<span class="td-status-sell">Resgate</span>';
      const convNote = b.conv_date ? `<div class="td-sub-cell">Conv.: ${fmtDateBr(b.conv_date)}</div>` : '';
      const isinNote = b.isin_code ? `<div class="td-sub-cell">${escHtml(b.isin_code)}</div>` : '';
      const durTitle = b.family === 'selic' ? ' title="Duration de spread (ágio/deságio LFT)"' : '';
      const retCls = b.ret_12m_pct !== null ? (b.ret_12m_pct >= 0 ? 'td-pos' : 'td-neg') : '';
      const inCmp = state.cmpBondIds.includes(b.id);
      const valCls = `td-val-${b.val_key}`;
      const valSub = b.val_short_bool
        ? '<div class="td-sub-cell td-val-warn">Hist. curto</div>'
        : (b.val_selic_rule ? '<div class="td-sub-cell">Spread LFT</div>' : '');
      return `<tr${selCls} data-td-row-id="${escHtml(b.id)}" style="cursor:pointer" title="${escHtml(b.val_reason)}">
        <td><strong>${escHtml(b.display_name)}</strong>${isinNote}</td>
        <td>${escHtml(b.family_label)}${b.cashflow_type === 'cupom_semestral' ? '<div class="td-sub-cell">c/ juros sem.</div>' : (b.cashflow_type === 'renda_mensal' ? `<div class="td-sub-cell">${b.amortization_months}m renda</div>` : '')}</td>
        <td><span class="td-val-text ${valCls}">${escHtml(b.val_marker)} ${escHtml(b.val_label)}</span>${valSub}</td>
        <td class="num">${b.val_score !== null ? b.val_score : '—'}</td>
        <td>${statusTxt}</td>
        <td class="num">${fmtDateBr(b.maturity_date)}${convNote}</td>
        <td class="num">${b.du_remaining.toLocaleString('pt-BR')}</td>
        <td class="num">${b.available_buy ? fmtRateWithIndexer(b, b.buy_rate) : '—'}</td>
        <td class="num">${fmtRateWithIndexer(b, b.sell_rate)}</td>
        <td class="num">${b.available_buy ? fmtBrl(b.buy_pu) : '—'}</td>
        <td class="num">${fmtBrl(b.sell_pu)}</td>
        <td class="num">${b.spread_bps !== null ? `${fmtNum(b.spread_bps, 1)} bp` : '—'}</td>
        <td class="num">${b.min_inv_amt !== null ? fmtBrl(b.min_inv_amt) : '—'}</td>
        <td class="num ${retCls}">${b.ret_12m_pct !== null ? fmtSignedPct(b.ret_12m_pct, 2) : '—'}</td>
        <td class="num">${b.vol_12m_pct !== null ? fmtPct(b.vol_12m_pct, 2) : '—'}</td>
        <td class="num">${b.max_dd_12m_pct !== null ? fmtPct(b.max_dd_12m_pct, 2) : '—'}</td>
        <td class="num"${durTitle}>${fmtNum(b.eff_dur, 2)}a</td>
        <td class="num">${fmtBrl(b.dv01_unit, 2)}</td>
        <td class="num" title="${escHtml(b.custody_rule)}">${fmtPct(b.ir_maturity_pct, 1)}</td>
        <td class="td-actions-cell">
          <button type="button" class="td-row-btn" data-td-act="sim" data-id="${escHtml(b.id)}">Simular</button>
          <button type="button" class="td-row-btn${inCmp ? ' is-on' : ''}" data-td-act="cmp" data-id="${escHtml(b.id)}">${inCmp ? 'Comp. ✓' : '+ Comp.'}</button>
          <button type="button" class="td-row-btn" data-td-act="basket" data-id="${escHtml(b.id)}">+ Cesta</button>
        </td>
      </tr>`;
    }).join('');

    wrap.innerHTML = `<table class="data-table td-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
    if (foot) {
      foot.textContent = `Exibindo ${rows.length} de ${tdData.bonds.length} títulos vigentes · Clique em qualquer linha para ver o diagnóstico de valuation abaixo · Cabeçalhos ordenáveis.`;
    }

    wrap.querySelectorAll('th[data-td-sort]').forEach((th) => {
      th.addEventListener('click', () => {
        const k = th.getAttribute('data-td-sort');
        if (state.sortKey === k) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        else { state.sortKey = k; state.sortDir = (k === 'val_score' || k === 'val_rank') ? 'desc' : 'asc'; }
        renderCatalog();
      });
    });

    wrap.querySelectorAll('tbody tr[data-td-row-id]').forEach((tr) => {
      tr.addEventListener('click', (ev) => {
        if (ev.target && ev.target.closest('button')) return;
        const id = tr.getAttribute('data-td-row-id');
        const bond = getBondById(id);
        if (!bond) return;
        state.indBondId = bond.id;
        state.indExitDate = getHorizonExitDate(bond, state.indExitPreset, tdData.ref_date);
        const sel = document.getElementById('td-ind-bond');
        if (sel) sel.value = bond.id;
        const ed = document.getElementById('td-ind-exit-date');
        if (ed) ed.value = state.indExitDate;
        renderHistoryChart();
        renderCatalog();
        renderValuationDetail();
        if (state.simMode === 'individual') renderIndividual();
      });
    });

    wrap.querySelectorAll('button[data-td-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.getAttribute('data-td-act');
        const id = btn.getAttribute('data-td-id') || btn.getAttribute('data-id');
        const bond = getBondById(id);
        if (!bond) return;
        if (act === 'sim') {
          state.indBondId = bond.id;
          state.indExitDate = getHorizonExitDate(bond, state.indExitPreset, tdData.ref_date);
          const sel = document.getElementById('td-ind-bond');
          if (sel) sel.value = bond.id;
          const ed = document.getElementById('td-ind-exit-date');
          if (ed) ed.value = state.indExitDate;
          renderHistoryChart();
          renderCatalog();
          renderValuationDetail();
          setSimMode('individual');
        } else if (act === 'cmp') {
          if (state.cmpBondIds.includes(id)) {
            if (state.cmpBondIds.length > 2) state.cmpBondIds = state.cmpBondIds.filter((x) => x !== id);
          } else {
            if (state.cmpBondIds.length >= 4) state.cmpBondIds.shift();
            state.cmpBondIds.push(id);
          }
          renderCatalog();
          populateCmpSelectors();
          if (state.simMode === 'comparator') renderComparator();
        } else if (act === 'basket') {
          const existing = state.basketItems.find((it) => it.bondId === id);
          if (existing) existing.amountBrl += 5000;
          else state.basketItems.push({ bondId: id, amountBrl: 10000 });
          setSimMode('basket');
        }
      });
    });
  }

  function setSimMode(mode) {
    state.simMode = mode;
    document.querySelectorAll('[data-td-mode]').forEach((b) => {
      const on = b.getAttribute('data-td-mode') === mode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', String(on));
    });
    const vInd = document.getElementById('td-view-individual');
    const vCmp = document.getElementById('td-view-comparator');
    const vBas = document.getElementById('td-view-basket');
    if (vInd) vInd.hidden = mode !== 'individual';
    if (vCmp) vCmp.hidden = mode !== 'comparator';
    if (vBas) vBas.hidden = mode !== 'basket';
    renderActiveSimView();
    setTimeout(resizeVisibleCharts, 30);
  }

  function renderActiveSimView() {
    if (!tdLoaded || !tdData || !tdData.available) return;
    if (state.simMode === 'individual') renderIndividual();
    else if (state.simMode === 'comparator') renderComparator();
    else if (state.simMode === 'basket') renderBasket();
  }

  /* ── MODO 1: TÍTULO INDIVIDUAL ── */
  function renderIndividual() {
    const bond = getBondById(state.indBondId) || tdData.bonds[0];
    if (!bond) return;
    const refIso = tdData.ref_date;
    const exitIso = state.indExitDate && state.indExitDate >= refIso
      ? (state.indExitDate > bond.maturity_date ? bond.maturity_date : state.indExitDate)
      : getHorizonExitDate(bond, state.indExitPreset, refIso);
    state.indExitDate = exitIso;
    const edEl = document.getElementById('td-ind-exit-date');
    if (edEl && edEl.value !== exitIso) edEl.value = exitIso;

    const params = getCommonParams(refIso, exitIso, state.indAmount);
    const sim = ENGINE.simulateHolding(bond, params);
    lastIndSim = sim;
    const risk = ENGINE.computeRiskMetrics(bond, state.indAmount, refIso);

    // Benchmark Tesouro Selic líquido no mesmo horizonte e choque Selic
    const selicBond = makeSelicBenchBond(refIso, exitIso);
    const selicBenchParams = Object.assign({}, params, {
      selicExcessRatio: undefined,
      selicSpreadBps: selicBond._rolledBenchmark ? 0 : params.selicSpreadBps,
    });
    const simSelic = ENGINE.simulateHolding(selicBond, selicBenchParams);

    // Break-even em bps (zero lucro líquido & empate vs Selic líquida)
    const beZeroBps = ENGINE.solveBreakevenShockBps(bond, params, state.indAmount);
    const beSelicBps = ENGINE.solveBreakevenShockBps(bond, params, simSelic.totalNet);

    const metaEl = document.getElementById('td-ind-meta');
    if (metaEl) {
      const sideTxt = bond.available_buy ? `compra em ${fmtBrl(sim.entryPu)} (${fmtRateWithIndexer(bond, sim.entryRatePct)})` : `base venda/resgate ${fmtBrl(sim.entryPu)} (${fmtRateWithIndexer(bond, sim.entryRatePct)})`;
      const exitPuTxt = sim.atMaturity && bond.cashflow_type === 'renda_mensal'
        ? 'resgate via parcelas mensais até vencimento'
        : `PU saída est.: ${fmtBrl(sim.exitPu)} (${fmtRateWithIndexer(bond, sim.exitRatePct)})`;
      metaEl.textContent = `${bond.display_name} · ${sideTxt} · ${exitPuTxt} · Prazo: ${sim.dcHold} dias corridos (${sim.duHold} DU) · Resgate: ${fmtDateBr(sim.exitDateIso)} · ${bond.custody_rule}`;
    }

    const kpi1 = document.getElementById('td-ind-kpis');
    if (kpi1) {
      const netCls = sim.netProfit >= 0 ? 'td-pos' : 'td-neg';
      const puChgPct = sim.entryPu > 0 ? ((sim.exitPu / sim.entryPu) - 1) * 100 : 0;
      const rateDiffBps = Math.round((sim.exitRatePct - sim.entryRatePct) * 100);
      const isRendaMat = sim.atMaturity && bond.cashflow_type === 'renda_mensal';
      const puValTxt = isRendaMat ? 'Liquidado (renda)' : fmtBrl(sim.exitPu);
      const puSubTxt = isRendaMat
        ? `Entrada: ${fmtBrl(sim.entryPu)} · Renda paga no período`
        : (sim.atMaturity
          ? `Vencimento · Entrada: ${fmtBrl(sim.entryPu)} (${fmtSignedPct(puChgPct, 1)})`
          : `Hoje: ${fmtBrl(sim.entryPu)} (${fmtSignedPct(puChgPct, 1)}) · Saída: ${fmtRateWithIndexer(bond, sim.exitRatePct)} (${fmtSignedBps(rateDiffBps)})`);
      const puCls = isRendaMat ? '' : (puChgPct >= 0 ? 'td-pos' : 'td-neg');
      kpi1.innerHTML = [
        { label: 'Valor líquido final', value: fmtBrl(sim.totalNet), sub: `Bruto: ${fmtBrl(sim.totalGross)} · Aporte: ${fmtBrl(sim.investAmount)}`, cls: '' },
        { label: 'PU de mercado estimado', value: puValTxt, sub: puSubTxt, cls: puCls },
        { label: 'Retorno líquido (% total)', value: fmtSignedPct(sim.netReturnPct, 2), sub: `Anualizado: ${fmtSignedPct(sim.netAaPct, 2)} a.a. · Lucro: ${fmtBrl(sim.netProfit)}`, cls: netCls },
        { label: 'Custódia B3 + Impostos', value: fmtBrl(sim.totalCustody + sim.totalBroker + sim.totalIof + sim.totalIr), sub: `B3: ${fmtBrl(sim.totalCustody)} · IR (${fmtPct(sim.irBracketPct, 1)}): ${fmtBrl(sim.totalIr)}${sim.totalIof > 0.01 ? ` · IOF: ${fmtBrl(sim.totalIof)}` : ''}`, cls: '' },
        { label: 'vs. Tesouro Selic líq.', value: fmtSignedPct(sim.netReturnPct - simSelic.netReturnPct, 2), sub: `Selic líq. no período: ${fmtSignedPct(simSelic.netReturnPct, 2)} (${fmtBrl(simSelic.totalNet)})`, cls: sim.totalNet >= simSelic.totalNet ? 'td-pos' : 'td-neg' },
      ].map((c) => `<div class="kpi-card"><span class="kpi-label">${escHtml(c.label)}</span><strong class="kpi-value ${c.cls}">${escHtml(c.value)}</strong><span class="kpi-sub">${escHtml(c.sub)}</span></div>`).join('');
    }

    const tl = ENGINE.simulateTimeline(bond, params, 36);
    const dd = ENGINE.computeTimelineDrawdown(tl);

    const kpi2 = document.getElementById('td-ind-risk-kpis');
    if (kpi2) {
      const durLbl = bond.family === 'selic' ? 'Duration (spread LFT)' : 'Duration modificada / ef.';
      const beZeroTxt = sim.atMaturity ? 'Vencimento' : (beZeroBps !== null ? fmtSignedBps(beZeroBps) : '> +2500 bps');
      const beSelTxt = sim.atMaturity || bond.family === 'selic' ? (bond.family === 'selic' ? 'Próprio Selic' : 'Vencimento') : (beSelicBps !== null ? fmtSignedBps(beSelicBps) : 'Fora da faixa');
      const hasDd = dd.maxDdPct < -0.005;
      const ddValTxt = hasDd ? fmtSignedPct(dd.maxDdPct, 2) : '0,00%';
      const ddSubTxt = hasDd
        ? `Em ${fmtDateBr(dd.troughDate)} · ${fmtBrl(dd.maxDdBrl)} (pico ${fmtDateBr(dd.peakDate)})`
        : 'Sem queda na trajetória simulada';
      const ddCls = hasDd ? 'td-neg' : 'td-pos';
      kpi2.innerHTML = [
        { label: durLbl, value: `${fmtNum(risk.effDuration, 2)} anos`, sub: `Macaulay: ${fmtNum(risk.macDuration, 2)}a · Convexidade: ${fmtNum(risk.convexity, 1)}`, cls: '' },
        { label: 'DV01 da posição', value: fmtBrl(risk.dv01Position), sub: `Por unidade: ${fmtBrl(risk.dv01Unit)} a cada 1 bp`, cls: '' },
        { label: 'Maior drawdown simulado', value: ddValTxt, sub: ddSubTxt, cls: ddCls },
        { label: 'Break-even lucro zero', value: beZeroTxt, sub: 'Abertura máx. de taxa antes de prejuízo líquido', cls: '' },
        { label: 'Break-even vs. Selic', value: beSelTxt, sub: `Spread compra×venda: ${fmtBrl(risk.spreadCostBrl)} (${fmtPct(risk.spreadCostPct, 2)})`, cls: '' },
      ].map((c) => `<div class="kpi-card"><span class="kpi-label">${escHtml(c.label)}</span><strong class="kpi-value ${c.cls}">${escHtml(c.value)}</strong><span class="kpi-sub">${escHtml(c.sub)}</span></div>`).join('');
    }

    renderIndEvolChart(bond, params, selicBond, selicBenchParams, tl, dd);
    renderIndDecompChart(sim);
    renderIndPayoffChart(bond, params, risk);
    renderIndHeatmapChart(bond, params);
    renderIndFlowsTable(sim);
  }

  function renderIndEvolChart(bond, params, selicBond, selicBenchParams, precomputedTl, precomputedDd) {
    const pal = themePalette();
    const chart = createChart('chart-td-evol');
    if (!chart) return;
    charts.evol = chart;

    const tl = precomputedTl || ENGINE.simulateTimeline(bond, params, 36);
    const dd = precomputedDd || ENGINE.computeTimelineDrawdown(tl);
    const tlSel = ENGINE.simulateTimeline(
      selicBond,
      selicBenchParams || Object.assign({}, params, { selicExcessRatio: undefined }),
      tl.length - 1,
    );
    const sub = document.getElementById('td-evol-sub');
    if (sub) {
      const modeLbl = state.shockProfile === 'gradual' ? 'Choque gradual' : 'Choque imediato';
      const reTxt = state.reinvestRatePct !== null ? `${fmtPct(state.reinvestRatePct, 2)} a.a.` : `Selic efetiva (${fmtPct(Math.max(0, state.baseSelicPct + state.shockSelicBps / 100), 2)})`;
      const ddTxt = dd.maxDdPct < -0.005 ? `Máx. DD: ${fmtSignedPct(dd.maxDdPct, 2)} (${fmtDateBr(dd.troughDate)})` : null;
      const rePart = bond.cashflow_type === 'bullet' ? 'Sem cupons' : `Reinv.: ${reTxt}`;
      sub.textContent = [modeLbl, ddTxt, rePart].filter(Boolean).join(' · ');
    }

    const netSeriesData = tl.map((x) => Number(x.netPct.toFixed(2)));
    const ddMarkPoint = dd.maxDdPct < -0.05 && tl[dd.troughIdx]
      ? {
        symbol: 'pin',
        symbolSize: 38,
        itemStyle: { color: pal.err || '#dc2626' },
        label: { color: '#fff', fontSize: 10, formatter: () => `${fmtNum(dd.maxDdPct, 1)}%` },
        data: [{
          name: 'Maior drawdown',
          coord: [dd.troughDate, netSeriesData[dd.troughIdx]],
        }],
      }
      : undefined;

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        formatter: (ps) => {
          const idx = ps[0].dataIndex;
          const pt = tl[idx];
          const puLine = pt && pt.exitPu !== undefined
            ? `<br/><span style="opacity:0.85">PU est.: <b>${fmtBrl(pt.exitPu)}</b> (${escHtml(fmtRateWithIndexer(bond, pt.exitRatePct))})</span>`
            : '';
          const ddLine = pt && pt.drawdownPct < -0.01
            ? `<br/><span style="opacity:0.85">Drawdown do pico: <b>${fmtSignedPct(pt.drawdownPct, 2)}</b> (${fmtBrl(pt.drawdownBrl)})</span>`
            : '';
          return `<strong>${fmtDateBr(ps[0].axisValue)}</strong><br/>` + ps.map((p) => `${p.marker} ${p.seriesName}: <b>${fmtSignedPct(p.data, 2)}</b>`).join('<br/>') + puLine + ddLine;
        },
      },
      legend: { bottom: 0, textStyle: { color: pal.muted, fontSize: 11 } },
      grid: { left: 52, right: 16, top: 24, bottom: 48 },
      xAxis: { type: 'category', data: tl.map((x) => x.date), axisLabel: { color: pal.muted, formatter: (v) => v.slice(2, 7) }, axisLine: { lineStyle: { color: pal.grid } } },
      yAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${fmtNum(v, 0)}%` }, splitLine: { lineStyle: { color: pal.grid } } },
      series: [
        { name: 'Título (bruto)', type: 'line', showSymbol: false, data: tl.map((x) => Number(x.grossPct.toFixed(2))), lineStyle: { width: 1.8, type: 'dashed', color: pal.muted }, itemStyle: { color: pal.muted } },
        { name: 'Título (líquido)', type: 'line', showSymbol: false, data: netSeriesData, lineStyle: { width: 2.5, color: pal.primary }, itemStyle: { color: pal.primary }, markPoint: ddMarkPoint },
        { name: 'Selic (líquido)', type: 'line', showSymbol: false, data: tlSel.map((x) => Number(x.netPct.toFixed(2))), lineStyle: { width: 1.8, color: pal.ok }, itemStyle: { color: pal.ok } },
      ],
    });
  }

  function renderIndDecompChart(sim) {
    const pal = themePalette();
    const chart = createChart('chart-td-decomp');
    if (!chart) return;
    charts.decomp = chart;

    const d = sim.decomposition;
    const items = [
      ['Carry', d.carryBrl],
      ['Roll-down', d.rollDownBrl],
      ['MtM (choque)', d.mtmBrl],
      ['Spread C×V', d.spreadEntryBrl],
      ['Custódia B3', d.custodyBrl],
      ['Corretora', d.brokerBrl],
      ['IOF + IR', d.iofBrl + d.irBrl],
      ['Líquido', sim.netProfit],
    ];

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (ps) => `<strong>${ps[0].name}</strong>: <b>${fmtBrl(ps[0].data.value)}</b>` },
      grid: { left: 66, right: 16, top: 18, bottom: 38 },
      xAxis: { type: 'category', data: items.map((x) => x[0]), axisLabel: { color: pal.muted, fontSize: 10.5, interval: 0, rotate: 18 }, axisLine: { lineStyle: { color: pal.grid } } },
      yAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `R$${Math.round(v)}` }, splitLine: { lineStyle: { color: pal.grid } } },
      series: [{
        type: 'bar',
        barMaxWidth: 36,
        data: items.map(([lbl, val]) => ({
          value: Number(val.toFixed(2)),
          itemStyle: {
            color: lbl === 'Líquido' ? pal.primary : (val >= 0 ? pal.ok : pal.err),
          },
        })),
      }],
    });
  }

  function renderIndPayoffChart(bond, params, risk) {
    const pal = themePalette();
    const chart = createChart('chart-td-payoff');
    if (!chart) return;
    charts.payoff = chart;

    const shocks = [-400, -300, -200, -150, -100, -50, 0, 50, 100, 150, 200, 300, 400];
    const shockKey = bond.family === 'selic' ? 'selicSpreadBps' : (bond.family === 'prefixado' ? 'parallelNomBps' : 'realRateBps');
    const baseNet = ENGINE.simulateHolding(bond, Object.assign({}, params, { [shockKey]: 0 })).netReturnPct;
    const exitRisk = ENGINE.computeRiskMetrics(bond, state.indAmount, params.exitDateIso);
    const remDur = params.exitDateIso >= bond.maturity_date ? 0 : exitRisk.effDuration;

    const exact = [];
    const linear = [];
    shocks.forEach((bps) => {
      const s = ENGINE.simulateHolding(bond, Object.assign({}, params, { [shockKey]: bps }));
      exact.push(Number(s.netReturnPct.toFixed(2)));
      // Aproximação linear de 1ª ordem em torno de 0 bps (ajustada por IR aproximado)
      const irMult = 1.0 - ENGINE.irRateForDays(s.dcHold);
      const linApprox = baseNet + (-remDur * (bps / 10000.0) * 100.0 * irMult);
      linear.push(Number(linApprox.toFixed(2)));
    });

    const subEl = document.getElementById('td-payoff-sub');
    if (subEl) subEl.textContent = bond.family === 'selic' ? 'Choque ágio/deságio LFT (bps)' : `Choque ${bond.family === 'prefixado' ? 'nominal' : 'juro real'} (bps)`;

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        formatter: (ps) => `<strong>Choque ${ps[0].axisValue} bps</strong><br/>` + ps.map((p) => `${p.marker} ${p.seriesName}: <b>${fmtSignedPct(p.data, 2)}</b>`).join('<br/>'),
      },
      legend: { bottom: 0, textStyle: { color: pal.muted, fontSize: 11 } },
      grid: { left: 52, right: 16, top: 18, bottom: 48 },
      xAxis: { type: 'category', data: shocks.map((b) => (b >= 0 ? `+${b}` : `${b}`)), axisLabel: { color: pal.muted, fontSize: 10 }, axisLine: { lineStyle: { color: pal.grid } } },
      yAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${fmtNum(v, 0)}%` }, splitLine: { lineStyle: { color: pal.grid } } },
      series: [
        { name: 'Fluxo exato (c/ convexidade)', type: 'line', smooth: true, symbolSize: 6, data: exact, lineStyle: { width: 2.5, color: pal.primary }, itemStyle: { color: pal.primary } },
        { name: 'Aprox. linear (Duration)', type: 'line', symbol: 'none', data: linear, lineStyle: { width: 1.5, type: 'dashed', color: pal.warn }, itemStyle: { color: pal.warn } },
      ],
    });
  }

  function renderIndHeatmapChart(bond, params) {
    const pal = themePalette();
    const chart = createChart('chart-td-heatmap');
    if (!chart) return;
    charts.heatmap = chart;

    const shockKey = bond.family === 'selic' ? 'selicSpreadBps' : (bond.family === 'prefixado' ? 'parallelNomBps' : 'realRateBps');
    const xShocks = [-200, -100, 0, 100, 200];
    const metric = state.heatmapMetric;

    let yLabels = [];
    const data = [];
    let minV = Infinity;
    let maxV = -Infinity;

    if (state.heatmapAxes === 'horizon_shock') {
      const horizons = [
        { label: '6m', preset: '6m' },
        { label: '1a', preset: '1y' },
        { label: '2a', preset: '2y' },
        { label: '3a', preset: '3y' },
        { label: 'Venc.', preset: 'maturity' },
      ];
      yLabels = horizons.map((h) => h.label);
      horizons.forEach((h, yi) => {
        const dt = getHorizonExitDate(bond, h.preset, params.refDateIso);
        xShocks.forEach((bps, xi) => {
          const s = ENGINE.simulateHolding(bond, Object.assign({}, params, { exitDateIso: dt, [shockKey]: bps }));
          const v = metric === 'netProfit' ? s.netProfit : (metric === 'netAaPct' ? s.netAaPct : s.netReturnPct);
          minV = Math.min(minV, v);
          maxV = Math.max(maxV, v);
          data.push([xi, yi, Number(v.toFixed(2))]);
        });
      });
    } else {
      const ipcas = [2.5, 4.0, 5.5, 7.0, 9.0];
      yLabels = ipcas.map((ip) => `IPCA ${fmtNum(ip, 1)}%`);
      ipcas.forEach((ip, yi) => {
        xShocks.forEach((bps, xi) => {
          const s = ENGINE.simulateHolding(bond, Object.assign({}, params, { baseIpcaPct: ip, ipcaShockPp: 0, [shockKey]: bps }));
          const v = metric === 'netProfit' ? s.netProfit : (metric === 'netAaPct' ? s.netAaPct : s.netReturnPct);
          minV = Math.min(minV, v);
          maxV = Math.max(maxV, v);
          data.push([xi, yi, Number(v.toFixed(2))]);
        });
      });
    }

    if (!Number.isFinite(minV)) { minV = 0; maxV = 10; }
    if (minV === maxV) maxV = minV + 1;

    const fmtVal = (v) => (metric === 'netProfit' ? `R$${Math.round(v)}` : `${fmtNum(v, 1)}%`);

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        position: 'top',
        formatter: (p) => `<strong>${yLabels[p.data[1]]} × ${xShocks[p.data[0]] >= 0 ? '+' : ''}${xShocks[p.data[0]]} bps</strong><br/>Retorno: <b>${metric === 'netProfit' ? fmtBrl(p.data[2]) : fmtSignedPct(p.data[2], 2)}</b>`,
      },
      grid: { left: 74, right: 16, top: 12, bottom: 38 },
      xAxis: { type: 'category', data: xShocks.map((b) => `${b >= 0 ? '+' : ''}${b}bp`), axisLabel: { color: pal.muted, fontSize: 10.5 }, splitArea: { show: false } },
      yAxis: { type: 'category', data: yLabels, axisLabel: { color: pal.muted, fontSize: 10.5 }, splitArea: { show: false } },
      visualMap: {
        min: minV,
        max: maxV,
        show: false,
        inRange: { color: pal.dark ? ['#7f1d1d', '#334155', '#14532d'] : ['#fee2e2', '#f1f5f9', '#bbf7d0'] },
      },
      series: [{
        type: 'heatmap',
        data,
        label: { show: true, color: pal.text, fontSize: 10.5, formatter: (p) => fmtVal(p.data[2]) },
        itemStyle: { borderColor: pal.dark ? '#111a2e' : '#ffffff', borderWidth: 2 },
      }],
    });
  }

  function renderIndFlowsTable(sim) {
    const wrap = document.getElementById('td-flows-table');
    if (!wrap) return;
    const typeMap = {
      coupon: 'Cupom semestral',
      amortization: 'Parcela mensal',
      principal: 'Principal',
      maturity: 'Vencimento',
      redemption: 'Resgate antecipado',
    };
    const flows = sim.flowSchedule || [];
    if (!flows.length) {
      wrap.innerHTML = '<p class="page-meta">Sem fluxos no período selecionado.</p>';
      return;
    }
    const maxShow = 60;
    const shown = flows.slice(0, maxShow);
    const body = shown.map((f) => `<tr>
      <td>${fmtDateBr(f.date)}</td>
      <td>${typeMap[f.type] || f.type}</td>
      <td class="num">${f.dc}</td>
      <td class="num">${f.du}</td>
      <td class="num">${fmtBrl(f.gross)}</td>
      <td class="num">${fmtBrl(f.custody)}</td>
      <td class="num">${fmtBrl(f.iof)}</td>
      <td class="num">${fmtBrl(f.ir)} (${fmtPct(f.irPct, 1)})</td>
      <td class="num"><strong>${fmtBrl(f.net)}</strong></td>
    </tr>`).join('');
    const truncNote = flows.length > maxShow ? `<p class="page-meta" style="margin-top:6px;">Mostrando os primeiros ${maxShow} de ${flows.length} fluxos. Use "Exportar CSV" para baixar todos.</p>` : '';
    wrap.innerHTML = `<table class="data-table"><thead><tr><th>Data</th><th>Evento</th><th class="num">DC</th><th class="num">DU</th><th class="num">Bruto</th><th class="num">Custódia</th><th class="num">IOF</th><th class="num">IR</th><th class="num">Líquido</th></tr></thead><tbody>${body}</tbody></table>${truncNote}`;
  }

  /* ── MODO 2: COMPARADOR LADO A LADO ── */
  function populateCmpSelectors() {
    const wrap = document.getElementById('td-cmp-selectors');
    if (!wrap || !tdData) return;
    const slots = [0, 1, 2, 3];
    const optsHtml = tdData.bonds.map((b) => `<option value="${escHtml(b.id)}">${escHtml(b.display_name)} (${b.available_buy ? 'Compra' : 'Resgate'})</option>`).join('');
    wrap.innerHTML = slots.map((i) => `
      <div class="field">
        <label for="td-cmp-slot-${i}">Título ${i + 1}${i < 2 ? '' : ' (opcional)'}</label>
        <select id="td-cmp-slot-${i}" class="select td-cmp-slot" data-slot="${i}">
          ${i < 2 ? '' : '<option value="">— nenhum —</option>'}
          ${optsHtml}
        </select>
      </div>`).join('');

    slots.forEach((i) => {
      const sel = document.getElementById(`td-cmp-slot-${i}`);
      if (!sel) return;
      sel.value = state.cmpBondIds[i] || '';
      sel.addEventListener('change', () => {
        const chosen = [];
        slots.forEach((j) => {
          const el = document.getElementById(`td-cmp-slot-${j}`);
          if (el && el.value && !chosen.includes(el.value)) chosen.push(el.value);
        });
        state.cmpBondIds = chosen;
        renderCatalog();
        renderComparator();
      });
    });
  }

  function renderComparator() {
    const pal = themePalette();
    const bonds = state.cmpBondIds.map(getBondById).filter(Boolean);
    if (!bonds.length) return;
    const refIso = tdData.ref_date;
    const colors = [pal.primary, pal.ok, pal.warn, '#c026d3'];

    // 1) Curva de evolução comparada
    const evolChart = createChart('chart-td-cmp-evol');
    if (evolChart) {
      charts.cmpEvol = evolChart;
      const horizonDaysMap = { '6m': 181, '1y': 365, '2y': 721, '3y': 1096, '5y': 1826 };
      const targetExit = ENGINE.addDaysIso(refIso, horizonDaysMap[state.cmpHorizon] || 721);
      let refDates = null;
      const series = bonds.map((b, idx) => {
        const ex = targetExit > b.maturity_date ? b.maturity_date : targetExit;
        const tl = ENGINE.simulateTimeline(b, getCommonParams(refIso, ex, state.cmpAmount), 18);
        if (!refDates) refDates = tl.map((x) => x.date);
        return {
          name: b.display_name,
          type: 'line',
          showSymbol: false,
          data: tl.map((x) => [x.date, Number(x.netPct.toFixed(2))]),
          lineStyle: { width: 2.2, color: colors[idx % colors.length] },
          itemStyle: { color: colors[idx % colors.length] },
        };
      });
      evolChart.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', formatter: (ps) => `<strong>${fmtDateBr(ps[0].axisValue)}</strong><br/>` + ps.map((p) => `${p.marker} ${escHtml(p.seriesName)}: <b>${fmtSignedPct(p.data[1], 2)}</b>`).join('<br/>') },
        legend: { bottom: 0, textStyle: { color: pal.muted, fontSize: 10.5 } },
        grid: { left: 48, right: 16, top: 18, bottom: 52 },
        xAxis: { type: 'category', data: refDates || [], axisLabel: { color: pal.muted, formatter: (v) => v.slice(2, 7) } },
        yAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${fmtNum(v, 0)}%` }, splitLine: { lineStyle: { color: pal.grid } } },
        series,
      });
    }

    // 2) Sensibilidade comparada (-300 a +300 bps)
    const sensChart = createChart('chart-td-cmp-sens');
    if (sensChart) {
      charts.cmpSens = sensChart;
      const shocks = [-300, -200, -100, -50, 0, 50, 100, 200, 300];
      const series = bonds.map((b, idx) => {
        const ex = getHorizonExitDate(b, state.cmpHorizon, refIso);
        const key = b.family === 'selic' ? 'selicSpreadBps' : (b.family === 'prefixado' ? 'parallelNomBps' : 'realRateBps');
        const vals = shocks.map((bps) => {
          const p = getCommonParams(refIso, ex, state.cmpAmount);
          p[key] = bps;
          return Number(ENGINE.simulateHolding(b, p).netReturnPct.toFixed(2));
        });
        return {
          name: b.display_name,
          type: 'line',
          smooth: true,
          symbolSize: 5,
          data: vals,
          lineStyle: { width: 2.2, color: colors[idx % colors.length] },
          itemStyle: { color: colors[idx % colors.length] },
        };
      });
      sensChart.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', formatter: (ps) => `<strong>Choque ${ps[0].axisValue} bps</strong><br/>` + ps.map((p) => `${p.marker} ${escHtml(p.seriesName)}: <b>${fmtSignedPct(p.data, 2)}</b>`).join('<br/>') },
        legend: { bottom: 0, textStyle: { color: pal.muted, fontSize: 10.5 } },
        grid: { left: 48, right: 16, top: 18, bottom: 52 },
        xAxis: { type: 'category', data: shocks.map((s) => `${s >= 0 ? '+' : ''}${s}`), axisLabel: { color: pal.muted, fontSize: 10.5 } },
        yAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${fmtNum(v, 0)}%` }, splitLine: { lineStyle: { color: pal.grid } } },
        series,
      });
    }

    // 3) Indiferença de inflação (Breakeven líquido Prefixado × IPCA+)
    const beChart = createChart('chart-td-cmp-be');
    const beSub = document.getElementById('td-cmp-be-sub');
    if (beChart) {
      charts.cmpBe = beChart;
      const bPre = bonds.find((b) => b.family === 'prefixado');
      const bIp = bonds.find((b) => b.family === 'ipca' || b.family === 'renda_mais' || b.family === 'educa_mais');
      if (!bPre || !bIp) {
        if (beSub) beSub.textContent = 'Selecione ao menos 1 Prefixado e 1 IPCA+';
        beChart.setOption({ title: { text: 'Inclua 1 Prefixado e 1 IPCA+ para ver a linha de indiferença', left: 'center', top: 'middle', textStyle: { color: pal.muted, fontSize: 12.5 } } });
      } else {
        const ex = getHorizonExitDate(bPre, state.cmpHorizon, refIso);
        const exIp = ex > bIp.maturity_date ? bIp.maturity_date : ex;
        const pCommon = getCommonParams(refIso, ex < exIp ? ex : exIp, state.cmpAmount);
        const beIpca = ENGINE.solveBreakevenInflation(bPre, bIp, pCommon);
        if (beSub) beSub.textContent = beIpca !== null ? `${bIp.display_name} supera ${bPre.display_name} se IPCA > ${fmtPct(beIpca, 2)} a.a.` : 'Sem cruzamento na faixa 0–12%';
        const ipcas = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12];
        const preVals = ipcas.map((ip) => Number(ENGINE.simulateHolding(bPre, Object.assign({}, pCommon, { baseIpcaPct: ip, ipcaShockPp: 0 })).netReturnPct.toFixed(2)));
        const ipVals = ipcas.map((ip) => Number(ENGINE.simulateHolding(bIp, Object.assign({}, pCommon, { baseIpcaPct: ip, ipcaShockPp: 0 })).netReturnPct.toFixed(2)));
        beChart.setOption({
          backgroundColor: 'transparent',
          tooltip: { trigger: 'axis', formatter: (ps) => `<strong>IPCA médio ${ps[0].axisValue}</strong><br/>` + ps.map((p) => `${p.marker} ${escHtml(p.seriesName)}: <b>${fmtSignedPct(p.data, 2)}</b>`).join('<br/>') },
          legend: { bottom: 0, textStyle: { color: pal.muted, fontSize: 11 } },
          grid: { left: 48, right: 16, top: 18, bottom: 48 },
          xAxis: { type: 'category', data: ipcas.map((i) => `${i}%`), axisLabel: { color: pal.muted } },
          yAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${fmtNum(v, 0)}%` }, splitLine: { lineStyle: { color: pal.grid } } },
          series: [
            { name: bPre.display_name, type: 'line', data: preVals, lineStyle: { width: 2.2, color: pal.primary }, itemStyle: { color: pal.primary } },
            { name: bIp.display_name, type: 'line', data: ipVals, lineStyle: { width: 2.2, color: pal.warn }, itemStyle: { color: pal.warn } },
          ],
        });
      }
    }

    // 4) Tabela lado a lado
    const tbl = document.getElementById('td-cmp-table');
    if (tbl) {
      const trs = bonds.map((b) => {
        const ex = getHorizonExitDate(b, state.cmpHorizon, refIso);
        const s = ENGINE.simulateHolding(b, getCommonParams(refIso, ex, state.cmpAmount));
        const r = ENGINE.computeRiskMetrics(b, state.cmpAmount, refIso);
        const puExitTxt = (s.atMaturity && b.cashflow_type === 'renda_mensal') ? 'Renda' : fmtBrl(s.exitPu);
        return `<tr>
          <td><strong>${escHtml(b.display_name)}</strong></td>
          <td>${b.available_buy ? 'Compra' : 'Resgate'}</td>
          <td class="num">${fmtDateBr(ex)}</td>
          <td class="num">${fmtRateWithIndexer(b, s.entryRatePct)}</td>
          <td class="num">${fmtRateWithIndexer(b, s.exitRatePct)}</td>
          <td class="num">${puExitTxt}</td>
          <td class="num">${fmtSignedPct(s.grossReturnPct, 2)}</td>
          <td class="num ${s.netProfit >= 0 ? 'td-pos' : 'td-neg'}"><strong>${fmtSignedPct(s.netReturnPct, 2)}</strong></td>
          <td class="num">${fmtSignedPct(s.netAaPct, 2)}</td>
          <td class="num">${fmtBrl(s.totalCustody + s.totalIr + s.totalIof)}</td>
          <td class="num">${fmtNum(r.effDuration, 2)}a</td>
          <td class="num">${fmtBrl(r.dv01Position)}</td>
          <td class="num">${b.ret_12m_pct !== null ? fmtSignedPct(b.ret_12m_pct, 2) : '—'}</td>
        </tr>`;
      }).join('');
      tbl.innerHTML = `<table class="data-table"><thead><tr><th>Título</th><th>Status</th><th class="num">Saída</th><th class="num">Taxa base</th><th class="num">Taxa saída</th><th class="num">PU saída est.</th><th class="num">Bruto %</th><th class="num">Líq. %</th><th class="num">% a.a. líq.</th><th class="num">B3+IR+IOF</th><th class="num">Dur.</th><th class="num">DV01</th><th class="num">12m real.</th></tr></thead><tbody>${trs}</tbody></table>`;
    }
  }

  /* ── MODO 3: CESTA PERSONALIZADA ── */
  function applyBasketPreset(preset, rerender = true) {
    if (!tdData || !tdData.bonds.length) return;
    const buyable = tdData.bonds.filter((b) => b.available_buy);
    const pool = buyable.length >= 3 ? buyable : tdData.bonds;
    const selicPool = pool.filter((b) => b.family === 'selic');
    const selicAll = tdData.bonds.filter((b) => b.family === 'selic');
    const selic = selicPool.length ? selicPool[selicPool.length - 1] : (selicAll.length ? selicAll[selicAll.length - 1] : null);
    const pre = pool.filter((b) => b.family === 'prefixado' && b.cashflow_type === 'bullet');
    const ipca = pool.filter((b) => b.family === 'ipca' && b.cashflow_type === 'bullet');

    if (preset === 'clear') {
      state.basketItems = [];
    } else if (preset === 'reserva') {
      state.basketItems = selic ? [{ bondId: selic.id, amountBrl: 20000 }] : [];
    } else if (preset === 'bullet') {
      const target = ipca[Math.min(1, ipca.length - 1)] || ipca[0] || pool[0];
      state.basketItems = target ? [{ bondId: target.id, amountBrl: 30000 }] : [];
    } else if (preset === 'barbell') {
      const items = [];
      if (selic) items.push({ bondId: selic.id, amountBrl: 15000 });
      if (ipca.length) items.push({ bondId: ipca[ipca.length - 1].id, amountBrl: 15000 });
      else if (pre.length) items.push({ bondId: pre[pre.length - 1].id, amountBrl: 15000 });
      state.basketItems = items;
    } else {
      // ladder
      const items = [];
      if (selic) items.push({ bondId: selic.id, amountBrl: 10000 });
      if (pre[0]) items.push({ bondId: pre[0].id, amountBrl: 10000 });
      if (ipca[0]) items.push({ bondId: ipca[0].id, amountBrl: 10000 });
      if (ipca.length >= 2) items.push({ bondId: ipca[ipca.length - 1].id, amountBrl: 10000 });
      state.basketItems = items;
    }
    if (rerender) renderBasket();
  }

  function renderBasket() {
    const pal = themePalette();
    const tbl = document.getElementById('td-basket-table');
    const kpiEl = document.getElementById('td-basket-kpis');
    if (!tbl || !tdData) return;

    const items = state.basketItems
      .map((it) => ({ bond: getBondById(it.bondId), amountBrl: Number(it.amountBrl || 0), bondId: it.bondId }))
      .filter((it) => it.bond && it.amountBrl > 0);

    if (!items.length) {
      tbl.innerHTML = '<p class="page-meta">Cesta vazia. Adicione títulos acima ou escolha um atalho (Escada, Barbell, Bullet ou Reserva Selic).</p>';
      if (kpiEl) kpiEl.innerHTML = '';
      lastBasketSim = null;
      ['chart-td-basket-krd', 'chart-td-basket-replay', 'chart-td-basket-cal'].forEach((id) => {
        const ch = createChart(id);
        if (ch) ch.setOption({ title: { text: 'Adicione títulos à cesta', left: 'center', top: 'middle', textStyle: { color: pal.muted, fontSize: 13 } } });
      });
      return;
    }

    const refIso = tdData.ref_date;
    const horizonDaysMap = { '6m': 181, '1y': 365, '2y': 721, '3y': 1096, '5y': 1826 };
    const exitIso = ENGINE.addDaysIso(refIso, horizonDaysMap[state.basketHorizon] || 365);
    const params = getCommonParams(refIso, exitIso, 10000);
    const basket = ENGINE.simulateBasket(items, params);
    lastBasketSim = basket;

    const body = basket.items.map((row, idx) => `<tr>
      <td><strong>${escHtml(row.bond.display_name)}</strong><div class="td-sub-cell">${escHtml(row.bond.family_label)} · venc. ${fmtDateBr(row.bond.maturity_date)}</div></td>
      <td class="num"><input type="number" class="input td-basket-amt-inp" data-idx="${idx}" min="100" step="500" value="${Math.round(row.amountBrl)}" style="width:110px;text-align:right;" /></td>
      <td class="num">${fmtPct(row.weightPct, 1)}</td>
      <td class="num">${fmtNum(row.risk.effDuration, 2)}a</td>
      <td class="num">${fmtBrl(row.risk.dv01Position)}</td>
      <td class="num ${row.sim.netProfit >= 0 ? 'td-pos' : 'td-neg'}">${fmtSignedPct(row.sim.netReturnPct, 2)}</td>
      <td class="num">${fmtBrl(row.sim.totalCustody)}</td>
      <td class="num">${fmtBrl(row.sim.totalNet)}</td>
      <td><button type="button" class="td-row-btn td-basket-rm" data-id="${escHtml(row.bond.id)}">Remover</button></td>
    </tr>`).join('');
    const selicExemptNote = basket.totalSelic > 0
      ? `<p class="page-meta" style="margin-top:8px;">Isenção global B3 no Tesouro Selic: <strong>${fmtBrl(Math.min(basket.totalSelic, 10000))}</strong> isentos de ${fmtBrl(basket.totalSelic)} (taxa de 0,20% a.a. incide apenas sobre ${fmtBrl(Math.max(0, basket.totalSelic - 10000))}).</p>`
      : '';
    tbl.innerHTML = `<table class="data-table"><thead><tr><th>Título</th><th class="num">Valor (R$)</th><th class="num">Peso</th><th class="num">Dur.</th><th class="num">DV01</th><th class="num">Líq. %</th><th class="num">Custódia B3</th><th class="num">Líquido final</th><th></th></tr></thead><tbody>${body}</tbody></table>${selicExemptNote}`;

    tbl.querySelectorAll('.td-basket-amt-inp').forEach((inp) => {
      inp.addEventListener('change', (ev) => {
        const idx = Number(ev.target.getAttribute('data-idx'));
        const v = Math.max(0, Number(ev.target.value || 0));
        if (state.basketItems[idx]) {
          state.basketItems[idx].amountBrl = v;
          renderBasket();
        }
      });
    });
    tbl.querySelectorAll('.td-basket-rm').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        state.basketItems = state.basketItems.filter((it) => it.bondId !== id);
        renderBasket();
      });
    });

    if (kpiEl) {
      kpiEl.innerHTML = [
        { label: 'Total investido → líquido', value: fmtBrl(basket.totalNet), sub: `Aporte: ${fmtBrl(basket.totalInvest)} · Lucro: ${fmtBrl(basket.netProfit)}`, cls: '' },
        { label: 'Retorno líquido da cesta', value: fmtSignedPct(basket.netReturnPct, 2), sub: `Anualizado: ${fmtSignedPct(basket.netAaPct, 2)} a.a. · Bruto: ${fmtSignedPct(basket.grossReturnPct, 2)}`, cls: basket.netProfit >= 0 ? 'td-pos' : 'td-neg' },
        { label: 'Duration / Convexidade', value: `${fmtNum(basket.weightedDuration, 2)} anos`, sub: `Convexidade ponderada: ${fmtNum(basket.weightedConvexity, 1)}` },
        { label: 'DV01 total da cesta', value: fmtBrl(basket.totalDv01), sub: `Custódia B3: ${fmtBrl(basket.totalCustody)} · IR/IOF: ${fmtBrl(basket.totalIr + basket.totalIof)}` },
      ].map((c) => `<div class="kpi-card"><span class="kpi-label">${escHtml(c.label)}</span><strong class="kpi-value ${c.cls}">${escHtml(c.value)}</strong><span class="kpi-sub">${escHtml(c.sub)}</span></div>`).join('');
    }

    // KRD Chart
    const krdCh = createChart('chart-td-basket-krd');
    if (krdCh) {
      charts.basketKrd = krdCh;
      const bks = ENGINE.KRD_BUCKETS;
      krdCh.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (ps) => `<strong>${ps[0].name}</strong>: ${fmtNum(ps[0].data, 2)} anos de Duration` },
        grid: { left: 48, right: 16, top: 18, bottom: 34 },
        xAxis: { type: 'category', data: bks.map((b) => b.label), axisLabel: { color: pal.muted } },
        yAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${fmtNum(v, 1)}a` }, splitLine: { lineStyle: { color: pal.grid } } },
        series: [{ type: 'bar', barMaxWidth: 48, data: bks.map((b) => Number(basket.krd[b.key].toFixed(3))), itemStyle: { color: pal.primary } }],
      });
    }

    // Replay de estresse histórico (1m & 3m)
    const repCh = createChart('chart-td-basket-replay');
    if (repCh) {
      charts.basketReplay = repCh;
      const sr = tdData.stress_replays || {};
      const runReplay = (win) => {
        const p2 = Object.assign({}, params, {
          selicShockBps: 0,
          twistBps: 0,
          parallelNomBps: (sr.prefixado && sr.prefixado[win]) ? sr.prefixado[win].bps : 150,
          realRateBps: (sr.ipca && sr.ipca[win]) ? sr.ipca[win].bps : 100,
          selicSpreadBps: (sr.selic && sr.selic[win]) ? sr.selic[win].bps : 10,
        });
        const bRes = ENGINE.simulateBasket(items, p2);
        return bRes ? (bRes.totalNet - basket.totalNet) : 0;
      };
      const baseZero = ENGINE.simulateBasket(items, Object.assign({}, params, { selicShockBps: 0, parallelNomBps: 0, realRateBps: 0, twistBps: 0, selicSpreadBps: 0 }));
      const diff1m = runReplay('1m');
      const diff3m = runReplay('3m');
      const repData = [
        { name: 'Base (0 bps)', val: 0 },
        { name: 'Choque atual', val: baseZero ? (basket.totalNet - baseZero.totalNet) : 0 },
        { name: 'Pior 1m hist.', val: diff1m },
        { name: 'Pior 3m hist.', val: diff3m },
      ];
      repCh.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (ps) => `<strong>${ps[0].name}</strong><br/>Impacto vs Base: <b>${fmtBrl(ps[0].data.value)}</b>` },
        grid: { left: 66, right: 16, top: 18, bottom: 34 },
        xAxis: { type: 'category', data: repData.map((r) => r.name), axisLabel: { color: pal.muted, fontSize: 10.5 } },
        yAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `R$${Math.round(v)}` }, splitLine: { lineStyle: { color: pal.grid } } },
        series: [{ type: 'bar', barMaxWidth: 46, data: repData.map((r) => ({ value: Number(r.val.toFixed(2)), itemStyle: { color: r.val >= 0 ? pal.ok : pal.err } })) }],
      });
    }

    // Calendário consolidado de fluxos
    const calCh = createChart('chart-td-basket-cal');
    if (calCh) {
      charts.basketCal = calCh;
      const cal = basket.calendar || [];
      calCh.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (ps) => `<strong>${ps[0].axisValue}</strong><br/>Líquido: <b>${fmtBrl(ps[0].data)}</b>` },
        grid: { left: 68, right: 16, top: 18, bottom: 36 },
        xAxis: { type: 'category', data: cal.map((c) => c.month), axisLabel: { color: pal.muted, fontSize: 10.5 } },
        yAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `R$${Math.round(v)}` }, splitLine: { lineStyle: { color: pal.grid } } },
        series: [{ name: 'Fluxo líquido', type: 'bar', barMaxWidth: 38, data: cal.map((c) => Number(c.net.toFixed(2))), itemStyle: { color: pal.ok } }],
      });
    }
  }

  /* ── Controles & Bindings ── */
  function syncPair(rangeId, numId, stateKey, onAfter) {
    const r = document.getElementById(rangeId);
    const n = document.getElementById(numId);
    const apply = (val) => {
      const v = Number(val);
      if (!Number.isFinite(v)) return;
      state[stateKey] = v;
      if (r) r.value = String(v);
      if (n) n.value = String(v);
      if (onAfter) onAfter();
    };
    if (r) r.addEventListener('input', (e) => apply(e.target.value));
    if (n) n.addEventListener('change', (e) => apply(e.target.value));
  }

  function syncParamInputsToState() {
    const map = [
      ['td-base-selic', 'baseSelicPct'],
      ['td-base-ipca', 'baseIpcaPct'],
      ['td-broker-fee', 'brokerFeePctAa'],
      ['td-shock-selic', 'shockSelicBps'],
      ['td-shock-nom', 'shockNomBps'],
      ['td-shock-real', 'shockRealBps'],
      ['td-shock-ipca', 'shockIpcaPp'],
      ['td-shock-twist', 'shockTwistBps'],
      ['td-shock-lft', 'shockLftBps'],
    ];
    map.forEach(([baseId, key]) => {
      const r = document.getElementById(`${baseId}-range`);
      const n = document.getElementById(baseId);
      if (r) r.value = String(state[key]);
      if (n) n.value = String(state[key]);
    });
    const mw = document.getElementById('td-min-wage');
    if (mw) mw.value = String(state.minWageBrl);
    const rei = document.getElementById('td-reinvest');
    if (rei) rei.value = state.reinvestRatePct !== null ? String(state.reinvestRatePct) : '';
    const tr = document.getElementById('td-transmit-selic');
    if (tr) tr.checked = state.transmitSelic;
    const sp = document.getElementById('td-shock-profile');
    if (sp) sp.value = state.shockProfile;
  }

  function populateSelectors() {
    const optsHtml = tdData.bonds.map((b) => `<option value="${escHtml(b.id)}">${escHtml(b.display_name)} · ${b.available_buy ? 'Compra' : 'Resgate'}</option>`).join('');
    const indSel = document.getElementById('td-ind-bond');
    if (indSel) {
      indSel.innerHTML = optsHtml;
      indSel.value = state.indBondId || '';
    }
    const basSel = document.getElementById('td-basket-add-select');
    if (basSel) basSel.innerHTML = optsHtml;
    populateCmpSelectors();
  }

  function applyScenarioPreset(preset) {
    const sr = (tdData && tdData.stress_replays) || {};
    const ms = (tdData && tdData.macro_scenarios) || null;
    const replayNote = document.getElementById('td-replay-note');
    state.shockSelicBps = 0;
    state.shockNomBps = 0;
    state.shockRealBps = 0;
    state.shockIpcaPp = 0;
    state.shockTwistBps = 0;
    state.shockLftBps = 0;

    if (preset && preset.startsWith('monitor_') && ms && ms.scenarios_252du) {
      const key = preset.replace('monitor_', '');
      const sc = ms.scenarios_252du[key];
      if (sc) {
        if (Number.isFinite(Number(ms.selic_0_pct))) {
          state.baseSelicPct = Math.max(2, Math.min(22, Number(ms.selic_0_pct)));
        }
        if (Number.isFinite(Number(ms.ipca_0_pct))) {
          state.baseIpcaPct = Math.max(0, Math.min(15, Number(ms.ipca_0_pct)));
        }
        state.shockSelicBps = Math.max(-600, Math.min(600, Math.round(Number(sc.selic_shock_bps || 0))));
        state.shockIpcaPp = Math.max(-4, Math.min(6, Number(sc.ipca_shock_pp || 0)));
        if (state.transmitSelic) {
          // Evita dupla contagem: Selic e IPCA já se propagam à curva; adiciona apenas prêmio fiscal residual
          state.shockNomBps = Math.max(-600, Math.min(600, Math.round(Number(sc.fiscal_nom_bps || 0))));
          state.shockRealBps = Math.max(-500, Math.min(500, Math.round(Number(sc.fiscal_real_bps || 0))));
        } else {
          state.shockNomBps = Math.max(-600, Math.min(600, Math.round(Number(sc.parallel_nom_bps || 0))));
          state.shockRealBps = Math.max(-500, Math.min(500, Math.round(Number(sc.real_rate_bps || 0))));
        }
        if (replayNote) {
          replayNote.textContent = `Monitor 252 DU (${sc.label}): Selic ${fmtPct(sc.selic_pct, 2)} · IPCA ${fmtPct(sc.ipca_pct, 2)} · DBGG ${fmtSignedPct(sc.dbgg_delta_pp, 1)} p.p.`;
        }
      }
    } else {
      if (preset === 'corte_selic') {
        state.shockSelicBps = -200;
        state.shockNomBps = -150;
        state.shockRealBps = -75;
      } else if (preset === 'alta_juros') {
        state.shockSelicBps = 200;
        state.shockNomBps = 200;
        state.shockRealBps = 125;
      } else if (preset === 'twist') {
        state.shockTwistBps = 150;
      } else if (preset === 'choque_ipca') {
        state.shockIpcaPp = 2.0;
        state.shockNomBps = 125;
      } else if (preset === 'replay_1m') {
        state.shockNomBps = (sr.prefixado && sr.prefixado['1m']) ? Math.round(sr.prefixado['1m'].bps) : 150;
        state.shockRealBps = (sr.ipca && sr.ipca['1m']) ? Math.round(sr.ipca['1m'].bps) : 100;
        state.shockLftBps = (sr.selic && sr.selic['1m']) ? Math.round(sr.selic['1m'].bps) : 10;
      } else if (preset === 'replay_3m') {
        state.shockNomBps = (sr.prefixado && sr.prefixado['3m']) ? Math.round(sr.prefixado['3m'].bps) : 250;
        state.shockRealBps = (sr.ipca && sr.ipca['3m']) ? Math.round(sr.ipca['3m'].bps) : 175;
        state.shockLftBps = (sr.selic && sr.selic['3m']) ? Math.round(sr.selic['3m'].bps) : 15;
      }
      if (replayNote) replayNote.textContent = defaultReplayNoteText();
    }
    document.querySelectorAll('.td-preset-btn').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-td-preset') === preset);
    });
    syncParamInputsToState();
    renderActiveSimView();
  }

  function bindTesouroControls() {
    document.querySelectorAll('[data-td-curve]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.curveTab = btn.getAttribute('data-td-curve');
        document.querySelectorAll('[data-td-curve]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderCurvesChart();
      });
    });

    document.querySelectorAll('[data-td-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.statusFilter = btn.getAttribute('data-td-status');
        document.querySelectorAll('[data-td-status]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderCatalog();
      });
    });

    document.querySelectorAll('[data-td-family]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.familyFilter = btn.getAttribute('data-td-family');
        document.querySelectorAll('[data-td-family]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderCatalog();
      });
    });

    document.querySelectorAll('[data-td-val-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.valuationFilter = btn.getAttribute('data-td-val-filter');
        document.querySelectorAll('[data-td-val-filter]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderCatalog();
      });
    });

    const valRange = document.getElementById('td-val-threshold-range');
    if (valRange) {
      valRange.addEventListener('input', (e) => {
        const nextVal = Math.max(10, Math.min(40, Number(e.target.value || 20)));
        state.valuationThresholdPct = nextVal;
        saveValuationThreshold(nextVal);
        refreshValuationViews();
      });
    }

    document.querySelectorAll('[data-td-val-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextVal = Math.max(10, Math.min(40, Number(btn.getAttribute('data-td-val-preset') || 20)));
        state.valuationThresholdPct = nextVal;
        saveValuationThreshold(nextVal);
        refreshValuationViews();
      });
    });

    const srch = document.getElementById('td-search');
    if (srch) srch.addEventListener('input', (e) => { state.searchQuery = e.target.value; renderCatalog(); });

    const expCat = document.getElementById('td-catalog-export');
    if (expCat) {
      expCat.addEventListener('click', () => {
        const cols = [
          { key: 'display_name', label: 'Titulo' },
          { key: 'family_label', label: 'Familia' },
          { key: 'val_label', label: 'Valuation' },
          { key: 'val_score', label: 'Score_Valuation' },
          { key: 'val_short_hist', label: 'Hist_Curto' },
          { key: 'val_reason', label: 'Motivo_Valuation' },
          { key: 'status', label: 'Status' },
          { key: 'isin_code', label: 'ISIN' },
          { key: 'maturity_date', label: 'Vencimento' },
          { key: 'du_remaining', label: 'DU' },
          { key: 'buy_rate', label: 'Taxa_Compra_%' },
          { key: 'sell_rate', label: 'Taxa_Venda_%' },
          { key: 'buy_pu', label: 'PU_Compra' },
          { key: 'sell_pu', label: 'PU_Venda' },
          { key: 'min_inv_amt', label: 'Minimo_BRL' },
          { key: 'ret_12m_pct', label: 'Retorno_12m_%' },
          { key: 'vol_12m_pct', label: 'Vol_12m_%' },
          { key: 'max_dd_12m_pct', label: 'MaxDD_12m_%' },
          { key: 'eff_dur', label: 'Duration_Efetiva' },
          { key: 'dv01_unit', label: 'DV01_Unitario' },
          { key: 'ir_maturity_pct', label: 'IR_Venc_%' },
          { key: 'custody_rule', label: 'Custodia_B3' },
        ];
        exportCsv('tesouro_direto_catalogo.csv', cols, lastCatalogRows);
      });
    }

    // Premissas e choques
    const redraw = () => {
      document.querySelectorAll('.td-preset-btn').forEach((b) => b.classList.remove('is-active'));
      const replayNote = document.getElementById('td-replay-note');
      if (replayNote) replayNote.textContent = defaultReplayNoteText();
      renderActiveSimView();
    };
    syncPair('td-base-selic-range', 'td-base-selic', 'baseSelicPct', redraw);
    syncPair('td-base-ipca-range', 'td-base-ipca', 'baseIpcaPct', redraw);
    syncPair('td-broker-fee-range', 'td-broker-fee', 'brokerFeePctAa', redraw);
    syncPair('td-shock-selic-range', 'td-shock-selic', 'shockSelicBps', redraw);
    syncPair('td-shock-nom-range', 'td-shock-nom', 'shockNomBps', redraw);
    syncPair('td-shock-real-range', 'td-shock-real', 'shockRealBps', redraw);
    syncPair('td-shock-ipca-range', 'td-shock-ipca', 'shockIpcaPp', redraw);
    syncPair('td-shock-twist-range', 'td-shock-twist', 'shockTwistBps', redraw);
    syncPair('td-shock-lft-range', 'td-shock-lft', 'shockLftBps', redraw);

    const mw = document.getElementById('td-min-wage');
    if (mw) mw.addEventListener('change', (e) => { state.minWageBrl = Math.max(500, Number(e.target.value || 1518)); renderActiveSimView(); });
    const rei = document.getElementById('td-reinvest');
    if (rei) rei.addEventListener('change', (e) => {
      const raw = String(e.target.value || '').trim();
      state.reinvestRatePct = raw === '' ? null : Math.max(0, Number(raw));
      renderActiveSimView();
    });
    const tr = document.getElementById('td-transmit-selic');
    if (tr) tr.addEventListener('change', (e) => { state.transmitSelic = Boolean(e.target.checked); renderActiveSimView(); });
    const sp = document.getElementById('td-shock-profile');
    if (sp) sp.addEventListener('change', (e) => {
      state.shockProfile = e.target.value === 'gradual' ? 'gradual' : 'instant';
      renderActiveSimView();
    });

    document.querySelectorAll('.td-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => applyScenarioPreset(btn.getAttribute('data-td-preset')));
    });

    document.querySelectorAll('[data-td-mode]').forEach((btn) => {
      btn.addEventListener('click', () => setSimMode(btn.getAttribute('data-td-mode')));
    });

    // Individual controls
    const indBond = document.getElementById('td-ind-bond');
    if (indBond) indBond.addEventListener('change', (e) => {
      state.indBondId = e.target.value;
      const b = getBondById(state.indBondId);
      if (b && state.indExitPreset !== 'custom') state.indExitDate = getHorizonExitDate(b, state.indExitPreset, tdData.ref_date);
      renderHistoryChart();
      renderCatalog();
      renderValuationDetail();
      renderIndividual();
    });
    const indAmt = document.getElementById('td-ind-amount');
    if (indAmt) indAmt.addEventListener('change', (e) => { state.indAmount = Math.max(1, Number(e.target.value || 10000)); renderIndividual(); });
    const indPre = document.getElementById('td-ind-exit-preset');
    if (indPre) indPre.addEventListener('change', (e) => {
      state.indExitPreset = e.target.value;
      const b = getBondById(state.indBondId);
      if (b && state.indExitPreset !== 'custom') {
        state.indExitDate = getHorizonExitDate(b, state.indExitPreset, tdData.ref_date);
      }
      renderIndividual();
    });
    const indDt = document.getElementById('td-ind-exit-date');
    if (indDt) indDt.addEventListener('change', (e) => {
      state.indExitPreset = 'custom';
      if (indPre) indPre.value = 'custom';
      state.indExitDate = e.target.value;
      renderIndividual();
    });
    const hmAxes = document.getElementById('td-heatmap-axes');
    if (hmAxes) hmAxes.addEventListener('change', (e) => { state.heatmapAxes = e.target.value; renderIndividual(); });
    const hmMet = document.getElementById('td-heatmap-metric');
    if (hmMet) hmMet.addEventListener('change', (e) => { state.heatmapMetric = e.target.value; renderIndividual(); });

    const expFlows = document.getElementById('td-flows-export');
    if (expFlows) {
      expFlows.addEventListener('click', () => {
        if (!lastIndSim) return;
        const cols = [
          { key: 'date', label: 'Data' },
          { key: 'type', label: 'Evento' },
          { key: 'dc', label: 'Dias_Corridos' },
          { key: 'du', label: 'Dias_Uteis' },
          { key: 'gross', label: 'Bruto_BRL' },
          { key: 'custody', label: 'Custodia_BRL' },
          { key: 'iof', label: 'IOF_BRL' },
          { key: 'ir', label: 'IR_BRL' },
          { key: 'net', label: 'Liquido_BRL' },
        ];
        exportCsv('tesouro_direto_fluxos.csv', cols, lastIndSim.flowSchedule || []);
      });
    }

    // Comparator controls
    const cmpAmt = document.getElementById('td-cmp-amount');
    if (cmpAmt) cmpAmt.addEventListener('change', (e) => { state.cmpAmount = Math.max(100, Number(e.target.value || 10000)); renderComparator(); });
    const cmpHor = document.getElementById('td-cmp-horizon');
    if (cmpHor) cmpHor.addEventListener('change', (e) => { state.cmpHorizon = e.target.value; renderComparator(); });

    // Basket controls
    document.querySelectorAll('.td-basket-preset').forEach((btn) => {
      btn.addEventListener('click', () => applyBasketPreset(btn.getAttribute('data-basket-preset'), true));
    });
    const addBtn = document.getElementById('td-basket-add-btn');
    if (addBtn) addBtn.addEventListener('click', () => {
      const sel = document.getElementById('td-basket-add-select');
      const amt = document.getElementById('td-basket-add-amt');
      if (!sel || !sel.value) return;
      const val = Math.max(100, Number((amt && amt.value) || 10000));
      const ex = state.basketItems.find((it) => it.bondId === sel.value);
      if (ex) ex.amountBrl += val;
      else state.basketItems.push({ bondId: sel.value, amountBrl: val });
      renderBasket();
    });
    const basHor = document.getElementById('td-basket-horizon');
    if (basHor) basHor.addEventListener('change', (e) => { state.basketHorizon = e.target.value; renderBasket(); });
    const expBas = document.getElementById('td-basket-export');
    if (expBas) {
      expBas.addEventListener('click', () => {
        if (!lastBasketSim) return;
        const cols = [
          { key: 'month', label: 'Mes' },
          { key: 'gross', label: 'Bruto_BRL' },
          { key: 'net', label: 'Liquido_BRL' },
        ];
        exportCsv('tesouro_direto_cesta_calendario.csv', cols, lastBasketSim.calendar || []);
      });
    }

    document.addEventListener('brmm:themechange', () => {
      if (tdLoaded && activeTopTab === 'tesouro') renderAll();
    });
  }

  function renderAll() {
    recomputeValuations();
    syncValuationControls();
    renderSourceAndKpis();
    renderCurvesChart();
    renderHistoryChart();
    renderCatalog();
    renderValuationDetail();
    renderActiveSimView();
  }

  document.addEventListener('DOMContentLoaded', bindTopSubmenu);
})();
