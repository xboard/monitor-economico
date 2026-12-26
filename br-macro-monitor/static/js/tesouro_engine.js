/* Motor quantitativo client-side do Tesouro Direto (convenção 252 DU, fluxos exatos, IR/IOF e custódia B3 2025/2026). */
(function (root) {
  'use strict';

  const B3_CUSTODY_STD = 0.0020;      // 0,20% a.a.
  const B3_CUSTODY_EXCESS_RE = 0.0010; // 0,10% a.a. excedente RendA+/Educa+
  const B3_SELIC_EXEMPT_BRL = 10000.0; // Isenção até R$ 10.000/CPF no Tesouro Selic
  const DEFAULT_MIN_WAGE_BRL = 1518.0;

  // Tabela regressiva oficial de IOF (dias 1..29) sobre o rendimento líquido de custódia
  const IOF_PCT_TABLE = [
    100, 96, 93, 90, 86, 83, 80, 76, 73, 70,
    66, 63, 60, 56, 53, 50, 46, 43, 40, 36,
    33, 30, 26, 23, 20, 16, 13, 10, 6, 3,
  ];

  const KRD_BUCKETS = [
    { key: '0-2a', label: '0–2 anos', min: 0, max: 2 },
    { key: '2-5a', label: '2–5 anos', min: 2, max: 5 },
    { key: '5-10a', label: '5–10 anos', min: 5, max: 10 },
    { key: '10a+', label: '10+ anos', min: 10, max: 200 },
  ];

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function parseIsoDate(iso) {
    const s = String(iso || '').slice(0, 10);
    const parts = s.split('-');
    if (parts.length !== 3) return new Date(Date.UTC(2026, 0, 1));
    return new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
  }

  function toIsoDate(d) {
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function addDaysIso(iso, days) {
    const d = parseIsoDate(iso);
    d.setUTCDate(d.getUTCDate() + Math.round(days));
    return toIsoDate(d);
  }

  function addMonthsIso(iso, months) {
    const d = parseIsoDate(iso);
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + Math.round(months));
    const maxDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, maxDay));
    return toIsoDate(d);
  }

  function dcBetween(isoA, isoB) {
    const ms = parseIsoDate(isoB).getTime() - parseIsoDate(isoA).getTime();
    return Math.max(0, Math.round(ms / 86400000));
  }

  function duBetween(isoA, isoB) {
    const a = parseIsoDate(isoA);
    const b = parseIsoDate(isoB);
    if (b <= a) return 0;
    const totalDays = Math.round((b.getTime() - a.getTime()) / 86400000);
    const fullWeeks = Math.floor(totalDays / 7);
    let du = fullWeeks * 5;
    const rem = totalDays % 7;
    const startDow = a.getUTCDay(); // 0=Dom .. 6=Sáb
    for (let i = 1; i <= rem; i += 1) {
      const dow = (startDow + i) % 7;
      if (dow !== 0 && dow !== 6) du += 1;
    }
    return du;
  }

  function iofRateForDays(dc) {
    const d = Math.floor(dc);
    if (d <= 0) return 0.96;
    if (d >= 30) return 0.0;
    return IOF_PCT_TABLE[d] / 100.0;
  }

  function irRateForDays(dc) {
    const d = Math.floor(dc);
    if (d <= 180) return 0.225;
    if (d <= 360) return 0.200;
    if (d <= 720) return 0.175;
    return 0.150;
  }

  function interpCurve(points, targetYears) {
    if (!points || !points.length) return null;
    const pts = points
      .filter((p) => Number.isFinite(p.years) && Number.isFinite(p.rate_pct))
      .sort((a, b) => a.years - b.years);
    if (!pts.length) return null;
    if (targetYears <= pts[0].years) return pts[0].rate_pct;
    if (targetYears >= pts[pts.length - 1].years) return pts[pts.length - 1].rate_pct;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      if (targetYears >= p0.years && targetYears <= p1.years) {
        const span = p1.years - p0.years;
        if (span < 1e-9) return p0.rate_pct;
        const t = (targetYears - p0.years) / span;
        return p0.rate_pct + t * (p1.rate_pct - p0.rate_pct);
      }
    }
    return null;
  }

  function getCurvePointsForFamily(curves, family, preferredCashflow) {
    if (!curves || !curves.length) return [];
    const snap = curves[0];
    let raw = [];
    if (family === 'prefixado') raw = snap.prefixado || [];
    else if (family === 'ipca') raw = snap.ipca || [];
    else if (family === 'renda_mais') raw = snap.renda_mais || [];
    else if (family === 'educa_mais') raw = snap.educa_mais || [];
    if (!raw.length) return [];
    if (preferredCashflow) {
      const filt = raw.filter((p) => p.cashflow_type === preferredCashflow);
      if (filt.length >= 2) return filt;
    }
    return raw;
  }

  /**
   * Gera todos os fluxos futuros reais/nominais (em base unitária: 1000 para Prefixado, VNA=1 para indexados).
   */
  function buildUnitCashFlows(bond, evalDateIso) {
    const matIso = bond.maturity_date;
    if (!matIso || evalDateIso >= matIso) return [];
    const flows = [];

    if (bond.family === 'selic') {
      const du = duBetween(evalDateIso, matIso);
      const dc = dcBetween(evalDateIso, matIso);
      flows.push({ date: matIso, du, dc, unitAmount: 1.0, type: 'principal' });
      return flows;
    }

    if (bond.cashflow_type === 'bullet') {
      const baseAmt = bond.family === 'prefixado' ? 1000.0 : 1.0;
      flows.push({
        date: matIso,
        du: duBetween(evalDateIso, matIso),
        dc: dcBetween(evalDateIso, matIso),
        unitAmount: baseAmt,
        type: 'principal',
      });
      return flows;
    }

    if (bond.cashflow_type === 'cupom_semestral') {
      const cAa = Number(bond.coupon_rate_aa || 6.0) / 100.0;
      const cSem = Math.pow(1.0 + cAa, 0.5) - 1.0;
      const baseAmt = bond.family === 'prefixado' ? 1000.0 : 1.0;
      const dates = [];
      let cur = matIso;
      let guard = 0;
      while (cur > evalDateIso && guard < 120) {
        dates.push(cur);
        cur = addMonthsIso(cur, -6);
        guard += 1;
      }
      dates.reverse();
      for (let i = 0; i < dates.length; i += 1) {
        const dt = dates[i];
        const isLast = i === dates.length - 1;
        flows.push({
          date: dt,
          du: duBetween(evalDateIso, dt),
          dc: dcBetween(evalDateIso, dt),
          unitAmount: baseAmt * cSem,
          type: 'coupon',
        });
        if (isLast) {
          flows.push({
            date: dt,
            du: duBetween(evalDateIso, dt),
            dc: dcBetween(evalDateIso, dt),
            unitAmount: baseAmt,
            type: 'principal',
          });
        }
      }
      return flows;
    }

    // renda_mensal (RendA+: 240 parcelas, Educa+: 60 parcelas)
    const nMonths = Number(bond.amortization_months || (bond.family === 'renda_mais' ? 240 : 60));
    const unitInstallment = 1.0 / nMonths;
    const convIso = bond.conv_date || addMonthsIso(matIso, -(nMonths - 1));
    const dates = [];
    for (let k = 0; k < nMonths; k += 1) {
      const dt = addMonthsIso(convIso, k);
      if (dt > evalDateIso && dt <= addDaysIso(matIso, 2)) {
        dates.push(dt);
      }
    }
    if (!dates.length) {
      flows.push({
        date: matIso,
        du: duBetween(evalDateIso, matIso),
        dc: dcBetween(evalDateIso, matIso),
        unitAmount: unitInstallment,
        type: 'amortization',
      });
      return flows;
    }
    for (let i = 0; i < dates.length; i += 1) {
      const dt = dates[i];
      flows.push({
        date: dt,
        du: duBetween(evalDateIso, dt),
        dc: dcBetween(evalDateIso, dt),
        unitAmount: unitInstallment,
        type: 'amortization',
      });
    }
    return flows;
  }

  function discountUnitFlows(flows, annualRatePct) {
    const y = Math.max(-0.5, Number(annualRatePct || 0) / 100.0);
    let pv = 0.0;
    let macNum = 0.0;
    let convNum = 0.0;
    for (let i = 0; i < flows.length; i += 1) {
      const f = flows[i];
      const t = f.du / 252.0;
      const df = Math.pow(1.0 + y, -t);
      const pvF = f.unitAmount * df;
      pv += pvF;
      macNum += t * pvF;
      convNum += t * (t + 1.0 / 252.0) * pvF;
    }
    const macDur = pv > 0 ? macNum / pv : 0;
    const modDur = pv > 0 ? macDur / (1.0 + y) : 0;
    const convexity = pv > 0 ? convNum / (pv * Math.pow(1.0 + y, 2)) : 0;
    const dv01Unit = pv * modDur * 0.0001;
    return { pv, macDur, modDur, convexity, dv01Unit };
  }

  function getRefQuote(bond, useBuyPrice) {
    if (useBuyPrice && bond.available_buy && bond.buy_pu > 0 && bond.buy_rate !== null && bond.buy_rate !== undefined) {
      return { pu: Number(bond.buy_pu), ratePct: Number(bond.buy_rate), side: 'compra' };
    }
    if (bond.sell_pu > 0 && bond.sell_rate !== null && bond.sell_rate !== undefined) {
      return { pu: Number(bond.sell_pu), ratePct: Number(bond.sell_rate), side: 'venda' };
    }
    if (bond.buy_pu > 0 && bond.buy_rate !== null && bond.buy_rate !== undefined) {
      return { pu: Number(bond.buy_pu), ratePct: Number(bond.buy_rate), side: 'compra' };
    }
    return { pu: 1000.0, ratePct: 10.0, side: 'estimado' };
  }

  /**
   * Calibra o fator de escala (VNA implícito para indexados, 1.0 para Prefixado)
   * garantindo PV exact === PU oficial em evalDate = refDate e choque = 0.
   */
  function calibrateBondScale(bond, refDateIso, refPu, refRatePct) {
    if (bond.family === 'prefixado') {
      const flows0 = buildUnitCashFlows(bond, refDateIso);
      const d0 = discountUnitFlows(flows0, refRatePct);
      const scale = d0.pv > 0 ? refPu / d0.pv : 1.0;
      return { vna0: scale, theoreticalRefPv: d0.pv };
    }
    const flows0 = buildUnitCashFlows(bond, refDateIso);
    const d0 = discountUnitFlows(flows0, refRatePct);
    const vna0 = d0.pv > 0 ? refPu / d0.pv : refPu;
    return { vna0, theoreticalRefPv: d0.pv };
  }

  function computeShockedRate(bond, baseRatePct, remainingYears, shocks, transmitSelic) {
    const s = shocks || {};
    const selicBps = Number(s.selicShockBps || 0);
    const parNomBps = Number(s.parallelNomBps || 0);
    const twistBps = Number(s.twistBps || 0);
    const realBps = Number(s.realRateBps || 0);
    const spreadBps = Number(s.selicSpreadBps || 0);

    if (bond.family === 'selic') {
      return Math.max(-0.5, baseRatePct + spreadBps / 100.0);
    }

    // Inclinação (twist) com pivô em 3,5 anos: negativo no curto, positivo no longo para +twist
    const twistFactor = clamp((remainingYears - 3.5) / 6.5, -1.0, 1.0);
    const twistShiftBps = twistFactor * twistBps;

    if (bond.family === 'prefixado') {
      const selicPassBps = transmitSelic ? Math.exp(-remainingYears / 2.2) * selicBps * 0.45 : 0.0;
      return Math.max(0.0, baseRatePct + (parNomBps + twistShiftBps + selicPassBps) / 100.0);
    }

    // IPCA+, RendA+, Educa+, IGPM+
    return Math.max(-1.0, baseRatePct + (realBps + twistShiftBps * 0.65) / 100.0);
  }

  function priceAtDateWithScale(bond, evalDateIso, vnaAtEval, ratePct) {
    if (evalDateIso >= bond.maturity_date) {
      return { pu: 0.0, macDur: 0.0, modDur: 0.0, convexity: 0.0, dv01Unit: 0.0, remainingDu: 0, flows: [] };
    }
    const flows = buildUnitCashFlows(bond, evalDateIso);
    const d = discountUnitFlows(flows, ratePct);
    const pu = vnaAtEval * d.pv;
    const dv01Unit = pu * d.modDur * 0.0001;
    return {
      pu,
      macDur: d.macDur,
      modDur: d.modDur,
      convexity: d.convexity,
      dv01Unit,
      remainingDu: duBetween(evalDateIso, bond.maturity_date),
      flows,
    };
  }

  /**
   * Calcula métricas completas de risco (Duration, Convexidade, DV01, Key-Rate Duration e spread).
   */
  function computeRiskMetrics(bond, investAmount, refDateIso) {
    const qBuy = getRefQuote(bond, true);
    const qSell = getRefQuote(bond, false);
    const cal = calibrateBondScale(bond, refDateIso, qSell.pu, qSell.ratePct);
    const base = priceAtDateWithScale(bond, refDateIso, cal.vna0, qSell.ratePct);

    // Choque central finito +/- 10 bps para duration/convexidade efetiva (captura fluxos complexos)
    const h = 0.10; // 10 bps em p.p.
    const up = priceAtDateWithScale(bond, refDateIso, cal.vna0, qSell.ratePct + h);
    const dn = priceAtDateWithScale(bond, refDateIso, cal.vna0, qSell.ratePct - h);
    const effDur = base.pu > 0 ? (dn.pu - up.pu) / (2.0 * base.pu * (h / 100.0)) : 0.0;
    const effConv = base.pu > 0 ? (dn.pu + up.pu - 2.0 * base.pu) / (base.pu * Math.pow(h / 100.0, 2)) : 0.0;

    const units = investAmount > 0 && qBuy.pu > 0 ? investAmount / qBuy.pu : 0.0;
    const dv01Position = units * base.pu * effDur * 0.0001;

    // Key-Rate Duration por bucket de vencimento dos fluxos
    const krd = { '0-2a': 0, '2-5a': 0, '5-10a': 0, '10a+': 0 };
    if (base.flows.length > 0 && base.pu > 0) {
      const y = Math.max(-0.5, qSell.ratePct / 100.0);
      for (let i = 0; i < base.flows.length; i += 1) {
        const f = base.flows[i];
        const t = f.du / 252.0;
        const pvF = cal.vna0 * f.unitAmount * Math.pow(1.0 + y, -t);
        const contribDur = (t * pvF) / (base.pu * (1.0 + y));
        for (let b = 0; b < KRD_BUCKETS.length; b += 1) {
          const bk = KRD_BUCKETS[b];
          if (t >= bk.min && (t < bk.max || b === KRD_BUCKETS.length - 1)) {
            krd[bk.key] += contribDur;
            break;
          }
        }
      }
    }

    const spreadCostPct = qBuy.pu > 0 && qSell.pu > 0 && bond.available_buy
      ? ((qBuy.pu - qSell.pu) / qBuy.pu) * 100.0
      : 0.0;

    return {
      refPuBuy: qBuy.pu,
      refPuSell: qSell.pu,
      refRateBuy: qBuy.ratePct,
      refRateSell: qSell.ratePct,
      units,
      macDuration: base.macDur,
      modDuration: base.modDur,
      effDuration: effDur,
      convexity: effConv,
      dv01Unit: base.pu * effDur * 0.0001,
      dv01Position,
      krd,
      spreadCostPct,
      spreadCostBrl: (spreadCostPct / 100.0) * investAmount,
    };
  }

  /**
   * Calcula a alíquota efetiva de custódia B3 (2025/2026) aplicável ao título no evento.
   */
  function computeEffectiveCustodyRate(bond, investAmount, exitDateIso, options) {
    const opts = options || {};
    const minWage = Number(opts.minWageBrl || DEFAULT_MIN_WAGE_BRL);
    const selicExemptRatio = opts.selicExcessRatio !== undefined
      ? clamp(Number(opts.selicExcessRatio), 0.0, 1.0)
      : (investAmount > B3_SELIC_EXEMPT_BRL ? (investAmount - B3_SELIC_EXEMPT_BRL) / investAmount : 0.0);

    if (bond.family === 'selic') {
      return B3_CUSTODY_STD * selicExemptRatio;
    }

    if (bond.family === 'renda_mais' || bond.family === 'educa_mais') {
      const convIso = bond.conv_date || bond.maturity_date;
      if (exitDateIso >= convIso) {
        const limitSm = bond.family === 'renda_mais' ? 6 : 4;
        const nMonths = Number(bond.amortization_months || (bond.family === 'renda_mais' ? 240 : 60));
        const estMonthlyIncome = Number(opts.estMonthlyIncomeBrl || (investAmount / Math.max(1, nMonths)));
        const exemptLimit = limitSm * minWage;
        if (estMonthlyIncome <= exemptLimit) return 0.0;
        const excessRatio = (estMonthlyIncome - exemptLimit) / estMonthlyIncome;
        return B3_CUSTODY_EXCESS_RE * excessRatio;
      }
      // Resgate antecipado antes da conversão: taxa padrão conservadora 0,20% a.a.
      return B3_CUSTODY_STD;
    }

    return B3_CUSTODY_STD;
  }

  /**
   * Simulação completa de carregamento + marcação a mercado + reinvestimento de cupons + impostos e custódia B3.
   */
  function simulateHolding(bond, params) {
    const p = params || {};
    const refDateIso = p.refDateIso || bond.ref_date;
    const investAmount = Math.max(0.01, Number(p.investAmount || 10000));
    const entrySideBuy = p.entrySideBuy !== undefined ? Boolean(p.entrySideBuy && bond.available_buy) : Boolean(bond.available_buy);
    const entryQuote = getRefQuote(bond, entrySideBuy);
    const sellQuote = getRefQuote(bond, false);
    const exitDateIsoRaw = p.exitDateIso || bond.maturity_date;
    const exitDateIso = exitDateIsoRaw > bond.maturity_date ? bond.maturity_date : (exitDateIsoRaw < refDateIso ? refDateIso : exitDateIsoRaw);

    const dcHold = dcBetween(refDateIso, exitDateIso);
    const duHold = duBetween(refDateIso, exitDateIso);
    const atMaturity = exitDateIso >= bond.maturity_date;

    const baseIpcaPct = Number(p.baseIpcaPct !== undefined ? p.baseIpcaPct : 4.5);
    const ipcaShockPp = Number(p.ipcaShockPp || 0);
    const effIpcaPct = Math.max(-2.0, baseIpcaPct + ipcaShockPp);

    const baseSelicPct = Number(p.baseSelicPct !== undefined ? p.baseSelicPct : 12.0);
    const selicShockBps = Number(p.selicShockBps || 0);
    const effSelicPct = Math.max(0.0, baseSelicPct + selicShockBps / 100.0);

    const brokerFeePctAa = Math.max(0.0, Number(p.brokerFeePctAa || 0)) / 100.0;
    const transmitSelic = p.transmitSelic !== undefined ? Boolean(p.transmitSelic) : true;
    const shocks = {
      selicShockBps,
      parallelNomBps: Number(p.parallelNomBps || 0),
      twistBps: Number(p.twistBps || 0),
      realRateBps: Number(p.realRateBps || 0),
      selicSpreadBps: Number(p.selicSpreadBps || 0),
    };

    const units = investAmount / entryQuote.pu;
    const calBuy = calibrateBondScale(bond, refDateIso, entryQuote.pu, entryQuote.ratePct);
    const calMarket = calibrateBondScale(bond, refDateIso, sellQuote.pu, sellQuote.ratePct);

    // Determina taxa de reinvestimento de cupons/parcelas
    const reinvestRateAaPct = p.reinvestRatePct !== undefined && p.reinvestRatePct !== null
      ? Number(p.reinvestRatePct)
      : effSelicPct;
    const reinvestRate = Math.max(0.0, reinvestRateAaPct) / 100.0;

    // Estima taxa de inflação para VNA em t=exit
    const vnaFactor = (du) => {
      if (bond.family === 'prefixado') return 1.0;
      if (bond.family === 'selic') return Math.pow(1.0 + effSelicPct / 100.0, du / 252.0);
      return Math.pow(1.0 + effIpcaPct / 100.0, du / 252.0);
    };
    const vnaFactorBaseCarry = (du) => {
      if (bond.family === 'prefixado') return 1.0;
      if (bond.family === 'selic') return Math.pow(1.0 + baseSelicPct / 100.0, du / 252.0);
      return Math.pow(1.0 + baseIpcaPct / 100.0, du / 252.0);
    };

    // Todos os fluxos intermediários (cupons/amortizações) pagos entre refDate e exitDate
    const allFlows = buildUnitCashFlows(bond, refDateIso);
    const interFlows = [];
    let estMonthlyIncomeBrl = 0;
    let firstAmortCount = 0;
    for (let i = 0; i < allFlows.length; i += 1) {
      const f = allFlows[i];
      if (f.type === 'amortization') {
        firstAmortCount += 1;
        if (firstAmortCount === 1) {
          estMonthlyIncomeBrl = units * calMarket.vna0 * f.unitAmount * vnaFactor(f.du);
        }
      }
      if (f.date <= exitDateIso && (f.type === 'coupon' || f.type === 'amortization')) {
        interFlows.push(f);
      }
    }

    const effCustodyAa = computeEffectiveCustodyRate(bond, investAmount, exitDateIso, {
      minWageBrl: p.minWageBrl,
      selicExcessRatio: p.selicExcessRatio,
      estMonthlyIncomeBrl,
    });
    const totalFeeAa = effCustodyAa + brokerFeePctAa;

    // 1) Processa cupons/amortizações intermediários (com imposto e custódia no evento!)
    const flowSchedule = [];
    let interGrossTotal = 0.0;
    let interGrossCarry = 0.0;
    let interCustody = 0.0;
    let interBroker = 0.0;
    let interIof = 0.0;
    let interIr = 0.0;
    let interReinvestedNet = 0.0;
    let interReinvestedGross = 0.0;
    let interReinvestedCarry = 0.0;

    for (let i = 0; i < interFlows.length; i += 1) {
      const f = interFlows[i];
      const vf = vnaFactor(f.du);
      const vfC = vnaFactorBaseCarry(f.du);
      const grossCash = units * calMarket.vna0 * f.unitAmount * vf;
      const grossCarryCash = units * calBuy.vna0 * f.unitAmount * vfC;
      const duRemFromFlow = duBetween(f.date, exitDateIso);

      // Custódia/corretora provisionada até o evento sobre a parcela
      const feeFactor = Math.pow(1.0 + totalFeeAa, f.du / 252.0) - 1.0;
      const custPart = effCustodyAa > 0 ? grossCash * feeFactor * (effCustodyAa / totalFeeAa) : 0.0;
      const brokPart = brokerFeePctAa > 0 ? grossCash * feeFactor * (brokerFeePctAa / totalFeeAa) : 0.0;

      // No cupom semestral, IR incide sobre todo o cupom; na amortização RendA+/Educa+, sobre o ganho proporcional
      const costBasisFlow = f.type === 'amortization'
        ? investAmount / Math.max(1, Number(bond.amortization_months || 60))
        : 0.0;
      const taxableFlow = Math.max(0.0, grossCash - costBasisFlow - custPart - brokPart);
      const iofF = taxableFlow * iofRateForDays(f.dc);
      const irF = (taxableFlow - iofF) * irRateForDays(f.dc);
      const netCash = grossCash - custPart - brokPart - iofF - irF;

      const reFactor = Math.pow(1.0 + reinvestRate, duRemFromFlow / 252.0);
      const reFactorCarry = Math.pow(1.0 + baseSelicPct / 100.0, duRemFromFlow / 252.0);

      interGrossTotal += grossCash;
      interGrossCarry += grossCarryCash;
      interCustody += custPart;
      interBroker += brokPart;
      interIof += iofF;
      interIr += irF;
      interReinvestedNet += netCash * reFactor;
      interReinvestedGross += grossCash * reFactor;
      interReinvestedCarry += grossCarryCash * reFactorCarry;

      flowSchedule.push({
        date: f.date,
        type: f.type,
        dc: f.dc,
        du: f.du,
        gross: grossCash,
        custody: custPart + brokPart,
        iof: iofF,
        ir: irF,
        net: netCash,
        irPct: irRateForDays(f.dc) * 100.0,
      });
    }

    // 2) Valor residual / principal em exitDate
    let redGross = 0.0;
    let redGrossCarry = 0.0;
    let redGrossRoll = 0.0;
    let exitRateUsed = entryQuote.ratePct;
    let exitPu = 0.0;
    let residualPrincipalCost = investAmount;

    if (bond.cashflow_type === 'renda_mensal') {
      const totalN = Math.max(1, Number(bond.amortization_months || 60));
      residualPrincipalCost = investAmount * Math.max(0, totalN - interFlows.length) / totalN;
    }

    if (atMaturity) {
      if (bond.cashflow_type === 'renda_mensal') {
        redGross = 0.0;
        redGrossCarry = 0.0;
        redGrossRoll = 0.0;
      } else if (bond.family === 'prefixado') {
        redGross = units * calMarket.vna0 * 1000.0;
        redGrossCarry = units * calBuy.vna0 * 1000.0;
        redGrossRoll = redGrossCarry;
      } else {
        redGross = units * calMarket.vna0 * vnaFactor(duHold);
        redGrossCarry = units * calBuy.vna0 * vnaFactorBaseCarry(duHold);
        redGrossRoll = redGrossCarry;
      }
      exitPu = units > 0 ? redGross / units : 0.0;
      exitRateUsed = sellQuote.ratePct;
    } else {
      const remYears = duBetween(exitDateIso, bond.maturity_date) / 252.0;
      const vnaExit = calMarket.vna0 * vnaFactor(duHold);
      const vnaExitCarry = calBuy.vna0 * vnaFactorBaseCarry(duHold);

      // Carry: mantém taxa de entrada (venda) e inflação/Selic base
      const pCarry = priceAtDateWithScale(bond, exitDateIso, vnaExitCarry, sellQuote.ratePct);
      redGrossCarry = units * pCarry.pu;

      // Roll-down: curva oficial interpolada no prazo restante remYears (sem choque)
      const curvePts = getCurvePointsForFamily(p.curves, bond.family, bond.cashflow_type);
      const rolledRate = (bond.family !== 'selic' && curvePts.length >= 2)
        ? (interpCurve(curvePts, remYears) ?? sellQuote.ratePct)
        : sellQuote.ratePct;
      const pRoll = priceAtDateWithScale(bond, exitDateIso, vnaExit, rolledRate);
      redGrossRoll = units * pRoll.pu;

      // Marcação a mercado com choques completos
      exitRateUsed = computeShockedRate(bond, rolledRate, remYears, shocks, transmitSelic);
      const pShock = priceAtDateWithScale(bond, exitDateIso, vnaExit, exitRateUsed);
      redGross = units * pShock.pu;
      exitPu = pShock.pu;
    }

    // 3) Custódia B3, corretora, IOF e IR no resgate final (se houver saldo residual > 0)
    let redCustody = 0.0;
    let redBroker = 0.0;
    let redIof = 0.0;
    let redIr = 0.0;
    let redNet = 0.0;

    if (redGross > 0.0) {
      const avgBalance = 0.5 * (residualPrincipalCost + redGross);
      const feeRatio = Math.pow(1.0 + totalFeeAa, duHold / 252.0) - 1.0;
      const totFee = avgBalance * feeRatio;
      redCustody = totalFeeAa > 0 ? totFee * (effCustodyAa / totalFeeAa) : 0.0;
      redBroker = totalFeeAa > 0 ? totFee * (brokerFeePctAa / totalFeeAa) : 0.0;

      const grossGainRed = Math.max(0.0, redGross - residualPrincipalCost - redCustody - redBroker);
      redIof = grossGainRed * iofRateForDays(dcHold);
      redIr = (grossGainRed - redIof) * irRateForDays(dcHold);
      redNet = Math.max(0.0, redGross - redCustody - redBroker - redIof - redIr);

      flowSchedule.push({
        date: exitDateIso,
        type: atMaturity ? 'maturity' : 'redemption',
        dc: dcHold,
        du: duHold,
        gross: redGross,
        custody: redCustody + redBroker,
        iof: redIof,
        ir: redIr,
        net: redNet,
        irPct: irRateForDays(dcHold) * 100.0,
      });
    }

    const totalGross = redGross + interReinvestedGross;
    const totalNet = redNet + interReinvestedNet;
    const totalGrossCarry = redGrossCarry + interReinvestedCarry;
    const totalGrossRoll = redGrossRoll + interReinvestedGross;

    const totalCustody = redCustody + interCustody;
    const totalBroker = redBroker + interBroker;
    const totalIof = redIof + interIof;
    const totalIr = redIr + interIr;

    const grossProfit = totalGross - investAmount;
    const netProfit = totalNet - investAmount;
    const grossReturnPct = (totalGross / investAmount - 1.0) * 100.0;
    const netReturnPct = (totalNet / investAmount - 1.0) * 100.0;
    const grossAaPct = duHold >= 5 ? (Math.pow(Math.max(0.001, totalGross / investAmount), 252.0 / duHold) - 1.0) * 100.0 : grossReturnPct;
    const netAaPct = duHold >= 5 ? (Math.pow(Math.max(0.001, totalNet / investAmount), 252.0 / duHold) - 1.0) * 100.0 : netReturnPct;

    // Decomposição aditiva exata: Carry + Roll-Down + MtM = grossProfit
    const spreadEntryDrag = (entryQuote.pu > sellQuote.pu && bond.available_buy)
      ? -((entryQuote.pu - sellQuote.pu) / entryQuote.pu) * investAmount
      : 0.0;
    const carryBrl = (totalGrossCarry - investAmount) - spreadEntryDrag;
    const rollDownBrl = totalGrossRoll - totalGrossCarry;
    const mtmBrl = totalGross - totalGrossRoll;

    return {
      bondId: bond.id,
      displayName: bond.display_name,
      refDateIso,
      exitDateIso,
      dcHold,
      duHold,
      atMaturity,
      investAmount,
      units,
      entryPu: entryQuote.pu,
      entryRatePct: entryQuote.ratePct,
      exitPu,
      exitRatePct: exitRateUsed,
      totalGross,
      totalNet,
      grossProfit,
      netProfit,
      grossReturnPct,
      netReturnPct,
      grossAaPct,
      netAaPct,
      totalCustody,
      totalBroker,
      totalIof,
      totalIr,
      effectiveCustodyPctAa: effCustodyAa * 100.0,
      irBracketPct: irRateForDays(dcHold) * 100.0,
      iofBracketPct: iofRateForDays(dcHold) * 100.0,
      decomposition: {
        spreadEntryBrl: spreadEntryDrag,
        carryBrl,
        rollDownBrl,
        mtmBrl,
        custodyBrl: -totalCustody,
        brokerBrl: -totalBroker,
        iofBrl: -totalIof,
        irBrl: -totalIr,
      },
      flowSchedule,
    };
  }

  /**
   * Gera pontos ao longo do horizonte para curva de evolução líquida / bruta.
   */
  function simulateTimeline(bond, params, nSteps) {
    const refIso = params.refDateIso || bond.ref_date;
    const exitIso = params.exitDateIso || bond.maturity_date;
    const totalDc = Math.max(1, dcBetween(refIso, exitIso));
    const steps = clamp(Number(nSteps || 24), 4, 60);
    const out = [];
    for (let i = 0; i <= steps; i += 1) {
      const frac = i / steps;
      const dt = i === steps ? exitIso : addDaysIso(refIso, Math.round(totalDc * frac));
      if (i === 0) {
        out.push({
          date: refIso,
          dc: 0,
          grossPct: 0.0,
          netPct: 0.0,
          grossVal: Number(params.investAmount || 10000),
          netVal: Number(params.investAmount || 10000),
        });
        continue;
      }
      const res = simulateHolding(bond, Object.assign({}, params, { exitDateIso: dt }));
      out.push({
        date: dt,
        dc: res.dcHold,
        grossPct: res.grossReturnPct,
        netPct: res.netReturnPct,
        grossVal: res.totalGross,
        netVal: res.totalNet,
      });
    }
    return out;
  }

  /**
   * Encontra o choque de taxa (bps) que faz o retorno líquido empatar com alvo (0 ou Selic líquida).
   */
  function solveBreakevenShockBps(bond, params, targetNetVal) {
    if (bond.family === 'selic' || params.exitDateIso >= bond.maturity_date) {
      return null;
    }
    const shockKey = bond.family === 'prefixado' ? 'parallelNomBps' : 'realRateBps';
    const evalNet = (bps) => {
      const p2 = Object.assign({}, params, {
        parallelNomBps: shockKey === 'parallelNomBps' ? bps : Number(params.parallelNomBps || 0),
        realRateBps: shockKey === 'realRateBps' ? bps : Number(params.realRateBps || 0),
      });
      return simulateHolding(bond, p2).totalNet - targetNetVal;
    };

    let lo = -1200;
    let hi = 2500;
    const fLo = evalNet(lo);
    const fHi = evalNet(hi);
    if (fLo * fHi > 0) return null;
    for (let i = 0; i < 42; i += 1) {
      const mid = 0.5 * (lo + hi);
      const fm = evalNet(mid);
      if (Math.abs(fm) < 0.05) return mid;
      if (fm > 0) lo = mid;
      else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  /**
   * Encontra a inflação média (IPCA % a.a.) em que o título IPCA+ empata com o Prefixado líquido de IR e custódia.
   */
  function solveBreakevenInflation(bondPre, bondIpca, params) {
    if (!bondPre || !bondIpca) return null;
    const diffAt = (ipcaPct) => {
      const pPre = Object.assign({}, params, { baseIpcaPct: ipcaPct, ipcaShockPp: 0 });
      const pIp = Object.assign({}, params, { baseIpcaPct: ipcaPct, ipcaShockPp: 0 });
      return simulateHolding(bondIpca, pIp).totalNet - simulateHolding(bondPre, pPre).totalNet;
    };
    let lo = -2.0;
    let hi = 25.0;
    const fLo = diffAt(lo);
    const fHi = diffAt(hi);
    if (fLo * fHi > 0) return null;
    for (let i = 0; i < 40; i += 1) {
      const mid = 0.5 * (lo + hi);
      const fm = diffAt(mid);
      if (Math.abs(fm) < 0.05) return mid;
      if (fm > 0) hi = mid;
      else lo = mid;
    }
    return 0.5 * (lo + hi);
  }

  /**
   * Simulação agregada de uma cesta personalizada de títulos do Tesouro Direto,
   * respeitando o teto único de isenção de R$ 10.000/CPF no Tesouro Selic.
   */
  function simulateBasket(items, params) {
    const clean = (items || []).filter((it) => it && it.bond && Number(it.amountBrl) > 0);
    if (!clean.length) return null;

    const totalInvest = clean.reduce((s, it) => s + Number(it.amountBrl), 0);
    const totalSelic = clean
      .filter((it) => it.bond.family === 'selic')
      .reduce((s, it) => s + Number(it.amountBrl), 0);
    const selicExcessRatio = totalSelic > B3_SELIC_EXEMPT_BRL
      ? (totalSelic - B3_SELIC_EXEMPT_BRL) / totalSelic
      : 0.0;

    let totalGross = 0;
    let totalNet = 0;
    let totalCustody = 0;
    let totalBroker = 0;
    let totalIof = 0;
    let totalIr = 0;
    let wDur = 0;
    let wConv = 0;
    let totalDv01 = 0;
    let carryBrl = 0;
    let rollDownBrl = 0;
    let mtmBrl = 0;
    let spreadEntryBrl = 0;
    const krd = { '0-2a': 0, '2-5a': 0, '5-10a': 0, '10a+': 0 };
    const cashCalendar = {}; // YYYY-MM -> gross/net
    const results = [];

    for (let i = 0; i < clean.length; i += 1) {
      const it = clean[i];
      const w = Number(it.amountBrl) / totalInvest;
      const pBond = Object.assign({}, params, {
        investAmount: Number(it.amountBrl),
        selicExcessRatio,
      });
      const sim = simulateHolding(it.bond, pBond);
      const risk = computeRiskMetrics(it.bond, Number(it.amountBrl), pBond.refDateIso || it.bond.ref_date);

      totalGross += sim.totalGross;
      totalNet += sim.totalNet;
      totalCustody += sim.totalCustody;
      totalBroker += sim.totalBroker;
      totalIof += sim.totalIof;
      totalIr += sim.totalIr;
      carryBrl += sim.decomposition.carryBrl;
      rollDownBrl += sim.decomposition.rollDownBrl;
      mtmBrl += sim.decomposition.mtmBrl;
      spreadEntryBrl += sim.decomposition.spreadEntryBrl;

      wDur += w * risk.effDuration;
      wConv += w * risk.convexity;
      totalDv01 += risk.dv01Position;
      KRD_BUCKETS.forEach((bk) => {
        krd[bk.key] += w * risk.krd[bk.key];
      });

      sim.flowSchedule.forEach((f) => {
        const ym = f.date.slice(0, 7);
        if (!cashCalendar[ym]) cashCalendar[ym] = { month: ym, gross: 0, net: 0 };
        cashCalendar[ym].gross += f.gross;
        cashCalendar[ym].net += f.net;
      });

      results.push({ bond: it.bond, weightPct: w * 100.0, amountBrl: Number(it.amountBrl), sim, risk });
    }

    const duHold = duBetween(params.refDateIso, params.exitDateIso);
    const grossReturnPct = (totalGross / totalInvest - 1.0) * 100.0;
    const netReturnPct = (totalNet / totalInvest - 1.0) * 100.0;
    const netAaPct = duHold >= 5 ? (Math.pow(Math.max(0.001, totalNet / totalInvest), 252.0 / duHold) - 1.0) * 100.0 : netReturnPct;

    return {
      totalInvest,
      totalSelic,
      selicExcessRatio,
      totalGross,
      totalNet,
      grossProfit: totalGross - totalInvest,
      netProfit: totalNet - totalInvest,
      grossReturnPct,
      netReturnPct,
      netAaPct,
      totalCustody,
      totalBroker,
      totalIof,
      totalIr,
      weightedDuration: wDur,
      weightedConvexity: wConv,
      totalDv01,
      krd,
      decomposition: {
        spreadEntryBrl,
        carryBrl,
        rollDownBrl,
        mtmBrl,
        custodyBrl: -totalCustody,
        brokerBrl: -totalBroker,
        iofBrl: -totalIof,
        irBrl: -totalIr,
      },
      calendar: Object.values(cashCalendar).sort((a, b) => a.month.localeCompare(b.month)),
      items: results,
    };
  }

  const api = {
    B3_CUSTODY_STD,
    B3_CUSTODY_EXCESS_RE,
    B3_SELIC_EXEMPT_BRL,
    DEFAULT_MIN_WAGE_BRL,
    KRD_BUCKETS,
    parseIsoDate,
    toIsoDate,
    addDaysIso,
    addMonthsIso,
    dcBetween,
    duBetween,
    iofRateForDays,
    irRateForDays,
    interpCurve,
    buildUnitCashFlows,
    discountUnitFlows,
    getRefQuote,
    calibrateBondScale,
    computeRiskMetrics,
    computeEffectiveCustodyRate,
    simulateHolding,
    simulateTimeline,
    solveBreakevenShockBps,
    solveBreakevenInflation,
    simulateBasket,
  };

  root.TesouroEngine = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
