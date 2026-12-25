/**
 * Motor quantitativo client-side (JS puro, zero dependências externas e zero Node.js)
 * para otimização Target Semi-MAD (Two-Phase Simplex) e Black–Litterman com Idzorek
 * (álgebra linear 18×18 + FISTA com projeção exata no capped simplex).
 */
(function () {
  'use strict';

  const SCEN_ORDER_DEFAULT = [
    'regra_pess',
    'regra_base',
    'regra_opt',
    'ml_pess',
    'ml_mid',
    'ml_opt',
    'bvar_pess',
    'bvar_mid',
    'bvar_opt',
  ];

  const SCEN_LABELS_DEFAULT = {
    regra_pess: 'Regra — Pessimista',
    regra_base: 'Regra — Base',
    regra_opt: 'Regra — Otimista',
    ml_pess: 'ML Ridge — Estresse (IC 80%)',
    ml_mid: 'ML Ridge — Central',
    ml_opt: 'ML Ridge — Favorável (IC 80%)',
    bvar_pess: 'BVAR — Estresse (IC 80%)',
    bvar_mid: 'BVAR — Central',
    bvar_opt: 'BVAR — Favorável (IC 80%)',
  };

  const SCEN_SOURCES_DEFAULT = {
    regra_pess: 'Regra',
    regra_base: 'Regra',
    regra_opt: 'Regra',
    ml_pess: 'ML (Ridge)',
    ml_mid: 'ML (Ridge)',
    ml_opt: 'ML (Ridge)',
    bvar_pess: 'BVAR (Minnesota)',
    bvar_mid: 'BVAR (Minnesota)',
    bvar_opt: 'BVAR (Minnesota)',
  };

  function nowMs() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function clamp(val, lo, hi) {
    return val < lo ? lo : (val > hi ? hi : val);
  }

  function roundTo(val, digits) {
    const f = 10 ** digits;
    return Math.round((val + Number.EPSILON) * f) / f;
  }

  function sumVec(v) {
    let s = 0;
    for (let i = 0; i < v.length; i += 1) s += v[i];
    return s;
  }

  function dot(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i += 1) s += a[i] * b[i];
    return s;
  }

  function matVec(A, x) {
    const m = A.length;
    const out = new Array(m);
    for (let i = 0; i < m; i += 1) {
      const row = A[i];
      let s = 0;
      for (let j = 0; j < x.length; j += 1) s += row[j] * x[j];
      out[i] = s;
    }
    return out;
  }

  function vecMat(p, R) {
    const m = R.length;
    const n = m ? R[0].length : 0;
    const out = new Array(n).fill(0);
    for (let i = 0; i < m; i += 1) {
      const pi = p[i];
      const row = R[i];
      for (let j = 0; j < n; j += 1) out[j] += pi * row[j];
    }
    return out;
  }

  function meanVec(v) {
    return v.length ? sumVec(v) / v.length : 0;
  }

  function stdCols(rows) {
    const m = rows.length;
    if (m === 0) return [];
    const n = rows[0].length;
    const out = new Array(n).fill(0);
    for (let j = 0; j < n; j += 1) {
      let mu = 0;
      for (let i = 0; i < m; i += 1) mu += rows[i][j];
      mu /= m;
      let v = 0;
      for (let i = 0; i < m; i += 1) {
        const d = rows[i][j] - mu;
        v += d * d;
      }
      out[j] = Math.sqrt(v / m);
    }
    return out;
  }

  function solveLinear(A, b) {
    const n = A.length;
    const M = new Array(n);
    const rhs = b.slice();
    for (let i = 0; i < n; i += 1) {
      M[i] = A[i].slice();
    }

    for (let k = 0; k < n; k += 1) {
      let pivRow = k;
      let pivMax = Math.abs(M[k][k]);
      for (let i = k + 1; i < n; i += 1) {
        const val = Math.abs(M[i][k]);
        if (val > pivMax) {
          pivMax = val;
          pivRow = i;
        }
      }
      if (pivRow !== k) {
        const tmpRow = M[k];
        M[k] = M[pivRow];
        M[pivRow] = tmpRow;
        const tmpR = rhs[k];
        rhs[k] = rhs[pivRow];
        rhs[pivRow] = tmpR;
      }
      let diag = M[k][k];
      if (Math.abs(diag) < 1e-12) {
        diag = diag >= 0 ? 1e-12 : -1e-12;
        M[k][k] = diag;
      }
      for (let i = k + 1; i < n; i += 1) {
        const factor = M[i][k] / diag;
        if (factor === 0) continue;
        M[i][k] = 0;
        for (let j = k + 1; j < n; j += 1) {
          M[i][j] -= factor * M[k][j];
        }
        rhs[i] -= factor * rhs[k];
      }
    }

    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i -= 1) {
      let s = rhs[i];
      for (let j = i + 1; j < n; j += 1) s -= M[i][j] * x[j];
      x[i] = s / M[i][i];
    }
    return x;
  }

  function invertMatrix(A) {
    const n = A.length;
    const inv = Array.from({ length: n }, () => new Array(n).fill(0));
    const e = new Array(n).fill(0);
    for (let col = 0; col < n; col += 1) {
      e[col] = 1;
      const x = solveLinear(A, e);
      e[col] = 0;
      for (let row = 0; row < n; row += 1) {
        inv[row][col] = x[row];
      }
    }
    return inv;
  }

  function projectCappedSimplex(v, cap) {
    const n = v.length;
    const effCap = Math.max(cap, 1.0 / n + 1e-9);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < n; i += 1) {
      if (v[i] - effCap < lo) lo = v[i] - effCap;
      if (v[i] > hi) hi = v[i];
    }
    const out = new Array(n);
    for (let it = 0; it < 70; it += 1) {
      const mid = 0.5 * (lo + hi);
      let s = 0;
      for (let i = 0; i < n; i += 1) {
        const val = clamp(v[i] - mid, 0, effCap);
        out[i] = val;
        s += val;
      }
      if (s > 1.0) lo = mid;
      else hi = mid;
      if (hi - lo < 1e-14) break;
    }
    const sFinal = sumVec(out);
    if (sFinal > 1e-12) {
      for (let i = 0; i < n; i += 1) out[i] /= sFinal;
    } else {
      for (let i = 0; i < n; i += 1) out[i] = 1 / n;
    }
    return out;
  }

  function estimateLipschitz(A) {
    const n = A.length;
    let v = new Array(n).fill(1 / Math.sqrt(n));
    let lam = 1;
    for (let it = 0; it < 35; it += 1) {
      const av = matVec(A, v);
      const norm = Math.sqrt(Math.max(dot(av, av), 1e-20));
      for (let i = 0; i < n; i += 1) v[i] = av[i] / norm;
      lam = norm;
    }
    return Math.max(lam * 1.03, 1e-8);
  }

  /**
   * Simplex de Duas Fases com fallback para regra de Bland (evita ciclagem em degenerescência).
   * Minimiza c^T x sujeito a Ax = b (b >= 0), x >= 0.
   */
  function pivotTableau(tab, basis, row, col, m, totalCols) {
    const piv = tab[row][col];
    const pivRow = tab[row];
    const invPiv = 1.0 / piv;
    for (let j = 0; j <= totalCols; j += 1) {
      pivRow[j] *= invPiv;
    }
    pivRow[col] = 1.0;
    for (let i = 0; i <= m; i += 1) {
      if (i === row) continue;
      const r = tab[i];
      const f = r[col];
      if (f === 0) continue;
      for (let j = 0; j <= totalCols; j += 1) {
        r[j] -= f * pivRow[j];
      }
      r[col] = 0.0;
    }
    basis[row] = col;
  }

  function runSimplexPhase(tab, basis, m, nCols, maxIter) {
    const epsCost = 1e-10;
    const epsPiv = 1e-11;
    let stallCount = 0;
    let prevObj = tab[m][nCols];

    for (let iter = 0; iter < maxIter; iter += 1) {
      const useBland = stallCount >= 20;
      const objRow = tab[m];
      let enterCol = -1;

      if (useBland) {
        for (let j = 0; j < nCols; j += 1) {
          if (objRow[j] < -epsCost) {
            enterCol = j;
            break;
          }
        }
      } else {
        let mostNeg = -epsCost;
        for (let j = 0; j < nCols; j += 1) {
          if (objRow[j] < mostNeg) {
            mostNeg = objRow[j];
            enterCol = j;
          }
        }
      }

      if (enterCol === -1) {
        return { ok: true, iter };
      }

      let leaveRow = -1;
      let minRatio = Infinity;
      let leaveVar = Infinity;

      for (let i = 0; i < m; i += 1) {
        const aij = tab[i][enterCol];
        if (aij > epsPiv) {
          const rhs = Math.max(0, tab[i][nCols]);
          const ratio = rhs / aij;
          if (useBland) {
            if (ratio < minRatio - 1e-12 || (Math.abs(ratio - minRatio) <= 1e-12 && basis[i] < leaveVar)) {
              minRatio = ratio;
              leaveRow = i;
              leaveVar = basis[i];
            }
          } else if (ratio < minRatio - 1e-13) {
            minRatio = ratio;
            leaveRow = i;
          } else if (Math.abs(ratio - minRatio) <= 1e-13 && aij > tab[leaveRow][enterCol]) {
            minRatio = ratio;
            leaveRow = i;
          }
        }
      }

      if (leaveRow === -1) {
        return { ok: false, reason: 'unbounded', iter };
      }

      pivotTableau(tab, basis, leaveRow, enterCol, m, nCols);

      const curObj = tab[m][nCols];
      if (Math.abs(curObj - prevObj) < 1e-13) {
        stallCount += 1;
      } else {
        stallCount = 0;
        prevObj = curObj;
      }
    }
    return { ok: false, reason: 'max_iter', iter: maxIter };
  }

  /**
   * Resolve Target Semi-MAD exato via Programação Linear (Two-Phase Simplex):
   *   min  sum_s pi_s * d_s - tieEps * mu^T w
   *   s.a. R_s w + d_s >= tau
   *        sum_i w_i = 1
   *        mu^T w >= minReturn (opcional)
   *        0 <= w_i <= effCap,  d_s >= 0
   */
  function solveTargetSemiMAD(retMatrix, probs, targetTau, wMax = 0.35, minReturn = null) {
    const nScen = retMatrix.length;
    const nAssets = nScen ? retMatrix[0].length : 0;
    const pSum = sumVec(probs) || 1;
    const pi = probs.map((v) => v / pSum);
    const mu = vecMat(pi, retMatrix);
    const effCap = Math.max(wMax, 1.0 / nAssets + 1e-4);
    const tieEps = 1e-4;

    // Monta restrições na forma A x = b com b >= 0
    // Ordem das variáveis reais:
    //   [0..N-1]: w_i
    //   [N..N+S-1]: d_s (shortfall >= 0)
    //   [N+S..N+2S-1]: e_s (excesso >= 0)
    //   [N+2S] (opcional): e_r (excesso acima de minReturn >= 0)
    //   [...]: u_i (folga w_i + u_i = effCap)
    const hasMinRet = minReturn !== null && minReturn !== undefined && Number.isFinite(minReturn);
    const eRetIdx = hasMinRet ? nAssets + 2 * nScen : -1;
    const slackStart = nAssets + 2 * nScen + (hasMinRet ? 1 : 0);
    const nReal = slackStart + nAssets;

    const rows = [];
    const artCols = [];
    const initBasis = [];

    // 1) Restrições de cenário: R_s w + d_s - e_s = tau
    for (let s = 0; s < nScen; s += 1) {
      const r = new Array(nReal).fill(0);
      const isNeg = targetTau < 0;
      const sign = isNeg ? -1 : 1;
      for (let i = 0; i < nAssets; i += 1) r[i] = sign * retMatrix[s][i];
      r[nAssets + s] = sign * 1.0;
      r[nAssets + nScen + s] = sign * -1.0;
      const rhs = Math.abs(targetTau);
      rows.push({ coeffs: r, rhs });
      if (isNeg) {
        initBasis.push(nAssets + nScen + s); // e_s já é variável básica válida
      } else {
        artCols.push(rows.length - 1);
        initBasis.push(-1); // placeholder para artificial
      }
    }

    // 2) Soma dos pesos: sum w_i = 1
    {
      const r = new Array(nReal).fill(0);
      for (let i = 0; i < nAssets; i += 1) r[i] = 1.0;
      rows.push({ coeffs: r, rhs: 1.0 });
      artCols.push(rows.length - 1);
      initBasis.push(-1);
    }

    // 3) Retorno mínimo opcional: mu^T w - e_r = minReturn
    if (hasMinRet) {
      const r = new Array(nReal).fill(0);
      const isNeg = minReturn < 0;
      const sign = isNeg ? -1 : 1;
      for (let i = 0; i < nAssets; i += 1) r[i] = sign * mu[i];
      r[eRetIdx] = sign * -1.0;
      const rhs = Math.abs(minReturn);
      rows.push({ coeffs: r, rhs });
      if (isNeg) {
        initBasis.push(eRetIdx);
      } else {
        artCols.push(rows.length - 1);
        initBasis.push(-1);
      }
    }

    // 4) Tetos individuais: w_i + u_i = effCap
    for (let i = 0; i < nAssets; i += 1) {
      const r = new Array(nReal).fill(0);
      r[i] = 1.0;
      r[slackStart + i] = 1.0;
      rows.push({ coeffs: r, rhs: effCap });
      initBasis.push(slackStart + i);
    }

    const m = rows.length;
    const nArt = artCols.length;
    const totalP1Cols = nReal + nArt;

    // Monta tableau da Fase I (linha m é a função objetivo na forma reduzida: obj - c^T x = -z)
    const tab = Array.from({ length: m + 1 }, () => new Array(totalP1Cols + 1).fill(0));
    const basis = initBasis.slice();

    for (let i = 0; i < m; i += 1) {
      const src = rows[i].coeffs;
      for (let j = 0; j < nReal; j += 1) tab[i][j] = src[j];
      tab[i][totalP1Cols] = rows[i].rhs;
    }

    for (let k = 0; k < nArt; k += 1) {
      const rowIdx = artCols[k];
      const artCol = nReal + k;
      tab[rowIdx][artCol] = 1.0;
      basis[rowIdx] = artCol;
      tab[m][artCol] = 1.0;
    }

    // Reduz a linha objetivo da Fase I zerando os custos nas variáveis básicas artificiais
    for (let k = 0; k < nArt; k += 1) {
      const rowIdx = artCols[k];
      for (let j = 0; j <= totalP1Cols; j += 1) {
        tab[m][j] -= tab[rowIdx][j];
      }
    }

    // Nota: em nosso tableau de minimização, tab[m][nCols] guarda (-z),
    // então na otimização paramos quando todos os custos reduzidos obj[j] >= -eps.
    const p1 = runSimplexPhase(tab, basis, m, totalP1Cols, 2500);
    const p1Obj = -tab[m][totalP1Cols];

    if (!p1.ok || p1Obj > 1e-5) {
      // Fallback uniforme seguro se factibilidade falhar numericamente
      const wFb = new Array(nAssets).fill(1 / nAssets);
      const portR = matVec(retMatrix, wFb);
      let smFb = 0;
      for (let s = 0; s < nScen; s += 1) smFb += pi[s] * Math.max(0, targetTau - portR[s]);
      return { weights: wFb, expReturn: dot(mu, wFb), tsmad: smFb, ok: false };
    }

    // Remove artificiais residuais da base (caso degenerado)
    for (let i = 0; i < m; i += 1) {
      if (basis[i] >= nReal) {
        let swapped = false;
        for (let j = 0; j < nReal; j += 1) {
          if (Math.abs(tab[i][j]) > 1e-9) {
            pivotTableau(tab, basis, i, j, m, totalP1Cols);
            swapped = true;
            break;
          }
        }
        if (!swapped) {
          basis[i] = -1; // linha redundante zerada
        }
      }
    }

    // Compacta tableau para Fase II (apenas colunas reais e linhas ativas)
    const activeRows = [];
    const basis2 = [];
    for (let i = 0; i < m; i += 1) {
      if (basis[i] !== -1) {
        const nr = tab[i].slice(0, nReal);
        nr.push(Math.max(0, tab[i][totalP1Cols]));
        activeRows.push(nr);
        basis2.push(basis[i]);
      }
    }

    const m2 = activeRows.length;
    const c2 = new Array(nReal).fill(0);
    for (let i = 0; i < nAssets; i += 1) c2[i] = -tieEps * mu[i];
    for (let s = 0; s < nScen; s += 1) c2[nAssets + s] = pi[s];

    const obj2 = new Array(nReal + 1).fill(0);
    for (let j = 0; j < nReal; j += 1) obj2[j] = c2[j];
    for (let i = 0; i < m2; i += 1) {
      const cb = c2[basis2[i]];
      if (cb === 0) continue;
      const row = activeRows[i];
      for (let j = 0; j <= nReal; j += 1) {
        obj2[j] -= cb * row[j];
      }
    }
    activeRows.push(obj2);

    const p2 = runSimplexPhase(activeRows, basis2, m2, nReal, 2500);
    const wRaw = new Array(nAssets).fill(0);
    for (let i = 0; i < m2; i += 1) {
      const vIdx = basis2[i];
      if (vIdx >= 0 && vIdx < nAssets) {
        wRaw[vIdx] = activeRows[i][nReal];
      }
    }

    const wClipped = wRaw.map((v) => clamp(v, 0, effCap));
    const wSum = sumVec(wClipped);
    const weights = wSum > 1e-12 ? wClipped.map((v) => v / wSum) : new Array(nAssets).fill(1 / nAssets);
    const portR = matVec(retMatrix, weights);
    let tsmad = 0;
    for (let s = 0; s < nScen; s += 1) tsmad += pi[s] * Math.max(0, targetTau - portR[s]);
    return {
      weights,
      expReturn: dot(mu, weights),
      tsmad,
      ok: Boolean(p2.ok),
    };
  }

  function maxFeasibleReturn(mu, wMax) {
    const n = mu.length;
    const effCap = Math.max(wMax, 1.0 / n + 1e-4);
    const order = mu.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v);
    let rem = 1.0;
    let total = 0.0;
    for (let k = 0; k < n && rem > 0; k += 1) {
      const alloc = Math.min(effCap, rem);
      total += alloc * order[k].v;
      rem -= alloc;
    }
    return total;
  }

  function buildTsmadFrontierAndBest(retMatrix, probs, targetTau, wMax) {
    const pSum = sumVec(probs) || 1;
    const pi = probs.map((v) => v / pSum);
    const mu = vecMat(pi, retMatrix);

    const minRes = solveTargetSemiMAD(retMatrix, pi, targetTau, wMax, null);
    const rMin = minRes.expReturn;
    const smMin = minRes.tsmad;
    const rMax = maxFeasibleReturn(mu, wMax);

    const frontier = [{
      exp_return_pct: roundTo(rMin * 100.0, 2),
      tsmad_pct: roundTo(smMin * 100.0, 2),
    }];
    const candidates = [{
      score: (rMin - targetTau) / Math.max(smMin, 0.0025),
      weights: minRes.weights,
    }];
    let allOk = minRes.ok;

    if (rMax > rMin + 1e-4) {
      const steps = 13;
      for (let k = 1; k <= steps; k += 1) {
        const rReq = rMin + (k / steps) * (rMax - rMin) - (k === steps ? 1e-9 : 0);
        const res = solveTargetSemiMAD(retMatrix, pi, targetTau, wMax, rReq);
        if (!res.ok) allOk = false;
        const score = (res.expReturn - targetTau) / Math.max(res.tsmad, 0.0025);
        candidates.push({ score, weights: res.weights });
        frontier.push({
          exp_return_pct: roundTo(res.expReturn * 100.0, 2),
          tsmad_pct: roundTo(res.tsmad * 100.0, 2),
        });
      }
    }

    let best = candidates[0];
    for (let i = 1; i < candidates.length; i += 1) {
      if (candidates[i].score > best.score) best = candidates[i];
    }
    return { weights: best.weights, frontier, ok: allOk };
  }

  /**
   * Black–Litterman exato com calibração diagonal de Omega via Idzorek (2004).
   * Otimização restrita long-only (0 <= w_i <= effCap, sum w_i = 1) via FISTA
   * com reinício adaptativo e projeção exata no capped simplex.
   */
  function solveBlackLittermanIdzorek(cov, wMkt, qTotalViews, confidences, riskFree, delta, tauBl, wMax) {
    const n = cov.length;
    const wSum = sumVec(wMkt) || 1;
    const wMktN = wMkt.map((v) => v / wSum);
    const covWmkt = matVec(cov, wMktN);
    const piEq = covWmkt.map((v) => delta * v);
    const qExcess = qTotalViews.map((v) => v - riskFree);
    const cSafe = confidences.map((c) => clamp(c, 0.001, 0.999));

    const tauSigma = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (__, j) => tauBl * cov[i][j] + (i === j ? 1e-10 : 0)),
    );

    const omegaDiag = new Array(n);
    const omegaInvDiag = new Array(n);
    for (let k = 0; k < n; k += 1) {
      const viewVar = tauSigma[k][k]; // P = I_N => p_k^T (tau*Sigma) p_k = diag[k]
      omegaDiag[k] = Math.max(1e-10, ((1.0 - cSafe[k]) / cSafe[k]) * viewVar);
      omegaInvDiag[k] = 1.0 / omegaDiag[k];
    }

    const tauSigmaInv = invertMatrix(tauSigma);
    const precision = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (__, j) => tauSigmaInv[i][j] + (i === j ? omegaInvDiag[i] : 0)),
    );
    const tauInvPi = matVec(tauSigmaInv, piEq);
    const rhs = tauInvPi.map((v, i) => v + omegaInvDiag[i] * qExcess[i]);
    const muBlExcess = solveLinear(precision, rhs);
    const postVarMu = invertMatrix(precision);

    const sigmaBl = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (__, j) => 0.5 * ((cov[i][j] + postVarMu[i][j]) + (cov[j][i] + postVarMu[j][i]))),
    );

    // Resolve min_w (-mu_bl^T w + (delta/2) w^T Sigma_bl w) via FISTA no capped simplex
    const effCap = Math.max(wMax, 1.0 / n + 1e-4);
    const H = sigmaBl.map((row) => row.map((v) => delta * v));
    const step = 1.0 / estimateLipschitz(H);

    let w = projectCappedSimplex(wMktN, effCap);
    let y = w.slice();
    let t = 1.0;

    for (let it = 0; it < 700; it += 1) {
      const Hy = matVec(H, y);
      const stepVec = new Array(n);
      for (let i = 0; i < n; i += 1) {
        const g = -muBlExcess[i] + Hy[i];
        stepVec[i] = y[i] - step * g;
      }
      const wNext = projectCappedSimplex(stepVec, effCap);

      let maxDiff = 0;
      let restartDot = 0;
      for (let i = 0; i < n; i += 1) {
        const dw = wNext[i] - w[i];
        if (Math.abs(dw) > maxDiff) maxDiff = Math.abs(dw);
        restartDot += (y[i] - wNext[i]) * dw;
      }

      if (maxDiff < 1e-11) {
        w = wNext;
        break;
      }

      if (restartDot > 0) {
        t = 1.0;
        y = wNext.slice();
      } else {
        const tNext = 0.5 * (1.0 + Math.sqrt(1.0 + 4.0 * t * t));
        const beta = (t - 1.0) / tNext;
        for (let i = 0; i < n; i += 1) {
          y[i] = wNext[i] + beta * (wNext[i] - w[i]);
        }
        t = tNext;
      }
      w = wNext;
    }

    const wClipped = w.map((v) => clamp(v, 0, effCap));
    const wFinalSum = sumVec(wClipped);
    const wFinal = wFinalSum > 1e-12 ? wClipped.map((v) => v / wFinalSum) : wMktN.slice();

    return {
      weights: wFinal,
      piTotal: piEq.map((v) => riskFree + v),
      qTotal: qTotalViews.slice(),
      muBlTotal: muBlExcess.map((v) => riskFree + v),
      muBlExcess,
      sigmaBl,
      omegaStd: omegaDiag.map((v) => Math.sqrt(v)),
      confidences: cSafe,
    };
  }

  function portfolioStats(weights, retMatrix, probs, cov, muTotal, riskFree, targetTau) {
    const pSum = sumVec(probs) || 1;
    const pi = probs.map((v) => v / pSum);
    const portScen = matVec(retMatrix, weights);
    const expRetScen = dot(pi, portScen);
    const expRetMu = dot(muTotal, weights);
    const covW = matVec(cov, weights);
    const vol = Math.sqrt(Math.max(1e-10, dot(weights, covW)));
    let tsmad = 0;
    let probBeat = 0;
    let minS = Infinity;
    let maxS = -Infinity;
    for (let s = 0; s < portScen.length; s += 1) {
      const r = portScen[s];
      if (r < minS) minS = r;
      if (r > maxS) maxS = r;
      tsmad += pi[s] * Math.max(0, targetTau - r);
      if (r >= targetTau) probBeat += pi[s];
    }
    const sharpe = vol > 1e-6 ? (expRetMu - riskFree) / vol : 0;
    return {
      exp_return_pct: roundTo(expRetScen * 100.0, 2),
      exp_return_bl_pct: roundTo(expRetMu * 100.0, 2),
      volatility_pct: roundTo(vol * 100.0, 2),
      sharpe: roundTo(sharpe, 2),
      target_semi_mad_pct: roundTo(tsmad * 100.0, 2),
      worst_scenario_pct: roundTo(minS * 100.0, 2),
      best_scenario_pct: roundTo(maxS * 100.0, 2),
      prob_beat_target_pct: roundTo(probBeat * 100.0, 1),
    };
  }

  function scenarioWeightsForMode(mode, regProbs) {
    const pP = regProbs.pessimista ?? 0.24;
    const pB = regProbs.base ?? 0.55;
    const pO = regProbs.otimista ?? 0.21;
    if (mode === 'regra') {
      return { regra_pess: pP, regra_base: pB, regra_opt: pO };
    }
    if (mode === 'ml_bvar') {
      return {
        ml_pess: 0.10, ml_mid: 0.30, ml_opt: 0.10,
        bvar_pess: 0.10, bvar_mid: 0.30, bvar_opt: 0.10,
      };
    }
    return {
      regra_pess: 0.50 * pP, regra_base: 0.50 * pB, regra_opt: 0.50 * pO,
      ml_pess: 0.05, ml_mid: 0.15, ml_opt: 0.05,
      bvar_pess: 0.05, bvar_mid: 0.15, bvar_opt: 0.05,
    };
  }

  function computeAutoConfidence(fullRetMatrix, scenOrder, scenarioMode, regProbs, vols) {
    const byId = {};
    scenOrder.forEach((sc, idx) => { byId[sc] = fullRetMatrix[idx]; });
    let centers;
    let baseC;
    if (scenarioMode === 'regra') {
      centers = [byId.regra_pess, byId.regra_base, byId.regra_opt];
      baseC = 0.65;
    } else if (scenarioMode === 'ml_bvar') {
      centers = [byId.ml_mid, byId.bvar_mid];
      baseC = 0.68;
    } else {
      const n = vols.length;
      const pP = regProbs.pessimista ?? 0.24;
      const pB = regProbs.base ?? 0.55;
      const pO = regProbs.otimista ?? 0.21;
      const regMean = new Array(n);
      for (let j = 0; j < n; j += 1) {
        regMean[j] = pP * byId.regra_pess[j] + pB * byId.regra_base[j] + pO * byId.regra_opt[j];
      }
      centers = [regMean, byId.ml_mid, byId.bvar_mid];
      baseC = 0.72;
    }
    const disagree = stdCols(centers);
    return vols.map((v, i) => clamp(baseC / (1.0 + disagree[i] / Math.max(0.45 * v, 0.01)), 0.12, 0.88));
  }

  /**
   * Ajusta um fator multiplicativo s > 0 sobre o perfil calibrado autoConf
   * de forma que mean(clip(autoConf * s, 0.01, 0.99)) == targetAvg.
   * Preserva o formato relativo (ativos com maior consenso entre modelos mantêm maior confiança).
   */
  function calibrateConfidenceVector(autoConf, targetAvg) {
    const tgt = clamp(targetAvg, 0.01, 0.99);
    const meanScaled = (s) => {
      let acc = 0;
      for (let i = 0; i < autoConf.length; i += 1) {
        acc += clamp(autoConf[i] * s, 0.01, 0.99);
      }
      return acc / autoConf.length;
    };
    let lo = 0.01;
    let hi = 25.0;
    for (let it = 0; it < 48; it += 1) {
      const mid = 0.5 * (lo + hi);
      if (meanScaled(mid) < tgt) lo = mid;
      else hi = mid;
      if (hi - lo < 1e-6) break;
    }
    const sStar = 0.5 * (lo + hi);
    return autoConf.map((c) => clamp(c * sStar, 0.01, 0.99));
  }

  function extractInputs(data) {
    const meta = (data && data.meta) || {};
    const assets = (data && data.assets) || [];
    const assetScen = (data && data.asset_scenarios) || [];
    const raw = data && data.inputs;

    if (raw && Array.isArray(raw.cov) && Array.isArray(raw.ret_matrix) && Array.isArray(raw.w_mkt)) {
      const vols = raw.cov.map((row, i) => Math.sqrt(Math.max(row[i], 1e-8)));
      return {
        source: 'inputs',
        tickers: raw.tickers.slice(),
        assets,
        w_mkt: raw.w_mkt.slice(),
        cov: raw.cov.map((r) => r.slice()),
        vols,
        risk_free: Number(raw.risk_free),
        delta: Number(raw.delta ?? meta.delta_risk_aversion ?? 2.5),
        tau_bl: Number(raw.tau_bl ?? meta.tau_bl ?? 0.05),
        scen_order: (raw.scen_order || SCEN_ORDER_DEFAULT).slice(),
        scen_labels: raw.scen_labels || SCEN_LABELS_DEFAULT,
        scen_sources: raw.scen_sources || SCEN_SOURCES_DEFAULT,
        ret_matrix: raw.ret_matrix.map((r) => r.slice()),
        regra_probs: raw.regra_probs || { pessimista: 0.24, base: 0.55, otimista: 0.21 },
        target_values: raw.target_values || {
          selic: Math.max(0.02, Number(meta.selic_0_pct ?? 12) / 100),
          ipca: Math.max(0.005, Number(meta.ipca_0_pct ?? 4.5) / 100),
          nominal_0: 0.0,
        },
        cap_values: raw.cap_values || { diversificado: 0.35, flexivel: 0.60 },
      };
    }

    // Fallback elegante para portfolio.json legado (sem chave "inputs")
    const tickers = assets.map((a) => a.ticker);
    const n = tickers.length;
    if (!n || !assetScen.length) return null;

    const byTkScen = Object.fromEntries(assetScen.map((a) => [a.ticker, a]));
    const vols = tickers.map((tk) => Math.max(Number((byTkScen[tk] && byTkScen[tk].vol_pct) ?? 10) / 100, 0.005));
    const corrObj = (data && data.correlation) || { tickers: [], matrix: [] };
    const corrIdx = Object.fromEntries((corrObj.tickers || []).map((tk, i) => [tk, i]));
    const cov = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (__, j) => {
        const ci = corrIdx[tickers[i]];
        const cj = corrIdx[tickers[j]];
        const cVal = (ci !== undefined && cj !== undefined && corrObj.matrix[ci])
          ? Number(corrObj.matrix[ci][cj])
          : (i === j ? 1.0 : 0.2);
        return cVal * vols[i] * vols[j] + (i === j ? 1e-6 : 0);
      }),
    );

    const wRaw = assets.map((a) => Number(a.mkt_weight_pct ?? (100 / n)) / 100);
    const wSum = sumVec(wRaw) || 1;
    const wMkt = wRaw.map((v) => v / wSum);

    const retMatrix = SCEN_ORDER_DEFAULT.map((sc) =>
      tickers.map((tk) => Number((byTkScen[tk] && byTkScen[tk][sc]) ?? 0) / 100),
    );
    const rp = meta.regra_probs || { pessimista: 24, base: 55, otimista: 21 };
    const rpSum = (rp.pessimista || 0) + (rp.base || 0) + (rp.otimista || 0) || 100;
    const regraProbs = {
      pessimista: (rp.pessimista || 24) / rpSum,
      base: (rp.base || 55) / rpSum,
      otimista: (rp.otimista || 21) / rpSum,
    };

    return {
      source: 'reconstructed',
      tickers,
      assets,
      w_mkt: wMkt,
      cov,
      vols,
      risk_free: Math.max(0.02, Number(meta.risk_free_pct ?? meta.selic_0_pct ?? 12) / 100),
      delta: Number(meta.delta_risk_aversion ?? 2.5),
      tau_bl: Number(meta.tau_bl ?? 0.05),
      scen_order: SCEN_ORDER_DEFAULT.slice(),
      scen_labels: SCEN_LABELS_DEFAULT,
      scen_sources: SCEN_SOURCES_DEFAULT,
      ret_matrix: retMatrix,
      regra_probs: regraProbs,
      target_values: {
        selic: Math.max(0.02, Number(meta.selic_0_pct ?? 12) / 100),
        ipca: Math.max(0.005, Number(meta.ipca_0_pct ?? 4.5) / 100),
        nominal_0: 0.0,
      },
      cap_values: { diversificado: 0.35, flexivel: 0.60 },
    };
  }

  function computeConfig(inputs, params) {
    const t0 = nowMs();
    const {
      scenarioMode = 'combinado',
      targetTau,
      wMax,
      confMode = 'calibrada',
      confAvg = null,
    } = params;

    const tickers = inputs.tickers;
    const n = tickers.length;
    const wDict = scenarioWeightsForMode(scenarioMode, inputs.regra_probs);
    const activeIndices = [];
    const activeScens = [];
    const activeProbsRaw = [];
    inputs.scen_order.forEach((sc, idx) => {
      const w = wDict[sc] || 0;
      if (w > 0) {
        activeIndices.push(idx);
        activeScens.push(sc);
        activeProbsRaw.push(w);
      }
    });
    const pSum = sumVec(activeProbsRaw) || 1;
    const pVec = activeProbsRaw.map((v) => v / pSum);
    const rMat = activeIndices.map((idx) => inputs.ret_matrix[idx]);
    const qViews = vecMat(pVec, rMat);

    const scenarioMatrix = {
      tickers: tickers.slice(),
      rows: activeScens.map((sc, idx) => ({
        scenario_id: sc,
        label: inputs.scen_labels[sc] || sc,
        source: inputs.scen_sources[sc] || sc,
        prob_pct: roundTo(pVec[idx] * 100.0, 2),
        returns_pct: Object.fromEntries(tickers.map((tk, j) => [tk, roundTo(rMat[idx][j] * 100.0, 2)])),
      })),
      expected_pct: Object.fromEntries(tickers.map((tk, j) => [tk, roundTo(qViews[j] * 100.0, 2)])),
    };

    const autoConf = computeAutoConfidence(
      inputs.ret_matrix,
      inputs.scen_order,
      scenarioMode,
      inputs.regra_probs,
      inputs.vols,
    );

    let confVec;
    if (confMode === 'custom' && confAvg !== null && Number.isFinite(confAvg)) {
      confVec = calibrateConfidenceVector(autoConf, confAvg);
    } else if (confMode === 'baixa') {
      confVec = new Array(n).fill(0.25);
    } else if (confMode === 'alta') {
      confVec = new Array(n).fill(0.85);
    } else {
      confVec = autoConf;
    }

    const minCap = 1.0 / n + 1e-4;
    const effWMax = clamp(Number.isFinite(wMax) ? wMax : 0.35, minCap, 1.0);
    const effTau = Number.isFinite(targetTau) ? targetTau : inputs.risk_free;

    const tsmadRes = buildTsmadFrontierAndBest(rMat, pVec, effTau, effWMax);
    const uniquePts = new Set(tsmadRes.frontier.map((pt) => `${pt.tsmad_pct}|${pt.exp_return_pct}`));
    const frontierDegenerate = uniquePts.size <= 1;

    const assetPoints = tickers.map((tk, i) => {
      let sm = 0;
      for (let s = 0; s < rMat.length; s += 1) {
        sm += pVec[s] * Math.max(0, effTau - rMat[s][i]);
      }
      return {
        ticker: tk,
        exp_return_pct: roundTo(qViews[i] * 100.0, 2),
        tsmad_pct: roundTo(sm * 100.0, 2),
      };
    });

    const bl = solveBlackLittermanIdzorek(
      inputs.cov,
      inputs.w_mkt,
      qViews,
      confVec,
      inputs.risk_free,
      inputs.delta,
      inputs.tau_bl,
      effWMax,
    );

    const wTsmad = tsmadRes.weights;
    const wBl = bl.weights;
    const wConsRaw = wTsmad.map((v, i) => 0.5 * v + 0.5 * wBl[i]);
    const wConsSum = sumVec(wConsRaw) || 1;
    const wCons = wConsRaw.map((v) => v / wConsSum);

    const muBl = bl.muBlTotal;
    const assetsByTk = Object.fromEntries((inputs.assets || []).map((a) => [a.ticker, a]));

    const cfg = {
      engine: 'js',
      simplex_ok: tsmadRes.ok,
      elapsed_ms: roundTo(nowMs() - t0, 2),
      target_pct: roundTo(effTau * 100.0, 2),
      w_max_pct: roundTo(effWMax * 100.0, 1),
      avg_confidence_pct: roundTo(meanVec(bl.confidences) * 100.0, 1),
      auto_avg_confidence_pct: roundTo(meanVec(autoConf) * 100.0, 1),
      frontier: tsmadRes.frontier,
      frontier_degenerate: frontierDegenerate,
      asset_points: assetPoints,
      scenario_matrix: scenarioMatrix,
      portfolios: {
        tsmad: portfolioStats(wTsmad, rMat, pVec, inputs.cov, muBl, inputs.risk_free, effTau),
        bl: portfolioStats(wBl, rMat, pVec, inputs.cov, muBl, inputs.risk_free, effTau),
        consenso: portfolioStats(wCons, rMat, pVec, inputs.cov, muBl, inputs.risk_free, effTau),
        mercado: portfolioStats(inputs.w_mkt, rMat, pVec, inputs.cov, muBl, inputs.risk_free, effTau),
      },
      allocations: tickers.map((tk, i) => {
        const metaA = assetsByTk[tk] || {};
        return {
          ticker: tk,
          asset_class: metaA.asset_class || '—',
          tsmad_pct: roundTo(wTsmad[i] * 100.0, 2),
          bl_pct: roundTo(wBl[i] * 100.0, 2),
          consenso_pct: roundTo(wCons[i] * 100.0, 2),
          mercado_pct: roundTo(inputs.w_mkt[i] * 100.0, 2),
          pi_pct: roundTo(bl.piTotal[i] * 100.0, 2),
          q_pct: roundTo(bl.qTotal[i] * 100.0, 2),
          mu_bl_pct: roundTo(bl.muBlTotal[i] * 100.0, 2),
          conf_pct: roundTo(bl.confidences[i] * 100.0, 1),
          omega_std_pct: roundTo(bl.omegaStd[i] * 100.0, 2),
          vol_pct: roundTo(inputs.vols[i] * 100.0, 2),
          proxy_note: metaA.proxy_note || '',
        };
      }),
    };
    return cfg;
  }

  window.BRMMPortfolioEngine = {
    extractInputs,
    computeConfig,
    computeAutoConfidence,
    calibrateConfidenceVector,
    solveTargetSemiMAD,
    buildTsmadFrontierAndBest,
    solveBlackLittermanIdzorek,
    projectCappedSimplex,
    solveLinear,
    invertMatrix,
  };
})();
