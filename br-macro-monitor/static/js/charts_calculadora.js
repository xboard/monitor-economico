/* Calculadora client-side TS-MAD: retornos previstos livres (padrão 12m), análises estruturais, sensibilidade e backtest 12m. */
(function () {
  const {
    fetchJson,
    fmtNum,
    fmtPct,
    createChart,
    themePalette,
    hexToRgba,
    createInteractiveTable,
  } = window.BRMM;

  const ENGINE = window.BRMMPortfolioEngine;

  const CLASS_COLORS = [
    '#1e3a8a', '#0284c7', '#0d9488', '#15803d', '#65a30d',
    '#d97706', '#dc2626', '#7c3aed', '#c026d3', '#475569',
  ];

  let calcData = null;
  let default12mPct = {};
  let state = {
    selected: new Set(),
    useProxy: true,
    centerScenarios: true,
    expectedRetPct: {},
    mode: 'min_tsmad', // 'min_tsmad' | 'max_return'
    tauPct: 13.0,
    minRetPct: 13.0,
    maxTsmadPct: 2.0,
    maxTsmadAuto: true,
    wMaxPct: 100,
    optModel: 'tsmad', // 'tsmad' | 'markowitz'
    mkVariant: 'classic', // 'classic' | 'bl'
    mkObjective: 'max_sharpe', // 'max_sharpe' | 'min_vol' | 'max_return_vol' | 'max_utility'
    mkMinRetPct: 13.0,
    mkMaxVolPct: 8.0,
    mkMaxVolAuto: true,
    mkDelta: 2.5,
    blTau: 0.05,
    blConfPct: 50,
    shockTarget: null,
    lastInfeasibleFix: null,
  };
  let lastResult = null;
  let allocTableCtrl = null;
  let blTableCtrl = null;
  let sensTableCtrl = null;
  let shockTableCtrl = null;
  let btSummaryCtrl = null;
  let btMonthlyCtrl = null;
  let debounceTimer = null;

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function fmtSignedPct(v, decimals = 2) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
    const n = Number(v);
    return `${n >= 0 ? '+' : ''}${fmtNum(n, decimals)}%`;
  }

  function fmtSignedPp(v, decimals = 2) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
    const n = Number(v);
    return `${n >= 0 ? '+' : ''}${fmtNum(n, decimals)} p.p.`;
  }

  function annToMonthlyComp(annDecimal) {
    return Math.pow(Math.max(-0.95, annDecimal) + 1.0, 1.0 / 12.0) - 1.0;
  }

  function monthlyToAnnComp(mDecimal) {
    return Math.pow(Math.max(0.0001, 1.0 + mDecimal), 12.0) - 1.0;
  }

  function nowMs() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function mean(arr) {
    if (!arr.length) return 0;
    let s = 0;
    for (let i = 0; i < arr.length; i += 1) s += arr[i];
    return s / arr.length;
  }

  function sampleStd(arr) {
    const n = arr.length;
    if (n < 2) return 0;
    const mu = mean(arr);
    let acc = 0;
    for (let i = 0; i < n; i += 1) {
      const d = arr[i] - mu;
      acc += d * d;
    }
    return Math.sqrt(acc / (n - 1));
  }

  function computeSkewKurt(arr) {
    const n = arr.length;
    if (n < 4) return { skew: 0, kurt: 0 };
    const mu = mean(arr);
    const sd = sampleStd(arr);
    if (sd < 1e-10) return { skew: 0, kurt: 0 };
    let m3 = 0;
    let m4 = 0;
    for (let i = 0; i < n; i += 1) {
      const z = (arr[i] - mu) / sd;
      m3 += z * z * z;
      m4 += z * z * z * z;
    }
    return { skew: m3 / n, kurt: (m4 / n) - 3.0 };
  }

  function computeVarCvar95(arr) {
    if (!arr.length) return { var95Pct: 0, cvar95Pct: 0 };
    const sorted = arr.slice().sort((a, b) => a - b);
    const cut = Math.max(1, Math.floor(sorted.length * 0.05));
    const varVal = sorted[Math.min(cut - 1, sorted.length - 1)];
    let tailSum = 0;
    for (let i = 0; i < cut; i += 1) tailSum += sorted[i];
    return { var95Pct: varVal * 100.0, cvar95Pct: (tailSum / cut) * 100.0 };
  }

  function computePortfolioMetrics(portMonthly, tauM, rfAnn, customMuM = null) {
    const s = portMonthly.length;
    if (!s) {
      return {
        expRetM: 0, expRetAnnPct: 0, tsmadM: 0, tsmadAnnPct: 0,
        volAnnPct: 0, sharpe: 0, sortino: 0, probBeatPct: 0,
        worstMonthPct: 0, bestMonthPct: 0, var95Pct: 0, cvar95Pct: 0,
        skew: 0, kurt: 0,
      };
    }
    let sumR = 0;
    let sumShort = 0;
    let sumDownSq = 0;
    let beat = 0;
    let worst = Infinity;
    let best = -Infinity;
    for (let i = 0; i < s; i += 1) {
      const r = portMonthly[i];
      sumR += r;
      if (r < tauM) {
        const diff = tauM - r;
        sumShort += diff;
        sumDownSq += diff * diff;
      } else {
        beat += 1;
      }
      if (r < worst) worst = r;
      if (r > best) best = r;
    }
    const muM = (customMuM !== null && Number.isFinite(customMuM)) ? customMuM : (sumR / s);
    const tsmadM = sumShort / s;
    const expRetAnn = monthlyToAnnComp(muM);
    const tsmadAnn = tsmadM * 12.0;
    const volAnn = sampleStd(portMonthly) * Math.sqrt(12.0);
    const downDevAnn = Math.sqrt(sumDownSq / s) * Math.sqrt(12.0);
    const sharpe = volAnn > 1e-6 ? (expRetAnn - rfAnn) / volAnn : 0;
    const sortino = downDevAnn > 1e-6 ? (expRetAnn - rfAnn) / downDevAnn : (expRetAnn >= rfAnn ? 9.99 : 0);
    const tail = computeVarCvar95(portMonthly);
    const sk = computeSkewKurt(portMonthly);
    return {
      expRetM: muM,
      expRetAnnPct: expRetAnn * 100.0,
      tsmadM,
      tsmadAnnPct: tsmadAnn * 100.0,
      volAnnPct: volAnn * 100.0,
      sharpe,
      sortino: clamp(sortino, -9.99, 9.99),
      probBeatPct: (beat / s) * 100.0,
      worstMonthPct: worst * 100.0,
      bestMonthPct: best * 100.0,
      var95Pct: tail.var95Pct,
      cvar95Pct: tail.cvar95Pct,
      skew: sk.skew,
      kurt: sk.kurt,
    };
  }

  function computeTrailing12mDefaults() {
    const out = {};
    const mRetMap = calcData.monthly_returns || {};
    const allMonths = calcData.months || [];
    const total = allMonths.length;
    const startIdx = Math.max(0, total - 12);
    const selicFallback = Number(calcData.selic_today_pct ?? 13.0);

    (calcData.tickers || []).forEach((tk) => {
      const series = mRetMap[tk] || [];
      let eq = 1.0;
      let count = 0;
      for (let s = startIdx; s < total; s += 1) {
        const v = series[s];
        if (v !== null && v !== undefined && Number.isFinite(Number(v))) {
          eq *= (1.0 + Number(v));
          count += 1;
        }
      }
      if (count > 0) {
        const ann = count === 12 ? (eq - 1.0) : (Math.pow(Math.max(0.01, eq), 12.0 / count) - 1.0);
        out[tk] = Number((clamp(ann * 100.0, -50, 150)).toFixed(2));
      } else {
        out[tk] = Number(selicFallback.toFixed(2));
      }
    });
    return out;
  }

  function computeCovAndCorr(rawRetMatrix) {
    const s = rawRetMatrix.length;
    const n = s ? rawRetMatrix[0].length : 0;
    const mu = new Array(n).fill(0);
    for (let j = 0; j < n; j += 1) {
      let acc = 0;
      for (let i = 0; i < s; i += 1) acc += rawRetMatrix[i][j];
      mu[j] = acc / Math.max(1, s);
    }
    const cov = Array.from({ length: n }, () => new Array(n).fill(0));
    const denom = Math.max(1, s - 1);
    for (let a = 0; a < n; a += 1) {
      for (let b = a; b < n; b += 1) {
        let acc = 0;
        for (let i = 0; i < s; i += 1) {
          acc += (rawRetMatrix[i][a] - mu[a]) * (rawRetMatrix[i][b] - mu[b]);
        }
        const val = (acc / denom) * 12.0; // anualizada
        cov[a][b] = val;
        cov[b][a] = val;
      }
    }
    const corr = Array.from({ length: n }, (_, a) =>
      Array.from({ length: n }, (__, b) => {
        if (a === b) return 1.0;
        const d = Math.sqrt(Math.max(1e-12, cov[a][a] * cov[b][b]));
        return clamp(cov[a][b] / d, -1.0, 1.0);
      })
    );
    return { cov, corr, muHistM: mu };
  }

  function buildActiveMatrix(rawRetMatrix, muHistM, muUserM, center) {
    if (!center) return rawRetMatrix;
    return rawRetMatrix.map((row) =>
      row.map((val, j) => val - muHistM[j] + muUserM[j])
    );
  }

  function computeCommonSample(selectedTickers, useProxy) {
    const allMonths = calcData.months || [];
    const mRetMap = calcData.monthly_returns || {};
    const maskMap = calcData.is_real_mask || {};
    const benchArr = calcData.benchmark_monthly || [];
    const benchFallbackM = annToMonthlyComp(Number(calcData.selic_today_pct ?? 13) / 100.0);

    const commonIdx = [];
    for (let s = 0; s < allMonths.length; s += 1) {
      let ok = true;
      for (let j = 0; j < selectedTickers.length; j += 1) {
        const tk = selectedTickers[j];
        const val = mRetMap[tk] ? mRetMap[tk][s] : null;
        if (val === null || val === undefined || !Number.isFinite(Number(val))) {
          ok = false;
          break;
        }
        if (!useProxy && (maskMap[tk] || '')[s] !== '1') {
          ok = false;
          break;
        }
      }
      if (ok) commonIdx.push(s);
    }

    const idxSlice = commonIdx.length > 120 ? commonIdx.slice(commonIdx.length - 120) : commonIdx;
    const months = idxSlice.map((s) => allMonths[s]);
    const retMatrix = idxSlice.map((s) =>
      selectedTickers.map((tk) => Number(mRetMap[tk][s]))
    );
    const benchMonthly = idxSlice.map((s) => {
      const bv = benchArr[s];
      return bv !== null && bv !== undefined && Number.isFinite(Number(bv)) ? Number(bv) : benchFallbackM;
    });

    let proxyCells = 0;
    selectedTickers.forEach((tk) => {
      const mask = maskMap[tk] || '';
      idxSlice.forEach((s) => {
        if (mask[s] !== '1') proxyCells += 1;
      });
    });

    return {
      months,
      retMatrix,
      benchMonthly,
      proxyUsedCount: proxyCells,
      totalCells: idxSlice.length * selectedTickers.length,
    };
  }

  function normalizedEquilibriumWeights(selectedTickers) {
    const byTk = Object.fromEntries((calcData.assets || []).map((a) => [a.ticker, a]));
    const raw = selectedTickers.map((tk) => Math.max(0.0001, Number((byTk[tk] && byTk[tk].mkt_weight) ?? 0.01)));
    const s = raw.reduce((a, b) => a + b, 0) || 1;
    return raw.map((v) => v / s);
  }

  function portfolioMonthlySeries(retMatrix, weights) {
    return retMatrix.map((row) => {
      let acc = 0;
      for (let j = 0; j < weights.length; j += 1) acc += row[j] * weights[j];
      return acc;
    });
  }

  function dot(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i += 1) s += a[i] * b[i];
    return s;
  }

  function aggregateByClass(tickers, weights, assetsByTk) {
    const map = {};
    tickers.forEach((tk, j) => {
      const cls = (assetsByTk[tk] && assetsByTk[tk].asset_class) || 'Outros';
      map[cls] = (map[cls] || 0) + weights[j] * 100.0;
    });
    return map;
  }

  function computeSeriesBacktest(monthlyRets, benchRets, eqRets, rfAnn) {
    const n = monthlyRets.length;
    let equity = 100.0;
    let peak = 100.0;
    let maxDd = 0.0;
    let worst = Infinity;
    let best = -Infinity;
    let hits = 0;
    let sumDownSq = 0;
    const curve = [];
    const ddCurve = [];
    const excessSeries = [];
    const excessCum = [];
    let benchEq = 100.0;

    for (let i = 0; i < n; i += 1) {
      const r = monthlyRets[i];
      const b = benchRets ? benchRets[i] : 0;
      equity *= (1.0 + r);
      benchEq *= (1.0 + b);
      if (equity > peak) peak = equity;
      const dd = (equity / peak - 1.0) * 100.0;
      if (dd < maxDd) maxDd = dd;
      if (r < worst) worst = r;
      if (r > best) best = r;
      if (r >= b - 1e-9) hits += 1;
      if (r < b) {
        const d = b - r;
        sumDownSq += d * d;
      }
      curve.push(Number(equity.toFixed(2)));
      ddCurve.push(Number(dd.toFixed(2)));
      excessSeries.push(Number(((r - b) * 100.0).toFixed(2)));
      excessCum.push(Number((equity - benchEq).toFixed(2)));
    }
    const cumPct = (equity / 100.0 - 1.0) * 100.0;
    const benchCumPct = (benchEq / 100.0 - 1.0) * 100.0;
    const volAnnPct = sampleStd(monthlyRets) * Math.sqrt(12.0) * 100.0;
    const downAnn = n ? Math.sqrt(sumDownSq / n) * Math.sqrt(12.0) * 100.0 : 0;
    const sortino = downAnn > 0.05 ? (cumPct - rfAnn * 100.0) / downAnn : (cumPct >= rfAnn * 100.0 ? 9.99 : 0);
    const calmar = Math.abs(maxDd) > 0.05 ? cumPct / Math.abs(maxDd) : null;

    const exDiffs = benchRets ? monthlyRets.map((r, i) => r - benchRets[i]) : [];
    const teAnnPct = exDiffs.length > 1 ? sampleStd(exDiffs) * Math.sqrt(12.0) * 100.0 : 0;
    const ir = teAnnPct > 0.05 ? (cumPct - benchCumPct) / teAnnPct : 0;

    let beta = 1.0;
    if (eqRets && eqRets.length === n && n > 2) {
      const mP = mean(monthlyRets);
      const mE = mean(eqRets);
      let num = 0;
      let den = 0;
      for (let i = 0; i < n; i += 1) {
        num += (monthlyRets[i] - mP) * (eqRets[i] - mE);
        den += (eqRets[i] - mE) * (eqRets[i] - mE);
      }
      beta = den > 1e-10 ? num / den : 1.0;
    }

    return {
      curve,
      ddCurve,
      excessSeries,
      excessCum,
      cumPct,
      maxDdPct: maxDd,
      volAnnPct,
      worstPct: n ? worst * 100.0 : 0,
      bestPct: n ? best * 100.0 : 0,
      hitRatePct: n ? (hits / n) * 100.0 : 0,
      sortino: clamp(sortino, -9.99, 9.99),
      calmar,
      teAnnPct,
      ir,
      beta,
    };
  }

  function minCapForCount(k) {
    return k <= 0 ? 100 : Math.ceil(100 / k);
  }

  function renderAssetChecklist() {
    const grid = document.getElementById('calc-asset-grid');
    if (!grid || !calcData) return;
    const sources = calcData.asset_sources || {};
    grid.innerHTML = (calcData.assets || []).map((a) => {
      const checked = state.selected.has(a.ticker);
      const src = sources[a.ticker] || {};
      const realM = Number(src.real_months || 0);
      const proxyM = Number(src.proxy_months || 0);
      let badgeText = `${realM}m`;
      let badgeCls = 'calc-badge';
      if (realM === 0 && proxyM > 0) {
        badgeText = 'proxy';
        badgeCls = 'calc-badge is-proxy';
      } else if (proxyM > 0) {
        badgeText = `${realM}m+px`;
        badgeCls = 'calc-badge is-proxy';
      }
      const staleM = Number(src.stale_months || 0);
      const staleNote = staleM > 0 ? ` · ${staleM}m com cotação congelada subst. por proxy` : '';
      const titleTip = `${a.label_pt} · Equilíbrio: ${fmtPct(a.mkt_weight_pct, 2)} · Ret. 12m: ${fmtSignedPct(default12mPct[a.ticker])} · Fonte: ${src.source || a.proxy_note || '—'}${staleNote}`;
      return `
        <label class="calc-asset-item ${checked ? 'is-selected' : ''}" data-ticker="${a.ticker}" title="${titleTip}">
          <input type="checkbox" class="calc-asset-cb" value="${a.ticker}" ${checked ? 'checked' : ''} />
          <div class="calc-asset-body">
            <div class="calc-asset-top">
              <strong class="calc-asset-tk">${a.ticker}</strong>
              <span class="${badgeCls}">${badgeText}</span>
            </div>
            <span class="calc-asset-cls">${a.asset_class} · ${fmtNum(a.mkt_weight_pct, 1)}%</span>
          </div>
        </label>`;
    }).join('');

    grid.querySelectorAll('.calc-asset-cb').forEach((cb) => {
      cb.addEventListener('change', (ev) => {
        const tk = ev.target.value;
        const card = ev.target.closest('.calc-asset-item');
        if (ev.target.checked) {
          state.selected.add(tk);
          if (card) card.classList.add('is-selected');
        } else {
          state.selected.delete(tk);
          if (card) card.classList.remove('is-selected');
        }
        syncWMaxBounds();
        renderExpectedRetInputs();
        scheduleCompute(40);
      });
    });
    updateSelectedCountLabel();
  }

  function renderExpectedRetInputs() {
    const grid = document.getElementById('calc-ret-inputs-grid');
    if (!grid || !calcData) return;
    const assetsByTk = Object.fromEntries((calcData.assets || []).map((a) => [a.ticker, a]));
    const ordered = (calcData.tickers || []).filter((tk) => state.selected.has(tk));

    if (!ordered.length) {
      grid.innerHTML = '<p class="page-meta">Selecione ao menos um ativo na seção 1.</p>';
      updateCustomRetBadge(ordered);
      return;
    }

    grid.innerHTML = ordered.map((tk) => {
      const a = assetsByTk[tk] || {};
      const ref12 = Number(default12mPct[tk] ?? 0);
      const val = Number(state.expectedRetPct[tk] ?? ref12);
      const diff = val - ref12;
      const isCustom = Math.abs(diff) >= 0.05;
      return `
        <div class="calc-ret-card ${isCustom ? 'is-custom' : ''}" data-ret-card="${tk}">
          <div class="calc-ret-head">
            <strong class="calc-ret-tk">${tk}</strong>
            <span class="calc-ret-delta">${isCustom ? fmtSignedPp(diff, 1) : '12m'}</span>
          </div>
          <span class="calc-ret-ref" title="${a.label_pt || tk}">${a.asset_class || '—'} · 12m: ${fmtSignedPct(ref12, 1)}</span>
          <div class="calc-ret-input-wrap">
            <input type="number" class="input calc-ret-input" data-ret-tk="${tk}" min="-60" max="150" step="0.25" value="${val.toFixed(2)}" aria-label="Retorno previsto anual de ${tk} (%)" />
            <span class="pf-num-unit">%</span>
          </div>
        </div>`;
    }).join('');

    grid.querySelectorAll('.calc-ret-input').forEach((inp) => {
      inp.addEventListener('input', (ev) => {
        const tk = ev.target.getAttribute('data-ret-tk');
        const parsed = Number(ev.target.value);
        if (!tk || !Number.isFinite(parsed)) return;
        state.expectedRetPct[tk] = clamp(parsed, -60, 150);
        updateCustomRetBadge(ordered);
        scheduleCompute(180);
      });
      inp.addEventListener('change', (ev) => {
        const tk = ev.target.getAttribute('data-ret-tk');
        if (!tk) return;
        const parsed = Number(ev.target.value);
        const safe = Number.isFinite(parsed) ? clamp(parsed, -60, 150) : Number(default12mPct[tk] ?? 0);
        state.expectedRetPct[tk] = Number(safe.toFixed(2));
        ev.target.value = state.expectedRetPct[tk].toFixed(2);
        renderExpectedRetInputs();
        computeAndRender();
      });
    });

    updateCustomRetBadge(ordered);
  }

  function updateCustomRetBadge(orderedTickers) {
    const badge = document.getElementById('calc-custom-ret-count');
    if (!badge) return;
    let customCount = 0;
    orderedTickers.forEach((tk) => {
      const ref12 = Number(default12mPct[tk] ?? 0);
      const val = Number(state.expectedRetPct[tk] ?? ref12);
      if (Math.abs(val - ref12) >= 0.05) customCount += 1;
    });
    badge.textContent = customCount > 0
      ? `${customCount} de ${orderedTickers.length} editado(s) manualmente`
      : 'Padrão (últimos 12m)';
  }

  function updateSelectedCountLabel() {
    const lbl = document.getElementById('calc-selected-count');
    const total = (calcData && calcData.assets ? calcData.assets.length : 22);
    if (lbl) lbl.textContent = `${state.selected.size} de ${total} selecionados`;
  }

  function getModelDisplayLabel() {
    if (state.optModel !== 'markowitz') return 'Ótima TS-MAD';
    return state.mkVariant === 'bl' ? 'Ótima BL' : 'Ótima Markowitz';
  }

  function getModelLongLabel() {
    if (state.optModel !== 'markowitz') return 'TS-MAD';
    return state.mkVariant === 'bl' ? 'Markowitz + Black–Litterman' : 'Markowitz Clássico';
  }

  function syncWMaxBounds() {
    const k = Math.max(1, state.selected.size);
    const minCap = minCapForCount(k);
    ['calc-wmax-range', 'calc-wmax-input', 'calc-mk-wmax-range', 'calc-mk-wmax-input'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.min = String(minCap);
    });
    if (state.wMaxPct < minCap) {
      state.wMaxPct = minCap;
    }
    syncWMaxValues(state.wMaxPct);
    updateSelectedCountLabel();
  }

  function syncWMaxValues(val) {
    const rounded = String(Math.round(val));
    ['calc-wmax-range', 'calc-wmax-input', 'calc-mk-wmax-range', 'calc-mk-wmax-input'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (document.activeElement !== el) el.value = rounded;
    });
  }

  function syncModelUI() {
    const isMk = state.optModel === 'markowitz';
    const tabTs = document.getElementById('calc-model-tab-tsmad');
    const tabMk = document.getElementById('calc-model-tab-markowitz');
    const panelTs = document.getElementById('calc-model-panel-tsmad');
    const panelMk = document.getElementById('calc-model-panel-markowitz');

    if (tabTs) {
      tabTs.classList.toggle('is-active', !isMk);
      tabTs.setAttribute('aria-selected', String(!isMk));
    }
    if (tabMk) {
      tabMk.classList.toggle('is-active', isMk);
      tabMk.setAttribute('aria-selected', String(isMk));
    }
    if (panelTs) panelTs.hidden = isMk;
    if (panelMk) panelMk.hidden = !isMk;

    const runBtn = document.getElementById('calc-run-btn');
    if (runBtn) {
      if (!isMk) runBtn.textContent = 'Calcular portfólio ótimo TS-MAD';
      else if (state.mkVariant === 'bl') runBtn.textContent = 'Calcular Markowitz + Black–Litterman';
      else runBtn.textContent = 'Calcular Markowitz Clássico';
    }

    const classSub = document.getElementById('calc-class-sub');
    if (classSub) classSub.textContent = `${getModelDisplayLabel()} vs. Equilíbrio`;

    const structDesc = document.getElementById('calc-struct-desc');
    if (structDesc) {
      structDesc.textContent = isMk
        ? `Fronteira eficiente média-variância (${getModelLongLabel()}), decomposição de risco vs. retorno, distribuição de retornos mensais e matriz de correlação empírica.`
        : 'Fronteira eficiente TS-MAD, decomposição de risco vs. retorno, distribuição de retornos mensais e matriz de correlação empírica.';
    }

    const frontierTitle = document.getElementById('calc-frontier-title');
    if (frontierTitle) {
      frontierTitle.textContent = isMk
        ? `Fronteira Eficiente ${getModelLongLabel()} (Volatilidade × Retorno Previsto)`
        : 'Fronteira Eficiente TS-MAD (Risco de Baixa × Retorno Previsto)';
    }

    const blPanel = document.getElementById('calc-bl-panel');
    if (blPanel && (!isMk || state.mkVariant !== 'bl')) {
      blPanel.hidden = true;
    }
  }

  function syncMarkowitzUI() {
    const isBl = state.mkVariant === 'bl';
    const btnCl = document.getElementById('calc-mk-var-classic');
    const btnBl = document.getElementById('calc-mk-var-bl');
    const varNote = document.getElementById('calc-mk-var-note');
    if (btnCl) {
      btnCl.classList.toggle('is-active', !isBl);
      btnCl.setAttribute('aria-pressed', String(!isBl));
    }
    if (btnBl) {
      btnBl.classList.toggle('is-active', isBl);
      btnBl.setAttribute('aria-pressed', String(isBl));
    }
    if (varNote) {
      varNote.textContent = isBl
        ? 'Combina equilíbrio π = δ·Σ·w_mkt com as visões Q da seção 2 via Idzorek.'
        : 'Usa diretamente os retornos previstos da seção 2 e covariância amostral.';
    }

    const obj = state.mkObjective;
    const cards = {
      max_sharpe: 'calc-mk-card-sharpe',
      min_vol: 'calc-mk-card-minvol',
      max_return_vol: 'calc-mk-card-maxret',
      max_utility: 'calc-mk-card-utility',
    };
    Object.keys(cards).forEach((key) => {
      const card = document.getElementById(cards[key]);
      if (card) card.classList.toggle('is-active', obj === key);
    });

    const useMinRet = obj === 'min_vol';
    const useMaxVol = obj === 'max_return_vol';
    const useDelta = isBl || obj === 'max_utility';

    const toggleField = (fieldId, ids, enabled, stateId, onTxt, offTxt) => {
      const field = document.getElementById(fieldId);
      if (field) {
        field.classList.toggle('is-disabled', !enabled);
        field.setAttribute('aria-disabled', String(!enabled));
      }
      ids.forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.disabled = !enabled;
      });
      const st = document.getElementById(stateId);
      if (st) st.textContent = enabled ? onTxt : offTxt;
    };

    toggleField(
      'calc-mk-min-ret-field',
      ['calc-mk-min-ret-range', 'calc-mk-min-ret-input', 'calc-mk-min-ret-default'],
      useMinRet,
      'calc-mk-min-ret-state',
      'Ativo neste objetivo',
      'Inativo neste objetivo',
    );
    toggleField(
      'calc-mk-max-vol-field',
      ['calc-mk-max-vol-range', 'calc-mk-max-vol-input', 'calc-mk-max-vol-default'],
      useMaxVol,
      'calc-mk-max-vol-state',
      'Ativo neste objetivo',
      'Inativo neste objetivo',
    );
    toggleField(
      'calc-mk-delta-field',
      ['calc-mk-delta-range', 'calc-mk-delta-input'],
      useDelta,
      'calc-mk-delta-state',
      isBl ? 'Ativo (BL)' : 'Ativo (Utilidade)',
      'Usado em BL / Utilidade',
    );
    toggleField(
      'calc-bl-tau-field',
      ['calc-bl-tau-range', 'calc-bl-tau-input'],
      isBl,
      'calc-bl-tau-state',
      'Ativo (BL)',
      'Ativo apenas em BL',
    );
    toggleField(
      'calc-bl-conf-field',
      ['calc-bl-conf-range', 'calc-bl-conf-input'],
      isBl,
      'calc-bl-conf-state',
      'Ativo (BL)',
      'Ativo apenas em BL',
    );

    syncModelUI();
  }

  function syncModeUI() {
    const isMin = state.mode === 'min_tsmad';
    const cardMin = document.getElementById('calc-mode-card-min');
    const cardMax = document.getElementById('calc-mode-card-max');
    const fieldMin = document.getElementById('calc-min-ret-field');
    const fieldMax = document.getElementById('calc-max-tsmad-field');
    const stateMin = document.getElementById('calc-min-ret-state');
    const stateMax = document.getElementById('calc-max-tsmad-state');

    if (cardMin) cardMin.classList.toggle('is-active', isMin);
    if (cardMax) cardMax.classList.toggle('is-active', !isMin);

    if (fieldMin) {
      fieldMin.hidden = false;
      fieldMin.classList.toggle('is-disabled', !isMin);
      fieldMin.setAttribute('aria-disabled', String(!isMin));
    }
    if (fieldMax) {
      fieldMax.hidden = false;
      fieldMax.classList.toggle('is-disabled', isMin);
      fieldMax.setAttribute('aria-disabled', String(isMin));
    }

    ['calc-min-ret-range', 'calc-min-ret-input', 'calc-min-ret-default'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.disabled = !isMin;
    });
    ['calc-max-tsmad-range', 'calc-max-tsmad-input', 'calc-max-tsmad-default'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.disabled = isMin;
    });

    if (stateMin) stateMin.textContent = isMin ? 'Ativo neste modo' : 'Inativo neste modo';
    if (stateMax) stateMax.textContent = isMin ? 'Inativo neste modo' : 'Ativo neste modo';
  }

  function setAlert(message, fixAction = null) {
    const box = document.getElementById('calc-alert');
    const txt = document.getElementById('calc-alert-text');
    const btn = document.getElementById('calc-alert-fix');
    if (!box || !txt || !btn) return;
    if (!message) {
      box.hidden = true;
      btn.hidden = true;
      state.lastInfeasibleFix = null;
      return;
    }
    txt.textContent = message;
    box.hidden = false;
    state.lastInfeasibleFix = fixAction;
    if (fixAction) {
      btn.textContent = fixAction.label;
      btn.hidden = false;
    } else {
      btn.hidden = true;
    }
  }

  function scheduleCompute(delay = 80) {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => { computeAndRender(); }, delay);
  }

  function populateShockOptions(orderedTickers, assetsByTk, optWeights) {
    const sel = document.getElementById('calc-shock-target');
    if (!sel) return;
    const classes = Array.from(new Set(orderedTickers.map((tk) => (assetsByTk[tk] && assetsByTk[tk].asset_class) || 'Outros')));
    const opts = [];
    classes.forEach((cls) => opts.push({ value: `class:${cls}`, label: `Classe: ${cls}` }));
    orderedTickers.forEach((tk) => opts.push({ value: `asset:${tk}`, label: `Ativo: ${tk}` }));

    const validValues = new Set(opts.map((o) => o.value));
    if (!state.shockTarget || !validValues.has(state.shockTarget)) {
      let bestIdx = 0;
      for (let i = 1; i < optWeights.length; i += 1) {
        if (optWeights[i] > optWeights[bestIdx]) bestIdx = i;
      }
      state.shockTarget = `asset:${orderedTickers[bestIdx]}`;
    }

    sel.innerHTML = opts.map((o) =>
      `<option value="${o.value}"${o.value === state.shockTarget ? ' selected' : ''}>${o.label}</option>`
    ).join('');
  }

  function computeAndRender() {
    if (!calcData || !calcData.available) return;
    const orderedTickers = (calcData.tickers || []).filter((tk) => state.selected.has(tk));
    const winEl = document.getElementById('calc-window-info');
    const statusEl = document.getElementById('calc-engine-status');
    const eqRefEl = document.getElementById('calc-eq-ref');

    if (orderedTickers.length < 1) {
      setAlert('Selecione pelo menos 1 ativo para calcular o portfólio.');
      if (winEl) winEl.textContent = '0 ativos selecionados';
      return;
    }

    const sample = computeCommonSample(orderedTickers, state.useProxy);
    const sCount = sample.months.length;
    if (sCount < 3) {
      const hint = !state.useProxy
        ? ' Ative o preenchimento com proxies ou desmarque ETFs mais recentes.'
        : ' Desmarque ativos sem histórico comum suficiente.';
      setAlert(`Apenas ${sCount} meses em comum encontrados para os ativos selecionados (mínimo: 3 meses).${hint}`);
      if (winEl) winEl.textContent = `${sCount} meses em comum (insuficiente)`;
      return;
    }

    const startM = sample.months[0];
    const endM = sample.months[sCount - 1];
    const proxyNote = sample.proxyUsedCount > 0
      ? ` · ${fmtNum((sample.proxyUsedCount / sample.totalCells) * 100, 1)}% células c/ proxy`
      : ' · 100% real';
    if (winEl) winEl.textContent = `Janela: ${startM} a ${endM} (${sCount} meses${proxyNote})`;

    const t0 = nowMs();
    const probs = new Array(sCount).fill(1.0 / sCount);
    const rfAnn = Number(calcData.selic_today_pct ?? 13.0) / 100.0;
    const tauM = annToMonthlyComp(state.tauPct / 100.0);
    const wMaxDec = clamp(state.wMaxPct / 100.0, 1.0 / orderedTickers.length + 1e-4, 1.0);
    const assetsByTk = Object.fromEntries((calcData.assets || []).map((a) => [a.ticker, a]));

    const { cov, corr, muHistM } = computeCovAndCorr(sample.retMatrix);
    const muAnn = orderedTickers.map((tk) => Number(state.expectedRetPct[tk] ?? default12mPct[tk] ?? 0) / 100.0);
    const muUserM = muAnn.map((r) => annToMonthlyComp(r));
    const activeMatrix = buildActiveMatrix(sample.retMatrix, muHistM, muUserM, state.centerScenarios);

    const wMkt = normalizedEquilibriumWeights(orderedTickers);
    const mktActive = portfolioMonthlySeries(activeMatrix, wMkt);
    const mktMuM = dot(wMkt, muUserM);
    const mktStats = computePortfolioMetrics(mktActive, tauM, rfAnn, mktMuM);
    const mktVolCovPct = Math.sqrt(Math.max(0, dot(wMkt, cov.map((r) => dot(r, wMkt))))) * 100.0;

    if (eqRefEl) {
      eqRefEl.textContent = state.optModel === 'markowitz'
        ? `Equilíbrio (${orderedTickers.length} ativos): E[R] ${fmtPct(mktStats.expRetAnnPct)} a.a. · Vol. ${fmtPct(mktVolCovPct)} a.a.`
        : `Equilíbrio (${orderedTickers.length} ativos): E[R] ${fmtPct(mktStats.expRetAnnPct)} a.a. · TS-MAD ${fmtPct(mktStats.tsmadAnnPct)} a.a.`;
    }

    if (state.maxTsmadAuto) {
      state.maxTsmadPct = Number(mktStats.tsmadAnnPct.toFixed(2));
      const tInp = document.getElementById('calc-max-tsmad-input');
      const tRng = document.getElementById('calc-max-tsmad-range');
      if (tInp && document.activeElement !== tInp) tInp.value = state.maxTsmadPct.toFixed(2);
      if (tRng) tRng.value = String(clamp(state.maxTsmadPct, 0, Number(tRng.max || 20)));
    }

    if (state.mkMaxVolAuto) {
      state.mkMaxVolPct = Number(mktVolCovPct.toFixed(2));
      const vInp = document.getElementById('calc-mk-max-vol-input');
      const vRng = document.getElementById('calc-mk-max-vol-range');
      if (vInp && document.activeElement !== vInp) vInp.value = state.mkMaxVolPct.toFixed(2);
      if (vRng) vRng.value = String(clamp(state.mkMaxVolPct, Number(vRng.min || 0.5), Number(vRng.max || 40)));
    }

    let optWeights;
    let optOk = true;
    let alertMsg = null;
    let fixAction = null;
    let blResult = null;
    let activeMuAnn = muAnn;
    let activeCov = cov;
    let activeMuM = muUserM;

    if (state.optModel === 'markowitz') {
      const isBl = state.mkVariant === 'bl';
      const obj = state.mkObjective;
      const targetVal = obj === 'min_vol'
        ? state.mkMinRetPct / 100.0
        : (obj === 'max_return_vol' ? Math.max(0.0005, state.mkMaxVolPct / 100.0) : null);
      const confVec = new Array(orderedTickers.length).fill(clamp(state.blConfPct / 100.0, 0.001, 0.999));

      if (orderedTickers.length === 1) {
        optWeights = [1.0];
        if (isBl) {
          const singleBl = ENGINE.solveMarkowitzBlackLitterman(
            cov, wMkt, muAnn, confVec, rfAnn, state.mkDelta, state.blTau, wMaxDec, obj, targetVal,
          );
          blResult = singleBl.bl;
          activeMuAnn = blResult.muBlTotal;
          activeCov = blResult.sigmaBl;
          activeMuM = activeMuAnn.map((r) => annToMonthlyComp(r));
        }
        const onlyAnn = activeMuAnn[0] * 100.0;
        const onlyVol = Math.sqrt(Math.max(0, activeCov[0][0])) * 100.0;
        if (obj === 'min_vol' && onlyAnn < state.mkMinRetPct - 0.05) {
          alertMsg = `Com apenas ${orderedTickers[0]}, o retorno previsto é ${fmtPct(onlyAnn)} a.a., abaixo do mínimo pedido (${fmtPct(state.mkMinRetPct)} a.a.).`;
        } else if (obj === 'max_return_vol' && onlyVol > state.mkMaxVolPct + 0.05) {
          alertMsg = `Com apenas ${orderedTickers[0]}, a volatilidade é ${fmtPct(onlyVol)} a.a., acima do teto pedido (${fmtPct(state.mkMaxVolPct)} a.a.).`;
        }
      } else {
        let mkRes;
        if (isBl) {
          mkRes = ENGINE.solveMarkowitzBlackLitterman(
            cov, wMkt, muAnn, confVec, rfAnn, state.mkDelta, state.blTau, wMaxDec, obj, targetVal,
          );
          blResult = mkRes.bl;
          activeMuAnn = blResult.muBlTotal;
          activeCov = blResult.sigmaBl;
          activeMuM = activeMuAnn.map((r) => annToMonthlyComp(r));
        } else if (obj === 'min_vol') {
          mkRes = ENGINE.solveMarkowitzMinVolForReturn(cov, muAnn, targetVal, wMaxDec);
        } else if (obj === 'max_return_vol') {
          mkRes = ENGINE.solveMarkowitzMaxReturnForVol(cov, muAnn, targetVal, wMaxDec);
        } else if (obj === 'max_utility') {
          mkRes = ENGINE.solveMarkowitzUtility(cov, muAnn, rfAnn, state.mkDelta, wMaxDec);
        } else {
          mkRes = ENGINE.solveMarkowitzMaxSharpe(cov, muAnn, rfAnn, wMaxDec);
        }

        optWeights = mkRes.weights;
        optOk = Boolean(mkRes.ok);
        if (!mkRes.ok && mkRes.reason === 'infeasible') {
          if (obj === 'min_vol') {
            const maxFeasAnnPct = (mkRes.maxFeasibleReturn ?? 0) * 100.0;
            const safeAnn = Math.floor(maxFeasAnnPct * 10) / 10;
            alertMsg = `Retorno mínimo desejado (${fmtPct(state.mkMinRetPct)} a.a.) excede o máximo factível (${fmtPct(maxFeasAnnPct)} a.a.) com w_max = ${state.wMaxPct}%. Exibindo a carteira de maior retorno factível.`;
            fixAction = {
              label: `Ajustar para ${fmtPct(safeAnn, 1)}`,
              apply: () => {
                state.mkMinRetPct = safeAnn;
                const inp = document.getElementById('calc-mk-min-ret-input');
                const rng = document.getElementById('calc-mk-min-ret-range');
                if (inp) inp.value = safeAnn.toFixed(2);
                if (rng) rng.value = String(clamp(safeAnn, Number(rng.min), Number(rng.max)));
                computeAndRender();
              },
            };
          } else if (obj === 'max_return_vol') {
            const minFeasVolPct = (mkRes.minFeasibleVol ?? 0) * 100.0;
            const safeVol = Math.ceil(minFeasVolPct * 20) / 20;
            alertMsg = `Teto de volatilidade (${fmtPct(state.mkMaxVolPct)} a.a.) é inferior ao mínimo factível (${fmtPct(minFeasVolPct)} a.a.) com w_max = ${state.wMaxPct}%. Exibindo a carteira de mínima volatilidade.`;
            fixAction = {
              label: `Ajustar para ${fmtPct(safeVol, 2)}`,
              apply: () => {
                state.mkMaxVolAuto = false;
                state.mkMaxVolPct = safeVol;
                const inp = document.getElementById('calc-mk-max-vol-input');
                const rng = document.getElementById('calc-mk-max-vol-range');
                if (inp) inp.value = safeVol.toFixed(2);
                if (rng) rng.value = String(clamp(safeVol, Number(rng.min), Number(rng.max)));
                computeAndRender();
              },
            };
          }
        } else if (!mkRes.ok) {
          alertMsg = `O solver Markowitz sinalizou aviso numérico (${mkRes.reason || 'fallback'}).`;
        }
      }
    } else if (orderedTickers.length === 1) {
      optWeights = [1.0];
      const onlyAnn = monthlyToAnnComp(muUserM[0]) * 100.0;
      if (state.mode === 'min_tsmad' && onlyAnn < state.minRetPct - 0.05) {
        alertMsg = `Com apenas ${orderedTickers[0]}, o retorno previsto é ${fmtPct(onlyAnn)} a.a., abaixo do mínimo pedido (${fmtPct(state.minRetPct)} a.a.).`;
      } else if (state.mode === 'max_return' && mktStats.tsmadAnnPct > state.maxTsmadPct + 0.05) {
        alertMsg = `Com apenas ${orderedTickers[0]}, o TS-MAD é ${fmtPct(mktStats.tsmadAnnPct)} a.a., acima do teto pedido (${fmtPct(state.maxTsmadPct)} a.a.).`;
      }
    } else if (state.mode === 'min_tsmad') {
      const rMinM = annToMonthlyComp(state.minRetPct / 100.0);
      const maxFeasM = ENGINE.maxFeasibleReturn(muUserM, wMaxDec);
      const maxFeasAnnPct = monthlyToAnnComp(maxFeasM) * 100.0;
      if (rMinM > maxFeasM + 1e-6) {
        const resFb = ENGINE.solveTargetSemiMAD(activeMatrix, probs, tauM, wMaxDec, maxFeasM - 1e-7, muUserM);
        optWeights = resFb.weights;
        optOk = false;
        const safeAnn = Math.floor(maxFeasAnnPct * 10) / 10;
        alertMsg = `Retorno mínimo desejado (${fmtPct(state.minRetPct)} a.a.) excede o máximo factível (${fmtPct(maxFeasAnnPct)} a.a.) com os retornos previstos e teto w_max = ${state.wMaxPct}%. Exibindo a carteira de maior retorno factível.`;
        fixAction = {
          label: `Ajustar para ${fmtPct(safeAnn, 1)}`,
          apply: () => {
            state.minRetPct = safeAnn;
            const inp = document.getElementById('calc-min-ret-input');
            const rng = document.getElementById('calc-min-ret-range');
            if (inp) inp.value = String(safeAnn);
            if (rng) rng.value = String(clamp(safeAnn, Number(rng.min), Number(rng.max)));
            computeAndRender();
          },
        };
      } else {
        const res = ENGINE.solveTargetSemiMAD(activeMatrix, probs, tauM, wMaxDec, rMinM, muUserM);
        optWeights = res.weights;
        optOk = res.ok;
        if (!res.ok) {
          alertMsg = `O solver sinalizou aviso numérico (${res.reason || 'fallback'}). Confira os pesos e considere ajustar os parâmetros.`;
        }
      }
    } else {
      const capTsmadM = Math.max(0, state.maxTsmadPct / 100.0) / 12.0;
      const minRes = ENGINE.solveTargetSemiMAD(activeMatrix, probs, tauM, wMaxDec, null, muUserM);
      if (capTsmadM < minRes.tsmad - 1e-6) {
        optWeights = minRes.weights;
        optOk = false;
        const minFeasAnnPct = minRes.tsmad * 12.0 * 100.0;
        const safeCap = Math.ceil(minFeasAnnPct * 20) / 20;
        alertMsg = `Teto de TS-MAD (${fmtPct(state.maxTsmadPct)} a.a.) é inferior ao mínimo factível (${fmtPct(minFeasAnnPct)} a.a.) com os ativos e teto w_max = ${state.wMaxPct}%. Exibindo a carteira de mínimo TS-MAD.`;
        fixAction = {
          label: `Ajustar para ${fmtPct(safeCap, 2)}`,
          apply: () => {
            state.maxTsmadAuto = false;
            state.maxTsmadPct = safeCap;
            const inp = document.getElementById('calc-max-tsmad-input');
            const rng = document.getElementById('calc-max-tsmad-range');
            if (inp) inp.value = safeCap.toFixed(2);
            if (rng) rng.value = String(clamp(safeCap, 0, Number(rng.max)));
            computeAndRender();
          },
        };
      } else {
        const res = ENGINE.solveMaxReturnGivenTsmad(activeMatrix, probs, tauM, capTsmadM, wMaxDec, muUserM);
        optWeights = res.weights;
        optOk = res.ok;
        if (!res.ok && res.reason === 'infeasible') {
          const minFeasAnnPct = (res.minFeasibleTsmad ?? minRes.tsmad) * 12.0 * 100.0;
          const safeCap = Math.ceil(minFeasAnnPct * 20) / 20;
          alertMsg = `Teto de TS-MAD infactível. O mínimo alcançável é ${fmtPct(minFeasAnnPct)} a.a.`;
          fixAction = {
            label: `Ajustar para ${fmtPct(safeCap, 2)}`,
            apply: () => {
              state.maxTsmadAuto = false;
              state.maxTsmadPct = safeCap;
              const inp = document.getElementById('calc-max-tsmad-input');
              const rng = document.getElementById('calc-max-tsmad-range');
              if (inp) inp.value = safeCap.toFixed(2);
              if (rng) rng.value = String(clamp(safeCap, 0, Number(rng.max)));
              computeAndRender();
            },
          };
        } else if (!res.ok) {
          alertMsg = `O solver sinalizou aviso numérico (${res.reason || 'fallback'}). Confira os pesos e tente novamente.`;
        }
      }
    }

    setAlert(alertMsg, fixAction);

    const activeScenarioMatrix = (state.optModel === 'markowitz' && blResult)
      ? buildActiveMatrix(sample.retMatrix, muHistM, activeMuM, state.centerScenarios)
      : activeMatrix;

    const optActive = portfolioMonthlySeries(activeScenarioMatrix, optWeights);
    const optMuM = dot(optWeights, activeMuM);
    const optStats = computePortfolioMetrics(optActive, tauM, rfAnn, optMuM);

    let mktStatsOut = mktStats;
    if (state.optModel === 'markowitz') {
      const mktScenario = portfolioMonthlySeries(activeScenarioMatrix, wMkt);
      const mktMuActiveM = dot(wMkt, activeMuM);
      mktStatsOut = computePortfolioMetrics(mktScenario, tauM, rfAnn, mktMuActiveM);
      const optExpAnn = dot(optWeights, activeMuAnn);
      const optVolAnn = Math.sqrt(Math.max(1e-10, dot(optWeights, activeCov.map((r) => dot(r, optWeights)))));
      optStats.expRetAnnPct = optExpAnn * 100.0;
      optStats.volAnnPct = optVolAnn * 100.0;
      optStats.sharpe = optVolAnn > 1e-6 ? (optExpAnn - rfAnn) / optVolAnn : 0;

      const mktExpAnn = dot(wMkt, activeMuAnn);
      const mktVolAnn = Math.sqrt(Math.max(1e-10, dot(wMkt, activeCov.map((r) => dot(r, wMkt)))));
      mktStatsOut.expRetAnnPct = mktExpAnn * 100.0;
      mktStatsOut.volAnnPct = mktVolAnn * 100.0;
      mktStatsOut.sharpe = mktVolAnn > 1e-6 ? (mktExpAnn - rfAnn) / mktVolAnn : 0;
    }

    // Diversificação e custo ponderado
    const hhi = optWeights.reduce((acc, w) => acc + w * w, 0);
    const nEff = hhi > 1e-8 ? 1.0 / hhi : 0;
    const sortedW = optWeights.slice().sort((a, b) => b - a);
    const top3Pct = sortedW.slice(0, 3).reduce((a, b) => a + b, 0) * 100.0;
    const activeAssetsCount = optWeights.filter((w) => w > 0.0005).length;
    const weightedFeePct = orderedTickers.reduce((acc, tk, j) =>
      acc + optWeights[j] * Number((assetsByTk[tk] && assetsByTk[tk].annual_fee_pct) ?? 0), 0);

    // Decomposição de risco (Euler vol share) e retorno
    const covW = activeCov.map((row) => dot(row, optWeights));
    const portVar = Math.max(1e-10, dot(optWeights, covW));
    const retContribsRaw = orderedTickers.map((_, j) =>
      optWeights[j] * (state.optModel === 'markowitz' ? activeMuAnn[j] * 100.0 : monthlyToAnnComp(muUserM[j]) * 100.0));
    const totalRetContrib = retContribsRaw.reduce((a, b) => a + b, 0);

    const sources = calcData.asset_sources || {};
    const allocRows = orderedTickers.map((tk, j) => {
      const colActive = activeScenarioMatrix.map((row) => row[j]);
      const st = computePortfolioMetrics(colActive, tauM, rfAnn, activeMuM[j]);
      const metaA = assetsByTk[tk] || {};
      const src = sources[tk] || {};
      const wOptPct = optWeights[j] * 100.0;
      const wEqPct = wMkt[j] * 100.0;
      const volSharePct = ((optWeights[j] * covW[j]) / portVar) * 100.0;
      const retSharePct = Math.abs(totalRetContrib) > 0.05 ? (retContribsRaw[j] / totalRetContrib) * 100.0 : 0;
      const expRetDisp = state.optModel === 'markowitz' ? activeMuAnn[j] * 100.0 : st.expRetAnnPct;
      const volDisp = state.optModel === 'markowitz' ? Math.sqrt(Math.max(0, activeCov[j][j])) * 100.0 : st.volAnnPct;
      return {
        ticker: tk,
        label_pt: metaA.label_pt || tk,
        asset_class: metaA.asset_class || '—',
        opt_pct: Number(wOptPct.toFixed(2)),
        mkt_pct: Number(wEqPct.toFixed(2)),
        delta_pp: Number((wOptPct - wEqPct).toFixed(2)),
        exp_ret_pct: Number(expRetDisp.toFixed(2)),
        ret_12m_pct: Number((default12mPct[tk] ?? 0).toFixed(2)),
        tsmad_pct: Number(st.tsmadAnnPct.toFixed(2)),
        vol_pct: Number(volDisp.toFixed(2)),
        ret_contrib_pp: Number(retContribsRaw[j].toFixed(2)),
        ret_share_pct: Number(retSharePct.toFixed(1)),
        vol_share_pct: Number(volSharePct.toFixed(1)),
        real_months: Number(src.real_months || 0),
        source: src.source || '—',
      };
    }).sort((a, b) => b.opt_pct - a.opt_pct || b.mkt_pct - a.mkt_pct);

    const blRows = blResult
      ? orderedTickers.map((tk, j) => {
        const metaA = assetsByTk[tk] || {};
        const piPct = blResult.piTotal[j] * 100.0;
        const qPct = blResult.qTotal[j] * 100.0;
        const muBlPct = blResult.muBlTotal[j] * 100.0;
        return {
          ticker: tk,
          asset_class: metaA.asset_class || '—',
          mkt_pct: Number((wMkt[j] * 100.0).toFixed(2)),
          pi_pct: Number(piPct.toFixed(2)),
          q_pct: Number(qPct.toFixed(2)),
          mu_bl_pct: Number(muBlPct.toFixed(2)),
          shift_pp: Number((muBlPct - piPct).toFixed(2)),
          omega_pct: Number((blResult.omegaStd[j] * 100.0).toFixed(2)),
        };
      }).sort((a, b) => Math.abs(b.shift_pp) - Math.abs(a.shift_pp))
      : [];

    // Fronteira eficiente + Sensibilidade (7 pontos)
    const frontierRes = computeFrontierAndSensitivity(
      orderedTickers, activeScenarioMatrix, probs, tauM, wMaxDec, activeMuM, rfAnn, assetsByTk, activeCov, activeMuAnn
    );

    populateShockOptions(orderedTickers, assetsByTk, optWeights);
    const shockRes = computeShockAnalysis(
      orderedTickers, sample.retMatrix, muHistM, probs, tauM, wMaxDec, muUserM, rfAnn, assetsByTk, cov, wMkt, muAnn
    );

    // Backtest 12m (SEMPRE usando retornos históricos REAIS sem shift)
    const optRealMonthly = portfolioMonthlySeries(sample.retMatrix, optWeights);
    const mktRealMonthly = portfolioMonthlySeries(sample.retMatrix, wMkt);
    const btLen = Math.min(12, sCount);
    const btStart = sCount - btLen;
    const btMonths = sample.months.slice(btStart);
    const btOptR = optRealMonthly.slice(btStart);
    const btMktR = mktRealMonthly.slice(btStart);
    const btBenchR = sample.benchMonthly.slice(btStart);

    const btOpt = computeSeriesBacktest(btOptR, btBenchR, btMktR, rfAnn);
    const btMkt = computeSeriesBacktest(btMktR, btBenchR, btMktR, rfAnn);
    const btBench = computeSeriesBacktest(btBenchR, btBenchR, btMktR, rfAnn);

    const btAttrib = orderedTickers.map((tk, j) => {
      let sum = 0;
      for (let m = btStart; m < sCount; m += 1) {
        sum += optWeights[j] * sample.retMatrix[m][j];
      }
      return { ticker: tk, opt_pct: optWeights[j] * 100.0, contrib_pp: Number((sum * 100.0).toFixed(2)) };
    }).filter((a) => a.opt_pct > 0.05 || Math.abs(a.contrib_pp) > 0.01)
      .sort((a, b) => b.contrib_pp - a.contrib_pp);

    const btMonthlyRows = btMonths.map((m, i) => {
      const rO = btOptR[i] * 100.0;
      const rE = btMktR[i] * 100.0;
      const rB = btBenchR[i] * 100.0;
      return {
        month: m,
        opt_pct: Number(rO.toFixed(2)),
        mkt_pct: Number(rE.toFixed(2)),
        bench_pct: Number(rB.toFixed(2)),
        excess_pp: Number((rO - rB).toFixed(2)),
        opt_base100: btOpt.curve[i],
        mkt_base100: btMkt.curve[i],
        bench_base100: btBench.curve[i],
      };
    });

    const elapsedMs = nowMs() - t0;
    if (statusEl) {
      let modeLbl;
      if (state.optModel === 'markowitz') {
        const objMap = {
          max_sharpe: 'Máx. Sharpe',
          min_vol: 'Mín. Vol.',
          max_return_vol: 'Máx. Retorno',
          max_utility: 'Utilidade δ',
        };
        modeLbl = `${state.mkVariant === 'bl' ? 'Markowitz + BL' : 'Markowitz'} · ${objMap[state.mkObjective] || state.mkObjective}`;
      } else {
        modeLbl = state.mode === 'min_tsmad' ? 'TS-MAD · Min TS-MAD' : 'TS-MAD · Max Retorno';
      }
      statusEl.textContent = `JS puro (${modeLbl}) · ${orderedTickers.length} ativos × ${sCount} meses · ${fmtNum(elapsedMs, 1)} ms${optOk ? '' : ' · aviso'}`;
    }

    lastResult = {
      orderedTickers,
      assetsByTk,
      sample,
      activeMatrix: activeScenarioMatrix,
      muUserM,
      muAnn,
      activeMuAnn,
      tauM,
      cov,
      activeCov,
      corr,
      optWeights,
      wMkt,
      optActive,
      optStats,
      mktStats: mktStatsOut,
      blResult,
      blRows,
      diagnostics: { nEff, hhi, top3Pct, activeAssetsCount, weightedFeePct },
      allocRows,
      classOpt: aggregateByClass(orderedTickers, optWeights, assetsByTk),
      classMkt: aggregateByClass(orderedTickers, wMkt, assetsByTk),
      frontierRes,
      shockRes,
      btLen,
      btMonths,
      btOpt,
      btMkt,
      btBench,
      btAttrib,
      btMonthlyRows,
      benchLabel: calcData.benchmark_label || 'CDI/SELIC',
    };

    renderKPIs(lastResult);
    renderAllocChart(lastResult);
    renderClassChart(lastResult);
    renderAllocTable(lastResult);
    renderBlPanel(lastResult);
    renderFrontierChart(lastResult);
    renderContribChart(lastResult);
    renderHistChart(lastResult);
    renderCorrChart(lastResult);
    renderSensitivity(lastResult);
    renderShock(lastResult);
    renderBacktest(lastResult);
  }

  function computeFrontierAndSensitivity(tickers, activeMatrix, probs, tauM, wMaxDec, muUserM, rfAnn, assetsByTk, cov, muAnn = null) {
    const classes = Array.from(new Set(tickers.map((tk) => (assetsByTk[tk] && assetsByTk[tk].asset_class) || 'Outros')));
    if (tickers.length < 2) {
      const m = portfolioMonthlySeries(activeMatrix, [1]);
      const st = computePortfolioMetrics(m, tauM, rfAnn, muUserM[0]);
      const expRetDisp = state.optModel === 'markowitz' && muAnn ? muAnn[0] * 100.0 : st.expRetAnnPct;
      const volDisp = state.optModel === 'markowitz' ? Math.sqrt(Math.max(0, cov[0][0])) * 100.0 : st.volAnnPct;
      const pt = {
        paramLabel: 'Único',
        exp_ret_pct: Number(expRetDisp.toFixed(2)),
        tsmad_pct: Number(st.tsmadAnnPct.toFixed(2)),
        vol_pct: Number(volDisp.toFixed(2)),
        sharpe: Number((volDisp > 1e-4 ? (expRetDisp - rfAnn * 100.0) / volDisp : 0).toFixed(2)),
        prob_beat_pct: Number(st.probBeatPct.toFixed(1)),
        top_asset: tickers[0],
        classWeights: aggregateByClass(tickers, [1], assetsByTk),
      };
      return { frontierPts: [pt], sweepRows: [pt], classes, sweepLabel: 'Único' };
    }

    const evalWeights = (w, label, muOverrideAnn = null) => {
      const pR = portfolioMonthlySeries(activeMatrix, w);
      const st = computePortfolioMetrics(pR, tauM, rfAnn, dot(w, muUserM));
      const cW = aggregateByClass(tickers, w, assetsByTk);
      let topIdx = 0;
      for (let i = 1; i < w.length; i += 1) if (w[i] > w[topIdx]) topIdx = i;
      const volC = Math.sqrt(Math.max(1e-10, dot(w, cov.map((r) => dot(r, w))))) * 100.0;
      const expC = muOverrideAnn ? dot(w, muOverrideAnn) * 100.0 : st.expRetAnnPct;
      const sharpeC = state.optModel === 'markowitz'
        ? (volC > 1e-4 ? (expC - rfAnn * 100.0) / volC : 0)
        : st.sharpe;
      return {
        paramLabel: label,
        exp_ret_pct: Number(expC.toFixed(2)),
        tsmad_pct: Number(st.tsmadAnnPct.toFixed(2)),
        vol_pct: Number(volC.toFixed(2)),
        sharpe: Number(sharpeC.toFixed(2)),
        prob_beat_pct: Number(st.probBeatPct.toFixed(1)),
        top_asset: `${tickers[topIdx]} (${fmtNum(w[topIdx] * 100, 0)}%)`,
        classWeights: cW,
      };
    };

    if (state.optModel === 'markowitz') {
      const mVec = muAnn || muUserM.map((m) => monthlyToAnnComp(m));
      const minRes = ENGINE.solveMarkowitzMinVol(cov, wMaxDec);
      const rLow = dot(minRes.weights, mVec);
      const rMax = ENGINE.maxFeasibleReturn(mVec, wMaxDec);
      const nFront = 13;
      const frontierPts = [evalWeights(minRes.weights, `${fmtNum(rLow * 100, 1)}%`, mVec)];
      if (rMax > rLow + 1e-5) {
        for (let k = 1; k < nFront; k += 1) {
          const rReq = rLow + (k / (nFront - 1)) * (rMax - rLow) - (k === nFront - 1 ? 1e-7 : 0);
          const res = ENGINE.solveMarkowitzMinVolForReturn(cov, mVec, rReq, wMaxDec);
          frontierPts.push(evalWeights(res.weights, `${fmtNum(rReq * 100, 1)}%`, mVec));
        }
      }

      let sweepRows = [];
      let sweepLabel = 'Aversão δ';
      if (state.mkObjective === 'min_vol') {
        sweepLabel = 'Ret. mínimo (a.a.)';
        if (rMax > rLow + 1e-5) {
          const idxs = [0, 2, 4, 6, 8, 10, nFront - 1];
          sweepRows = idxs.map((i) => frontierPts[Math.min(i, frontierPts.length - 1)]);
        } else {
          sweepRows = [frontierPts[0]];
        }
      } else if (state.mkObjective === 'max_return_vol') {
        sweepLabel = 'Teto Vol. (a.a.)';
        const minVol = minRes.vol;
        const maxVol = Math.max(minVol + 1e-4, frontierPts[frontierPts.length - 1].vol_pct / 100.0);
        for (let k = 0; k < 7; k += 1) {
          const capV = minVol + (k / 6) * (maxVol - minVol);
          const res = ENGINE.solveMarkowitzMaxReturnForVol(cov, mVec, capV, wMaxDec);
          sweepRows.push(evalWeights(res.weights, `${fmtNum(capV * 100, 2)}%`, mVec));
        }
      } else {
        sweepLabel = 'Aversão δ';
        const deltas = [0.5, 1.0, 1.75, 2.5, 4.0, 6.0, 9.0];
        sweepRows = deltas.map((d) => {
          const res = ENGINE.solveMarkowitzUtility(cov, mVec, rfAnn, d, wMaxDec);
          return evalWeights(res.weights, `δ=${fmtNum(d, 2)}`, mVec);
        });
      }
      return { frontierPts, sweepRows, classes, sweepLabel };
    }

    const minRes = ENGINE.solveTargetSemiMAD(activeMatrix, probs, tauM, wMaxDec, null, muUserM);
    const rLow = minRes.expReturn;
    const rMax = ENGINE.maxFeasibleReturn(muUserM, wMaxDec);

    // Fronteira eficiente (11 pontos para velocidade instantânea no navegador)
    const nFront = 11;
    const frontierPts = [];
    frontierPts.push(evalWeights(minRes.weights, `${fmtNum(monthlyToAnnComp(rLow) * 100, 1)}%`));
    if (rMax > rLow + 1e-5) {
      for (let k = 1; k < nFront; k += 1) {
        const rReq = rLow + (k / (nFront - 1)) * (rMax - rLow) - (k === nFront - 1 ? 1e-7 : 0);
        const res = ENGINE.solveTargetSemiMAD(activeMatrix, probs, tauM, wMaxDec, rReq, muUserM);
        frontierPts.push(evalWeights(res.weights, `${fmtNum(monthlyToAnnComp(rReq) * 100, 1)}%`));
      }
    }

    // Varredura de sensibilidade (7 pontos) dependendo do modo selecionado
    let sweepRows = [];
    if (state.mode === 'min_tsmad') {
      if (rMax > rLow + 1e-5) {
        const idxs = [0, 1, 3, 5, 7, 9, nFront - 1];
        sweepRows = idxs.map((i) => frontierPts[Math.min(i, frontierPts.length - 1)]);
      } else {
        sweepRows = [frontierPts[0]];
      }
    } else {
      const minMad = minRes.tsmad;
      const maxMad = Math.max(minMad + 1e-4, frontierPts[frontierPts.length - 1].tsmad_pct / 1200.0);
      for (let k = 0; k < 7; k += 1) {
        const capM = minMad + (k / 6) * (maxMad - minMad);
        const res = ENGINE.solveMaxReturnGivenTsmad(activeMatrix, probs, tauM, capM, wMaxDec, muUserM);
        sweepRows.push(evalWeights(res.weights, `${fmtNum(capM * 1200, 2)}%`));
      }
    }

    return {
      frontierPts,
      sweepRows,
      classes,
      sweepLabel: state.mode === 'min_tsmad' ? 'Ret. mínimo (a.a.)' : 'Teto TS-MAD (a.a.)',
    };
  }

  function computeShockAnalysis(tickers, rawRetMatrix, muHistM, probs, tauM, wMaxDec, muUserM, rfAnn, assetsByTk, cov = null, wMkt = null, muAnn = null) {
    const target = state.shockTarget || `asset:${tickers[0]}`;
    const isClass = target.startsWith('class:');
    const targetKey = target.split(':').slice(1).join(':');
    const targetIndices = [];
    tickers.forEach((tk, j) => {
      const cls = (assetsByTk[tk] && assetsByTk[tk].asset_class) || 'Outros';
      if ((isClass && cls === targetKey) || (!isClass && tk === targetKey)) {
        targetIndices.push(j);
      }
    });
    if (!targetIndices.length) return { targetLabel: targetKey, rows: [] };

    const shocksPp = [-4, -2, 0, 2, 4];
    const confVec = new Array(tickers.length).fill(clamp(state.blConfPct / 100.0, 0.001, 0.999));
    const baseMuAnn = muAnn || muUserM.map((m) => monthlyToAnnComp(m));
    const rows = shocksPp.map((dPp) => {
      const muShAnn = baseMuAnn.slice();
      targetIndices.forEach((j) => {
        muShAnn[j] = baseMuAnn[j] + dPp / 100.0;
      });
      const muSh = muShAnn.map((r) => annToMonthlyComp(r));
      const matSh = buildActiveMatrix(rawRetMatrix, muHistM, muSh, state.centerScenarios);
      let w;
      let feasible = true;
      let effMuAnn = muShAnn;
      let effCov = cov;

      if (tickers.length === 1) {
        w = [1.0];
      } else if (state.optModel === 'markowitz' && cov) {
        const obj = state.mkObjective;
        const targetVal = obj === 'min_vol'
          ? state.mkMinRetPct / 100.0
          : (obj === 'max_return_vol' ? Math.max(0.0005, state.mkMaxVolPct / 100.0) : null);
        let mkRes;
        if (state.mkVariant === 'bl' && wMkt) {
          mkRes = ENGINE.solveMarkowitzBlackLitterman(
            cov, wMkt, muShAnn, confVec, rfAnn, state.mkDelta, state.blTau, wMaxDec, obj, targetVal,
          );
          effMuAnn = mkRes.bl.muBlTotal;
          effCov = mkRes.bl.sigmaBl;
        } else if (obj === 'min_vol') {
          mkRes = ENGINE.solveMarkowitzMinVolForReturn(cov, muShAnn, targetVal, wMaxDec);
        } else if (obj === 'max_return_vol') {
          mkRes = ENGINE.solveMarkowitzMaxReturnForVol(cov, muShAnn, targetVal, wMaxDec);
        } else if (obj === 'max_utility') {
          mkRes = ENGINE.solveMarkowitzUtility(cov, muShAnn, rfAnn, state.mkDelta, wMaxDec);
        } else {
          mkRes = ENGINE.solveMarkowitzMaxSharpe(cov, muShAnn, rfAnn, wMaxDec);
        }
        w = mkRes.weights;
        feasible = Boolean(mkRes.ok);
      } else if (state.mode === 'min_tsmad') {
        const rMinM = annToMonthlyComp(state.minRetPct / 100.0);
        const maxM = ENGINE.maxFeasibleReturn(muSh, wMaxDec);
        if (rMinM > maxM + 1e-6) {
          w = ENGINE.solveTargetSemiMAD(matSh, probs, tauM, wMaxDec, maxM - 1e-7, muSh).weights;
          feasible = false;
        } else {
          w = ENGINE.solveTargetSemiMAD(matSh, probs, tauM, wMaxDec, rMinM, muSh).weights;
        }
      } else {
        const capM = Math.max(0, state.maxTsmadPct / 100.0) / 12.0;
        const minRes = ENGINE.solveTargetSemiMAD(matSh, probs, tauM, wMaxDec, null, muSh);
        if (capM < minRes.tsmad - 1e-6) {
          w = minRes.weights;
          feasible = false;
        } else {
          w = ENGINE.solveMaxReturnGivenTsmad(matSh, probs, tauM, capM, wMaxDec, muSh).weights;
        }
      }
      const pR = portfolioMonthlySeries(matSh, w);
      const st = computePortfolioMetrics(pR, tauM, rfAnn, dot(w, muSh));
      const targetWeightPct = targetIndices.reduce((acc, j) => acc + w[j] * 100.0, 0);
      const expRetDisp = state.optModel === 'markowitz' ? dot(w, effMuAnn) * 100.0 : st.expRetAnnPct;
      const volDisp = (state.optModel === 'markowitz' && effCov)
        ? Math.sqrt(Math.max(1e-10, dot(w, effCov.map((r) => dot(r, w))))) * 100.0
        : st.volAnnPct;
      const sharpeDisp = state.optModel === 'markowitz'
        ? (volDisp > 1e-4 ? (expRetDisp - rfAnn * 100.0) / volDisp : 0)
        : st.sharpe;
      return {
        shock_label: dPp === 0 ? 'Base (0 p.p.)' : `${dPp > 0 ? '+' : ''}${dPp} p.p.`,
        shock_pp: dPp,
        target_weight_pct: Number(targetWeightPct.toFixed(2)),
        exp_ret_pct: Number(expRetDisp.toFixed(2)),
        tsmad_pct: Number(st.tsmadAnnPct.toFixed(2)),
        vol_pct: Number(volDisp.toFixed(2)),
        sharpe: Number(sharpeDisp.toFixed(2)),
        feasible: feasible ? 'OK' : 'Limite',
      };
    });

    return { targetLabel: isClass ? `Classe ${targetKey}` : targetKey, rows };
  }

  function renderKPIs(res) {
    const grid = document.getElementById('calc-kpi-grid');
    if (grid) {
      const o = res.optStats;
      const m = res.mktStats;
      const cards = [
        {
          label: 'Retorno Previsto da Carteira (a.a.)',
          val: fmtPct(o.expRetAnnPct),
          delta: `Equilíbrio: ${fmtPct(m.expRetAnnPct)} (${fmtSignedPp(o.expRetAnnPct - m.expRetAnnPct)})`,
          tip: 'Média geométrica anualizada calculada diretamente a partir dos retornos previstos informados na seção 2.',
        },
        {
          label: `TS-MAD (alvo τ = ${fmtPct(state.tauPct, 2)})`,
          val: `${fmtPct(o.tsmadAnnPct)} a.a.`,
          delta: `Equilíbrio: ${fmtPct(m.tsmadAnnPct)} (${fmtSignedPp(o.tsmadAnnPct - m.tsmadAnnPct)})`,
          tip: 'Target Semi-MAD anualizado (12 × shortfall médio mensal abaixo de τ_m).',
        },
        {
          label: 'Volatilidade Anualizada',
          val: fmtPct(o.volAnnPct),
          delta: `Equilíbrio: ${fmtPct(m.volAnnPct)} · Pior mês: ${fmtPct(o.worstMonthPct)}`,
          tip: 'Desvio-padrão mensal histórico multiplicado por √12.',
        },
        {
          label: 'Sharpe Previsto & Meses ≥ τ',
          val: fmtNum(o.sharpe, 2),
          delta: `${fmtPct(o.probBeatPct, 1)} meses ≥ τ · Sortino: ${fmtNum(o.sortino, 2)}`,
          tip: `Sharpe e Sortino calculados contra a Selic atual (${fmtPct(calcData.selic_today_pct, 2)} a.a.).`,
        },
      ];
      grid.innerHTML = cards.map((c, idx) => `
        <article class="kpi-card">
          <div class="kpi-label-row">
            <div class="kpi-label">${c.label}</div>
            <button type="button" class="info-tip${idx === 3 ? ' info-tip-right' : ''}" aria-label="Sobre ${c.label}">i<span class="info-tip-box">${c.tip}</span></button>
          </div>
          <div class="kpi-value">${c.val}</div>
          <div class="kpi-delta">${c.delta}</div>
        </article>`).join('');
    }

    const dGrid = document.getElementById('calc-diag-grid');
    if (dGrid) {
      const d = res.diagnostics;
      const o = res.optStats;
      const cards = [
        { label: 'Nº Efetivo de Ativos (N_eff)', val: fmtNum(d.nEff, 2), delta: `${d.activeAssetsCount} ativos > 0,05% · Top-3: ${fmtPct(d.top3Pct, 1)}` },
        { label: 'VaR / CVaR 95% (mensal)', val: fmtPct(o.var95Pct), delta: `Expected Shortfall (CVaR): ${fmtPct(o.cvar95Pct)}` },
        { label: 'Assimetria & Curtose', val: fmtNum(o.skew, 2), delta: `Excesso de curtose: ${fmtNum(o.kurt, 2)} · HHI: ${fmtNum(d.hhi, 2)}` },
        { label: 'Taxa de Adm. Média Ponderada', val: `${fmtPct(d.weightedFeePct, 2)} a.a.`, delta: `Melhor mês cenários: ${fmtSignedPct(o.bestMonthPct)}` },
      ];
      dGrid.innerHTML = cards.map((c) => `
        <article class="kpi-card">
          <div class="kpi-label">${c.label}</div>
          <div class="kpi-value" style="font-size: 1.15rem;">${c.val}</div>
          <div class="kpi-delta">${c.delta}</div>
        </article>`).join('');
    }
  }

  function renderAllocChart(res) {
    const pal = themePalette();
    const chart = createChart('chart-calc-alloc');
    if (!chart) return;
    const sub = document.getElementById('calc-alloc-sub');
    if (sub) sub.textContent = `${res.diagnostics.activeAssetsCount} ativo(s) > 0,05% · w_max: ${state.wMaxPct}%`;
    const rows = res.allocRows.slice().reverse();
    const optLbl = `${getModelDisplayLabel()} (%)`;
    chart.setOption({
      animationDuration: 260,
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: (v) => fmtPct(v, 2) },
      legend: { top: 0, textStyle: { color: pal.muted } },
      grid: { top: 34, left: 72, right: 22, bottom: 26 },
      xAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${v}%` }, splitLine: { lineStyle: { color: pal.grid } } },
      yAxis: { type: 'category', data: rows.map((r) => r.ticker), axisLabel: { color: pal.text, fontFamily: 'IBM Plex Mono, monospace', fontSize: 11 } },
      series: [
        { name: optLbl, type: 'bar', data: rows.map((r) => r.opt_pct), itemStyle: { color: pal.primary }, barMaxWidth: 13 },
        { name: 'Equilíbrio (%)', type: 'bar', data: rows.map((r) => r.mkt_pct), itemStyle: { color: pal.neutral, opacity: 0.6 }, barMaxWidth: 13 },
      ],
    });
  }

  function renderClassChart(res) {
    const pal = themePalette();
    const chart = createChart('chart-calc-class');
    if (!chart) return;
    const classes = Array.from(new Set(Object.keys(res.classOpt).concat(Object.keys(res.classMkt))))
      .sort((a, b) => (res.classOpt[b] || 0) - (res.classOpt[a] || 0));
    const optLbl = `${getModelDisplayLabel()} (%)`;
    chart.setOption({
      animationDuration: 260,
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: (v) => fmtPct(v, 2) },
      legend: { top: 0, textStyle: { color: pal.muted } },
      grid: { top: 34, left: 108, right: 22, bottom: 26 },
      xAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${v}%` }, splitLine: { lineStyle: { color: pal.grid } } },
      yAxis: { type: 'category', data: classes.slice().reverse(), axisLabel: { color: pal.text, fontSize: 11 } },
      series: [
        { name: optLbl, type: 'bar', data: classes.slice().reverse().map((c) => Number((res.classOpt[c] || 0).toFixed(2))), itemStyle: { color: pal.primary }, barMaxWidth: 16 },
        { name: 'Equilíbrio (%)', type: 'bar', data: classes.slice().reverse().map((c) => Number((res.classMkt[c] || 0).toFixed(2))), itemStyle: { color: pal.warn, opacity: 0.7 }, barMaxWidth: 16 },
      ],
    });
  }

  function renderAllocTable(res) {
    const columns = [
      { key: 'ticker', label: 'Ticker' },
      { key: 'asset_class', label: 'Classe' },
      { key: 'opt_pct', label: 'Ótima (%)', numeric: true, render: (v) => `<strong>${fmtPct(v, 2)}</strong>` },
      { key: 'mkt_pct', label: 'Equil. (%)', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'delta_pp', label: 'Δ (p.p.)', numeric: true, render: (v) => fmtSignedPp(v, 2) },
      { key: 'exp_ret_pct', label: state.optModel === 'markowitz' && state.mkVariant === 'bl' ? 'Posterior μ_BL' : 'Previsto a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'ret_12m_pct', label: 'Últ. 12m', numeric: true, render: (v) => fmtSignedPct(v, 2) },
      { key: 'tsmad_pct', label: 'TS-MAD a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'vol_pct', label: 'Vol. a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'ret_share_pct', label: 'Fatia Ret.', numeric: true, render: (v) => fmtPct(v, 1) },
      { key: 'vol_share_pct', label: 'Fatia Vol.', numeric: true, render: (v) => fmtPct(v, 1) },
      { key: 'source', label: 'Fonte' },
    ];
    if (!allocTableCtrl) {
      allocTableCtrl = createInteractiveTable('calc-alloc-table', {
        columns, rows: res.allocRows, pageSize: 20,
        searchInputId: 'calc-alloc-search',
        exportBtnId: 'calc-alloc-export',
        csvName: 'calculadora_portfolio_alocacao.csv',
      });
    } else {
      allocTableCtrl.update(res.allocRows);
    }
  }

  function renderBlPanel(res) {
    const panel = document.getElementById('calc-bl-panel');
    const sub = document.getElementById('calc-bl-sub');
    if (!panel) return;
    const show = state.optModel === 'markowitz' && state.mkVariant === 'bl' && res.blRows && res.blRows.length > 0;
    panel.hidden = !show;
    if (!show) return;
    if (sub) {
      sub.textContent = `δ = ${fmtNum(state.mkDelta, 2)} · τ_BL = ${fmtNum(state.blTau, 3)} · Confiança Idzorek = ${fmtPct(state.blConfPct, 0)}`;
    }
    const cols = [
      { key: 'ticker', label: 'Ticker' },
      { key: 'asset_class', label: 'Classe' },
      { key: 'mkt_pct', label: 'Peso Eq. (%)', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'pi_pct', label: 'Prior π (a.a.)', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'q_pct', label: 'Visão Q (a.a.)', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'mu_bl_pct', label: 'Posterior μ_BL', numeric: true, render: (v) => `<strong>${fmtPct(v, 2)}</strong>` },
      { key: 'shift_pp', label: 'Ajuste (μ_BL − π)', numeric: true, render: (v) => fmtSignedPp(v, 2) },
      { key: 'omega_pct', label: 'Desv. Ω (%)', numeric: true, render: (v) => fmtPct(v, 2) },
    ];
    if (!blTableCtrl) {
      blTableCtrl = createInteractiveTable('calc-bl-table', { columns: cols, rows: res.blRows, pageSize: 25 });
    } else {
      blTableCtrl.update(res.blRows);
    }
  }

  function renderFrontierChart(res) {
    const pal = themePalette();
    const chart = createChart('chart-calc-frontier');
    if (!chart) return;
    const isMk = state.optModel === 'markowitz';
    const xKey = isMk ? 'vol_pct' : 'tsmad_pct';
    const xName = isMk ? 'Volatilidade (% a.a.)' : 'TS-MAD (% a.a.)';
    const xShort = isMk ? 'Vol.' : 'TS-MAD';
    const optLbl = getModelDisplayLabel();
    const pts = res.frontierRes.frontierPts;
    const sub = document.getElementById('calc-frontier-sub');
    if (sub) {
      sub.textContent = isMk
        ? `${pts.length} pontos na fronteira · ${getModelLongLabel()} · w_max = ${state.wMaxPct}%`
        : `${pts.length} pontos na fronteira · Alvo τ = ${fmtPct(state.tauPct, 2)} · w_max = ${state.wMaxPct}%`;
    }
    chart.setOption({
      animationDuration: 260,
      tooltip: {
        trigger: 'item',
        formatter: (p) => {
          const d = p.data;
          const lbl = Array.isArray(d) ? p.seriesName : (d.name || p.seriesName);
          const x = Array.isArray(d) ? d[0] : d.value[0];
          const y = Array.isArray(d) ? d[1] : d.value[1];
          return `<strong>${lbl}</strong><br/>${xShort}: ${fmtPct(x, 2)} a.a.<br/>Retorno previsto: ${fmtPct(y, 2)} a.a.`;
        },
      },
      legend: { top: 0, textStyle: { color: pal.muted } },
      grid: { top: 38, left: 60, right: 24, bottom: 42 },
      xAxis: {
        type: 'value', name: xName, nameLocation: 'middle', nameGap: 26,
        nameTextStyle: { color: pal.muted },
        axisLabel: { color: pal.muted, formatter: (v) => `${v}%` },
        splitLine: { lineStyle: { color: pal.grid } },
      },
      yAxis: {
        type: 'value', name: 'Retorno (% a.a.)',
        nameTextStyle: { color: pal.muted },
        axisLabel: { color: pal.muted, formatter: (v) => `${v}%` },
        splitLine: { lineStyle: { color: pal.grid } },
      },
      series: [
        {
          name: isMk ? `Fronteira ${getModelLongLabel()}` : 'Fronteira TS-MAD',
          type: 'line',
          smooth: 0.2,
          symbolSize: 6,
          lineStyle: { width: 2.4, color: pal.primary },
          itemStyle: { color: pal.primary },
          data: pts.map((pt) => [pt[xKey], pt.exp_ret_pct]),
        },
        {
          name: 'Ativos individuais',
          type: 'scatter',
          symbolSize: 9,
          itemStyle: { color: pal.neutral, opacity: 0.72 },
          label: { show: true, position: 'top', formatter: (p) => p.data.name, color: pal.muted, fontSize: 10, fontFamily: 'IBM Plex Mono, monospace' },
          data: res.allocRows.map((a) => ({ name: a.ticker, value: [a[xKey], a.exp_ret_pct] })),
        },
        {
          name: 'Equilíbrio',
          type: 'scatter',
          symbol: 'diamond',
          symbolSize: 14,
          itemStyle: { color: pal.warn },
          data: [{
            name: 'Equilíbrio de Mercado',
            value: [Number((isMk ? res.mktStats.volAnnPct : res.mktStats.tsmadAnnPct).toFixed(2)), Number(res.mktStats.expRetAnnPct.toFixed(2))],
          }],
        },
        {
          name: optLbl,
          type: 'scatter',
          symbol: 'circle',
          symbolSize: 16,
          itemStyle: { color: pal.ok, borderColor: pal.text, borderWidth: 1.5 },
          data: [{
            name: 'Carteira Ótima',
            value: [Number((isMk ? res.optStats.volAnnPct : res.optStats.tsmadAnnPct).toFixed(2)), Number(res.optStats.expRetAnnPct.toFixed(2))],
          }],
        },
      ],
    });
  }

  function renderContribChart(res) {
    const pal = themePalette();
    const chart = createChart('chart-calc-contrib');
    if (!chart) return;
    const active = res.allocRows.filter((r) => r.opt_pct > 0.05).slice(0, 12).reverse();
    chart.setOption({
      animationDuration: 260,
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: (v) => fmtPct(v, 1) },
      legend: { top: 0, textStyle: { color: pal.muted } },
      grid: { top: 34, left: 66, right: 18, bottom: 26 },
      xAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${v}%` }, splitLine: { lineStyle: { color: pal.grid } } },
      yAxis: { type: 'category', data: active.map((r) => r.ticker), axisLabel: { color: pal.text, fontFamily: 'IBM Plex Mono, monospace', fontSize: 11 } },
      series: [
        { name: 'Fatia do Retorno (%)', type: 'bar', data: active.map((r) => r.ret_share_pct), itemStyle: { color: pal.ok }, barMaxWidth: 12 },
        { name: 'Fatia da Vol. (%)', type: 'bar', data: active.map((r) => r.vol_share_pct), itemStyle: { color: pal.err, opacity: 0.78 }, barMaxWidth: 12 },
      ],
    });
  }

  function renderHistChart(res) {
    const pal = themePalette();
    const chart = createChart('chart-calc-hist');
    if (!chart) return;
    const vals = res.optActive.map((v) => v * 100.0);
    const tauPctM = res.tauM * 100.0;
    const minV = Math.min(...vals, tauPctM);
    const maxV = Math.max(...vals, tauPctM);
    const bins = 14;
    const span = Math.max(0.5, maxV - minV);
    const step = span / bins;
    const counts = new Array(bins).fill(0);
    const labels = [];
    const centers = [];
    for (let b = 0; b < bins; b += 1) {
      const lo = minV + b * step;
      const mid = lo + 0.5 * step;
      centers.push(mid);
      labels.push(`${fmtNum(mid, 1)}%`);
    }
    vals.forEach((v) => {
      const idx = clamp(Math.floor((v - minV) / step), 0, bins - 1);
      counts[idx] += 1;
    });
    const belowCount = vals.filter((v) => v < tauPctM).length;
    const sub = document.getElementById('calc-hist-sub');
    if (sub) sub.textContent = `${belowCount} de ${vals.length} meses abaixo de τ_m (${fmtPct(tauPctM, 2)} a.m.)`;

    chart.setOption({
      animationDuration: 260,
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (ps) => `${ps[0].name}: <strong>${ps[0].value} meses</strong>` },
      grid: { top: 24, left: 42, right: 16, bottom: 38 },
      xAxis: { type: 'category', data: labels, axisLabel: { color: pal.muted, rotate: 30, fontSize: 10 } },
      yAxis: { type: 'value', minInterval: 1, axisLabel: { color: pal.muted }, splitLine: { lineStyle: { color: pal.grid } } },
      series: [{
        name: 'Meses',
        type: 'bar',
        barWidth: '88%',
        data: counts.map((c, b) => ({
          value: c,
          itemStyle: { color: centers[b] < tauPctM ? pal.err : pal.primary, opacity: centers[b] < tauPctM ? 0.85 : 0.78 },
        })),
      }],
    });
  }

  function renderCorrChart(res) {
    const pal = themePalette();
    const chart = createChart('chart-calc-corr');
    if (!chart) return;
    const tks = res.orderedTickers;
    const sub = document.getElementById('calc-corr-sub');
    if (sub) sub.textContent = `${tks.length} ativos · ${res.sample.months.length} meses (${res.sample.months[0]} a ${res.sample.months[res.sample.months.length - 1]})`;
    const heatData = [];
    for (let i = 0; i < tks.length; i += 1) {
      for (let j = 0; j < tks.length; j += 1) {
        heatData.push([j, i, Number(res.corr[i][j].toFixed(2))]);
      }
    }
    chart.setOption({
      animationDuration: 200,
      tooltip: {
        position: 'top',
        formatter: (p) => `${tks[p.data[1]]} × ${tks[p.data[0]]}: <strong>${fmtNum(p.data[2], 2)}</strong>`,
      },
      grid: { top: 16, left: 68, right: 24, bottom: 72 },
      xAxis: { type: 'category', data: tks, axisLabel: { color: pal.text, rotate: 45, fontSize: 10, fontFamily: 'IBM Plex Mono, monospace' } },
      yAxis: { type: 'category', data: tks, axisLabel: { color: pal.text, fontSize: 10, fontFamily: 'IBM Plex Mono, monospace' } },
      visualMap: {
        min: -1, max: 1, calculable: false, orient: 'horizontal', left: 'center', bottom: 4,
        textStyle: { color: pal.muted, fontSize: 10 },
        inRange: { color: ['#b91c1c', '#f8fafc', '#1e3a8a'] },
      },
      series: [{
        type: 'heatmap',
        data: heatData,
        label: { show: tks.length <= 14, fontSize: 9, color: pal.text },
      }],
    });
  }

  function renderSensitivity(res) {
    const pal = themePalette();
    const { sweepRows, classes, sweepLabel } = res.frontierRes;
    const xLabel = sweepLabel || (state.mode === 'min_tsmad' ? 'Ret. mínimo (a.a.)' : 'Teto TS-MAD (a.a.)');
    const titleEl = document.getElementById('calc-sens-alloc-title');
    const subEl = document.getElementById('calc-sens-alloc-sub');
    if (titleEl) {
      if (state.optModel === 'markowitz') {
        if (state.mkObjective === 'min_vol') titleEl.textContent = 'Rotação por Classe ao Subir o Retorno Mínimo';
        else if (state.mkObjective === 'max_return_vol') titleEl.textContent = 'Rotação por Classe ao Ampliar o Teto de Vol.';
        else titleEl.textContent = 'Rotação por Classe conforme Aversão a Risco (δ)';
      } else {
        titleEl.textContent = state.mode === 'min_tsmad'
          ? 'Rotação por Classe ao Subir o Retorno Mínimo'
          : 'Rotação por Classe ao Ampliar o Teto TS-MAD';
      }
    }
    if (subEl) subEl.textContent = `Eixo X: ${xLabel}`;

    const cAlloc = createChart('chart-calc-sens-alloc');
    if (cAlloc) {
      cAlloc.setOption({
        animationDuration: 260,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: (v) => fmtPct(v, 1) },
        legend: { top: 0, type: 'scroll', textStyle: { color: pal.muted, fontSize: 10 } },
        grid: { top: 38, left: 48, right: 16, bottom: 28 },
        xAxis: { type: 'category', data: sweepRows.map((r) => r.paramLabel), axisLabel: { color: pal.muted, fontSize: 10 } },
        yAxis: { type: 'value', max: 100, axisLabel: { color: pal.muted, formatter: (v) => `${v}%` }, splitLine: { lineStyle: { color: pal.grid } } },
        series: classes.map((cls, i) => ({
          name: cls,
          type: 'bar',
          stack: 'cls',
          barMaxWidth: 34,
          itemStyle: { color: CLASS_COLORS[i % CLASS_COLORS.length] },
          data: sweepRows.map((r) => Number((r.classWeights[cls] || 0).toFixed(2))),
        })),
      });
    }

    const cMet = createChart('chart-calc-sens-metrics');
    if (cMet) {
      cMet.setOption({
        animationDuration: 260,
        tooltip: { trigger: 'axis', valueFormatter: (v) => fmtPct(v, 2) },
        legend: { top: 0, textStyle: { color: pal.muted } },
        grid: { top: 34, left: 48, right: 16, bottom: 28 },
        xAxis: { type: 'category', data: sweepRows.map((r) => r.paramLabel), axisLabel: { color: pal.muted, fontSize: 10 } },
        yAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${v}%` }, splitLine: { lineStyle: { color: pal.grid } } },
        series: [
          { name: 'Retorno (%)', type: 'line', smooth: 0.2, lineStyle: { width: 2.2, color: pal.ok }, itemStyle: { color: pal.ok }, data: sweepRows.map((r) => r.exp_ret_pct) },
          { name: 'TS-MAD (%)', type: 'line', smooth: 0.2, lineStyle: { width: 2.2, color: pal.err }, itemStyle: { color: pal.err }, data: sweepRows.map((r) => r.tsmad_pct) },
          { name: 'Vol. a.a. (%)', type: 'line', smooth: 0.2, lineStyle: { width: 1.8, type: 'dashed', color: pal.primary }, itemStyle: { color: pal.primary }, data: sweepRows.map((r) => r.vol_pct) },
        ],
      });
    }

    const cols = [
      { key: 'paramLabel', label: xLabel },
      { key: 'exp_ret_pct', label: 'Ret. Prev. a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'tsmad_pct', label: 'TS-MAD a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'vol_pct', label: 'Vol. a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'sharpe', label: 'Sharpe', numeric: true, render: (v) => fmtNum(v, 2) },
      { key: 'prob_beat_pct', label: 'Meses ≥ τ', numeric: true, render: (v) => fmtPct(v, 1) },
      { key: 'top_asset', label: 'Maior posição' },
    ];
    if (!sensTableCtrl) {
      sensTableCtrl = createInteractiveTable('calc-sens-table', {
        columns: cols, rows: sweepRows, pageSize: 10,
        exportBtnId: 'calc-sens-export',
        csvName: 'calculadora_tsmad_sensibilidade.csv',
      });
    } else {
      sensTableCtrl.update(sweepRows);
    }
  }

  function renderShock(res) {
    const pal = themePalette();
    const { targetLabel, rows } = res.shockRes;
    const cShock = createChart('chart-calc-shock');
    if (cShock && rows.length) {
      cShock.setOption({
        animationDuration: 260,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        legend: { top: 0, textStyle: { color: pal.muted } },
        grid: { top: 36, left: 52, right: 52, bottom: 28 },
        xAxis: { type: 'category', data: rows.map((r) => r.shock_label), axisLabel: { color: pal.muted } },
        yAxis: [
          { type: 'value', name: 'Peso (%)', max: 100, axisLabel: { color: pal.muted, formatter: (v) => `${v}%` }, splitLine: { lineStyle: { color: pal.grid } } },
          { type: 'value', name: 'Ret./TS-MAD (%)', axisLabel: { color: pal.muted, formatter: (v) => `${v}%` }, splitLine: { show: false } },
        ],
        series: [
          { name: `Peso em ${targetLabel} (%)`, type: 'bar', barMaxWidth: 34, itemStyle: { color: pal.primary, opacity: 0.78 }, data: rows.map((r) => r.target_weight_pct) },
          { name: 'E[R] carteira (%)', type: 'line', yAxisIndex: 1, lineStyle: { width: 2.2, color: pal.ok }, itemStyle: { color: pal.ok }, data: rows.map((r) => r.exp_ret_pct) },
          { name: 'TS-MAD (%)', type: 'line', yAxisIndex: 1, lineStyle: { width: 2.2, color: pal.err }, itemStyle: { color: pal.err }, data: rows.map((r) => r.tsmad_pct) },
        ],
      });
    }

    const cols = [
      { key: 'shock_label', label: `Choque em ${targetLabel}` },
      { key: 'target_weight_pct', label: 'Peso alvo (%)', numeric: true, render: (v) => `<strong>${fmtPct(v, 2)}</strong>` },
      { key: 'exp_ret_pct', label: 'E[R] a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'tsmad_pct', label: 'TS-MAD a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'vol_pct', label: 'Vol. a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'sharpe', label: 'Sharpe', numeric: true, render: (v) => fmtNum(v, 2) },
      { key: 'feasible', label: 'Status' },
    ];
    if (!shockTableCtrl) {
      shockTableCtrl = createInteractiveTable('calc-shock-table', { columns: cols, rows, pageSize: 10 });
    } else {
      shockTableCtrl.update(rows);
    }
  }

  function renderBacktest(res) {
    const pal = themePalette();
    const bLabel = res.benchLabel;
    const optLbl = getModelDisplayLabel();
    const btSub = document.getElementById('calc-bt-subtitle');
    const btPer = document.getElementById('calc-bt-period');
    const btSumSub = document.getElementById('calc-bt-summary-sub');
    const btHit = document.getElementById('calc-bt-hitrate');
    if (btSub) {
      btSub.textContent = `Desempenho mensal REALIZADO nos últimos ${res.btLen} meses (${res.btMonths[0]} a ${res.btMonths[res.btLen - 1]}) — ${optLbl} vs. Equilíbrio vs. ${bLabel}.`;
    }
    if (btPer) btPer.textContent = `${res.btMonths[0]} a ${res.btMonths[res.btLen - 1]} (${res.btLen} meses)`;
    if (btSumSub) btSumSub.textContent = `${optLbl} × Equilíbrio × ${bLabel}`;
    if (btHit) btHit.textContent = `Taxa de acerto: ${fmtPct(res.btOpt.hitRatePct, 1)} dos meses ≥ ${bLabel}`;

    const diffVsBench = res.btOpt.cumPct - res.btBench.cumPct;
    const pctOfBench = res.btBench.cumPct > 0.05 ? (res.btOpt.cumPct / res.btBench.cumPct) * 100.0 : null;
    const kpiBox = document.getElementById('calc-bt-kpis');
    if (kpiBox) {
      kpiBox.innerHTML = [
        { label: `Retorno Acumulado (${res.btLen}m)`, val: fmtSignedPct(res.btOpt.cumPct), delta: `Equil.: ${fmtSignedPct(res.btMkt.cumPct)} · ${bLabel}: ${fmtSignedPct(res.btBench.cumPct)}` },
        { label: `Excesso vs. ${bLabel}`, val: fmtSignedPp(diffVsBench), delta: pctOfBench !== null ? `${fmtNum(pctOfBench, 1)}% do ${bLabel} · IR: ${fmtNum(res.btOpt.ir, 2)}` : `IR: ${fmtNum(res.btOpt.ir, 2)}` },
        { label: 'Maior Drawdown (12m)', val: fmtPct(res.btOpt.maxDdPct), delta: `Calmar: ${res.btOpt.calmar !== null ? fmtNum(res.btOpt.calmar, 2) : '—'} · Pior mês: ${fmtPct(res.btOpt.worstPct)}` },
        { label: 'Volatilidade & Sortino', val: `${fmtPct(res.btOpt.volAnnPct)} a.a.`, delta: `Sortino: ${fmtNum(res.btOpt.sortino, 2)} · Acerto: ${fmtPct(res.btOpt.hitRatePct, 0)}` },
      ].map((c) => `
        <article class="kpi-card">
          <div class="kpi-label">${c.label}</div>
          <div class="kpi-value">${c.val}</div>
          <div class="kpi-delta">${c.delta}</div>
        </article>`).join('');
    }

    const cumLabels = ['Início'].concat(res.btMonths);
    const cCum = createChart('chart-calc-bt-cum');
    if (cCum) {
      cCum.setOption({
        animationDuration: 260,
        tooltip: { trigger: 'axis', valueFormatter: (v) => fmtNum(v, 2) },
        legend: { top: 0, textStyle: { color: pal.muted } },
        grid: { top: 34, left: 54, right: 20, bottom: 28 },
        xAxis: { type: 'category', data: cumLabels, axisLabel: { color: pal.muted } },
        yAxis: { type: 'value', scale: true, axisLabel: { color: pal.muted }, splitLine: { lineStyle: { color: pal.grid } } },
        series: [
          { name: optLbl, type: 'line', smooth: 0.2, symbolSize: 5, lineStyle: { width: 2.5, color: pal.primary }, itemStyle: { color: pal.primary }, data: [100].concat(res.btOpt.curve) },
          { name: 'Equilíbrio', type: 'line', smooth: 0.2, symbolSize: 4, lineStyle: { width: 2, type: 'dashed', color: pal.warn }, itemStyle: { color: pal.warn }, data: [100].concat(res.btMkt.curve) },
          { name: bLabel, type: 'line', smooth: 0.2, symbolSize: 4, lineStyle: { width: 2, color: pal.ok }, itemStyle: { color: pal.ok }, data: [100].concat(res.btBench.curve) },
        ],
      });
    }

    const cMon = createChart('chart-calc-bt-monthly');
    if (cMon) {
      cMon.setOption({
        animationDuration: 260,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: (v) => fmtSignedPct(v, 2) },
        legend: { top: 0, textStyle: { color: pal.muted } },
        grid: { top: 34, left: 50, right: 16, bottom: 28 },
        xAxis: { type: 'category', data: res.btMonths, axisLabel: { color: pal.muted, rotate: 28 } },
        yAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${v}%` }, splitLine: { lineStyle: { color: pal.grid } } },
        series: [
          { name: optLbl, type: 'bar', data: res.btMonthlyRows.map((r) => r.opt_pct), itemStyle: { color: pal.primary }, barMaxWidth: 14 },
          { name: 'Equilíbrio', type: 'bar', data: res.btMonthlyRows.map((r) => r.mkt_pct), itemStyle: { color: pal.warn, opacity: 0.78 }, barMaxWidth: 14 },
          { name: bLabel, type: 'bar', data: res.btMonthlyRows.map((r) => r.bench_pct), itemStyle: { color: pal.ok, opacity: 0.75 }, barMaxWidth: 14 },
        ],
      });
    }

    const cDd = createChart('chart-calc-bt-dd');
    if (cDd) {
      cDd.setOption({
        animationDuration: 260,
        tooltip: { trigger: 'axis', valueFormatter: (v) => fmtPct(v, 2) },
        legend: { top: 0, textStyle: { color: pal.muted } },
        grid: { top: 34, left: 50, right: 16, bottom: 28 },
        xAxis: { type: 'category', data: res.btMonths, axisLabel: { color: pal.muted, rotate: 28 } },
        yAxis: { type: 'value', max: 0.5, axisLabel: { color: pal.muted, formatter: (v) => `${v}%` }, splitLine: { lineStyle: { color: pal.grid } } },
        series: [
          { name: optLbl, type: 'line', smooth: 0.15, lineStyle: { width: 2, color: pal.err }, areaStyle: { color: hexToRgba(pal.err, 0.14) }, itemStyle: { color: pal.err }, data: res.btOpt.ddCurve },
          { name: 'Equilíbrio', type: 'line', smooth: 0.15, lineStyle: { width: 1.8, type: 'dashed', color: pal.neutral }, itemStyle: { color: pal.neutral }, data: res.btMkt.ddCurve },
        ],
      });
    }

    const cEx = createChart('chart-calc-bt-excess');
    if (cEx) {
      cEx.setOption({
        animationDuration: 260,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        legend: { top: 0, textStyle: { color: pal.muted } },
        grid: { top: 34, left: 50, right: 48, bottom: 28 },
        xAxis: { type: 'category', data: res.btMonths, axisLabel: { color: pal.muted, rotate: 28 } },
        yAxis: [
          { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${v}pp` }, splitLine: { lineStyle: { color: pal.grid } } },
          { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${v}pp` }, splitLine: { show: false } },
        ],
        series: [
          {
            name: 'Excesso mensal (p.p.)',
            type: 'bar',
            barMaxWidth: 20,
            data: res.btOpt.excessSeries.map((v) => ({ value: v, itemStyle: { color: v >= 0 ? pal.ok : pal.err } })),
          },
          {
            name: 'Excesso acum. (pts B100)',
            type: 'line',
            yAxisIndex: 1,
            smooth: 0.2,
            lineStyle: { width: 2, color: pal.primary },
            itemStyle: { color: pal.primary },
            data: res.btOpt.excessCum,
          },
        ],
      });
    }

    const cAtt = createChart('chart-calc-bt-attrib');
    if (cAtt) {
      const att = res.btAttrib.slice().reverse();
      cAtt.setOption({
        animationDuration: 260,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: (v) => fmtSignedPp(v, 2) },
        grid: { top: 18, left: 70, right: 20, bottom: 26 },
        xAxis: { type: 'value', axisLabel: { color: pal.muted, formatter: (v) => `${v}pp` }, splitLine: { lineStyle: { color: pal.grid } } },
        yAxis: { type: 'category', data: att.map((a) => a.ticker), axisLabel: { color: pal.text, fontFamily: 'IBM Plex Mono, monospace', fontSize: 11 } },
        series: [{
          name: 'Contribuição (p.p.)',
          type: 'bar',
          barMaxWidth: 16,
          data: att.map((a) => ({ value: a.contrib_pp, itemStyle: { color: a.contrib_pp >= 0 ? pal.ok : pal.err } })),
        }],
      });
    }

    const sumRows = [
      {
        portfolio: optLbl,
        cum_pct: Number(res.btOpt.cumPct.toFixed(2)),
        vs_bench_pp: Number((res.btOpt.cumPct - res.btBench.cumPct).toFixed(2)),
        pct_bench: res.btBench.cumPct > 0.05 ? Number(((res.btOpt.cumPct / res.btBench.cumPct) * 100).toFixed(1)) : null,
        max_dd_pct: Number(res.btOpt.maxDdPct.toFixed(2)),
        vol_ann_pct: Number(res.btOpt.volAnnPct.toFixed(2)),
        sortino: Number(res.btOpt.sortino.toFixed(2)),
        calmar: res.btOpt.calmar !== null ? Number(res.btOpt.calmar.toFixed(2)) : null,
        hit_rate_pct: Number(res.btOpt.hitRatePct.toFixed(1)),
        te_pct: Number(res.btOpt.teAnnPct.toFixed(2)),
        ir: Number(res.btOpt.ir.toFixed(2)),
        beta_eq: Number(res.btOpt.beta.toFixed(2)),
      },
      {
        portfolio: 'Equilíbrio de Mercado',
        cum_pct: Number(res.btMkt.cumPct.toFixed(2)),
        vs_bench_pp: Number((res.btMkt.cumPct - res.btBench.cumPct).toFixed(2)),
        pct_bench: res.btBench.cumPct > 0.05 ? Number(((res.btMkt.cumPct / res.btBench.cumPct) * 100).toFixed(1)) : null,
        max_dd_pct: Number(res.btMkt.maxDdPct.toFixed(2)),
        vol_ann_pct: Number(res.btMkt.volAnnPct.toFixed(2)),
        sortino: Number(res.btMkt.sortino.toFixed(2)),
        calmar: res.btMkt.calmar !== null ? Number(res.btMkt.calmar.toFixed(2)) : null,
        hit_rate_pct: Number(res.btMkt.hitRatePct.toFixed(1)),
        te_pct: Number(res.btMkt.teAnnPct.toFixed(2)),
        ir: Number(res.btMkt.ir.toFixed(2)),
        beta_eq: 1.0,
      },
      {
        portfolio: bLabel,
        cum_pct: Number(res.btBench.cumPct.toFixed(2)),
        vs_bench_pp: 0.0,
        pct_bench: 100.0,
        max_dd_pct: Number(res.btBench.maxDdPct.toFixed(2)),
        vol_ann_pct: Number(res.btBench.volAnnPct.toFixed(2)),
        sortino: null,
        calmar: null,
        hit_rate_pct: null,
        te_pct: 0.0,
        ir: 0.0,
        beta_eq: 0.0,
      },
    ];
    const sumCols = [
      { key: 'portfolio', label: 'Carteira / Benchmark' },
      { key: 'cum_pct', label: `Ret. ${res.btLen}m`, numeric: true, render: (v) => fmtSignedPct(v, 2) },
      { key: 'vs_bench_pp', label: `vs. ${bLabel}`, numeric: true, render: (v) => fmtSignedPp(v, 2) },
      { key: 'pct_bench', label: `% ${bLabel}`, numeric: true, render: (v) => fmtPct(v, 1) },
      { key: 'max_dd_pct', label: 'Maior DD', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'vol_ann_pct', label: 'Vol. a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'sortino', label: 'Sortino', numeric: true, render: (v) => fmtNum(v, 2) },
      { key: 'calmar', label: 'Calmar', numeric: true, render: (v) => fmtNum(v, 2) },
      { key: 'hit_rate_pct', label: 'Acerto', numeric: true, render: (v) => fmtPct(v, 1) },
      { key: 'te_pct', label: 'TE a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'ir', label: 'Info Ratio', numeric: true, render: (v) => fmtNum(v, 2) },
      { key: 'beta_eq', label: 'Beta Equil.', numeric: true, render: (v) => fmtNum(v, 2) },
    ];
    if (!btSummaryCtrl) {
      btSummaryCtrl = createInteractiveTable('calc-bt-summary-table', { columns: sumCols, rows: sumRows, pageSize: 10 });
    } else {
      btSummaryCtrl.update(sumRows);
    }

    const monCols = [
      { key: 'month', label: 'Mês' },
      { key: 'opt_pct', label: 'Ótima (%)', numeric: true, render: (v) => fmtSignedPct(v, 2) },
      { key: 'mkt_pct', label: 'Equil. (%)', numeric: true, render: (v) => fmtSignedPct(v, 2) },
      { key: 'bench_pct', label: `${bLabel} (%)`, numeric: true, render: (v) => fmtSignedPct(v, 2) },
      { key: 'excess_pp', label: `Excesso vs. ${bLabel}`, numeric: true, render: (v) => fmtSignedPp(v, 2) },
      { key: 'opt_base100', label: 'Ótima B100', numeric: true, render: (v) => fmtNum(v, 2) },
      { key: 'mkt_base100', label: 'Equil. B100', numeric: true, render: (v) => fmtNum(v, 2) },
      { key: 'bench_base100', label: `${bLabel} B100`, numeric: true, render: (v) => fmtNum(v, 2) },
    ];
    if (!btMonthlyCtrl) {
      btMonthlyCtrl = createInteractiveTable('calc-bt-monthly-table', {
        columns: monCols, rows: res.btMonthlyRows, pageSize: 12,
        exportBtnId: 'calc-bt-export',
        csvName: 'calculadora_tsmad_backtest_12m.csv',
      });
    } else {
      btMonthlyCtrl.update(res.btMonthlyRows);
    }
  }

  function bindRangePair(rangeId, inputId, getter, setter, opts = {}) {
    const rng = document.getElementById(rangeId);
    const inp = document.getElementById(inputId);
    if (!rng || !inp) return;
    const minVal = opts.min ?? Number(inp.min ?? -100);
    const maxVal = opts.max ?? Number(inp.max ?? 100);

    rng.addEventListener('input', () => {
      if (rng.disabled || (opts.isEnabled && !opts.isEnabled())) return;
      const v = clamp(Number(rng.value), Number(rng.min), Number(rng.max));
      setter(v, true);
      inp.value = opts.digits !== undefined ? v.toFixed(opts.digits) : String(v);
      scheduleCompute(50);
    });
    inp.addEventListener('input', () => {
      if (inp.disabled || (opts.isEnabled && !opts.isEnabled())) return;
      const parsed = Number(inp.value);
      if (!Number.isFinite(parsed)) return;
      const v = clamp(parsed, minVal, maxVal);
      setter(v, false);
      rng.value = String(clamp(v, Number(rng.min), Number(rng.max)));
      scheduleCompute(180);
    });
    inp.addEventListener('change', () => {
      if (inp.disabled || (opts.isEnabled && !opts.isEnabled())) return;
      const parsed = Number(inp.value);
      const fallback = getter();
      const v = Number.isFinite(parsed) ? clamp(parsed, minVal, maxVal) : fallback;
      setter(v, true);
      inp.value = opts.digits !== undefined ? v.toFixed(opts.digits) : String(v);
      rng.value = String(clamp(v, Number(rng.min), Number(rng.max)));
      computeAndRender();
    });
  }

  function applyDefaults() {
    const selic = Number(calcData.selic_today_pct ?? 13.0);
    state.selected = new Set(calcData.tickers || []);
    state.useProxy = true;
    state.centerScenarios = true;
    state.expectedRetPct = Object.assign({}, default12mPct);
    state.mode = 'min_tsmad';
    state.tauPct = selic;
    state.minRetPct = selic;
    state.maxTsmadAuto = true;
    state.wMaxPct = 100;
    state.optModel = 'tsmad';
    state.mkVariant = 'classic';
    state.mkObjective = 'max_sharpe';
    state.mkMinRetPct = selic;
    state.mkMaxVolAuto = true;
    state.mkDelta = 2.5;
    state.blTau = 0.05;
    state.blConfPct = 50;
    state.shockTarget = null;

    const proxyCb = document.getElementById('calc-use-proxy');
    if (proxyCb) proxyCb.checked = true;
    const centerCb = document.getElementById('calc-center-scenarios');
    if (centerCb) centerCb.checked = true;
    const rMin = document.getElementById('calc-mode-min');
    const rMax = document.getElementById('calc-mode-max');
    if (rMin) rMin.checked = true;
    if (rMax) rMax.checked = false;

    const rMkSharpe = document.getElementById('calc-mk-obj-sharpe');
    if (rMkSharpe) rMkSharpe.checked = true;

    [
      ['calc-tau-range', 'calc-tau-input', selic.toFixed(2)],
      ['calc-min-ret-range', 'calc-min-ret-input', selic.toFixed(2)],
      ['calc-wmax-range', 'calc-wmax-input', '100'],
      ['calc-mk-wmax-range', 'calc-mk-wmax-input', '100'],
      ['calc-mk-min-ret-range', 'calc-mk-min-ret-input', selic.toFixed(2)],
      ['calc-mk-delta-range', 'calc-mk-delta-input', '2.5'],
      ['calc-bl-tau-range', 'calc-bl-tau-input', '0.05'],
      ['calc-bl-conf-range', 'calc-bl-conf-input', '50'],
    ].forEach(([rId, iId, val]) => {
      const rEl = document.getElementById(rId);
      const iEl = document.getElementById(iId);
      if (iEl) iEl.value = val;
      if (rEl) rEl.value = String(clamp(Number(val), Number(rEl.min), Number(rEl.max)));
    });

    syncModeUI();
    syncMarkowitzUI();
    syncModelUI();
    renderAssetChecklist();
    syncWMaxBounds();
    renderExpectedRetInputs();
  }

  function bindControls() {
    document.getElementById('calc-select-all')?.addEventListener('click', () => {
      state.selected = new Set(calcData.tickers || []);
      renderAssetChecklist();
      syncWMaxBounds();
      renderExpectedRetInputs();
      computeAndRender();
    });
    document.getElementById('calc-clear-all')?.addEventListener('click', () => {
      state.selected = new Set();
      renderAssetChecklist();
      syncWMaxBounds();
      renderExpectedRetInputs();
      computeAndRender();
    });
    document.getElementById('calc-use-proxy')?.addEventListener('change', (ev) => {
      state.useProxy = Boolean(ev.target.checked);
      computeAndRender();
    });
    document.getElementById('calc-center-scenarios')?.addEventListener('change', (ev) => {
      state.centerScenarios = Boolean(ev.target.checked);
      computeAndRender();
    });

    document.getElementById('calc-ret-preset-12m')?.addEventListener('click', () => {
      state.expectedRetPct = Object.assign({}, default12mPct);
      renderExpectedRetInputs();
      computeAndRender();
    });
    document.getElementById('calc-ret-preset-hist')?.addEventListener('click', () => {
      const ordered = (calcData.tickers || []).filter((tk) => state.selected.has(tk));
      const sample = computeCommonSample(ordered, state.useProxy);
      if (sample.months.length > 0) {
        ordered.forEach((tk, j) => {
          const muM = mean(sample.retMatrix.map((row) => row[j]));
          state.expectedRetPct[tk] = Number((monthlyToAnnComp(muM) * 100.0).toFixed(2));
        });
      }
      renderExpectedRetInputs();
      computeAndRender();
    });
    document.getElementById('calc-ret-preset-selic')?.addEventListener('click', () => {
      const selic = Number(calcData.selic_today_pct ?? 13.0);
      (calcData.tickers || []).forEach((tk) => { state.expectedRetPct[tk] = Number(selic.toFixed(2)); });
      renderExpectedRetInputs();
      computeAndRender();
    });

    ['calc-mode-min', 'calc-mode-max'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', (ev) => {
        if (!ev.target.checked) return;
        state.mode = ev.target.value;
        syncModeUI();
        computeAndRender();
      });
    });

    // Submenu da Seção 3 (TS-MAD | Markowitz)
    ['calc-model-tab-tsmad', 'calc-model-tab-markowitz'].forEach((id) => {
      document.getElementById(id)?.addEventListener('click', (ev) => {
        const model = ev.currentTarget.getAttribute('data-calc-model');
        if (!model || model === state.optModel) return;
        state.optModel = model;
        syncModelUI();
        if (model === 'markowitz') syncMarkowitzUI();
        computeAndRender();
      });
    });

    // Variante Markowitz (Clássico | Black-Litterman)
    ['calc-mk-var-classic', 'calc-mk-var-bl'].forEach((id) => {
      document.getElementById(id)?.addEventListener('click', (ev) => {
        const variant = ev.currentTarget.getAttribute('data-mk-variant');
        if (!variant || variant === state.mkVariant) return;
        state.mkVariant = variant;
        syncMarkowitzUI();
        computeAndRender();
      });
    });

    // Objetivos Markowitz
    ['calc-mk-obj-sharpe', 'calc-mk-obj-minvol', 'calc-mk-obj-maxret', 'calc-mk-obj-utility'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', (ev) => {
        if (!ev.target.checked) return;
        state.mkObjective = ev.target.value;
        syncMarkowitzUI();
        computeAndRender();
      });
    });

    bindRangePair('calc-min-ret-range', 'calc-min-ret-input', () => state.minRetPct, (v) => { state.minRetPct = v; }, { min: -50, max: 150, digits: 2, isEnabled: () => state.mode === 'min_tsmad' });
    bindRangePair('calc-max-tsmad-range', 'calc-max-tsmad-input', () => state.maxTsmadPct, (v) => { state.maxTsmadAuto = false; state.maxTsmadPct = v; }, { min: 0, max: 80, digits: 2, isEnabled: () => state.mode === 'max_return' });
    bindRangePair('calc-tau-range', 'calc-tau-input', () => state.tauPct, (v) => { state.tauPct = v; }, { min: -20, max: 50, digits: 2 });
    bindRangePair('calc-wmax-range', 'calc-wmax-input', () => state.wMaxPct, (v) => {
      const minCap = minCapForCount(Math.max(1, state.selected.size));
      state.wMaxPct = Math.round(clamp(v, minCap, 100));
      syncWMaxValues(state.wMaxPct);
    }, { min: 5, max: 100, digits: 0 });
    bindRangePair('calc-mk-wmax-range', 'calc-mk-wmax-input', () => state.wMaxPct, (v) => {
      const minCap = minCapForCount(Math.max(1, state.selected.size));
      state.wMaxPct = Math.round(clamp(v, minCap, 100));
      syncWMaxValues(state.wMaxPct);
    }, { min: 5, max: 100, digits: 0 });

    bindRangePair('calc-mk-min-ret-range', 'calc-mk-min-ret-input', () => state.mkMinRetPct, (v) => { state.mkMinRetPct = v; }, { min: -50, max: 150, digits: 2, isEnabled: () => state.optModel === 'markowitz' && state.mkObjective === 'min_vol' });
    bindRangePair('calc-mk-max-vol-range', 'calc-mk-max-vol-input', () => state.mkMaxVolPct, (v) => { state.mkMaxVolAuto = false; state.mkMaxVolPct = v; }, { min: 0.1, max: 100, digits: 2, isEnabled: () => state.optModel === 'markowitz' && state.mkObjective === 'max_return_vol' });
    bindRangePair('calc-mk-delta-range', 'calc-mk-delta-input', () => state.mkDelta, (v) => { state.mkDelta = v; }, { min: 0.1, max: 20, digits: 2, isEnabled: () => state.optModel === 'markowitz' && (state.mkVariant === 'bl' || state.mkObjective === 'max_utility') });
    bindRangePair('calc-bl-tau-range', 'calc-bl-tau-input', () => state.blTau, (v) => { state.blTau = v; }, { min: 0.005, max: 1, digits: 3, isEnabled: () => state.optModel === 'markowitz' && state.mkVariant === 'bl' });
    bindRangePair('calc-bl-conf-range', 'calc-bl-conf-input', () => state.blConfPct, (v) => { state.blConfPct = Math.round(v); }, { min: 1, max: 99, digits: 0, isEnabled: () => state.optModel === 'markowitz' && state.mkVariant === 'bl' });

    document.getElementById('calc-min-ret-default')?.addEventListener('click', () => {
      if (state.mode !== 'min_tsmad') return;
      const selic = Number(calcData.selic_today_pct ?? 13.0);
      state.minRetPct = selic;
      const inp = document.getElementById('calc-min-ret-input');
      const rng = document.getElementById('calc-min-ret-range');
      if (inp) inp.value = selic.toFixed(2);
      if (rng) rng.value = String(clamp(selic, Number(rng.min), Number(rng.max)));
      computeAndRender();
    });
    document.getElementById('calc-max-tsmad-default')?.addEventListener('click', () => {
      if (state.mode !== 'max_return') return;
      state.maxTsmadAuto = true;
      computeAndRender();
    });
    document.getElementById('calc-tau-default')?.addEventListener('click', () => {
      const selic = Number(calcData.selic_today_pct ?? 13.0);
      state.tauPct = selic;
      const inp = document.getElementById('calc-tau-input');
      const rng = document.getElementById('calc-tau-range');
      if (inp) inp.value = selic.toFixed(2);
      if (rng) rng.value = String(clamp(selic, Number(rng.min), Number(rng.max)));
      computeAndRender();
    });
    const applyWmax35 = () => {
      const v = Math.max(35, minCapForCount(Math.max(1, state.selected.size)));
      state.wMaxPct = v;
      syncWMaxValues(v);
      computeAndRender();
    };
    document.getElementById('calc-wmax-35')?.addEventListener('click', applyWmax35);
    document.getElementById('calc-mk-wmax-35')?.addEventListener('click', applyWmax35);

    document.getElementById('calc-mk-min-ret-default')?.addEventListener('click', () => {
      if (state.mkObjective !== 'min_vol') return;
      const selic = Number(calcData.selic_today_pct ?? 13.0);
      state.mkMinRetPct = selic;
      const inp = document.getElementById('calc-mk-min-ret-input');
      const rng = document.getElementById('calc-mk-min-ret-range');
      if (inp) inp.value = selic.toFixed(2);
      if (rng) rng.value = String(clamp(selic, Number(rng.min), Number(rng.max)));
      computeAndRender();
    });
    document.getElementById('calc-mk-max-vol-default')?.addEventListener('click', () => {
      if (state.mkObjective !== 'max_return_vol') return;
      state.mkMaxVolAuto = true;
      computeAndRender();
    });

    document.getElementById('calc-shock-target')?.addEventListener('change', (ev) => {
      state.shockTarget = ev.target.value;
      if (lastResult) {
        const { sample, tauM, muUserM, assetsByTk, cov, wMkt, muAnn } = lastResult;
        const { muHistM } = computeCovAndCorr(sample.retMatrix);
        const probs = new Array(sample.months.length).fill(1.0 / sample.months.length);
        const wMaxDec = clamp(state.wMaxPct / 100.0, 1.0 / lastResult.orderedTickers.length + 1e-4, 1.0);
        const rfAnn = Number(calcData.selic_today_pct ?? 13.0) / 100.0;
        lastResult.shockRes = computeShockAnalysis(lastResult.orderedTickers, sample.retMatrix, muHistM, probs, tauM, wMaxDec, muUserM, rfAnn, assetsByTk, cov, wMkt, muAnn);
        renderShock(lastResult);
      }
    });

    document.getElementById('calc-run-btn')?.addEventListener('click', computeAndRender);
    document.getElementById('calc-reset-btn')?.addEventListener('click', () => { applyDefaults(); computeAndRender(); });
    document.getElementById('calc-alert-fix')?.addEventListener('click', () => {
      if (state.lastInfeasibleFix && typeof state.lastInfeasibleFix.apply === 'function') state.lastInfeasibleFix.apply();
    });

    document.addEventListener('brmm:themechange', () => {
      if (!lastResult) return;
      renderAllocChart(lastResult);
      renderClassChart(lastResult);
      renderBlPanel(lastResult);
      renderFrontierChart(lastResult);
      renderContribChart(lastResult);
      renderHistChart(lastResult);
      renderCorrChart(lastResult);
      renderSensitivity(lastResult);
      renderShock(lastResult);
      renderBacktest(lastResult);
    });
  }

  async function init() {
    const metaEl = document.getElementById('calc-meta');
    const unavailEl = document.getElementById('calc-unavailable');
    const unavailMsg = document.getElementById('calc-unavailable-msg');
    const wsEl = document.getElementById('calc-workspace');

    if (!ENGINE || typeof ENGINE.solveTargetSemiMAD !== 'function' || typeof ENGINE.solveMaxReturnGivenTsmad !== 'function') {
      if (metaEl) metaEl.textContent = 'Motor quantitativo JavaScript não carregado.';
      if (wsEl) wsEl.hidden = true;
      if (unavailEl) unavailEl.hidden = false;
      if (unavailMsg) unavailMsg.textContent = 'Verifique o carregamento de portfolio_engine.js.';
      return;
    }

    try {
      calcData = await fetchJson('data/calculadora.json');
    } catch (err) {
      if (metaEl) metaEl.textContent = 'Erro ao carregar dados da calculadora.';
      if (wsEl) wsEl.hidden = true;
      if (unavailEl) unavailEl.hidden = false;
      if (unavailMsg) unavailMsg.textContent = `Falha ao carregar data/calculadora.json (${err.message}).`;
      return;
    }

    if (!calcData || !calcData.available) {
      const selicTxt = calcData && calcData.selic_today_pct !== undefined ? `Selic atual: ${fmtPct(calcData.selic_today_pct, 2)} a.a.` : '';
      if (metaEl) metaEl.textContent = selicTxt || 'Histórico mensal indisponível.';
      if (wsEl) wsEl.hidden = true;
      if (unavailEl) unavailEl.hidden = false;
      if (unavailMsg) unavailMsg.textContent = (calcData && calcData.reason) || 'Execute o pipeline para popular o histórico mensal dos ativos.';
      return;
    }

    default12mPct = computeTrailing12mDefaults();
    const selicRef = calcData.selic_ref_date ? ` (${calcData.selic_ref_date})` : '';
    const cdiTxt = calcData.cdi_today_pct !== null && calcData.cdi_today_pct !== undefined ? ` · CDI: ${fmtPct(calcData.cdi_today_pct, 2)} a.a.` : '';
    if (metaEl) {
      metaEl.textContent = `Histórico disponível: ${calcData.start_month} a ${calcData.end_month} (${calcData.total_months} meses, máx. 10 anos) · Selic do dia: ${fmtPct(calcData.selic_today_pct, 2)} a.a.${selicRef}${cdiTxt} · Benchmark: ${calcData.benchmark_label || 'CDI/SELIC'}.`;
    }

    if (unavailEl) unavailEl.hidden = true;
    if (wsEl) wsEl.hidden = false;
    applyDefaults();
    bindControls();
    computeAndRender();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
