/* Calculadora client-side TS-MAD (histórico mensal até 10 anos + backtest 12 meses). */
(function () {
  const {
    fetchJson,
    fmtNum,
    fmtPct,
    createChart,
    themePalette,
    createInteractiveTable,
  } = window.BRMM;

  const ENGINE = window.BRMMPortfolioEngine;

  let calcData = null;
  let state = {
    selected: new Set(),
    useProxy: true,
    mode: 'min_tsmad', // 'min_tsmad' | 'max_return'
    tauPct: 13.0,
    minRetPct: 13.0,
    maxTsmadPct: 2.0,
    maxTsmadAuto: true,
    wMaxPct: 100,
    lastInfeasibleFix: null,
  };
  let lastResult = null;
  let allocTableCtrl = null;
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
    const safe = Math.max(-0.95, annDecimal);
    return Math.pow(1.0 + safe, 1.0 / 12.0) - 1.0;
  }

  function monthlyToAnnComp(mDecimal) {
    return Math.pow(Math.max(0.0001, 1.0 + mDecimal), 12.0) - 1.0;
  }

  function sampleStd(arr) {
    const n = arr.length;
    if (n < 2) return 0;
    let mu = 0;
    for (let i = 0; i < n; i += 1) mu += arr[i];
    mu /= n;
    let acc = 0;
    for (let i = 0; i < n; i += 1) {
      const d = arr[i] - mu;
      acc += d * d;
    }
    return Math.sqrt(acc / (n - 1));
  }

  function computePortfolioMetrics(portMonthly, tauM, rfAnn) {
    const s = portMonthly.length;
    if (!s) {
      return {
        expRetM: 0,
        expRetAnnPct: 0,
        tsmadM: 0,
        tsmadAnnPct: 0,
        volAnnPct: 0,
        sharpe: 0,
        probBeatPct: 0,
        worstMonthPct: 0,
        bestMonthPct: 0,
      };
    }
    let sumR = 0;
    let sumShort = 0;
    let beat = 0;
    let worst = Infinity;
    let best = -Infinity;
    for (let i = 0; i < s; i += 1) {
      const r = portMonthly[i];
      sumR += r;
      if (r < tauM) sumShort += (tauM - r);
      else beat += 1;
      if (r < worst) worst = r;
      if (r > best) best = r;
    }
    const muM = sumR / s;
    const tsmadM = sumShort / s;
    const expRetAnn = monthlyToAnnComp(muM);
    const tsmadAnn = tsmadM * 12.0;
    const volAnn = sampleStd(portMonthly) * Math.sqrt(12.0);
    const sharpe = volAnn > 1e-6 ? (expRetAnn - rfAnn) / volAnn : 0;
    return {
      expRetM: muM,
      expRetAnnPct: expRetAnn * 100.0,
      tsmadM,
      tsmadAnnPct: tsmadAnn * 100.0,
      volAnnPct: volAnn * 100.0,
      sharpe,
      probBeatPct: (beat / s) * 100.0,
      worstMonthPct: worst * 100.0,
      bestMonthPct: best * 100.0,
    };
  }

  function computeSeriesBacktest(monthlyRets) {
    const n = monthlyRets.length;
    let equity = 100.0;
    let peak = 100.0;
    let maxDd = 0.0;
    let worst = Infinity;
    let best = -Infinity;
    const curve = [];
    const ddCurve = [];
    for (let i = 0; i < n; i += 1) {
      const r = monthlyRets[i];
      equity *= (1.0 + r);
      if (equity > peak) peak = equity;
      const dd = (equity / peak - 1.0) * 100.0;
      if (dd < maxDd) maxDd = dd;
      if (r < worst) worst = r;
      if (r > best) best = r;
      curve.push(Number(equity.toFixed(2)));
      ddCurve.push(Number(dd.toFixed(2)));
    }
    const cumPct = (equity / 100.0 - 1.0) * 100.0;
    const volAnnPct = sampleStd(monthlyRets) * Math.sqrt(12.0) * 100.0;
    return {
      curve,
      ddCurve,
      cumPct,
      maxDdPct: maxDd,
      volAnnPct,
      worstPct: n ? worst * 100.0 : 0,
      bestPct: n ? best * 100.0 : 0,
    };
  }

  function buildCommonSample(selectedTickers, useProxy) {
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
        if (!useProxy) {
          const mask = maskMap[tk] || '';
          if (mask[s] !== '1') {
            ok = false;
            break;
          }
        }
      }
      if (ok) commonIdx.push(s);
    }

    // Garante no máximo os últimos 120 meses (10 anos)
    const idxSlice = commonIdx.length > 120 ? commonIdx.slice(commonIdx.length - 120) : commonIdx;
    const months = idxSlice.map((s) => allMonths[s]);
    const retMatrix = idxSlice.map((s) =>
      selectedTickers.map((tk) => Number(mRetMap[tk][s]))
    );
    const benchMonthly = idxSlice.map((s) => {
      const bv = benchArr[s];
      return bv !== null && bv !== undefined && Number.isFinite(Number(bv)) ? Number(bv) : benchFallbackM;
    });

    // Contagem de meses reais vs proxy dentro da janela comum selecionada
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

  function nowMs() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function minCapForCount(k) {
    if (k <= 0) return 100;
    return Math.ceil(100 / k);
  }

  function renderAssetChecklist() {
    const grid = document.getElementById('calc-asset-grid');
    if (!grid || !calcData) return;
    const sources = calcData.asset_sources || {};
    const html = (calcData.assets || []).map((a) => {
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
      const titleTip = `${a.label_pt} · Equilíbrio: ${fmtPct(a.mkt_weight_pct, 2)} · Fonte: ${src.source || a.proxy_note || '—'}`;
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
    grid.innerHTML = html;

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
        scheduleCompute(40);
      });
    });
    updateSelectedCountLabel();
  }

  function updateSelectedCountLabel() {
    const lbl = document.getElementById('calc-selected-count');
    const total = (calcData && calcData.assets ? calcData.assets.length : 18);
    if (lbl) lbl.textContent = `${state.selected.size} de ${total} selecionados`;
  }

  function syncWMaxBounds() {
    const k = Math.max(1, state.selected.size);
    const minCap = minCapForCount(k);
    const rng = document.getElementById('calc-wmax-range');
    const inp = document.getElementById('calc-wmax-input');
    if (rng) rng.min = String(minCap);
    if (inp) inp.min = String(minCap);
    if (state.wMaxPct < minCap) {
      state.wMaxPct = minCap;
      if (rng) rng.value = String(minCap);
      if (inp) inp.value = String(minCap);
    }
    updateSelectedCountLabel();
  }

  function syncModeUI() {
    const isMin = state.mode === 'min_tsmad';
    const cardMin = document.getElementById('calc-mode-card-min');
    const cardMax = document.getElementById('calc-mode-card-max');
    const fieldMin = document.getElementById('calc-min-ret-field');
    const fieldMax = document.getElementById('calc-max-tsmad-field');
    if (cardMin) cardMin.classList.toggle('is-active', isMin);
    if (cardMax) cardMax.classList.toggle('is-active', !isMin);
    if (fieldMin) fieldMin.hidden = !isMin;
    if (fieldMax) fieldMax.hidden = isMin;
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
    debounceTimer = setTimeout(() => {
      computeAndRender();
    }, delay);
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

    const sample = buildCommonSample(orderedTickers, state.useProxy);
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
    const proxyNote = sample.proxyUsedCount > 0 ? ` · ${fmtNum((sample.proxyUsedCount / sample.totalCells) * 100, 1)}% células c/ proxy` : ' · 100% real';
    if (winEl) {
      winEl.textContent = `Janela: ${startM} a ${endM} (${sCount} meses${proxyNote})`;
    }

    const t0 = nowMs();
    const probs = new Array(sCount).fill(1.0 / sCount);
    const rfAnn = Number(calcData.selic_today_pct ?? 13.0) / 100.0;
    const tauM = annToMonthlyComp(state.tauPct / 100.0);
    const wMaxDec = clamp(state.wMaxPct / 100.0, 1.0 / orderedTickers.length + 1e-4, 1.0);

    // Equilíbrio de mercado renormalizado nos ativos selecionados
    const wMkt = normalizedEquilibriumWeights(orderedTickers);
    const mktMonthly = portfolioMonthlySeries(sample.retMatrix, wMkt);
    const mktStats = computePortfolioMetrics(mktMonthly, tauM, rfAnn);

    if (eqRefEl) {
      eqRefEl.textContent = `Equilíbrio (${orderedTickers.length} ativos): E[R] ${fmtPct(mktStats.expRetAnnPct)} a.a. · TS-MAD ${fmtPct(mktStats.tsmadAnnPct)} a.a.`;
    }

    // Se usuário está em modo automático para T_max, mantém sincronizado ao TS-MAD de equilíbrio
    if (state.maxTsmadAuto) {
      state.maxTsmadPct = Number(mktStats.tsmadAnnPct.toFixed(2));
      const tInp = document.getElementById('calc-max-tsmad-input');
      const tRng = document.getElementById('calc-max-tsmad-range');
      if (tInp && document.activeElement !== tInp) tInp.value = state.maxTsmadPct.toFixed(2);
      if (tRng) tRng.value = String(clamp(state.maxTsmadPct, 0, Number(tRng.max || 20)));
    }

    let optWeights;
    let optOk = true;
    let alertMsg = null;
    let fixAction = null;

    if (orderedTickers.length === 1) {
      optWeights = [1.0];
      if (state.mode === 'min_tsmad') {
        const onlyAnn = monthlyToAnnComp(sample.retMatrix.reduce((a, r) => a + r[0], 0) / sCount) * 100.0;
        if (onlyAnn < state.minRetPct - 0.05) {
          alertMsg = `Com apenas ${orderedTickers[0]}, o retorno histórico é ${fmtPct(onlyAnn)} a.a., abaixo do mínimo pedido (${fmtPct(state.minRetPct)} a.a.).`;
        }
      } else if (mktStats.tsmadAnnPct > state.maxTsmadPct + 0.05) {
        alertMsg = `Com apenas ${orderedTickers[0]}, o TS-MAD histórico é ${fmtPct(mktStats.tsmadAnnPct)} a.a., acima do teto pedido (${fmtPct(state.maxTsmadPct)} a.a.).`;
      }
    } else if (state.mode === 'min_tsmad') {
      const rMinM = annToMonthlyComp(state.minRetPct / 100.0);
      const muVec = orderedTickers.map((_, j) => {
        let acc = 0;
        for (let s = 0; s < sCount; s += 1) acc += sample.retMatrix[s][j];
        return acc / sCount;
      });
      const maxFeasM = ENGINE.maxFeasibleReturn(muVec, wMaxDec);
      const maxFeasAnnPct = monthlyToAnnComp(maxFeasM) * 100.0;

      if (rMinM > maxFeasM + 1e-6) {
        const resFb = ENGINE.solveTargetSemiMAD(sample.retMatrix, probs, tauM, wMaxDec, maxFeasM - 1e-7);
        optWeights = resFb.weights;
        optOk = false;
        const safeAnn = Math.floor(maxFeasAnnPct * 10) / 10;
        alertMsg = `Retorno mínimo desejado (${fmtPct(state.minRetPct)} a.a.) excede o máximo factível (${fmtPct(maxFeasAnnPct)} a.a.) com os ativos e teto w_max = ${state.wMaxPct}%. Exibindo a carteira de maior retorno factível.`;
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
        const res = ENGINE.solveTargetSemiMAD(sample.retMatrix, probs, tauM, wMaxDec, rMinM);
        optWeights = res.weights;
        optOk = res.ok;
        if (!res.ok) {
          alertMsg = `O solver sinalizou aviso numérico (${res.reason || 'fallback'}). Confira os pesos e considere ajustar os parâmetros.`;
        }
      }
    } else {
      const capTsmadM = Math.max(0, state.maxTsmadPct / 100.0) / 12.0;
      const minRes = ENGINE.solveTargetSemiMAD(sample.retMatrix, probs, tauM, wMaxDec, null);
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
        const res = ENGINE.solveMaxReturnGivenTsmad(sample.retMatrix, probs, tauM, capTsmadM, wMaxDec);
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

    const optMonthly = portfolioMonthlySeries(sample.retMatrix, optWeights);
    const optStats = computePortfolioMetrics(optMonthly, tauM, rfAnn);
    const elapsedMs = nowMs() - t0;

    if (statusEl) {
      const modeLbl = state.mode === 'min_tsmad' ? 'Min TS-MAD' : 'Max Retorno';
      statusEl.textContent = `JS puro (${modeLbl}) · ${orderedTickers.length} ativos × ${sCount} meses · ${fmtNum(elapsedMs, 1)} ms${optOk ? '' : ' · aviso'}`;
    }

    // Estatísticas individuais por ativo
    const assetsByTk = Object.fromEntries((calcData.assets || []).map((a) => [a.ticker, a]));
    const sources = calcData.asset_sources || {};
    const allocRows = orderedTickers.map((tk, j) => {
      const colR = sample.retMatrix.map((row) => row[j]);
      const st = computePortfolioMetrics(colR, tauM, rfAnn);
      const metaA = assetsByTk[tk] || {};
      const src = sources[tk] || {};
      const wOptPct = optWeights[j] * 100.0;
      const wEqPct = wMkt[j] * 100.0;
      return {
        ticker: tk,
        label_pt: metaA.label_pt || tk,
        asset_class: metaA.asset_class || '—',
        opt_pct: Number(wOptPct.toFixed(2)),
        mkt_pct: Number(wEqPct.toFixed(2)),
        delta_pp: Number((wOptPct - wEqPct).toFixed(2)),
        exp_ret_pct: Number(st.expRetAnnPct.toFixed(2)),
        tsmad_pct: Number(st.tsmadAnnPct.toFixed(2)),
        vol_pct: Number(st.volAnnPct.toFixed(2)),
        sharpe: Number(st.sharpe.toFixed(2)),
        real_months: Number(src.real_months || 0),
        source: src.source || '—',
      };
    }).sort((a, b) => b.opt_pct - a.opt_pct || b.mkt_pct - a.mkt_pct);

    // Backtest dos últimos min(12, sCount) meses
    const btLen = Math.min(12, sCount);
    const btStart = sCount - btLen;
    const btMonths = sample.months.slice(btStart);
    const btOptR = optMonthly.slice(btStart);
    const btMktR = mktMonthly.slice(btStart);
    const btBenchR = sample.benchMonthly.slice(btStart);

    const btOpt = computeSeriesBacktest(btOptR);
    const btMkt = computeSeriesBacktest(btMktR);
    const btBench = computeSeriesBacktest(btBenchR);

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

    lastResult = {
      orderedTickers,
      sample,
      optStats,
      mktStats,
      allocRows,
      btLen,
      btMonths,
      btOpt,
      btMkt,
      btBench,
      btMonthlyRows,
      benchLabel: calcData.benchmark_label || 'CDI/SELIC',
    };

    renderKPIs(lastResult);
    renderAllocChart(lastResult);
    renderAllocTable(lastResult);
    renderBacktest(lastResult);
  }

  function renderKPIs(res) {
    const grid = document.getElementById('calc-kpi-grid');
    if (!grid) return;
    const o = res.optStats;
    const m = res.mktStats;
    const dRet = o.expRetAnnPct - m.expRetAnnPct;
    const dMad = o.tsmadAnnPct - m.tsmadAnnPct;
    const dSh = o.sharpe - m.sharpe;

    const cards = [
      {
        label: 'Retorno Esperado Hist. (a.a.)',
        val: fmtPct(o.expRetAnnPct),
        delta: `Equilíbrio: ${fmtPct(m.expRetAnnPct)} (${fmtSignedPp(dRet)})`,
        tip: 'Média geométrica anualizada dos retornos mensais históricos da carteira ótima na janela comum selecionada.',
      },
      {
        label: `TS-MAD (alvo τ = ${fmtPct(state.tauPct, 2)})`,
        val: `${fmtPct(o.tsmadAnnPct)} a.a.`,
        delta: `Equilíbrio: ${fmtPct(m.tsmadAnnPct)} (${fmtSignedPp(dMad)})`,
        tip: 'Target Semi-MAD anualizado (12 × média mensal de shortfall abaixo de τ_m). Quanto menor, menor o risco de ficar abaixo da meta.',
      },
      {
        label: 'Volatilidade Histórica (a.a.)',
        val: fmtPct(o.volAnnPct),
        delta: `Equilíbrio: ${fmtPct(m.volAnnPct)} · Pior mês: ${fmtPct(o.worstMonthPct)}`,
        tip: 'Desvio-padrão amostral dos retornos mensais multiplicado por √12.',
      },
      {
        label: 'Sharpe Hist. & Meses ≥ τ',
        val: fmtNum(o.sharpe, 2),
        delta: `${fmtPct(o.probBeatPct, 1)} meses ≥ τ · Δ Sharpe: ${dSh >= 0 ? '+' : ''}${fmtNum(dSh, 2)}`,
        tip: `Índice de Sharpe histórico calculado contra a Selic atual (${fmtPct(calcData.selic_today_pct, 2)} a.a.).`,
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

  function renderAllocChart(res) {
    const pal = themePalette();
    const chart = createChart('chart-calc-alloc');
    if (!chart) return;
    const sub = document.getElementById('calc-alloc-sub');
    const activeCount = res.allocRows.filter((r) => r.opt_pct > 0.05).length;
    if (sub) {
      sub.textContent = `${activeCount} ativo(s) com alocação > 0,05% · Teto w_max: ${state.wMaxPct}%`;
    }
    const rows = res.allocRows.slice().reverse();
    chart.setOption({
      animationDuration: 300,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        valueFormatter: (v) => fmtPct(v, 2),
      },
      legend: {
        top: 0,
        textStyle: { color: pal.muted },
      },
      grid: { top: 34, left: 76, right: 24, bottom: 28 },
      xAxis: {
        type: 'value',
        axisLabel: { color: pal.muted, formatter: (v) => `${v}%` },
        splitLine: { lineStyle: { color: pal.grid } },
      },
      yAxis: {
        type: 'category',
        data: rows.map((r) => r.ticker),
        axisLabel: { color: pal.text, fontFamily: 'IBM Plex Mono, monospace', fontSize: 11 },
      },
      series: [
        {
          name: 'Ótima TS-MAD (%)',
          type: 'bar',
          data: rows.map((r) => r.opt_pct),
          itemStyle: { color: pal.primary },
          barMaxWidth: 14,
        },
        {
          name: 'Equilíbrio (%)',
          type: 'bar',
          data: rows.map((r) => r.mkt_pct),
          itemStyle: { color: pal.neutral, opacity: 0.65 },
          barMaxWidth: 14,
        },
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
      { key: 'exp_ret_pct', label: 'Ret. Hist. a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'tsmad_pct', label: 'TS-MAD a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'vol_pct', label: 'Vol. a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'real_months', label: 'Meses reais', numeric: true, render: (v) => String(v) },
      { key: 'source', label: 'Fonte histórica' },
    ];
    if (!allocTableCtrl) {
      allocTableCtrl = createInteractiveTable('calc-alloc-table', {
        columns,
        rows: res.allocRows,
        pageSize: 20,
        searchInputId: 'calc-alloc-search',
        exportBtnId: 'calc-alloc-export',
        csvName: 'calculadora_tsmad_alocacao.csv',
      });
    } else {
      allocTableCtrl.update(res.allocRows);
    }
  }

  function renderBacktest(res) {
    const pal = themePalette();
    const bLabel = res.benchLabel;
    const btSub = document.getElementById('calc-bt-subtitle');
    const btPer = document.getElementById('calc-bt-period');
    const btSumSub = document.getElementById('calc-bt-summary-sub');
    if (btSub) {
      btSub.textContent = `Desempenho histórico composto nos últimos ${res.btLen} meses (${res.btMonths[0]} a ${res.btMonths[res.btLen - 1]}) — Ótima TS-MAD vs. Equilíbrio vs. ${bLabel}.`;
    }
    if (btPer) btPer.textContent = `${res.btMonths[0]} a ${res.btMonths[res.btLen - 1]} (${res.btLen} meses)`;
    if (btSumSub) btSumSub.textContent = `Ótima TS-MAD × Equilíbrio × ${bLabel}`;

    const diffVsBench = res.btOpt.cumPct - res.btBench.cumPct;
    const pctOfBench = res.btBench.cumPct > 0.05 ? (res.btOpt.cumPct / res.btBench.cumPct) * 100.0 : null;
    const rfAnn = Number(calcData.selic_today_pct ?? 13.0);
    const shOpt = res.btOpt.volAnnPct > 0.05 ? (res.btOpt.cumPct - rfAnn) / res.btOpt.volAnnPct : 0;

    const kpiBox = document.getElementById('calc-bt-kpis');
    if (kpiBox) {
      const cards = [
        {
          label: `Retorno Acumulado (${res.btLen}m)`,
          val: fmtSignedPct(res.btOpt.cumPct),
          delta: `Equilíbrio: ${fmtSignedPct(res.btMkt.cumPct)} · ${bLabel}: ${fmtSignedPct(res.btBench.cumPct)}`,
        },
        {
          label: `Excesso vs. ${bLabel}`,
          val: fmtSignedPp(diffVsBench),
          delta: pctOfBench !== null ? `${fmtNum(pctOfBench, 1)}% do ${bLabel}` : 'Benchmark próximo de zero',
        },
        {
          label: 'Maior Drawdown (12m)',
          val: fmtPct(res.btOpt.maxDdPct),
          delta: `Equil.: ${fmtPct(res.btMkt.maxDdPct)} · Pior mês: ${fmtPct(res.btOpt.worstPct)}`,
        },
        {
          label: 'Volatilidade & Melhor Mês',
          val: `${fmtPct(res.btOpt.volAnnPct)} a.a.`,
          delta: `Melhor mês: ${fmtSignedPct(res.btOpt.bestPct)} · Sharpe*: ${fmtNum(shOpt, 2)}`,
        },
      ];
      kpiBox.innerHTML = cards.map((c) => `
        <article class="kpi-card">
          <div class="kpi-label">${c.label}</div>
          <div class="kpi-value">${c.val}</div>
          <div class="kpi-delta">${c.delta}</div>
        </article>`).join('');
    }

    // Gráfico Base 100 acumulado (inclui ponto inicial t=0 = 100)
    const cumLabels = ['Início'].concat(res.btMonths);
    const cCum = createChart('chart-calc-bt-cum');
    if (cCum) {
      cCum.setOption({
        animationDuration: 300,
        tooltip: { trigger: 'axis', valueFormatter: (v) => fmtNum(v, 2) },
        legend: { top: 0, textStyle: { color: pal.muted } },
        grid: { top: 34, left: 54, right: 20, bottom: 28 },
        xAxis: { type: 'category', data: cumLabels, axisLabel: { color: pal.muted } },
        yAxis: {
          type: 'value',
          scale: true,
          axisLabel: { color: pal.muted },
          splitLine: { lineStyle: { color: pal.grid } },
        },
        series: [
          {
            name: 'Ótima TS-MAD',
            type: 'line',
            smooth: 0.2,
            symbolSize: 5,
            lineStyle: { width: 2.5, color: pal.primary },
            itemStyle: { color: pal.primary },
            data: [100].concat(res.btOpt.curve),
          },
          {
            name: 'Equilíbrio',
            type: 'line',
            smooth: 0.2,
            symbolSize: 4,
            lineStyle: { width: 2, type: 'dashed', color: pal.warn },
            itemStyle: { color: pal.warn },
            data: [100].concat(res.btMkt.curve),
          },
          {
            name: bLabel,
            type: 'line',
            smooth: 0.2,
            symbolSize: 4,
            lineStyle: { width: 2, color: pal.ok },
            itemStyle: { color: pal.ok },
            data: [100].concat(res.btBench.curve),
          },
        ],
      });
    }

    // Gráfico retornos mensais
    const cMon = createChart('chart-calc-bt-monthly');
    if (cMon) {
      cMon.setOption({
        animationDuration: 300,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: (v) => fmtSignedPct(v, 2) },
        legend: { top: 0, textStyle: { color: pal.muted } },
        grid: { top: 34, left: 50, right: 16, bottom: 28 },
        xAxis: { type: 'category', data: res.btMonths, axisLabel: { color: pal.muted, rotate: 28 } },
        yAxis: {
          type: 'value',
          axisLabel: { color: pal.muted, formatter: (v) => `${v}%` },
          splitLine: { lineStyle: { color: pal.grid } },
        },
        series: [
          {
            name: 'Ótima TS-MAD',
            type: 'bar',
            data: res.btMonthlyRows.map((r) => r.opt_pct),
            itemStyle: { color: pal.primary },
            barMaxWidth: 14,
          },
          {
            name: 'Equilíbrio',
            type: 'bar',
            data: res.btMonthlyRows.map((r) => r.mkt_pct),
            itemStyle: { color: pal.warn, opacity: 0.78 },
            barMaxWidth: 14,
          },
          {
            name: bLabel,
            type: 'bar',
            data: res.btMonthlyRows.map((r) => r.bench_pct),
            itemStyle: { color: pal.ok, opacity: 0.75 },
            barMaxWidth: 14,
          },
        ],
      });
    }

    // Gráfico drawdown
    const cDd = createChart('chart-calc-bt-dd');
    if (cDd) {
      cDd.setOption({
        animationDuration: 300,
        tooltip: { trigger: 'axis', valueFormatter: (v) => fmtPct(v, 2) },
        legend: { top: 0, textStyle: { color: pal.muted } },
        grid: { top: 34, left: 50, right: 16, bottom: 28 },
        xAxis: { type: 'category', data: res.btMonths, axisLabel: { color: pal.muted, rotate: 28 } },
        yAxis: {
          type: 'value',
          max: 0.5,
          axisLabel: { color: pal.muted, formatter: (v) => `${v}%` },
          splitLine: { lineStyle: { color: pal.grid } },
        },
        series: [
          {
            name: 'Ótima TS-MAD',
            type: 'line',
            smooth: 0.15,
            lineStyle: { width: 2, color: pal.err },
            areaStyle: { color: window.BRMM.hexToRgba(pal.err, 0.14) },
            itemStyle: { color: pal.err },
            data: res.btOpt.ddCurve,
          },
          {
            name: 'Equilíbrio',
            type: 'line',
            smooth: 0.15,
            lineStyle: { width: 1.8, type: 'dashed', color: pal.neutral },
            itemStyle: { color: pal.neutral },
            data: res.btMkt.ddCurve,
          },
        ],
      });
    }

    // Tabela resumo comparativo 12m
    const sumRows = [
      {
        portfolio: 'Ótima TS-MAD',
        cum_pct: Number(res.btOpt.cumPct.toFixed(2)),
        vs_bench_pp: Number((res.btOpt.cumPct - res.btBench.cumPct).toFixed(2)),
        pct_bench: res.btBench.cumPct > 0.05 ? Number(((res.btOpt.cumPct / res.btBench.cumPct) * 100).toFixed(1)) : null,
        max_dd_pct: Number(res.btOpt.maxDdPct.toFixed(2)),
        vol_ann_pct: Number(res.btOpt.volAnnPct.toFixed(2)),
        best_pct: Number(res.btOpt.bestPct.toFixed(2)),
        worst_pct: Number(res.btOpt.worstPct.toFixed(2)),
      },
      {
        portfolio: 'Equilíbrio de Mercado',
        cum_pct: Number(res.btMkt.cumPct.toFixed(2)),
        vs_bench_pp: Number((res.btMkt.cumPct - res.btBench.cumPct).toFixed(2)),
        pct_bench: res.btBench.cumPct > 0.05 ? Number(((res.btMkt.cumPct / res.btBench.cumPct) * 100).toFixed(1)) : null,
        max_dd_pct: Number(res.btMkt.maxDdPct.toFixed(2)),
        vol_ann_pct: Number(res.btMkt.volAnnPct.toFixed(2)),
        best_pct: Number(res.btMkt.bestPct.toFixed(2)),
        worst_pct: Number(res.btMkt.worstPct.toFixed(2)),
      },
      {
        portfolio: bLabel,
        cum_pct: Number(res.btBench.cumPct.toFixed(2)),
        vs_bench_pp: 0.0,
        pct_bench: 100.0,
        max_dd_pct: Number(res.btBench.maxDdPct.toFixed(2)),
        vol_ann_pct: Number(res.btBench.volAnnPct.toFixed(2)),
        best_pct: Number(res.btBench.bestPct.toFixed(2)),
        worst_pct: Number(res.btBench.worstPct.toFixed(2)),
      },
    ];
    const sumCols = [
      { key: 'portfolio', label: 'Carteira / Benchmark' },
      { key: 'cum_pct', label: `Ret. ${res.btLen}m`, numeric: true, render: (v) => fmtSignedPct(v, 2) },
      { key: 'vs_bench_pp', label: `vs. ${bLabel}`, numeric: true, render: (v) => fmtSignedPp(v, 2) },
      { key: 'pct_bench', label: `% do ${bLabel}`, numeric: true, render: (v) => fmtPct(v, 1) },
      { key: 'max_dd_pct', label: 'Maior DD', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'vol_ann_pct', label: 'Vol. a.a.', numeric: true, render: (v) => fmtPct(v, 2) },
      { key: 'best_pct', label: 'Melhor mês', numeric: true, render: (v) => fmtSignedPct(v, 2) },
      { key: 'worst_pct', label: 'Pior mês', numeric: true, render: (v) => fmtSignedPct(v, 2) },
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
        columns: monCols,
        rows: res.btMonthlyRows,
        pageSize: 12,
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
      const v = clamp(Number(rng.value), Number(rng.min), Number(rng.max));
      setter(v, true);
      inp.value = opts.digits !== undefined ? v.toFixed(opts.digits) : String(v);
      scheduleCompute(50);
    });
    inp.addEventListener('input', () => {
      const parsed = Number(inp.value);
      if (!Number.isFinite(parsed)) return;
      const v = clamp(parsed, minVal, maxVal);
      setter(v, false);
      rng.value = String(clamp(v, Number(rng.min), Number(rng.max)));
      scheduleCompute(180);
    });
    inp.addEventListener('change', () => {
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
    state.mode = 'min_tsmad';
    state.tauPct = selic;
    state.minRetPct = selic;
    state.maxTsmadAuto = true;
    state.wMaxPct = 100;

    const proxyCb = document.getElementById('calc-use-proxy');
    if (proxyCb) proxyCb.checked = true;
    const rMin = document.getElementById('calc-mode-min');
    const rMax = document.getElementById('calc-mode-max');
    if (rMin) rMin.checked = true;
    if (rMax) rMax.checked = false;

    const pairs = [
      ['calc-tau-range', 'calc-tau-input', selic.toFixed(2)],
      ['calc-min-ret-range', 'calc-min-ret-input', selic.toFixed(2)],
      ['calc-wmax-range', 'calc-wmax-input', '100'],
    ];
    pairs.forEach(([rId, iId, val]) => {
      const rEl = document.getElementById(rId);
      const iEl = document.getElementById(iId);
      if (iEl) iEl.value = val;
      if (rEl) rEl.value = String(clamp(Number(val), Number(rEl.min), Number(rEl.max)));
    });

    syncModeUI();
    renderAssetChecklist();
    syncWMaxBounds();
  }

  function bindControls() {
    document.getElementById('calc-select-all')?.addEventListener('click', () => {
      state.selected = new Set(calcData.tickers || []);
      renderAssetChecklist();
      syncWMaxBounds();
      computeAndRender();
    });
    document.getElementById('calc-clear-all')?.addEventListener('click', () => {
      state.selected = new Set();
      renderAssetChecklist();
      syncWMaxBounds();
      computeAndRender();
    });
    document.getElementById('calc-use-proxy')?.addEventListener('change', (ev) => {
      state.useProxy = Boolean(ev.target.checked);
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

    bindRangePair('calc-min-ret-range', 'calc-min-ret-input', () => state.minRetPct, (v) => {
      state.minRetPct = v;
    }, { min: -30, max: 100, digits: 2 });

    bindRangePair('calc-max-tsmad-range', 'calc-max-tsmad-input', () => state.maxTsmadPct, (v) => {
      state.maxTsmadAuto = false;
      state.maxTsmadPct = v;
    }, { min: 0, max: 80, digits: 2 });

    bindRangePair('calc-tau-range', 'calc-tau-input', () => state.tauPct, (v) => {
      state.tauPct = v;
    }, { min: -20, max: 50, digits: 2 });

    bindRangePair('calc-wmax-range', 'calc-wmax-input', () => state.wMaxPct, (v) => {
      const minCap = minCapForCount(Math.max(1, state.selected.size));
      state.wMaxPct = Math.round(clamp(v, minCap, 100));
    }, { min: 6, max: 100, digits: 0 });

    document.getElementById('calc-min-ret-default')?.addEventListener('click', () => {
      const selic = Number(calcData.selic_today_pct ?? 13.0);
      state.minRetPct = selic;
      const inp = document.getElementById('calc-min-ret-input');
      const rng = document.getElementById('calc-min-ret-range');
      if (inp) inp.value = selic.toFixed(2);
      if (rng) rng.value = String(clamp(selic, Number(rng.min), Number(rng.max)));
      computeAndRender();
    });

    document.getElementById('calc-max-tsmad-default')?.addEventListener('click', () => {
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

    document.getElementById('calc-wmax-35')?.addEventListener('click', () => {
      const minCap = minCapForCount(Math.max(1, state.selected.size));
      const v = Math.max(35, minCap);
      state.wMaxPct = v;
      const inp = document.getElementById('calc-wmax-input');
      const rng = document.getElementById('calc-wmax-range');
      if (inp) inp.value = String(v);
      if (rng) rng.value = String(v);
      computeAndRender();
    });

    document.getElementById('calc-run-btn')?.addEventListener('click', computeAndRender);
    document.getElementById('calc-reset-btn')?.addEventListener('click', () => {
      applyDefaults();
      computeAndRender();
    });
    document.getElementById('calc-alert-fix')?.addEventListener('click', () => {
      if (state.lastInfeasibleFix && typeof state.lastInfeasibleFix.apply === 'function') {
        state.lastInfeasibleFix.apply();
      }
    });

    document.addEventListener('brmm:themechange', () => {
      if (lastResult) {
        renderAllocChart(lastResult);
        renderBacktest(lastResult);
      }
    });
  }

  async function init() {
    const metaEl = document.getElementById('calc-meta');
    const unavailEl = document.getElementById('calc-unavailable');
    const unavailMsg = document.getElementById('calc-unavailable-msg');
    const wsEl = document.getElementById('calc-workspace');

    if (!ENGINE || typeof ENGINE.solveTargetSemiMAD !== 'function' || typeof ENGINE.solveMaxReturnGivenTsmad !== 'function') {
      if (metaEl) metaEl.textContent = 'Motor quantitativo JavaScript não carregado.';
      if (unavailEl) unavailEl.hidden = false;
      if (unavailMsg) unavailMsg.textContent = 'Verifique o carregamento de portfolio_engine.js.';
      return;
    }

    try {
      calcData = await fetchJson('data/calculadora.json');
    } catch (err) {
      if (metaEl) metaEl.textContent = 'Erro ao carregar dados da calculadora.';
      if (unavailEl) unavailEl.hidden = false;
      if (unavailMsg) unavailMsg.textContent = `Falha ao carregar data/calculadora.json (${err.message}).`;
      return;
    }

    if (!calcData || !calcData.available) {
      const selicTxt = calcData && calcData.selic_today_pct !== undefined
        ? `Selic atual: ${fmtPct(calcData.selic_today_pct, 2)} a.a.`
        : '';
      if (metaEl) metaEl.textContent = selicTxt || 'Histórico mensal indisponível.';
      if (wsEl) wsEl.hidden = true;
      if (unavailEl) unavailEl.hidden = false;
      if (unavailMsg) {
        unavailMsg.textContent = (calcData && calcData.reason) || 'Execute o pipeline para popular o histórico mensal dos ativos.';
      }
      return;
    }

    const selicRef = calcData.selic_ref_date ? ` (${calcData.selic_ref_date})` : '';
    const cdiTxt = calcData.cdi_today_pct !== null && calcData.cdi_today_pct !== undefined
      ? ` · CDI: ${fmtPct(calcData.cdi_today_pct, 2)} a.a.`
      : '';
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
