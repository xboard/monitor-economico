/**
 * Motor quantitativo client-side (JS puro, zero dependências externas e zero Node.js)
 * para otimização Target Semi-MAD (Two-Phase Simplex) e Black–Litterman com Idzorek
 * (álgebra linear N×N + FISTA com projeção exata no capped simplex).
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

  const RF_TAX_RATE_1Y = 0.175;

  const TAX_NOTE_ETF_RF = '15% IR na fonte sobre ganho (ETF RF PMRC > 720d, sem come-cotas).';
  const TAX_NOTE_ETF_RV = '15% IR sobre ganho líquido na venda (ETF B3 sem isenção de R$ 20 mil).';
  const TAX_NOTE_FII = 'Isento de IR PF nos rendimentos (FII); eventual ganho de capital na venda tributado em 20%.';
  const TAX_NOTE_FI_INFRA = 'Isento de IR PF (FI-Infra Lei 12.431 — rendimentos e ganho de capital).';

  const ASSET_TAX_DEFAULTS = {
    LFTB11: 0.15,
    LFIN11: 0.15,
    DEBB11: 0.15,
    KNCR11: 0.0,
    KDIF11: 0.0,
    JURO11: 0.0,
    IRFM11: 0.15,
    B5P211: 0.15,
    IMAB11: 0.15,
    IB5M11: 0.15,
    BOVA11: 0.15,
    SMAL11: 0.15,
    DIVO11: 0.15,
    NDIV11: 0.15,
    USDB11: 0.15,
    WRLD11: 0.15,
    IVVB11: 0.15,
    NASD11: 0.15,
    GOLD11: 0.15,
    CMDB11: 0.15,
    AGRI11: 0.15,
    HASH11: 0.15,
  };

  const ASSET_TAX_NOTES_DEFAULT = {
    LFTB11: TAX_NOTE_ETF_RF,
    LFIN11: TAX_NOTE_ETF_RF,
    DEBB11: TAX_NOTE_ETF_RF,
    KNCR11: TAX_NOTE_FII,
    KDIF11: TAX_NOTE_FI_INFRA,
    JURO11: TAX_NOTE_FI_INFRA,
    IRFM11: TAX_NOTE_ETF_RF,
    B5P211: TAX_NOTE_ETF_RF,
    IMAB11: TAX_NOTE_ETF_RF,
    IB5M11: TAX_NOTE_ETF_RF,
    BOVA11: TAX_NOTE_ETF_RV,
    SMAL11: TAX_NOTE_ETF_RV,
    DIVO11: TAX_NOTE_ETF_RV,
    NDIV11: TAX_NOTE_ETF_RV,
    USDB11: TAX_NOTE_ETF_RV,
    WRLD11: TAX_NOTE_ETF_RV,
    IVVB11: TAX_NOTE_ETF_RV,
    NASD11: TAX_NOTE_ETF_RV,
    GOLD11: TAX_NOTE_ETF_RV,
    CMDB11: TAX_NOTE_ETF_RV,
    AGRI11: TAX_NOTE_ETF_RV,
    HASH11: TAX_NOTE_ETF_RV,
  };

  function applyPfTax(ret, taxRate) {
    if (ret > 0 && taxRate > 0) return ret * (1.0 - taxRate);
    return ret;
  }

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
    const nzCols = [];
    for (let j = 0; j <= totalCols; j += 1) {
      const val = pivRow[j] * invPiv;
      pivRow[j] = val;
      if (val !== 0) nzCols.push(j);
    }
    pivRow[col] = 1.0;
    const nzLen = nzCols.length;
    for (let i = 0; i <= m; i += 1) {
      if (i === row) continue;
      const r = tab[i];
      const f = r[col];
      if (f === 0) continue;
      for (let k = 0; k < nzLen; k += 1) {
        const j = nzCols[k];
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
  function solveTargetSemiMAD(retMatrix, probs, targetTau, wMax = 0.35, minReturn = null, customMu = null) {
    const nScen = retMatrix.length;
    const nAssets = nScen ? retMatrix[0].length : 0;
    const pSum = sumVec(probs) || 1;
    const pi = probs.map((v) => v / pSum);
    const mu = (Array.isArray(customMu) && customMu.length === nAssets)
      ? customMu.slice()
      : vecMat(pi, retMatrix);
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
    const p1 = runSimplexPhase(tab, basis, m, totalP1Cols, 3500);
    const p1Obj = -tab[m][totalP1Cols];

    if (!p1.ok || p1Obj > 1e-5) {
      // Fallback uniforme seguro se factibilidade falhar numericamente ou restrição for infactível
      const wFb = new Array(nAssets).fill(1 / nAssets);
      const portR = matVec(retMatrix, wFb);
      let smFb = 0;
      for (let s = 0; s < nScen; s += 1) smFb += pi[s] * Math.max(0, targetTau - portR[s]);
      return {
        weights: wFb,
        expReturn: dot(mu, wFb),
        tsmad: smFb,
        ok: false,
        reason: p1Obj > 1e-5 ? 'infeasible' : (p1.reason || 'phase1_failed'),
      };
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

    const p2 = runSimplexPhase(activeRows, basis2, m2, nReal, 3500);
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
      reason: p2.ok ? null : (p2.reason || 'phase2_failed'),
    };
  }

  /**
   * Maximiza retorno esperado sujeito a teto de Target Semi-MAD via Programação Linear:
   *   max  mu^T w - tieEps * sum_s pi_s * d_s   (min -mu^T w + tieEps * sum_s pi_s * d_s)
   *   s.a. R_s w + d_s - e_s = targetTau
   *        sum_s pi_s * d_s + s_mad = maxTsmad
   *        sum_i w_i = 1
   *        0 <= w_i <= effCap,  d_s, e_s, s_mad >= 0
   */
  function solveMaxReturnGivenTsmad(retMatrix, probs, targetTau, maxTsmad, wMax = 1.0, customMu = null) {
    const nScen = retMatrix.length;
    const nAssets = nScen ? retMatrix[0].length : 0;
    if (!nScen || !nAssets) {
      return { weights: [], expReturn: 0, tsmad: 0, ok: false, reason: 'empty' };
    }
    const pSum = sumVec(probs) || 1;
    const pi = probs.map((v) => v / pSum);
    const mu = (Array.isArray(customMu) && customMu.length === nAssets)
      ? customMu.slice()
      : vecMat(pi, retMatrix);
    const effCap = Math.max(wMax, 1.0 / nAssets + 1e-4);
    const tieEps = 1e-4;
    const capMad = Math.max(0, Number(maxTsmad));

    // Ordem das variáveis reais:
    //   [0..N-1]: w_i
    //   [N..N+S-1]: d_s
    //   [N+S..N+2S-1]: e_s
    //   [N+2S]: s_mad (folga sum pi_s d_s + s_mad = capMad)
    //   [N+2S+1..N+2S+N]: u_i (folga w_i + u_i = effCap)
    const sMadIdx = nAssets + 2 * nScen;
    const slackStart = sMadIdx + 1;
    const nReal = slackStart + nAssets;

    const rows = [];
    const artCols = [];
    const initBasis = [];

    // 1) Restrições de cenário: R_s w + d_s - e_s = targetTau
    for (let s = 0; s < nScen; s += 1) {
      const r = new Array(nReal).fill(0);
      const isNeg = targetTau < 0;
      const sign = isNeg ? -1 : 1;
      for (let i = 0; i < nAssets; i += 1) r[i] = sign * retMatrix[s][i];
      r[nAssets + s] = sign * 1.0;
      r[nAssets + nScen + s] = sign * -1.0;
      rows.push({ coeffs: r, rhs: Math.abs(targetTau) });
      if (isNeg) {
        initBasis.push(nAssets + nScen + s);
      } else {
        artCols.push(rows.length - 1);
        initBasis.push(-1);
      }
    }

    // 2) Teto de TS-MAD: sum_s pi_s d_s + s_mad = capMad
    {
      const r = new Array(nReal).fill(0);
      for (let s = 0; s < nScen; s += 1) r[nAssets + s] = pi[s];
      r[sMadIdx] = 1.0;
      rows.push({ coeffs: r, rhs: capMad });
      initBasis.push(sMadIdx);
    }

    // 3) Soma dos pesos: sum w_i = 1
    {
      const r = new Array(nReal).fill(0);
      for (let i = 0; i < nAssets; i += 1) r[i] = 1.0;
      rows.push({ coeffs: r, rhs: 1.0 });
      artCols.push(rows.length - 1);
      initBasis.push(-1);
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

    for (let k = 0; k < nArt; k += 1) {
      const rowIdx = artCols[k];
      for (let j = 0; j <= totalP1Cols; j += 1) {
        tab[m][j] -= tab[rowIdx][j];
      }
    }

    const p1 = runSimplexPhase(tab, basis, m, totalP1Cols, 3500);
    const p1Obj = -tab[m][totalP1Cols];

    if (!p1.ok || p1Obj > 1e-5) {
      const minRes = solveTargetSemiMAD(retMatrix, pi, targetTau, effCap, null, mu);
      return {
        weights: minRes.weights,
        expReturn: minRes.expReturn,
        tsmad: minRes.tsmad,
        minFeasibleTsmad: minRes.tsmad,
        ok: false,
        reason: p1Obj > 1e-5 ? 'infeasible' : (p1.reason || 'phase1_failed'),
      };
    }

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
        if (!swapped) basis[i] = -1;
      }
    }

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
    for (let i = 0; i < nAssets; i += 1) c2[i] = -mu[i];
    for (let s = 0; s < nScen; s += 1) c2[nAssets + s] = tieEps * pi[s];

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

    const p2 = runSimplexPhase(activeRows, basis2, m2, nReal, 3500);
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
      reason: p2.ok ? null : (p2.reason || 'phase2_failed'),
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
    if (mode === 'regra_pess' || mode === 'regra_base' || mode === 'regra_opt') {
      return { [mode]: 1.0 };
    }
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
    if (scenarioMode === 'regra' || scenarioMode === 'regra_pess' || scenarioMode === 'regra_base' || scenarioMode === 'regra_opt') {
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
    const assetsByTk = Object.fromEntries(assets.map((a) => [a.ticker, a]));

    const buildTaxRates = (tickers, rawRates) => tickers.map((tk, i) => {
      if (Array.isArray(rawRates) && Number.isFinite(Number(rawRates[i]))) return Number(rawRates[i]);
      const a = assetsByTk[tk];
      if (a && Number.isFinite(Number(a.tax_rate_ir_pct))) return Number(a.tax_rate_ir_pct) / 100.0;
      return Object.prototype.hasOwnProperty.call(ASSET_TAX_DEFAULTS, tk) ? ASSET_TAX_DEFAULTS[tk] : 0.15;
    });

    const buildTaxNotes = (tickers, rawNotes) => {
      const out = {};
      tickers.forEach((tk) => {
        const a = assetsByTk[tk];
        out[tk] = (rawNotes && rawNotes[tk]) || (a && a.tax_note_pt) || ASSET_TAX_NOTES_DEFAULT[tk] || TAX_NOTE_ETF_RV;
      });
      return out;
    };

    const buildNetMatrix = (grossMat, taxRates) => grossMat.map((row) =>
      row.map((val, j) => applyPfTax(val, taxRates[j])),
    );

    if (raw && Array.isArray(raw.cov) && Array.isArray(raw.ret_matrix) && Array.isArray(raw.w_mkt)) {
      const tickers = raw.tickers.slice();
      const vols = raw.cov.map((row, i) => Math.sqrt(Math.max(row[i], 1e-8)));
      const riskFree = Number(raw.risk_free);
      const taxRfRate = Number.isFinite(Number(raw.tax_rf_rate)) ? Number(raw.tax_rf_rate) : RF_TAX_RATE_1Y;
      const taxRates = buildTaxRates(tickers, raw.tax_rates);
      const taxNotes = buildTaxNotes(tickers, raw.tax_notes);
      const retMatrix = raw.ret_matrix.map((r) => r.slice());
      const retMatrixNet = Array.isArray(raw.ret_matrix_net)
        ? raw.ret_matrix_net.map((r) => r.slice())
        : buildNetMatrix(retMatrix, taxRates);
      const targetValues = raw.target_values || {
        selic: Math.max(0.02, Number(meta.selic_0_pct ?? 12) / 100),
        ipca: Math.max(0.005, Number(meta.ipca_0_pct ?? 4.5) / 100),
        nominal_0: 0.0,
      };
      const targetValuesNet = raw.target_values_net || {
        selic: targetValues.selic * (1.0 - taxRfRate),
        ipca: targetValues.ipca,
        nominal_0: 0.0,
      };
      const riskFreeNet = Number.isFinite(Number(raw.risk_free_net))
        ? Number(raw.risk_free_net)
        : riskFree * (1.0 - taxRfRate);

      return {
        source: 'inputs',
        tickers,
        assets,
        w_mkt: raw.w_mkt.slice(),
        cov: raw.cov.map((r) => r.slice()),
        vols,
        risk_free: riskFree,
        risk_free_net: riskFreeNet,
        tax_rf_rate: taxRfRate,
        tax_rates: taxRates,
        tax_notes: taxNotes,
        delta: Number(raw.delta ?? meta.delta_risk_aversion ?? 2.5),
        tau_bl: Number(raw.tau_bl ?? meta.tau_bl ?? 0.05),
        scen_order: (raw.scen_order || SCEN_ORDER_DEFAULT).slice(),
        scen_labels: raw.scen_labels || SCEN_LABELS_DEFAULT,
        scen_sources: raw.scen_sources || SCEN_SOURCES_DEFAULT,
        ret_matrix: retMatrix,
        ret_matrix_net: retMatrixNet,
        regra_probs: raw.regra_probs || { pessimista: 0.24, base: 0.55, otimista: 0.21 },
        target_values: targetValues,
        target_values_net: targetValuesNet,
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
    const taxRfRate = RF_TAX_RATE_1Y;
    const taxRates = buildTaxRates(tickers, null);
    const taxNotes = buildTaxNotes(tickers, null);
    const retMatrixNet = buildNetMatrix(retMatrix, taxRates);

    const rp = meta.regra_probs || { pessimista: 24, base: 55, otimista: 21 };
    const rpSum = (rp.pessimista || 0) + (rp.base || 0) + (rp.otimista || 0) || 100;
    const regraProbs = {
      pessimista: (rp.pessimista || 24) / rpSum,
      base: (rp.base || 55) / rpSum,
      otimista: (rp.otimista || 21) / rpSum,
    };
    const riskFree = Math.max(0.02, Number(meta.risk_free_pct ?? meta.selic_0_pct ?? 12) / 100);
    const selicTgt = Math.max(0.02, Number(meta.selic_0_pct ?? 12) / 100);
    const ipcaTgt = Math.max(0.005, Number(meta.ipca_0_pct ?? 4.5) / 100);

    return {
      source: 'reconstructed',
      tickers,
      assets,
      w_mkt: wMkt,
      cov,
      vols,
      risk_free: riskFree,
      risk_free_net: riskFree * (1.0 - taxRfRate),
      tax_rf_rate: taxRfRate,
      tax_rates: taxRates,
      tax_notes: taxNotes,
      delta: Number(meta.delta_risk_aversion ?? 2.5),
      tau_bl: Number(meta.tau_bl ?? 0.05),
      scen_order: SCEN_ORDER_DEFAULT.slice(),
      scen_labels: SCEN_LABELS_DEFAULT,
      scen_sources: SCEN_SOURCES_DEFAULT,
      ret_matrix: retMatrix,
      ret_matrix_net: retMatrixNet,
      regra_probs: regraProbs,
      target_values: {
        selic: selicTgt,
        ipca: ipcaTgt,
        nominal_0: 0.0,
      },
      target_values_net: {
        selic: selicTgt * (1.0 - taxRfRate),
        ipca: ipcaTgt,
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
      taxMode = 'bruto',
    } = params;

    const isNet = taxMode === 'liquido_ir';
    const activeFullRet = (isNet && Array.isArray(inputs.ret_matrix_net)) ? inputs.ret_matrix_net : inputs.ret_matrix;
    const activeRiskFree = (isNet && Number.isFinite(inputs.risk_free_net)) ? inputs.risk_free_net : inputs.risk_free;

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
    const rMat = activeIndices.map((idx) => activeFullRet[idx]);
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
      activeFullRet,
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
    const effTau = Number.isFinite(targetTau) ? targetTau : activeRiskFree;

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
      activeRiskFree,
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
      tax_mode: isNet ? 'liquido_ir' : 'bruto',
      risk_free_pct: roundTo(activeRiskFree * 100.0, 2),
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
        tsmad: portfolioStats(wTsmad, rMat, pVec, inputs.cov, muBl, activeRiskFree, effTau),
        bl: portfolioStats(wBl, rMat, pVec, inputs.cov, muBl, activeRiskFree, effTau),
        consenso: portfolioStats(wCons, rMat, pVec, inputs.cov, muBl, activeRiskFree, effTau),
        mercado: portfolioStats(inputs.w_mkt, rMat, pVec, inputs.cov, muBl, activeRiskFree, effTau),
      },
      allocations: tickers.map((tk, i) => {
        const metaA = assetsByTk[tk] || {};
        const taxRate = Array.isArray(inputs.tax_rates) ? inputs.tax_rates[i] : (ASSET_TAX_DEFAULTS[tk] ?? 0.15);
        const taxNote = (inputs.tax_notes && inputs.tax_notes[tk]) || metaA.tax_note_pt || ASSET_TAX_NOTES_DEFAULT[tk] || '';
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
          tax_rate_ir_pct: roundTo(taxRate * 100.0, 1),
          tax_note_pt: taxNote,
          proxy_note: metaA.proxy_note || '',
        };
      }),
    };
    return cfg;
  }

  const ASSET_FORMULA_INFO = {
    LFTB11: {
      method: 'Pós-fixado híbrido (Selic + NTN-B longa)',
      formula: 'clip(0,90 × r_selic + 0,10 × NTNB_ultra(dur=8,5; conv=95) − 0,19%; −15%; +45%)',
      defaultDur: 0.85,
      defaultConv: 20.0,
      defaultFeePct: 0.19,
    },
    LFIN11: {
      method: 'Carrego CDI + spread LF bancário',
      formula: 'clip(r_selic + 0,55% − 0,30% × Δcrédito − 0,20%; −10%; +40%)',
      defaultDur: 0.15,
      defaultConv: 0.5,
      defaultFeePct: 0.20,
    },
    DEBB11: {
      method: 'Carrego CDI + spread crédito privado',
      formula: 'clip(r_selic + 1,10% − 0,75% × Δcrédito − 0,60%; −18%; +45%)',
      defaultDur: 0.35,
      defaultConv: 2.0,
      defaultFeePct: 0.60,
    },
    KNCR11: {
      method: 'FII CRI CDI+ com sensibilidade a spread',
      formula: 'clip(r_selic + 2,00% − 1,60% × Δcrédito − 1,00%; −25%; +45%)',
      defaultDur: 0.40,
      defaultConv: 2.5,
      defaultFeePct: 1.00,
    },
    KDIF11: {
      method: 'FI-Infra IPCA+ (Duration + Convexidade + spread)',
      formula: '(1 + IPCA_t) × (1 + y_real_médio₀ + 1,20%) × MtM(dur=4,5; conv=26; Δy=Δy_real_m + 0,35%×Δcrédito) − 1 − 1,00%',
      defaultDur: 4.50,
      defaultConv: 26.0,
      defaultFeePct: 1.00,
    },
    JURO11: {
      method: 'FI-Infra IPCA+ (Duration + Convexidade + spread)',
      formula: '(1 + IPCA_t) × (1 + y_real_médio₀ + 1,30%) × MtM(dur=4,2; conv=24; Δy=Δy_real_m + 0,40%×Δcrédito) − 1 − 1,00%',
      defaultDur: 4.20,
      defaultConv: 24.0,
      defaultFeePct: 1.00,
    },
    IRFM11: {
      method: 'Prefixado nominal (Duration + Convexidade)',
      formula: '(1 + y_pré_médio₀) × MtM(dur=2,8; conv=12; Δy=Δy_pré_m) − 1 − 0,20%',
      defaultDur: 2.80,
      defaultConv: 12.0,
      defaultFeePct: 0.20,
    },
    B5P211: {
      method: 'IPCA+ curto (Duration + Convexidade)',
      formula: '(1 + IPCA_t) × (1 + y_real_curto₀) × MtM(dur=2,2; conv=7; Δy=Δy_real_s) − 1 − 0,20%',
      defaultDur: 2.20,
      defaultConv: 7.0,
      defaultFeePct: 0.20,
    },
    IMAB11: {
      method: 'IPCA+ intermediário/longo (Duration + Convexidade)',
      formula: '(1 + IPCA_t) × (1 + y_real_médio₀) × MtM(dur=6,5; conv=60; Δy=Δy_real_m) − 1 − 0,25%',
      defaultDur: 6.50,
      defaultConv: 60.0,
      defaultFeePct: 0.25,
    },
    IB5M11: {
      method: 'IPCA+ longo (Duration + Convexidade)',
      formula: '(1 + IPCA_t) × (1 + y_real_longo₀) × MtM(dur=9,2; conv=115; Δy=Δy_real_l) − 1 − 0,25%',
      defaultDur: 9.20,
      defaultConv: 115.0,
      defaultFeePct: 0.25,
    },
    BOVA11: {
      method: 'RV Brasil (Ibovespa direto)',
      formula: 'clip(r_bvsp − 0,10%; −60%; +85%)',
      defaultDur: 0.0,
      defaultConv: 0.0,
      defaultFeePct: 0.10,
    },
    SMAL11: {
      method: 'RV Brasil Small Caps (Beta + juro real + IBC-Br)',
      formula: 'clip(1,18 × r_bvsp − 1,80 × Δy_real_m + 0,65 × hiato_IBC − 0,50%; −65%; +100%)',
      defaultDur: 0.0,
      defaultConv: 0.0,
      defaultFeePct: 0.50,
    },
    DIVO11: {
      method: 'RV Brasil Dividendos (Beta Ibovespa + IBC-Br)',
      formula: 'clip(0,88 × r_bvsp + 1,20% + 0,20 × hiato_IBC − 0,50%; −55%; +85%)',
      defaultDur: 0.0,
      defaultConv: 0.0,
      defaultFeePct: 0.50,
    },
    NDIV11: {
      method: 'RV Brasil Dividendos (Beta Ibovespa + IBC-Br)',
      formula: 'clip(0,86 × r_bvsp + 1,00% + 0,20 × hiato_IBC − 0,50%; −55%; +85%)',
      defaultDur: 0.0,
      defaultConv: 0.0,
      defaultFeePct: 0.50,
    },
    USDB11: {
      method: 'Câmbio + juro curto EUA (Fed Funds / Treasury 2Y)',
      formula: 'clip((1 + r_fx) × (1 + us_rf₀) − 1 − 0,20%; −55%; +85%)',
      defaultDur: 0.0,
      defaultConv: 0.0,
      defaultFeePct: 0.20,
    },
    WRLD11: {
      method: 'RV Global em USD (scores externos) convertida para BRL',
      formula: '(1 + r_fx) × (1 + clip(7,50% + 1,4%·US_cresc + 1,2%·Dem_glob − 1,0%·US_infl − 6,8%·Δrisco_ext; −35%; +42%)) − 1 − 0,38%',
      defaultDur: 0.0,
      defaultConv: 0.0,
      defaultFeePct: 0.38,
    },
    IVVB11: {
      method: 'S&P 500 em USD (scores EUA/FCI) convertido para BRL',
      formula: '(1 + r_fx) × (1 + clip(8,00% + 1,8%·US_cresc − 1,2%·US_infl − 7,5%·Δrisco_ext; −35%; +45%)) − 1 − 0,23%',
      defaultDur: 0.0,
      defaultConv: 0.0,
      defaultFeePct: 0.23,
    },
    NASD11: {
      method: 'Nasdaq-100 em USD (scores EUA/FCI) convertido para BRL',
      formula: '(1 + r_fx) × (1 + clip(10,00% + 2,2%·US_cresc − 2,0%·US_infl − 10,0%·Δrisco_ext; −45%; +60%)) − 1 − 0,30%',
      defaultDur: 0.0,
      defaultConv: 0.0,
      defaultFeePct: 0.30,
    },
    GOLD11: {
      method: 'Ouro em USD (demanda ouro + inflação EUA + risk-off) em BRL',
      formula: '(1 + r_fx) × (1 + clip(5,50% + 1,8%·Dem_ouro + 1,4%·US_infl + 3,0%·max(0,Δrisco_ext); −25%; +45%)) − 1 − 0,30%',
      defaultDur: 0.0,
      defaultConv: 0.0,
      defaultFeePct: 0.30,
    },
    CMDB11: {
      method: 'Commodities globais em USD (demanda global + inflação EUA) em BRL',
      formula: '(1 + r_fx) × (1 + clip(5,50% + 2,4%·Dem_glob + 1,6%·US_infl − 4,2%·Δrisco_ext; −35%; +55%)) − 1 − 0,40%',
      defaultDur: 0.0,
      defaultConv: 0.0,
      defaultFeePct: 0.40,
    },
    AGRI11: {
      method: 'Agronegócio em USD (demanda agrária + inflação EUA) em BRL',
      formula: '(1 + r_fx) × (1 + clip(6,00% + 2,8%·Dem_agro + 1,2%·US_infl − 3,2%·Δrisco_ext; −35%; +55%)) − 1 − 0,50%',
      defaultDur: 0.0,
      defaultConv: 0.0,
      defaultFeePct: 0.50,
    },
    HASH11: {
      method: 'Cripto NCI em USD (liquidez FCI + risco global) em BRL',
      formula: '(1 + r_fx) × (1 + clip(14,00% − 4,5%·FCI_glob − 18,0%·Δrisco_ext; −65%; +95%)) − 1 − 1,30%',
      defaultDur: 0.0,
      defaultConv: 0.0,
      defaultFeePct: 1.30,
    },
  };

  function durationBondDetail(carryRate, deltaYield, durationMod, convexity, inflationPass, annualFee) {
    const mtmRaw = 1.0 - durationMod * deltaYield + 0.5 * convexity * (deltaYield * deltaYield);
    const mtm = clamp(mtmRaw, 0.45, 1.85);
    const gross = (1.0 + inflationPass) * (1.0 + carryRate) * mtm - 1.0;
    const netRaw = gross - annualFee;
    const ret = clamp(netRaw, -0.55, 0.85);
    return {
      carryRate,
      deltaYield,
      durationMod,
      convexity,
      inflationPass,
      annualFee,
      mtmRaw,
      mtm,
      mtmEffect: mtm - 1.0,
      gross,
      ret,
      clipped: Math.abs(mtm - mtmRaw) > 1e-9 || Math.abs(ret - netRaw) > 1e-9,
    };
  }

  function extractPricingInputs(data) {
    const meta = (data && data.meta) || {};
    const assets = (data && data.assets) || [];
    const pIn = data && data.pricing_inputs;
    const hasFullMacros = Boolean(pIn && pIn.initial_state && pIn.macro_scenarios && Object.keys(pIn.macro_scenarios).length);

    const initState = hasFullMacros
      ? Object.assign({}, pIn.initial_state)
      : {
          selic_0: Number(meta.selic_0_pct ?? meta.risk_free_pct ?? 13.0),
          ipca_0: Number(meta.ipca_0_pct ?? 4.5),
          ptax_0: Number(meta.ptax_0 ?? 5.5),
          bvsp_0: Number(meta.bvsp_0 ?? 125000),
          dbgg_0: Number(meta.dbgg_0_pct ?? 78.0),
          ibcbr_0: Number(meta.ibcbr_0 ?? 100.0),
          us_rf_0: 0.04,
          y_pre_short_0: Number(meta.selic_0_pct ?? 13.0) / 100.0 + 0.0015,
          y_pre_mid_0: Number(meta.y_pre_long_0_pct ?? 13.2) / 100.0,
          y_pre_long_0: Number(meta.y_pre_long_0_pct ?? 13.2) / 100.0,
          y_real_short_0: Number(meta.y_real_short_0_pct ?? 6.8) / 100.0,
          y_real_mid_0: Number(meta.y_real_mid_0_pct ?? meta.y_real_long_0_pct ?? 6.6) / 100.0,
          y_real_long_0: Number(meta.y_real_long_0_pct ?? 6.5) / 100.0,
          be_2y_0: Number(meta.be_2y_0_pct ?? meta.ipca_0_pct ?? 4.5),
          curve_pre_implied_d_selic_0: 0.0,
          us_growth_0: 0.0,
          us_infl_0: 0.0,
          global_dem_0: 0.0,
          gold_dem_0: 0.0,
          agri_dem_0: 0.0,
          global_fci_0: 0.0,
          us_rec_prob_0: Number(meta.us_rec_prob_0_pct ?? 25.0) / 100.0,
          embi_0: Number(meta.embi_0_bps ?? 220.0),
          embi_z_0: Number(meta.embi_z_0 ?? 0.0),
        };

    const specsSource = (pIn && Array.isArray(pIn.asset_specs) && pIn.asset_specs.length) ? pIn.asset_specs : assets;
    const assetSpecs = specsSource.map((a) => {
      const info = ASSET_FORMULA_INFO[a.ticker] || { method: 'Modelo estrutural', formula: '—', defaultDur: 0, defaultConv: 0, defaultFeePct: 0 };
      const defaultTax = Object.prototype.hasOwnProperty.call(ASSET_TAX_DEFAULTS, a.ticker) ? ASSET_TAX_DEFAULTS[a.ticker] : 0.15;
      return {
        ticker: a.ticker,
        label_pt: a.label_pt || a.ticker,
        asset_class: a.asset_class || '—',
        duration_mod: Number(a.duration_mod ?? info.defaultDur),
        convexity: Number(a.convexity ?? info.defaultConv),
        annual_fee_pct: Number(a.annual_fee_pct ?? info.defaultFeePct),
        default_vol_pct: Number(a.default_vol_pct ?? a.vol_pct ?? 0),
        tax_rate_ir_pct: Number(a.tax_rate_ir_pct ?? (defaultTax * 100.0)),
        tax_note_pt: a.tax_note_pt || ASSET_TAX_NOTES_DEFAULT[a.ticker] || TAX_NOTE_ETF_RV,
        proxy_note: a.proxy_note || '',
        method: info.method,
        formula: info.formula,
      };
    });

    return {
      horizon_du: (pIn && pIn.horizon_du) || 252,
      has_full_macros: hasFullMacros,
      initial_state: initState,
      macro_scenarios: hasFullMacros ? pIn.macro_scenarios : null,
      asset_specs: assetSpecs,
      scen_order: ((data && data.inputs && data.inputs.scen_order) || SCEN_ORDER_DEFAULT).slice(),
      scen_labels: (data && data.inputs && data.inputs.scen_labels) || SCEN_LABELS_DEFAULT,
      scen_sources: (data && data.inputs && data.inputs.scen_sources) || SCEN_SOURCES_DEFAULT,
    };
  }

  function computeMacroFactors(macroTarget, cur) {
    const selic0 = Number(cur.selic_0 ?? 13.0);
    const ipca0 = Number(cur.ipca_0 ?? 4.5);
    const ptax0 = Math.max(Number(cur.ptax_0 ?? 5.5), 0.1);
    const bvsp0 = Math.max(Number(cur.bvsp_0 ?? 125000), 1.0);
    const dbgg0 = Number(cur.dbgg_0 ?? 78.0);
    const ibcbr0 = Math.max(Number(cur.ibcbr_0 ?? 100.0), 1.0);
    const usRf = clamp(Number(cur.us_rf_0 ?? 0.04), 0.005, 0.08);
    const be2y0 = Number.isFinite(Number(cur.be_2y_0)) ? Number(cur.be_2y_0) : ipca0;
    const curveImpliedDSelic = clamp(Number(cur.curve_pre_implied_d_selic_0 ?? 0.0), -0.04, 0.04);

    const usGrowth0 = clamp(Number(cur.us_growth_0 ?? 0.0), -2.5, 2.5);
    const usInfl0 = clamp(Number(cur.us_infl_0 ?? 0.0), -2.5, 2.5);
    const globalDem0 = clamp(Number(cur.global_dem_0 ?? 0.0), -2.5, 2.5);
    const goldDem0 = clamp(Number(cur.gold_dem_0 ?? 0.0), -2.5, 2.5);
    const agriDem0 = clamp(Number(cur.agri_dem_0 ?? 0.0), -2.5, 2.5);
    const globalFci0 = clamp(Number(cur.global_fci_0 ?? 0.0), -2.5, 2.5);
    const usRecProb0 = clamp(Number(cur.us_rec_prob_0 ?? 0.25), 0.02, 0.95);
    const embi0 = clamp(Number(cur.embi_0 ?? 220.0), 50.0, 1500.0);
    const embiZ0 = clamp(Number(cur.embi_z_0 ?? 0.0), -2.5, 2.5);

    const selicT = Number.isFinite(Number(macroTarget.selic_meta)) ? Number(macroTarget.selic_meta) : selic0;
    const ipcaT = Number.isFinite(Number(macroTarget.ipca_12m)) ? Number(macroTarget.ipca_12m) : ipca0;
    const ptaxT = Math.max(Number.isFinite(Number(macroTarget.ptax_venda)) ? Number(macroTarget.ptax_venda) : ptax0, 0.1);
    const bvspT = Math.max(Number.isFinite(Number(macroTarget.bvsp)) ? Number(macroTarget.bvsp) : bvsp0, 1.0);
    const dbggT = Number.isFinite(Number(macroTarget.dbgg_pib)) ? Number(macroTarget.dbgg_pib) : dbgg0;
    const ibcbrT = Math.max(Number.isFinite(Number(macroTarget.ibcbr_sa)) ? Number(macroTarget.ibcbr_sa) : ibcbr0, 1.0);
    const extShock = clamp(Number.isFinite(Number(macroTarget.ext_shock)) ? Number(macroTarget.ext_shock) : 0.0, -1.5, 1.5);

    const selicAvg = 0.5 * (selic0 + selicT) / 100.0;
    const ipcaExp = ipcaT / 100.0;
    const dSelic = (selicT - selic0) / 100.0;
    const dIpca = (ipcaT - ipca0) / 100.0;
    const dDbggClipped = clamp(dbggT - dbgg0, -5.0, 6.0);
    const gIbc = clamp((ibcbrT / ibcbr0) - 1.0, -0.12, 0.12);
    const ibcGap = gIbc - 0.02;

    const dSelicSurp = clamp(dSelic - 0.55 * curveImpliedDSelic, -0.06, 0.06);
    const dIpcaSurp = clamp((ipcaT - (0.50 * ipca0 + 0.50 * be2y0)) / 100.0, -0.05, 0.06);

    const rSelic = clamp(selicAvg, 0.0, 0.35);
    const rFx = clamp((ptaxT / ptax0) - 1.0, -0.55, 0.85);
    const rBvsp = clamp((bvspT / bvsp0) - 1.0, -0.60, 0.85);

    const dCredit = clamp(
      0.35 * dDbggClipped + 0.25 * (dSelic * 100.0) - 0.10 * (rBvsp * 10.0) - 0.18 * (ibcGap * 100.0) + 0.18 * embiZ0,
      -1.8,
      3.0
    );

    const usRecExc = clamp((usRecProb0 - 0.25) * 3.0, -0.75, 1.80);
    const dRiskGlobalBase = clamp(
      0.35 * globalFci0 + 0.30 * usInfl0 - 0.35 * usGrowth0 + 0.45 * usRecExc,
      -1.5,
      2.0
    );
    const dRiskGlobal = clamp(0.55 * dRiskGlobalBase + 1.80 * extShock, -2.0, 3.0);

    const dyPreM = 0.50 * dSelicSurp + 0.22 * dIpcaSurp + 0.0006 * dDbggClipped;
    const dyRealS = 0.32 * (dSelicSurp - 0.50 * dIpcaSurp) + 0.0005 * dDbggClipped;
    const dyRealM = 0.42 * (dSelicSurp - 0.50 * dIpcaSurp) + 0.0008 * dDbggClipped;
    const dyRealL = 0.48 * (dSelicSurp - 0.50 * dIpcaSurp) + 0.0010 * dDbggClipped;

    return {
      selic0, ipca0, ptax0, bvsp0, dbgg0, ibcbr0, usRf, be2y0, curveImpliedDSelic,
      usGrowth0, usInfl0, globalDem0, goldDem0, agriDem0, globalFci0, usRecProb0, embi0, embiZ0,
      selicT, ipcaT, ptaxT, bvspT, dbggT, ibcbrT, extShock,
      selicAvg, ipcaExp, dSelic, dIpca, dDbggClipped, gIbc, ibcGap,
      dSelicSurp, dIpcaSurp,
      rSelic, rFx, rBvsp, dCredit, dRiskGlobalBase, dRiskGlobal,
      dyPreM, dyRealS, dyRealM, dyRealL,
    };
  }

  function decomposeAssetScenario(ticker, macroTarget, cur, taxMode = 'bruto') {
    const res = decomposeAssetScenarioGross(ticker, macroTarget, cur);
    const taxRate = Object.prototype.hasOwnProperty.call(ASSET_TAX_DEFAULTS, ticker) ? ASSET_TAX_DEFAULTS[ticker] : 0.15;
    const taxNote = ASSET_TAX_NOTES_DEFAULT[ticker] || TAX_NOTE_ETF_RV;
    const retGross = res.ret_pct / 100.0;
    const fmtP = (v, d = 2) => `${(v * 100).toFixed(d)}%`;
    const fmtS = (v, d = 2) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(d)}%`;

    if (taxMode === 'liquido_ir') {
      const retNet = applyPfTax(retGross, taxRate);
      const taxImpact = retNet - retGross;
      const steps = res.steps.slice();
      if (taxRate <= 0) {
        steps.push(`IR Pessoa Física (0% — isento): 0,00% ⇒ Retorno líquido de IR = ${fmtP(retNet)}`);
      } else if (retGross > 0) {
        steps.push(`IR Pessoa Física (${(taxRate * 100).toFixed(0)}% sobre ganho positivo): ${fmtS(taxImpact)} ⇒ Retorno líquido de IR = ${fmtP(retNet)}`);
      } else {
        steps.push(`IR Pessoa Física (${(taxRate * 100).toFixed(0)}%): isento em cenário negativo ⇒ Retorno líquido de IR = ${fmtP(retNet)}`);
      }
      return Object.assign({}, res, {
        ret_gross_pct: res.ret_pct,
        tax_rate_ir_pct: taxRate * 100.0,
        tax_impact_pct: taxImpact * 100.0,
        tax_note_pt: taxNote,
        ret_pct: retNet * 100.0,
        steps,
      });
    }

    return Object.assign({}, res, {
      ret_gross_pct: res.ret_pct,
      tax_rate_ir_pct: taxRate * 100.0,
      tax_impact_pct: 0.0,
      tax_note_pt: taxNote,
    });
  }

  function decomposeAssetScenarioGross(ticker, macroTarget, cur) {
    const f = computeMacroFactors(macroTarget, cur);
    const info = ASSET_FORMULA_INFO[ticker] || { method: 'Modelo estrutural', formula: '—' };
    const yPreM = Number(cur.y_pre_mid_0 ?? cur.y_pre_long_0 ?? 0.132);
    const yRealS = Number(cur.y_real_short_0 ?? 0.068);
    const yRealM = Number(cur.y_real_mid_0 ?? 0.066);
    const yRealL = Number(cur.y_real_long_0 ?? 0.065);

    const fmtP = (v, d = 2) => `${(v * 100).toFixed(d)}%`;
    const fmtS = (v, d = 2) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(d)}%`;

    const bondRes = (carry, dy, dur, conv, infl, fee, extraLabel) => {
      const b = durationBondDetail(carry, dy, dur, conv, infl, fee);
      const baseCarry = (1 + infl) * (1 + carry) - 1;
      return {
        ticker,
        method: info.method,
        formula: info.formula,
        carry_pct: baseCarry * 100,
        effect_label: `MtM (${extraLabel})`,
        effect_pct: b.mtmEffect * 100,
        spread_pct: 0,
        fee_pct: -fee * 100,
        ret_pct: b.ret * 100,
        clipped: b.clipped,
        steps: [
          `Carrego base + inflação: (1 + ${fmtP(infl)}) × (1 + ${fmtP(carry)}) − 1 = ${fmtP(baseCarry)}`,
          `Choque na taxa (Δy): ${fmtS(dy, 2)} p.p. (${extraLabel})`,
          `Marcação a mercado (MtM): 1 − ${dur.toFixed(1)}×(${fmtS(dy, 2)}) + 0,5×${conv.toFixed(0)}×(${dy.toFixed(4)}²) = ${b.mtm.toFixed(4)} (${fmtS(b.mtmEffect)})`,
          `Retorno bruto: ${b.mtm.toFixed(4)} × ${(1 + baseCarry).toFixed(4)} − 1 = ${fmtP(b.gross)}`,
          `Taxa anual: −${fmtP(fee)} ⇒ Retorno líquido 252 DU = ${fmtP(b.ret)}${b.clipped ? ' (limitado por clip)' : ''}`,
        ],
      };
    };

    if (ticker === 'LFTB11') {
      const ntnb = durationBondDetail(yRealL, f.dyRealL, 8.5, 95.0, f.ipcaExp, 0.0);
      const raw = 0.90 * f.rSelic + 0.10 * ntnb.ret - 0.0019;
      const ret = clamp(raw, -0.15, 0.45);
      return {
        ticker, method: info.method, formula: info.formula,
        carry_pct: 0.90 * f.rSelic * 100,
        effect_label: '10% NTN-B longa',
        effect_pct: 0.10 * ntnb.ret * 100,
        spread_pct: 0,
        fee_pct: -0.19,
        ret_pct: ret * 100,
        clipped: Math.abs(ret - raw) > 1e-9 || ntnb.clipped,
        steps: [
          `Parcela Selic (90%): 0,90 × ${fmtP(f.rSelic)} = ${fmtP(0.90 * f.rSelic)}`,
          `NTN-B longa (dur=8,5; conv=95; Δy_real_l=${fmtS(f.dyRealL)}): MtM ${ntnb.mtm.toFixed(4)} ⇒ ${fmtP(ntnb.ret)}`,
          `Parcela NTN-B (10%): 0,10 × ${fmtP(ntnb.ret)} = ${fmtS(0.10 * ntnb.ret)}`,
          `Taxa anual: −0,19% ⇒ Retorno líquido 252 DU = ${fmtP(ret)}`,
        ],
      };
    }

    if (ticker === 'LFIN11' || ticker === 'DEBB11' || ticker === 'KNCR11') {
      const params = {
        LFIN11: { sp: 0.0055, sens: 0.0030, fee: 0.0020, lo: -0.10, hi: 0.40 },
        DEBB11: { sp: 0.0110, sens: 0.0075, fee: 0.0060, lo: -0.18, hi: 0.45 },
        KNCR11: { sp: 0.0200, sens: 0.0160, fee: 0.0100, lo: -0.25, hi: 0.45 },
      }[ticker];
      const spImpact = -params.sens * f.dCredit;
      const raw = f.rSelic + params.sp + spImpact - params.fee;
      const ret = clamp(raw, params.lo, params.hi);
      return {
        ticker, method: info.method, formula: info.formula,
        carry_pct: f.rSelic * 100,
        effect_label: 'Abertura/fech. spread',
        effect_pct: spImpact * 100,
        spread_pct: params.sp * 100,
        fee_pct: -params.fee * 100,
        ret_pct: ret * 100,
        clipped: Math.abs(ret - raw) > 1e-9,
        steps: [
          `Carrego Selic média 252 DU: 0,5 × (${f.selic0.toFixed(2)}% + ${f.selicT.toFixed(2)}%) = ${fmtP(f.rSelic)}`,
          `Spread contratado típico: +${fmtP(params.sp)}`,
          `Efeito de crédito (Δcrédito = ${f.dCredit >= 0 ? '+' : ''}${f.dCredit.toFixed(2)}): −${fmtP(params.sens)} × (${f.dCredit.toFixed(2)}) = ${fmtS(spImpact)}`,
          `Taxa anual: −${fmtP(params.fee)} ⇒ Retorno líquido 252 DU = ${fmtP(ret)}`,
        ],
      };
    }

    if (ticker === 'KDIF11') return bondRes(yRealM + 0.012, f.dyRealM + 0.0035 * f.dCredit, 4.5, 26.0, f.ipcaExp, 0.0100, 'Δy_real_m + spread crédito');
    if (ticker === 'JURO11') return bondRes(yRealM + 0.013, f.dyRealM + 0.0040 * f.dCredit, 4.2, 24.0, f.ipcaExp, 0.0100, 'Δy_real_m + spread crédito');
    if (ticker === 'IRFM11') return bondRes(yPreM, f.dyPreM, 2.8, 12.0, 0.0, 0.0020, 'Δy_pré_m');
    if (ticker === 'B5P211') return bondRes(yRealS, f.dyRealS, 2.2, 7.0, f.ipcaExp, 0.0020, 'Δy_real_s');
    if (ticker === 'IMAB11') return bondRes(yRealM, f.dyRealM, 6.5, 60.0, f.ipcaExp, 0.0025, 'Δy_real_m');
    if (ticker === 'IB5M11') return bondRes(yRealL, f.dyRealL, 9.2, 115.0, f.ipcaExp, 0.0025, 'Δy_real_l');

    if (ticker === 'BOVA11') {
      const fee = 0.0010;
      const raw = f.rBvsp - fee;
      const ret = clamp(raw, -0.60, 0.85);
      return {
        ticker, method: info.method, formula: info.formula,
        carry_pct: 0,
        effect_label: 'Retorno Ibovespa (1,00×)',
        effect_pct: f.rBvsp * 100,
        spread_pct: 0,
        fee_pct: -fee * 100,
        ret_pct: ret * 100,
        clipped: Math.abs(ret - raw) > 1e-9,
        steps: [
          `Retorno projetado do Ibovespa: (${f.bvspT.toFixed(0)} / ${f.bvsp0.toFixed(0)}) − 1 = ${fmtS(f.rBvsp)}`,
          `Taxa anual: −${fmtP(fee)} ⇒ Retorno líquido 252 DU = ${fmtP(ret)}`,
        ],
      };
    }

    if (ticker === 'SMAL11') {
      const fee = 0.0050;
      const realRateImpact = -1.80 * f.dyRealM;
      const ibcImpact = 0.65 * f.ibcGap;
      const raw = 1.18 * f.rBvsp + realRateImpact + ibcImpact - fee;
      const ret = clamp(raw, -0.65, 1.00);
      return {
        ticker, method: info.method, formula: info.formula,
        carry_pct: (realRateImpact + ibcImpact) * 100,
        effect_label: 'Beta 1,18 × Ibovespa',
        effect_pct: 1.18 * f.rBvsp * 100,
        spread_pct: 0,
        fee_pct: -fee * 100,
        ret_pct: ret * 100,
        clipped: Math.abs(ret - raw) > 1e-9,
        steps: [
          `Retorno projetado do Ibovespa: (${f.bvspT.toFixed(0)} / ${f.bvsp0.toFixed(0)}) − 1 = ${fmtS(f.rBvsp)}`,
          `Parcela beta: 1,18 × ${fmtS(f.rBvsp)} = ${fmtS(1.18 * f.rBvsp)}`,
          `Juro real 5a (Δy_real_m = ${fmtS(f.dyRealM)}): −1,80 × (${fmtS(f.dyRealM)}) = ${fmtS(realRateImpact)}`,
          `Atividade doméstica (hiato IBC-Br = ${fmtS(f.ibcGap)}): +0,65 × (${fmtS(f.ibcGap)}) = ${fmtS(ibcImpact)}`,
          `Taxa anual: −${fmtP(fee)} ⇒ Retorno líquido 252 DU = ${fmtP(ret)}`,
        ],
      };
    }

    if (ticker === 'DIVO11' || ticker === 'NDIV11') {
      const beta = ticker === 'DIVO11' ? 0.88 : 0.86;
      const carryDiv = ticker === 'DIVO11' ? 0.012 : 0.010;
      const ibcImpact = 0.20 * f.ibcGap;
      const fee = 0.0050;
      const raw = beta * f.rBvsp + carryDiv + ibcImpact - fee;
      const ret = clamp(raw, -0.55, 0.85);
      return {
        ticker, method: info.method, formula: info.formula,
        carry_pct: (carryDiv + ibcImpact) * 100,
        effect_label: `Beta ${beta.toFixed(2)} × Ibovespa`,
        effect_pct: beta * f.rBvsp * 100,
        spread_pct: 0,
        fee_pct: -fee * 100,
        ret_pct: ret * 100,
        clipped: Math.abs(ret - raw) > 1e-9,
        steps: [
          `Retorno projetado do Ibovespa: (${f.bvspT.toFixed(0)} / ${f.bvsp0.toFixed(0)}) − 1 = ${fmtS(f.rBvsp)}`,
          `Parcela beta: ${beta.toFixed(2)} × ${fmtS(f.rBvsp)} = ${fmtS(beta * f.rBvsp)}`,
          `Prêmio defensivo de dividendos + atividade (hiato IBC-Br ${fmtS(f.ibcGap)}): +${fmtP(carryDiv)} ${fmtS(ibcImpact)}`,
          `Taxa anual: −${fmtP(fee)} ⇒ Retorno líquido 252 DU = ${fmtP(ret)}`,
        ],
      };
    }

    if (ticker === 'USDB11') {
      const raw = (1.0 + f.rFx) * (1.0 + f.usRf) - 1.0 - 0.0020;
      const ret = clamp(raw, -0.55, 0.85);
      return {
        ticker, method: info.method, formula: info.formula,
        carry_pct: f.usRf * 100,
        effect_label: 'Variação cambial (PTAX)',
        effect_pct: f.rFx * 100,
        spread_pct: 0,
        fee_pct: -0.20,
        ret_pct: ret * 100,
        clipped: Math.abs(ret - raw) > 1e-9,
        steps: [
          `Variação cambial (PTAX): (${f.ptaxT.toFixed(2)} / ${f.ptax0.toFixed(2)}) − 1 = ${fmtS(f.rFx)}`,
          `Carrego juro curto EUA (Fed Funds / Treasury 2Y): +${fmtP(f.usRf)}`,
          `Composição em BRL: (1 + ${fmtS(f.rFx)}) × (1 + ${fmtP(f.usRf)}) − 1 = ${fmtS((1 + f.rFx) * (1 + f.usRf) - 1)}`,
          `Taxa anual: −0,20% ⇒ Retorno líquido 252 DU = ${fmtP(ret)}`,
        ],
      };
    }

    // Ativos globais e alternativos em USD (guiados apenas por fatores externos) convertidos para BRL
    let rUsdRaw = 0;
    let rUsd = 0;
    let fee = 0;
    let loBrl = -0.55;
    let hiBrl = 0.85;
    let usdDesc = '';
    if (ticker === 'WRLD11') {
      rUsdRaw = 0.075 + 0.014 * f.usGrowth0 + 0.012 * f.globalDem0 - 0.010 * f.usInfl0 - 0.068 * f.dRiskGlobal;
      rUsd = clamp(rUsdRaw, -0.35, 0.42);
      fee = 0.0038;
      usdDesc = `7,50% + 1,4%·(${f.usGrowth0.toFixed(2)}) + 1,2%·(${f.globalDem0.toFixed(2)}) − 1,0%·(${f.usInfl0.toFixed(2)}) − 6,8%·(${f.dRiskGlobal.toFixed(2)}) = ${fmtS(rUsd)}`;
    } else if (ticker === 'IVVB11') {
      rUsdRaw = 0.080 + 0.018 * f.usGrowth0 - 0.012 * f.usInfl0 - 0.075 * f.dRiskGlobal;
      rUsd = clamp(rUsdRaw, -0.35, 0.45);
      fee = 0.0023;
      usdDesc = `8,00% + 1,8%·(${f.usGrowth0.toFixed(2)}) − 1,2%·(${f.usInfl0.toFixed(2)}) − 7,5%·(${f.dRiskGlobal.toFixed(2)}) = ${fmtS(rUsd)}`;
    } else if (ticker === 'NASD11') {
      rUsdRaw = 0.100 + 0.022 * f.usGrowth0 - 0.020 * f.usInfl0 - 0.100 * f.dRiskGlobal;
      rUsd = clamp(rUsdRaw, -0.45, 0.60);
      fee = 0.0030;
      loBrl = -0.60;
      hiBrl = 0.95;
      usdDesc = `10,00% + 2,2%·(${f.usGrowth0.toFixed(2)}) − 2,0%·(${f.usInfl0.toFixed(2)}) − 10,0%·(${f.dRiskGlobal.toFixed(2)}) = ${fmtS(rUsd)}`;
    } else if (ticker === 'GOLD11') {
      rUsdRaw = 0.055 + 0.018 * f.goldDem0 + 0.014 * f.usInfl0 + 0.030 * Math.max(0.0, f.dRiskGlobal);
      rUsd = clamp(rUsdRaw, -0.25, 0.45);
      fee = 0.0030;
      loBrl = -0.45;
      hiBrl = 0.85;
      usdDesc = `5,50% + 1,8%·(${f.goldDem0.toFixed(2)}) + 1,4%·(${f.usInfl0.toFixed(2)}) + 3,0%·max(0, ${f.dRiskGlobal.toFixed(2)}) = ${fmtS(rUsd)}`;
    } else if (ticker === 'CMDB11') {
      rUsdRaw = 0.055 + 0.024 * f.globalDem0 + 0.016 * f.usInfl0 - 0.042 * f.dRiskGlobal;
      rUsd = clamp(rUsdRaw, -0.35, 0.55);
      fee = 0.0040;
      loBrl = -0.50;
      hiBrl = 0.90;
      usdDesc = `5,50% + 2,4%·(${f.globalDem0.toFixed(2)}) + 1,6%·(${f.usInfl0.toFixed(2)}) − 4,2%·(${f.dRiskGlobal.toFixed(2)}) = ${fmtS(rUsd)}`;
    } else if (ticker === 'AGRI11') {
      rUsdRaw = 0.060 + 0.028 * f.agriDem0 + 0.012 * f.usInfl0 - 0.032 * f.dRiskGlobal;
      rUsd = clamp(rUsdRaw, -0.35, 0.55);
      fee = 0.0050;
      loBrl = -0.50;
      hiBrl = 0.90;
      usdDesc = `6,00% + 2,8%·(${f.agriDem0.toFixed(2)}) + 1,2%·(${f.usInfl0.toFixed(2)}) − 3,2%·(${f.dRiskGlobal.toFixed(2)}) = ${fmtS(rUsd)}`;
    } else {
      rUsdRaw = 0.140 - 0.045 * f.globalFci0 - 0.180 * f.dRiskGlobal;
      rUsd = clamp(rUsdRaw, -0.65, 0.95);
      fee = 0.0130;
      loBrl = -0.75;
      hiBrl = 1.35;
      usdDesc = `14,00% − 4,5%·(${f.globalFci0.toFixed(2)}) − 18,0%·(${f.dRiskGlobal.toFixed(2)}) = ${fmtS(rUsd)}`;
    }
    const brlGross = (1.0 + f.rFx) * (1.0 + rUsd) - 1.0;
    const raw = brlGross - fee;
    const ret = clamp(raw, loBrl, hiBrl);
    return {
      ticker, method: info.method, formula: info.formula,
      carry_pct: rUsd * 100,
      effect_label: 'Câmbio (PTAX) em BRL',
      effect_pct: (brlGross - rUsd) * 100,
      spread_pct: 0,
      fee_pct: -fee * 100,
      ret_pct: ret * 100,
      clipped: Math.abs(rUsd - rUsdRaw) > 1e-9 || Math.abs(ret - raw) > 1e-9,
      steps: [
        `Índice de risco global externo (Δrisco_ext): 0,55×base_ext(${f.dRiskGlobalBase.toFixed(2)}) + 1,80×choque_ext(${f.extShock.toFixed(2)}) = ${f.dRiskGlobal.toFixed(2)}`,
        `Retorno projetado em USD (desacoplado de choques domésticos BR): ${usdDesc}`,
        `Variação cambial (PTAX): (${f.ptaxT.toFixed(2)} / ${f.ptax0.toFixed(2)}) − 1 = ${fmtS(f.rFx)}`,
        `Conversão para BRL: (1 + ${fmtS(f.rFx)}) × (1 + ${fmtS(rUsd)}) − 1 = ${fmtS(brlGross)}`,
        `Taxa anual: −${fmtP(fee)} ⇒ Retorno líquido 252 DU = ${fmtP(ret)}`,
      ],
    };
  }

  /**
   * Regulariza a matriz de covariância (simetria + ridge mínimo) para estabilidade numérica.
   */
  function regularizeCov(cov, ridge = 1e-8) {
    const n = cov.length;
    const out = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let i = 0; i < n; i += 1) {
      for (let j = i; j < n; j += 1) {
        const val = 0.5 * (Number(cov[i][j] || 0) + Number(cov[j][i] || 0));
        out[i][j] = val;
        out[j][i] = val;
      }
      out[i][i] = Math.max(ridge, out[i][i] + ridge);
    }
    return out;
  }

  /**
   * Resolve min_w (0.5 * w^T H w - g^T w) sujeito a 0 <= w_i <= effCap, sum(w) = 1
   * usando FISTA com reinício adaptativo e projeção exata no capped simplex.
   */
  function solveCappedQP(H, g, wMax, wInit = null, maxIter = 700, tol = 1e-11) {
    const n = H.length;
    const effCap = Math.max(wMax, 1.0 / n + 1e-6);
    const L = estimateLipschitz(H);
    const step = 1.0 / Math.max(L, 1e-10);

    let w = wInit ? projectCappedSimplex(wInit, effCap) : projectCappedSimplex(new Array(n).fill(1.0 / n), effCap);
    let y = w.slice();
    let t = 1.0;

    for (let it = 0; it < maxIter; it += 1) {
      const Hy = matVec(H, y);
      const stepVec = new Array(n);
      for (let i = 0; i < n; i += 1) {
        const grad = Hy[i] - (g ? g[i] : 0);
        stepVec[i] = y[i] - step * grad;
      }
      const wNext = projectCappedSimplex(stepVec, effCap);

      let maxDiff = 0;
      let restartDot = 0;
      for (let i = 0; i < n; i += 1) {
        const dw = wNext[i] - w[i];
        if (Math.abs(dw) > maxDiff) maxDiff = Math.abs(dw);
        restartDot += (y[i] - wNext[i]) * dw;
      }
      if (maxDiff < tol) {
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

    const clipped = w.map((v) => clamp(v, 0, effCap));
    const s = sumVec(clipped);
    return s > 1e-12 ? clipped.map((v) => v / s) : new Array(n).fill(1.0 / n);
  }

  function portfolioVariance(cov, w) {
    return Math.max(0, dot(w, matVec(cov, w)));
  }

  function solveMarkowitzMinVol(cov, wMax) {
    const covReg = regularizeCov(cov);
    const weights = solveCappedQP(covReg, null, wMax, null, 700, 1e-11);
    const variance = portfolioVariance(covReg, weights);
    return { ok: true, weights, variance, vol: Math.sqrt(variance) };
  }

  /**
   * Resolve min_w w^T Sigma w sujeito a mu^T w >= rMin, 0 <= w_i <= wMax, sum(w) = 1.
   * Utiliza bissecção exata no multiplicador de Lagrange lambda >= 0 da formulação dual.
   */
  function solveMarkowitzMinVolForReturn(cov, mu, rMin, wMax) {
    const n = cov.length;
    const covReg = regularizeCov(cov);
    const minRes = solveMarkowitzMinVol(covReg, wMax);
    if (rMin === null || rMin === undefined || !Number.isFinite(rMin)) {
      return { ok: true, weights: minRes.weights, variance: minRes.variance, vol: minRes.vol, expReturn: dot(minRes.weights, mu) };
    }
    const rMinVol = dot(minRes.weights, mu);
    if (rMin <= rMinVol + 1e-9) {
      return { ok: true, weights: minRes.weights, variance: minRes.variance, vol: minRes.vol, expReturn: rMinVol };
    }
    const rMaxFeas = maxFeasibleReturn(mu, wMax);
    if (rMin > rMaxFeas + 1e-6) {
      const capWeights = solveCappedQP(covReg, mu.map((v) => v * 1e6), wMax, null, 400, 1e-10);
      const vCap = portfolioVariance(covReg, capWeights);
      return {
        ok: false,
        reason: 'infeasible',
        maxFeasibleReturn: rMaxFeas,
        weights: capWeights,
        variance: vCap,
        vol: Math.sqrt(vCap),
        expReturn: dot(capWeights, mu),
      };
    }

    const evalLam = (lam) => {
      const g = mu.map((v) => lam * v);
      const w = solveCappedQP(covReg, g, wMax, minRes.weights, 600, 1e-10);
      return { w, r: dot(w, mu) };
    };

    // Encontra limite superior lambda_hi tal que r(lambda_hi) >= rMin
    const muSpan = Math.max(1e-4, rMaxFeas - rMinVol);
    const baseVar = Math.max(1e-5, minRes.variance);
    let hi = Math.max(0.05, baseVar / muSpan);
    let hiRes = evalLam(hi);
    let guard = 0;
    while (hiRes.r < rMin - 1e-6 && guard < 36) {
      hi *= 2.5;
      hiRes = evalLam(hi);
      guard += 1;
    }

    let lo = 0.0;
    let bestW = hiRes.w;
    let bestR = hiRes.r;
    for (let it = 0; it < 38; it += 1) {
      const mid = 0.5 * (lo + hi);
      const cur = evalLam(mid);
      bestW = cur.w;
      bestR = cur.r;
      if (Math.abs(cur.r - rMin) < 1e-6) break;
      if (cur.r < rMin) lo = mid;
      else hi = mid;
    }

    const variance = portfolioVariance(covReg, bestW);
    return { ok: true, weights: bestW, variance, vol: Math.sqrt(variance), expReturn: bestR };
  }

  /**
   * Resolve max_w mu^T w sujeito a sqrt(w^T Sigma w) <= maxVol, 0 <= w_i <= wMax, sum(w) = 1.
   */
  function solveMarkowitzMaxReturnForVol(cov, mu, maxVol, wMax) {
    const covReg = regularizeCov(cov);
    const minRes = solveMarkowitzMinVol(covReg, wMax);
    const targetVol = Math.max(0, Number(maxVol || 0));
    if (targetVol < minRes.vol - 1e-6) {
      return {
        ok: false,
        reason: 'infeasible',
        minFeasibleVol: minRes.vol,
        weights: minRes.weights,
        variance: minRes.variance,
        vol: minRes.vol,
        expReturn: dot(minRes.weights, mu),
      };
    }

    const rMaxFeas = maxFeasibleReturn(mu, wMax);
    const muSpan = Math.max(1e-4, rMaxFeas - dot(minRes.weights, mu));
    const maxCapRes = solveCappedQP(covReg, mu.map((v) => (v / muSpan) * 1e4), wMax, minRes.weights, 450, 1e-10);
    const maxCapVol = Math.sqrt(portfolioVariance(covReg, maxCapRes));
    if (targetVol >= maxCapVol - 1e-6) {
      return { ok: true, weights: maxCapRes, variance: maxCapVol * maxCapVol, vol: maxCapVol, expReturn: dot(maxCapRes, mu) };
    }

    const evalLam = (lam) => {
      const g = mu.map((v) => lam * v);
      const w = solveCappedQP(covReg, g, wMax, minRes.weights, 600, 1e-10);
      const vol = Math.sqrt(portfolioVariance(covReg, w));
      return { w, vol, r: dot(w, mu) };
    };

    let lo = 0.0;
    let hi = Math.max(0.05, Math.max(1e-5, minRes.variance) / muSpan);
    let hiRes = evalLam(hi);
    let guard = 0;
    while (hiRes.vol < targetVol - 1e-6 && guard < 36) {
      hi *= 2.5;
      hiRes = evalLam(hi);
      guard += 1;
    }

    let best = hiRes;
    for (let it = 0; it < 38; it += 1) {
      const mid = 0.5 * (lo + hi);
      const cur = evalLam(mid);
      if (cur.vol <= targetVol + 1e-5) {
        best = cur;
        lo = mid;
      } else {
        hi = mid;
      }
      if (Math.abs(cur.vol - targetVol) < 1e-5) {
        best = cur;
        break;
      }
    }

    return { ok: true, weights: best.w, variance: best.vol * best.vol, vol: best.vol, expReturn: best.r };
  }

  /**
   * Resolve max_w (mu^T w - (delta/2) w^T Sigma w) no capped simplex.
   */
  function solveMarkowitzUtility(cov, mu, riskFree, delta, wMax) {
    const covReg = regularizeCov(cov);
    const d = Math.max(0.05, Number(delta || 2.5));
    const H = covReg.map((row) => row.map((v) => d * v));
    const g = mu.map((v) => v - riskFree);
    const weights = solveCappedQP(H, g, wMax, null, 700, 1e-11);
    const variance = portfolioVariance(covReg, weights);
    return { ok: true, weights, variance, vol: Math.sqrt(variance), expReturn: dot(weights, mu) };
  }

  /**
   * Carteira de Máximo Sharpe (tangência) sobre a fronteira eficiente com teto wMax.
   * Varre diretamente o multiplicador dual lambda (monótono ao longo da fronteira)
   * com warm-start e refina por seção áurea.
   */
  function solveMarkowitzMaxSharpe(cov, mu, riskFree, wMax) {
    const covReg = regularizeCov(cov);
    const minRes = solveMarkowitzMinVol(covReg, wMax);
    const rMinVol = dot(minRes.weights, mu);
    const rMaxFeas = maxFeasibleReturn(mu, wMax);

    let bestW = minRes.weights;
    let bestVol = minRes.vol;
    let bestRet = rMinVol;
    let bestSharpe = bestVol > 1e-8 ? (bestRet - riskFree) / bestVol : -Infinity;
    let bestLogLam = null;

    if (rMaxFeas > rMinVol + 1e-6) {
      const muSpan = Math.max(1e-4, rMaxFeas - rMinVol);
      const baseVar = Math.max(1e-5, minRes.variance);
      const lamScale = Math.max(1e-4, baseVar / muSpan);
      const logMin = Math.log(lamScale * 1e-2);
      const logMax = Math.log(lamScale * 1e5);
      const nGrid = 30;
      let prevW = minRes.weights;

      const evalLogLam = (logLam, wInit) => {
        const lam = Math.exp(logLam);
        const g = mu.map((v) => lam * v);
        const w = solveCappedQP(covReg, g, wMax, wInit, 500, 1e-10);
        const vol = Math.sqrt(portfolioVariance(covReg, w));
        const ret = dot(w, mu);
        const sh = vol > 1e-8 ? (ret - riskFree) / vol : -Infinity;
        return { w, vol, ret, sh };
      };

      const stepLog = (logMax - logMin) / (nGrid - 1);
      let bestIdx = 0;
      for (let i = 0; i < nGrid; i += 1) {
        const ll = logMin + i * stepLog;
        const cur = evalLogLam(ll, prevW);
        prevW = cur.w;
        if (cur.sh > bestSharpe) {
          bestSharpe = cur.sh;
          bestW = cur.w;
          bestVol = cur.vol;
          bestRet = cur.ret;
          bestLogLam = ll;
          bestIdx = i;
        }
      }

      if (bestLogLam !== null) {
        // Refinamento por seção áurea em torno do melhor log(lambda)
        let a = logMin + Math.max(0, bestIdx - 1) * stepLog;
        let b = logMin + Math.min(nGrid - 1, bestIdx + 1) * stepLog;
        const phi = 0.61803398875;
        let c = b - phi * (b - a);
        let d = a + phi * (b - a);
        let fc = evalLogLam(c, bestW);
        let fd = evalLogLam(d, bestW);
        for (const cand of [fc, fd]) {
          if (cand.sh > bestSharpe) {
            bestSharpe = cand.sh;
            bestW = cand.w;
            bestVol = cand.vol;
            bestRet = cand.ret;
          }
        }
        for (let k = 0; k < 10; k += 1) {
          if (fc.sh >= fd.sh) {
            b = d;
            d = c;
            fd = fc;
            c = b - phi * (b - a);
            fc = evalLogLam(c, bestW);
            if (fc.sh > bestSharpe) {
              bestSharpe = fc.sh;
              bestW = fc.w;
              bestVol = fc.vol;
              bestRet = fc.ret;
            }
          } else {
            a = c;
            c = d;
            fc = fd;
            d = a + phi * (b - a);
            fd = evalLogLam(d, bestW);
            if (fd.sh > bestSharpe) {
              bestSharpe = fd.sh;
              bestW = fd.w;
              bestVol = fd.vol;
              bestRet = fd.ret;
            }
          }
        }
      }
    }

    return { ok: true, weights: bestW, variance: bestVol * bestVol, vol: bestVol, expReturn: bestRet, sharpe: bestSharpe };
  }

  /**
   * Wrapper Black-Litterman + Markowitz permitindo escolher o objetivo final sobre
   * a distribuição posterior (mu_BL, Sigma_BL).
   */
  function solveMarkowitzBlackLitterman(cov, wMkt, qTotalViews, confidences, riskFree, delta, tauBl, wMax, objective = 'max_utility', targetVal = null) {
    const covReg = regularizeCov(cov);
    const bl = solveBlackLittermanIdzorek(covReg, wMkt, qTotalViews, confidences, riskFree, delta, tauBl, wMax);
    let opt;
    if (objective === 'min_vol') {
      opt = solveMarkowitzMinVolForReturn(bl.sigmaBl, bl.muBlTotal, targetVal, wMax);
    } else if (objective === 'max_return_vol') {
      opt = solveMarkowitzMaxReturnForVol(bl.sigmaBl, bl.muBlTotal, targetVal, wMax);
    } else if (objective === 'max_sharpe') {
      opt = solveMarkowitzMaxSharpe(bl.sigmaBl, bl.muBlTotal, riskFree, wMax);
    } else {
      const variance = portfolioVariance(bl.sigmaBl, bl.weights);
      opt = { ok: true, weights: bl.weights, variance, vol: Math.sqrt(variance), expReturn: dot(bl.weights, bl.muBlTotal) };
    }
    return {
      ok: opt.ok,
      reason: opt.reason,
      maxFeasibleReturn: opt.maxFeasibleReturn,
      minFeasibleVol: opt.minFeasibleVol,
      weights: opt.weights,
      variance: opt.variance,
      vol: opt.vol,
      expReturn: opt.expReturn,
      bl,
    };
  }

  window.BRMMPortfolioEngine = {
    RF_TAX_RATE_1Y,
    ASSET_TAX_DEFAULTS,
    ASSET_TAX_NOTES_DEFAULT,
    applyPfTax,
    extractInputs,
    extractPricingInputs,
    computeMacroFactors,
    decomposeAssetScenario,
    ASSET_FORMULA_INFO,
    computeConfig,
    computeAutoConfidence,
    calibrateConfidenceVector,
    solveTargetSemiMAD,
    solveMaxReturnGivenTsmad,
    maxFeasibleReturn,
    buildTsmadFrontierAndBest,
    solveBlackLittermanIdzorek,
    solveMarkowitzMinVol,
    solveMarkowitzMinVolForReturn,
    solveMarkowitzMaxReturnForVol,
    solveMarkowitzUtility,
    solveMarkowitzMaxSharpe,
    solveMarkowitzBlackLitterman,
    projectCappedSimplex,
    solveLinear,
    invertMatrix,
  };
})();
