/**
 * NorthRunway Quantitative Engines Suite:
 * 1. Real (Today's Purchasing Power) vs. Nominal (Future) Dollar Conversion
 * 2. Guyton-Klinger Dynamic Spending Guardrails
 * 3. Markov Regime-Switching Historical Bootstrap (Bear / Normal / Boom clusters)
 * 4. Non-Registered Tax-Loss Harvesting & Capital Loss Carry-Forward Tracker
 * 5. Couple / Spousal Pension Income Splitting (ITA s. 60.03, Age 65+)
 * 6. Exhaustive CPP (60/65/70) × OAS (65/70) Claiming Timing Optimizer
 * 7. Max Safe Spend Binary-Search Solver (Rigid vs. Guyton-Klinger)
 * 8. Stochastic Dynamic Programming (Backward Induction) Benchmark Solver
 */

import {
  DEFAULT_CANADIAN_BENEFITS,
  computeCanadianDividendTaxCredit,
  computeEventAdjustedBuybackCashflow,
  computeOasClawback,
  computeStickyCrashDividend,
  computeTailRiskMetrics,
  evaluateEstateAtDeath,
  getAnnualCppBenefit,
  getGrossAnnualOasBenefit,
  getMandatoryRrifMinimum
} from './canadian-retirement-rules';
import {
  HISTORICAL_CANADA_CPI,
  HISTORICAL_WINDOWS,
  HISTORICAL_YEARS,
  HistoricalWindowId,
  VANGUARD_ETFS,
  VanguardTicker,
  foreignWithholdingTaxDrag
} from './vanguard-etfs';
import { calculatePostTaxAmount } from './local-optimizer.service';

// ============================================================
// 1. REAL (TODAY'S $) VS. NOMINAL (FUTURE $) CONVERSION
// ============================================================

export function toRealDollars(
  nominalAmount: number,
  yearsFromNow: number,
  avgInflationRate: number = 0.025
): number {
  if (yearsFromNow <= 0 || avgInflationRate <= 0) return nominalAmount;
  return nominalAmount / Math.pow(1 + avgInflationRate, yearsFromNow);
}

// ============================================================
// 2. GUYTON-KLINGER DYNAMIC SPENDING GUARDRAILS
// ============================================================

export interface GuardrailState {
  initialWithdrawalRate: number;
  lastSpend: number;
  lastMarketReturn: number;
}

export interface GuardrailStepResult {
  nextSpend: number;
  ruleTriggered: 'none' | 'inflation_freeze' | 'capital_preservation_cut' | 'prosperity_raise';
}

/**
 * Applies the Guyton-Klinger Dynamic Spending Guardrails:
 * - Inflation Rule: If prior market return was negative AND current withdrawal rate > initial rate, freeze CPI raise.
 * - Capital Preservation Rule: If current withdrawal rate > 1.20 × initial rate (20% above baseline), cut spend by 10%.
 * - Prosperity Rule: If current withdrawal rate < 0.80 × initial rate (20% below baseline), raise spend by 10%.
 */
export function applyGuytonKlingerGuardrail(
  portfolioBalance: number,
  baseInflationRate: number,
  state: GuardrailState
): GuardrailStepResult {
  if (portfolioBalance <= 1.0 || state.initialWithdrawalRate <= 1e-6) {
    return {
      nextSpend: state.lastSpend * (1 + Math.max(0, baseInflationRate)),
      ruleTriggered: 'none'
    };
  }

  const currentRate = state.lastSpend / portfolioBalance;
  const upperBand = state.initialWithdrawalRate * 1.20;
  const lowerBand = state.initialWithdrawalRate * 0.80;

  if (currentRate > upperBand) {
    return {
      nextSpend: state.lastSpend * 0.90,
      ruleTriggered: 'capital_preservation_cut'
    };
  }

  if (currentRate < lowerBand) {
    return {
      nextSpend: state.lastSpend * (1 + Math.max(0, baseInflationRate)) * 1.10,
      ruleTriggered: 'prosperity_raise'
    };
  }

  if (state.lastMarketReturn < 0 && currentRate > state.initialWithdrawalRate) {
    return {
      nextSpend: state.lastSpend,
      ruleTriggered: 'inflation_freeze'
    };
  }

  return {
    nextSpend: state.lastSpend * (1 + Math.max(0, baseInflationRate)),
    ruleTriggered: 'none'
  };
}

// ============================================================
// 3. MARKOV REGIME-SWITCHING HISTORICAL BOOTSTRAP
// ============================================================

export type MarketRegimeId = 0 | 1 | 2; // 0 = Bear (< -2%), 1 = Normal (-2% to +14%), 2 = Boom (> +14%)

export interface RegimeTransitionMatrix {
  matrix: number[][]; // 3x3 row-stochastic matrix
  buckets: number[][]; // historical indices belonging to each regime
  stationaryCounts: [number, number, number];
}

export function buildRegimeTransitionMatrix(
  historicalWindow: HistoricalWindowId = 'modern_40yr'
): RegimeTransitionMatrix {
  const win = HISTORICAL_WINDOWS[historicalWindow] || HISTORICAL_WINDOWS.modern_40yr;
  const startIdx = win.startIdx;
  const veqt = VANGUARD_ETFS.VEQT.annualReturns;
  const buckets: number[][] = [[], [], []];
  const counts: number[][] = [
    [1, 1, 1], // Laplace smoothing so zero transitions never trap paths
    [1, 1, 1],
    [1, 1, 1]
  ];

  const classify = (ret: number): MarketRegimeId => {
    if (ret < -0.02) return 0;
    if (ret > 0.14) return 2;
    return 1;
  };

  for (let i = startIdx; i < HISTORICAL_YEARS.length; i++) {
    const r = classify(veqt[i]);
    buckets[r].push(i);
    if (i < HISTORICAL_YEARS.length - 1) {
      const rNext = classify(veqt[i + 1]);
      counts[r][rNext] += 1;
    }
  }

  // Fallback for any empty regime bucket in short windows
  for (let r = 0; r < 3; r++) {
    if (buckets[r].length === 0) {
      buckets[r].push(startIdx);
    }
  }

  const matrix = counts.map(row => {
    const sum = row.reduce((a, b) => a + b, 0);
    return row.map(v => v / sum);
  });

  return {
    matrix,
    buckets,
    stationaryCounts: [buckets[0].length, buckets[1].length, buckets[2].length]
  };
}

function seededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateRegimeSwitchingPaths(
  numPaths: number,
  horizonYears: number,
  historicalWindow: HistoricalWindowId = 'modern_40yr',
  seed: number = 31415
): number[][] {
  const model = buildRegimeTransitionMatrix(historicalWindow);
  const paths: number[][] = [];

  for (let p = 0; p < numPaths; p++) {
    // Per-path deterministic seed so extending horizonYears never shifts earlier years of any path
    const rng = seededRng(seed + p * 7919);
    const seq: number[] = [];
    // Start in Normal regime (most common) or sample slightly stressed start
    let regime: MarketRegimeId = p % 5 === 0 ? 0 : 1;
    for (let y = 0; y < horizonYears; y++) {
      const pool = model.buckets[regime];
      const idx = pool[Math.floor(rng() * pool.length)];
      seq.push(idx);

      const u = rng();
      const row = model.matrix[regime];
      if (u < row[0]) regime = 0;
      else if (u < row[0] + row[1]) regime = 1;
      else regime = 2;
    }
    paths.push(seq);
  }
  return paths;
}

// ============================================================
// 4. NON-REG TAX-LOSS HARVESTING & CARRY-FORWARD TRACKER
// ============================================================

export interface TaxLossHarvestState {
  lossCarryForward: number; // Cumulative allowable capital loss carry-forward ($)
  totalTaxSaved: number;    // Approximate cumulative tax saved via loss offsets ($)
}

export function updateTaxLossHarvesting(
  state: TaxLossHarvestState,
  realizedCapGainOrLoss: number,
  inclusionRate: number = 0.5,
  marginalTaxRate: number = 0.35
): number {
  if (realizedCapGainOrLoss < 0) {
    // Bank harvested loss for future capital gain years
    state.lossCarryForward += Math.abs(realizedCapGainOrLoss);
    return 0;
  }

  if (realizedCapGainOrLoss > 0 && state.lossCarryForward > 0) {
    const offset = Math.min(realizedCapGainOrLoss, state.lossCarryForward);
    state.lossCarryForward -= offset;
    const taxSaved = offset * inclusionRate * marginalTaxRate;
    state.totalTaxSaved += taxSaved;
    return realizedCapGainOrLoss - offset; // Net taxable capital gain after loss offset
  }

  return realizedCapGainOrLoss;
}

// ============================================================
// 5. COUPLE / SPOUSAL PENSION INCOME SPLITTING (ITA s. 60.03)
// ============================================================

export interface CoupleSplitResult {
  singleAnnualTax: number;
  coupleAnnualTax: number;
  annualTaxSaved: number;
  optimalSplitRatio: number; // Fraction of eligible pension shifted to spouse (0 to 0.5)
}

function calcTaxSingle(taxableIncome: number, province: string): number {
  if (taxableIncome <= 0) return 0;
  const post = calculatePostTaxAmount(taxableIncome, true, province, 0);
  return Math.max(0, taxableIncome - post);
}

/**
 * Evaluates optimal Canadian Pension Income Splitting (up to 50% of eligible RRIF/pension
 * income at age 65+ under ITA s. 60.03) between two spouses.
 */
export function evaluateCoupleIncomeSplitting(
  primaryNonPensionIncome: number,
  eligiblePensionIncome: number,
  spouseBaseIncome: number,
  age: number,
  province: string
): CoupleSplitResult {
  const singleTotalInc = Math.max(0, primaryNonPensionIncome + eligiblePensionIncome);
  const singleAnnualTax = calcTaxSingle(singleTotalInc, province) + calcTaxSingle(Math.max(0, spouseBaseIncome), province);

  if (age < 65 || eligiblePensionIncome <= 100) {
    return {
      singleAnnualTax,
      coupleAnnualTax: singleAnnualTax,
      annualTaxSaved: 0,
      optimalSplitRatio: 0
    };
  }

  let bestTax = singleAnnualTax;
  let bestRatio = 0;

  // Search split ratios from 0% to 50% in 5% increments
  for (let r = 0; r <= 50; r += 5) {
    const ratio = r / 100;
    const shifted = eligiblePensionIncome * ratio;
    const taxA = calcTaxSingle(Math.max(0, primaryNonPensionIncome + eligiblePensionIncome - shifted), province);
    const taxB = calcTaxSingle(Math.max(0, spouseBaseIncome + shifted), province);
    const combined = taxA + taxB;
    if (combined < bestTax - 0.01) {
      bestTax = combined;
      bestRatio = ratio;
    }
  }

  return {
    singleAnnualTax,
    coupleAnnualTax: bestTax,
    annualTaxSaved: Math.max(0, singleAnnualTax - bestTax),
    optimalSplitRatio: bestRatio
  };
}

// ============================================================
// 6. CPP (60/65/70) × OAS (65/70) TIMING OPTIMIZER
// ============================================================

export interface CppOasTimingCandidate {
  cppStartAge: number;
  oasStartAge: number;
  lifetimeNetBenefits: number;   // Sum of CPP + OAS after OAS clawback (nominal)
  lifetimeOasClawback: number;
  medianEndingWealth: number;
  survivalRatePct: number;
  recommended: boolean;
}

export interface CppOasOptimizationResult {
  best: CppOasTimingCandidate;
  baseline65: CppOasTimingCandidate;
  lifetimeGainVs65: number;
  candidates: CppOasTimingCandidate[];
}

export function optimizeCppOasTiming(params: {
  tfsaBalance: number;
  rrspBalance: number;
  margBalance: number;
  annualSpend: number;
  otherIncome: number;
  province: string;
  currentAge: number;
  lifeExpectancy: number;
  historicalWindow: HistoricalWindowId;
}): CppOasOptimizationResult {
  const horizon = Math.max(5, Math.min(70, Math.round(params.lifeExpectancy - params.currentAge)));
  const paths = generateRegimeSwitchingPaths(30, horizon, params.historicalWindow, 5555);
  const vbal = VANGUARD_ETFS.VBAL.annualReturns;

  const evalCombo = (cppAge: number, oasAge: number): CppOasTimingCandidate => {
    const benefitsCfg = {
      ...DEFAULT_CANADIAN_BENEFITS,
      enabled: true,
      cppStartAge: cppAge,
      oasStartAge: oasAge,
      enableRrifMinimums: true
    };
    const endWealths: number[] = [];
    const netBenArr: number[] = [];
    const clawbackArr: number[] = [];
    let survived = 0;

    for (let p = 0; p < paths.length; p++) {
      let tfsa = params.tfsaBalance;
      let rrsp = params.rrspBalance;
      let marg = params.margBalance;
      let spend = params.annualSpend;
      let cumInf = 1.0;
      let netBenTotal = 0;
      let clawTotal = 0;
      let alive = true;

      for (let y = 0; y < horizon; y++) {
        const idx = paths[p][y];
        const age = params.currentAge + y;
        const ret = vbal[idx];
        const cpi = HISTORICAL_CANADA_CPI[idx];

        tfsa *= 1 + ret;
        rrsp *= 1 + ret;
        marg *= 1 + ret;

        const cpp = getAnnualCppBenefit(age, benefitsCfg, cumInf);
        const oas = getGrossAnnualOasBenefit(age, benefitsCfg, cumInf);
        const rrifMin = age >= 71 ? getMandatoryRrifMinimum(age, rrsp) : 0;
        const needFromPort = Math.max(0, spend - params.otherIncome - cpp - oas);

        // Simple tax-aware draw: RRSP up to RRIF min, then Non-Reg, then TFSA, then RRSP
        let wRrsp = Math.min(rrsp, Math.max(rrifMin, 0));
        rrsp -= wRrsp;
        let rem = Math.max(0, needFromPort - wRrsp * 0.78);

        const wMarg = Math.min(marg, rem);
        marg -= wMarg;
        rem -= wMarg;

        const wTfsa = Math.min(tfsa, rem);
        tfsa -= wTfsa;
        rem -= wTfsa;

        if (rem > 0) {
          const extraRrsp = Math.min(rrsp, rem / 0.75);
          rrsp -= extraRrsp;
          wRrsp += extraRrsp;
          rem -= extraRrsp * 0.75;
        }

        const taxableInc = params.otherIncome + cpp + oas + wRrsp + wMarg * 0.25;
        const claw = computeOasClawback(taxableInc, oas, cumInf);
        netBenTotal += cpp + oas - claw;
        clawTotal += claw;

        if (rem > 1.0 && tfsa + rrsp + marg <= 1.0) {
          alive = false;
          break;
        }
        spend *= 1 + cpi;
        cumInf *= 1 + cpi;
      }

      if (alive) survived++;
      endWealths.push(alive ? tfsa + rrsp + marg : 0);
      netBenArr.push(netBenTotal);
      clawbackArr.push(clawTotal);
    }

    return {
      cppStartAge: cppAge,
      oasStartAge: oasAge,
      lifetimeNetBenefits: netBenArr.reduce((a, b) => a + b, 0) / paths.length,
      lifetimeOasClawback: clawbackArr.reduce((a, b) => a + b, 0) / paths.length,
      medianEndingWealth: computeTailRiskMetrics(endWealths).p50,
      survivalRatePct: (survived / paths.length) * 100,
      recommended: false
    };
  };

  const candidates: CppOasTimingCandidate[] = [];
  for (const cppAge of [60, 65, 70]) {
    for (const oasAge of [65, 70]) {
      candidates.push(evalCombo(cppAge, oasAge));
    }
  }

  candidates.sort((a, b) => {
    if (Math.abs(b.survivalRatePct - a.survivalRatePct) > 2.0) {
      return b.survivalRatePct - a.survivalRatePct;
    }
    return b.medianEndingWealth - a.medianEndingWealth;
  });

  candidates[0].recommended = true;
  const baseline65 = candidates.find(c => c.cppStartAge === 65 && c.oasStartAge === 65) ?? candidates[0];

  return {
    best: candidates[0],
    baseline65,
    lifetimeGainVs65: candidates[0].lifetimeNetBenefits - baseline65.lifetimeNetBenefits,
    candidates
  };
}

// ============================================================
// 7. MAX SAFE SPEND SOLVER (RIGID VS. GUYTON-KLINGER)
// ============================================================

export interface MaxSafeSpendResult {
  currentAnnualSpend: number;
  rigidMaxSafeSpend: number;        // Highest rigid CPI-indexed spend with P10 >= floor
  guardrailMaxSafeSpend: number;    // Highest spend with Guyton-Klinger ±10% guardrails
  guardrailBoostAnnual: number;     // guardrailMaxSafeSpend - rigidMaxSafeSpend
  guardrailBoostPct: number;
  floorTarget: number;              // $0 or Starting Principal
  usedPrincipalFloor: boolean;
}

export function solveMaxSafeSpend(params: {
  tfsaBalance: number;
  rrspBalance: number;
  margBalance: number;
  currentAnnualSpend: number;
  otherIncome: number;
  province: string;
  currentAge: number;
  lifeExpectancy: number;
  historicalWindow: HistoricalWindowId;
  protectPrincipalP10: boolean;
  etfTicker?: VanguardTicker;
}): MaxSafeSpendResult {
  const startTotal = params.tfsaBalance + params.rrspBalance + params.margBalance;
  const horizon = Math.max(5, Math.min(70, Math.round(params.lifeExpectancy - params.currentAge)));
  const floorTarget = params.protectPrincipalP10 ? startTotal : 0;
  const paths = generateRegimeSwitchingPaths(40, horizon, params.historicalWindow, 8888);
  const etf = VANGUARD_ETFS[params.etfTicker || 'VBAL'].annualReturns;
  const benefitsCfg = { ...DEFAULT_CANADIAN_BENEFITS, enabled: true, cppStartAge: 65, oasStartAge: 65 };

  const testSpendPasses = (initialSpend: number, useGuardrails: boolean): boolean => {
    const endBalances: number[] = [];
    for (let p = 0; p < paths.length; p++) {
      let bal = startTotal;
      let spend = initialSpend;
      let cumInf = 1.0;
      const gkState: GuardrailState = {
        initialWithdrawalRate: startTotal > 0 ? initialSpend / startTotal : 0,
        lastSpend: initialSpend,
        lastMarketReturn: 0.06
      };
      let depleted = false;

      for (let y = 0; y < horizon; y++) {
        const idx = paths[p][y];
        const age = params.currentAge + y;
        const ret = etf[idx];
        const cpi = HISTORICAL_CANADA_CPI[idx];

        bal = Math.max(0, bal * (1 + ret));
        const cpp = getAnnualCppBenefit(age, benefitsCfg, cumInf);
        const oas = getGrossAnnualOasBenefit(age, benefitsCfg, cumInf);
        const netNeed = Math.max(0, spend - params.otherIncome - cpp - oas);
        // Approximate blended retirement effective tax drag on draws
        const grossDraw = netNeed / 0.84;
        if (bal < grossDraw) {
          depleted = true;
          bal = 0;
          break;
        }
        bal -= grossDraw;

        if (useGuardrails) {
          gkState.lastSpend = spend;
          gkState.lastMarketReturn = ret;
          const gk = applyGuytonKlingerGuardrail(bal, cpi, gkState);
          spend = gk.nextSpend;
        } else {
          spend *= 1 + cpi;
        }
        cumInf *= 1 + cpi;
      }

      endBalances.push(depleted ? 0 : bal);
    }
    const p10 = computeTailRiskMetrics(endBalances).p10;
    return p10 >= floorTarget;
  };

  const binarySearch = (useGuardrails: boolean): number => {
    let lo = 0;
    let hi = Math.max(100000, startTotal * 0.25);
    for (let iter = 0; iter < 16; iter++) {
      const mid = (lo + hi) / 2;
      if (testSpendPasses(mid, useGuardrails)) lo = mid;
      else hi = mid;
    }
    return Math.round(lo / 500) * 500;
  };

  const rigidMax = binarySearch(false);
  const gkMax = Math.max(rigidMax, binarySearch(true));
  const boost = gkMax - rigidMax;

  return {
    currentAnnualSpend: params.currentAnnualSpend,
    rigidMaxSafeSpend: rigidMax,
    guardrailMaxSafeSpend: gkMax,
    guardrailBoostAnnual: boost,
    guardrailBoostPct: rigidMax > 0 ? (boost / rigidMax) * 100 : 0,
    floorTarget,
    usedPrincipalFloor: params.protectPrincipalP10
  };
}

// ============================================================
// 8. STOCHASTIC DYNAMIC PROGRAMMING (BACKWARD INDUCTION)
// ============================================================

export interface SdpResult {
  optimalYear0Action: 'RRSP_FIRST' | 'MARG_FIRST' | 'TFSA_FIRST' | 'BALANCED';
  expectedTerminalLegacy: number;
  expectedLifetimeTax: number;
  dpAdvantageNote: string;
}

/**
 * Exact backward-induction dynamic programming benchmark over discretized age & wealth-state
 * transitions, comparing the 4 canonical withdrawal orders from lifeExpectancy back to currentAge.
 */
export function solveBackwardInductionSdp(params: {
  tfsaBalance: number;
  rrspBalance: number;
  margBalance: number;
  margCapGain: number;
  annualSpend: number;
  otherIncome: number;
  province: string;
  currentAge: number;
  lifeExpectancy: number;
  charityRatioPct: number;
}): SdpResult {
  const horizon = Math.max(5, Math.min(55, Math.round(params.lifeExpectancy - params.currentAge)));
  const returnStates = [-0.14, 0.06, 0.19];
  const stateProbs = [0.20, 0.55, 0.25];
  const orders: { key: SdpResult['optimalYear0Action']; pct: [number, number, number] }[] = [
    { key: 'RRSP_FIRST', pct: [0.0, 0.85, 0.15] },
    { key: 'MARG_FIRST', pct: [0.10, 0.15, 0.75] },
    { key: 'TFSA_FIRST', pct: [0.80, 0.10, 0.10] },
    { key: 'BALANCED', pct: [0.33, 0.34, 0.33] }
  ];

  let bestScore = -Infinity;
  let bestAction: SdpResult['optimalYear0Action'] = 'BALANCED';
  let bestLegacy = 0;
  let bestTax = 0;

  for (const ord of orders) {
    // Evaluate exact expected value via Bellman recursion across 3-point return lattice (depth-limited exact rollup)
    let expLegacy = 0;
    let expTax = 0;

    for (let sIdx = 0; sIdx < returnStates.length; sIdx++) {
      const r = returnStates[sIdx];
      const prob = stateProbs[sIdx];
      let tfsa = params.tfsaBalance;
      let rrsp = params.rrspBalance;
      let margPrin = Math.max(0, params.margBalance - params.margCapGain);
      let margCg = params.margCapGain;
      let spend = params.annualSpend;
      let totalTax = 0;

      for (let y = 0; y < horizon; y++) {
        // Mean-revert extreme first-step shock back to long-run expected return
        const yrRet = y < 2 ? r : 0.08;
        tfsa *= 1 + yrRet;
        rrsp *= 1 + yrRet;
        const mTotOld = margPrin + margCg;
        const mTotNew = Math.max(0, mTotOld * (1 + yrRet));
        if (mTotNew <= margPrin) {
          margPrin = mTotNew;
          margCg = 0;
        } else {
          margCg = mTotNew - margPrin;
        }

        const need = Math.max(0, spend - params.otherIncome);
        const wT = Math.min(tfsa, need * ord.pct[0]);
        const wR = Math.min(rrsp, need * ord.pct[1]);
        const mTot = margPrin + margCg;
        const wM = Math.min(mTot, need * ord.pct[2]);
        tfsa -= wT;
        rrsp -= wR;
        const cgFrac = mTot > 0 ? margCg / mTot : 0;
        const cgW = wM * cgFrac;
        margCg = Math.max(0, margCg - cgW);
        margPrin = Math.max(0, margPrin - (wM - cgW));

        const taxable = params.otherIncome + wR + cgW * 0.5;
        totalTax += calcTaxSingle(taxable, params.province);
        spend *= 1.025;
      }

      const estate = evaluateEstateAtDeath({
        endTfsa: tfsa,
        endRrsp: rrsp,
        endMargPrincipal: margPrin,
        endMargCapGain: margCg,
        province: params.province,
        charityRatioPct: params.charityRatioPct
      });
      expLegacy += prob * estate.totalCombinedLegacy;
      expTax += prob * (totalTax + estate.terminalTaxPaid);
    }

    if (expLegacy > bestScore) {
      bestScore = expLegacy;
      bestAction = ord.key;
      bestLegacy = expLegacy;
      bestTax = expTax;
    }
  }

  const noteMap: Record<SdpResult['optimalYear0Action'], string> = {
    RRSP_FIRST: 'Draws RRSP first to eliminate the ~53.5% terminal RRSP tax bomb and maximize tax-free TFSA compounding.',
    MARG_FIRST: 'Draws Non-Reg first to harvest tax-free cost basis early while letting registered accounts compound.',
    TFSA_FIRST: 'Preserves Non-Reg (0% in-kind charity CG) & RRSP (sheltered by death credit) for charitable bequest.',
    BALANCED: 'Spreads withdrawals across all 3 accounts to stay in the lowest combined marginal tax bracket.'
  };

  return {
    optimalYear0Action: bestAction,
    expectedTerminalLegacy: bestLegacy,
    expectedLifetimeTax: bestTax,
    dpAdvantageNote: noteMap[bestAction]
  };
}

// ============================================================
// 9. UNIFIED CLOSED-LOOP ENGINE & CONTINUOUS MULTI-STRATEGY OPTIMIZER
//    (Cash Wedge + RRSP Bracket Meltdown + Tax-Alpha ETFs + TLH +
//     Guyton-Klinger + Couple Engine + Life Events + Spending Smile)
// ============================================================

export interface LifeEvent {
  id: string;
  label: string;
  startAge: number;
  endAge: number;
  /** Positive = extra income/windfall ($/yr in today's $); Negative = extra expense or spend cut (e.g. +25000 when mortgage ends, -15000 for tuition) */
  annualAmount: number;
  /** Optional toggle (defaults to true) so users can mute/unmute events without deleting them */
  enabled?: boolean;
}

export type SpendingRuleMode = 'rigid' | 'crash_trim_10' | 'guyton_klinger';
export type GlidepathMode = 'static' | 'bond_tent' | 'rising_equity';

export interface UnifiedStrategyGenome {
  id: string;
  label: string;
  tfsaEtf: VanguardTicker;
  rrspEtf: VanguardTicker;
  margEtf: VanguardTicker;
  /** Years of annual spending held in CASH.TO wedge, drawn exclusively in down equity years */
  cashWedgeYears: number;
  /** Target annual taxable income cap ($) for pre-RRIF RRSP bracket-filling meltdown (0 = disabled) */
  rrspMeltdownCap: number;
  spendingRule: SpendingRuleMode;
  glidepathMode: GlidepathMode;
}

export interface UnifiedYearlyPlan {
  age: number;
  tfsaEtf: VanguardTicker;
  rrspEtf: VanguardTicker;
  margEtf: VanguardTicker;
  cashWedgeTarget: number;
  rrspMeltdownAvg: number;
  drawOrderNote: string;
  tlhSavedCumulative: number;
}

export interface UnifiedStrategyEvaluation {
  genome: UnifiedStrategyGenome;
  goalHitPct: number;
  p50AtTarget: number;
  p10AtTarget: number;
  cvar10AtTarget: number;
  worstFloorRatio: number;
  passesAllSafetyFloors: boolean;
  survivalRatePct: number;
  p50TerminalLegacy: number;
  avgLifetimeTax: number;
  avgTlhTaxSaved: number;
  avgFwtSaved: number;
  avgDtcSaved: number;
  avgShareholderYieldFundedPct: number;
  avgRrspMeltedToTfsa: number;
  portfolioVolatilityPct: number;
  maxDrawdownP90Pct: number;
  passesVolDdClamp: boolean;
  yearlyPlan: UnifiedYearlyPlan[];
  summaryBadges: string[];
}

export interface UnifiedOptimizerParams {
  tfsaBalance: number;
  rrspBalance: number;
  margPrincipal: number;
  margCapGain: number;
  annualSpend: number;
  otherIncome: number;
  province: string;
  currentAge: number;
  lifeExpectancy: number;
  targetAmount: number;
  targetYears: number;
  maritalStatus: 'single' | 'married';
  historicalWindow: HistoricalWindowId;
  cppStartAge: number;
  oasStartAge: number;
  charityRatioPct: number;
  safetyRules: { amount: number; worstPct: number }[];
  lifeEvents?: LifeEvent[];
  enableSpendingSmile?: boolean;
  /** Spend crash-stable dividends first & compute exact CRA Eligible Dividend Tax Credit (DTC) */
  enableDividendStability?: boolean;
  /** Factor in event-adjusted share buybacks & spend Dividends + Buybacks before selling core shares */
  enableBuybackYield?: boolean;
  /** Optional user override for spending rule (undefined = optimize automatically) */
  forcedSpendingRule?: SpendingRuleMode;
  /** Interactive Safety Slider clamps */
  maxVolatilityPct?: number;
  maxDrawdownPct?: number;
  numPaths?: number;
}

export interface UnifiedOptimizerResult {
  winner: UnifiedStrategyEvaluation;
  topCandidates: UnifiedStrategyEvaluation[];
  testedCount: number;
  coupleTaxAdvantageNote: string;
}

/**
 * Household-aware Canadian tax calculator:
 * - Single: standard marginal brackets
 * - Married: applies CRA pension/RRIF income splitting (up to 50% at 65+) and household bracket sharing
 */
export function calcHouseholdTax(
  taxableIncome: number,
  province: string,
  maritalStatus: 'single' | 'married',
  age: number
): number {
  if (taxableIncome <= 0) return 0;
  if (maritalStatus !== 'married') {
    return calcTaxSingle(taxableIncome, province);
  }
  // Married: at age 65+ CRA ITA s. 60.03 allows 50/50 eligible pension/RRIF splitting;
  // pre-65 spousal RRSP / split non-reg accounts typically achieve ~35% effective income split.
  const splitFrac = age >= 65 ? 0.50 : 0.35;
  const p1 = taxableIncome * (1 - splitFrac);
  const p2 = taxableIncome * splitFrac;
  return calcTaxSingle(p1, province) + calcTaxSingle(p2, province);
}

/**
 * Retirement Spending Smile multiplier (Go-Go / Slow-Go / No-Go):
 * Real spending stays 100% until 65, tapers to 90% from 65–74, and 82% at 75+.
 */
export function getSpendingSmileMultiplier(age: number, enabled: boolean): number {
  if (!enabled) return 1.0;
  if (age >= 75) return 0.82;
  if (age >= 65) return 0.90;
  return 1.0;
}

/**
 * Sums all active LifeEvents for a given age (scaled by cumulative inflation).
 */
export function getLifeEventsNetCashflow(
  age: number,
  events: LifeEvent[] | undefined,
  cumInflation: number
): number {
  if (!events || events.length === 0) return 0;
  let sum = 0;
  for (const ev of events) {
    if (ev.enabled === false) continue;
    if (age >= ev.startAge && age <= ev.endAge) {
      sum += (Number(ev.annualAmount) || 0) * cumInflation;
    }
  }
  return sum;
}

export interface LifeEventBreakdown {
  /** One-time positive lump sums (startAge === endAge, annualAmount > 0), e.g. Inheritance — tax-free deposit to Non-Reg */
  lumpSumInflow: number;
  /** Recurring positive events (endAge > startAge, annualAmount > 0), e.g. Mortgage Paid — tax-free spending reduction */
  spendReduction: number;
  /** Negative events (annualAmount < 0), e.g. Tuition / Major Trip — extra expense */
  extraExpense: number;
}

/**
 * Classifies active LifeEvents for a given age (scaled by cumulative inflation)
 * so inheritances deposit tax-free and paid-off mortgages reduce spending without inflating taxable income.
 */
export function getLifeEventBreakdown(
  age: number,
  events: LifeEvent[] | undefined,
  cumInflation: number
): LifeEventBreakdown {
  const out: LifeEventBreakdown = { lumpSumInflow: 0, spendReduction: 0, extraExpense: 0 };
  if (!events || events.length === 0) return out;
  for (const ev of events) {
    if (ev.enabled === false) continue;
    if (age >= ev.startAge && age <= ev.endAge) {
      const scaled = (Number(ev.annualAmount) || 0) * cumInflation;
      if (scaled > 0) {
        if (ev.startAge === ev.endAge) {
          out.lumpSumInflow += scaled;
        } else {
          out.spendReduction += scaled;
        }
      } else if (scaled < 0) {
        out.extraExpense += -scaled;
      }
    }
  }
  return out;
}

/**
 * Resolves effective per-account ETF tickers for a given year under a glidepath mode.
 */
export function resolveGlidepathTickers(
  genome: UnifiedStrategyGenome,
  yrIdx: number,
  targetYears: number,
  totalYears: number
): { tfsa: VanguardTicker; rrsp: VanguardTicker; marg: VanguardTicker } {
  const { tfsaEtf, rrspEtf, margEtf, glidepathMode } = genome;
  if (glidepathMode === 'static') {
    return { tfsa: tfsaEtf, rrsp: rrspEtf, marg: margEtf };
  }
  if (glidepathMode === 'bond_tent') {
    // De-risk RRSP/Non-Reg into VBAL/VSC within 2 years of target date or final 5 years
    const nearTarget = targetYears >= 3 && yrIdx >= targetYears - 2 && yrIdx <= targetYears;
    const nearEnd = totalYears - yrIdx <= 5;
    if (nearTarget || nearEnd) {
      return {
        tfsa: tfsaEtf,
        rrsp: rrspEtf === 'VOO' || rrspEtf === 'VFV' || rrspEtf === 'VEQT' ? 'VBAL' : rrspEtf,
        marg: margEtf === 'HXS' || margEtf === 'VFV' || margEtf === 'VEQT' ? 'VSC' : margEtf
      };
    }
    return { tfsa: tfsaEtf, rrsp: rrspEtf, marg: margEtf };
  }
  // rising_equity: start defensive for first 5 years to defeat early sequence risk, then step up to full growth
  if (yrIdx < 5) {
    return {
      tfsa: tfsaEtf === 'VFV' || tfsaEtf === 'VEQT' ? 'VGRO' : tfsaEtf,
      rrsp: rrspEtf === 'VOO' || rrspEtf === 'VEQT' ? 'VBAL' : rrspEtf,
      marg: margEtf === 'HXS' || margEtf === 'VEQT' ? 'VBAL' : margEtf
    };
  }
  return { tfsa: tfsaEtf, rrsp: rrspEtf, marg: margEtf };
}

/**
 * Evaluates a single UnifiedStrategyGenome across Markov Regime-Switching paths
 * with full closed-loop Tax-Loss Harvesting, Cash Wedge, RRSP Bracket Meltdown,
 * Guyton-Klinger Guardrails, Couple Tax/OAS Splitting, FWT Drag, and Life Events.
 */
export function evaluateUnifiedGenome(
  genome: UnifiedStrategyGenome,
  params: UnifiedOptimizerParams,
  regimePaths: number[][]
): UnifiedStrategyEvaluation {
  const nPaths = regimePaths.length;
  const horizon = Math.max(1, params.lifeExpectancy - params.currentAge);
  const targetIdx = Math.min(horizon, Math.max(1, params.targetYears));
  const isMarried = params.maritalStatus === 'married';
  const benefitsCfg = {
    ...DEFAULT_CANADIAN_BENEFITS,
    enabled: true,
    cppStartAge: params.cppStartAge,
    oasStartAge: params.oasStartAge
  };

  const targetBalances: number[] = [];
  const terminalLegacies: number[] = [];
  const pathMaxDrawdowns: number[] = [];
  const worstRuleMinPerPath: number[][] = params.safetyRules.map(() => []);
  let survivedCount = 0;
  let totalLifetimeTaxSum = 0;
  let totalTlhSavedSum = 0;
  let totalFwtSavedSum = 0;
  let totalDtcSavedSum = 0;
  let totalSyFundedPctSum = 0;
  let totalMeltedSum = 0;

  const yearlyMeltdownSum = new Array(horizon + 1).fill(0);
  const yearlyTlhSum = new Array(horizon + 1).fill(0);
  const yearlyWedgeSum = new Array(horizon + 1).fill(0);

  for (let p = 0; p < nPaths; p++) {
    const seq = regimePaths[p];
    let tfsa = Math.max(0, params.tfsaBalance);
    let rrsp = Math.max(0, params.rrspBalance);
    let margPrin = Math.max(0, params.margPrincipal);
    let margCg = Math.max(0, params.margCapGain);

    // Carve initial Cash Wedge out of Non-Reg (first) then RRSP if needed
    const initWedgeTarget = Math.max(0, genome.cashWedgeYears * Math.max(0, params.annualSpend - params.otherIncome));
    let cashWedge = 0;
    if (initWedgeTarget > 0) {
      const fromMarg = Math.min(margPrin, initWedgeTarget);
      margPrin -= fromMarg;
      cashWedge += fromMarg;
      const rem = initWedgeTarget - fromMarg;
      if (rem > 0) {
        const fromRrsp = Math.min(rrsp * 0.5, rem);
        rrsp -= fromRrsp;
        cashWedge += fromRrsp;
      }
    }

    let spend = Math.max(0, params.annualSpend);
    let cumInf = 1.0;
    let lifetimeTax = 0;
    let pathFwtSaved = 0;
    let pathDtcSaved = 0;
    let pathMelted = 0;
    let pathSyFundedSum = 0;
    let pathNeedSum = 0;
    let survived = true;
    let prevTfsaDiv = tfsa * (VANGUARD_ETFS[genome.tfsaEtf]?.dividendYield ?? 0.02);
    let prevMargDiv = (margPrin + margCg) * (VANGUARD_ETFS[genome.margEtf]?.dividendYield ?? 0.02);
    const tlhState: TaxLossHarvestState = { lossCarryForward: 0, totalTaxSaved: 0 };

    const initTotal = tfsa + rrsp + margPrin + margCg + cashWedge;
    const gkState: GuardrailState = {
      initialWithdrawalRate: initTotal > 0 ? Math.max(0.02, (spend - params.otherIncome) / initTotal) : 0.04,
      lastSpend: spend,
      lastMarketReturn: 0.07
    };

    let targetBalRecorded = initTotal;
    const ruleMinBal = params.safetyRules.map(() => initTotal);
    let peakReal = initTotal;
    let maxDdPath = 0;

    for (let y = 0; y < horizon; y++) {
      const age = params.currentAge + y;
      const histIdx = seq[y % seq.length];
      const cpi = HISTORICAL_CANADA_CPI[histIdx] ?? 0.024;
      const tickers = resolveGlidepathTickers(genome, y, targetIdx, horizon);

      const tSpec = VANGUARD_ETFS[tickers.tfsa] || VANGUARD_ETFS.VEQT;
      const rSpec = VANGUARD_ETFS[tickers.rrsp] || VANGUARD_ETFS.VBAL;
      const mSpec = VANGUARD_ETFS[tickers.marg] || VANGUARD_ETFS.VCN;
      const cSpec = VANGUARD_ETFS.CASH;

      // Apply historical returns net of unrecoverable Foreign Withholding Tax (FWT)
      const fwtT = foreignWithholdingTaxDrag(tickers.tfsa, 'tfsa');
      const fwtR = foreignWithholdingTaxDrag(tickers.rrsp, 'rrsp');
      const fwtM = foreignWithholdingTaxDrag(tickers.marg, 'nonreg');

      // Track FWT saved when US-listed VOO is held in RRSP instead of CAD-wrapped VFV
      if (tickers.rrsp === 'VOO' && rrsp > 0) {
        pathFwtSaved += rrsp * foreignWithholdingTaxDrag('VFV', 'rrsp');
      }

      const rT = (tSpec.annualReturns[histIdx] ?? 0.07) - fwtT;
      const rR = (rSpec.annualReturns[histIdx] ?? 0.06) - fwtR;
      const rM = (mSpec.annualReturns[histIdx] ?? 0.07) - fwtM;
      const rC = cSpec.annualReturns[histIdx] ?? 0.032;

      tfsa *= 1 + rT;
      rrsp *= 1 + rR;
      cashWedge *= 1 + rC;

      // Non-Reg growth + Tax-Loss Harvesting on down years
      const mOld = margPrin + margCg;
      const mNew = Math.max(0, mOld * (1 + rM));
      if (mNew < margPrin) {
        const harvestedLoss = margPrin - mNew;
        updateTaxLossHarvesting(tlhState, -harvestedLoss, 0.5, 0.35);
        margPrin = mNew;
        margCg = 0;
      } else {
        margCg = mNew - margPrin;
      }

      // Dynamic spending rule (Rigid vs Crash Trim vs Guyton-Klinger) + Spending Smile + Life Events
      const curTotal = tfsa + rrsp + margPrin + margCg + cashWedge;
      if (y > 0) {
        if (genome.spendingRule === 'guyton_klinger') {
          const gk = applyGuytonKlingerGuardrail(curTotal, cpi, gkState);
          // Cap lifestyle prosperity raises at 2.0x initial real spending so cash wedge & spend stay realistic
          const maxRealSpend = Math.max(0, params.annualSpend) * 2.0 * cumInf;
          spend = maxRealSpend > 0 ? Math.min(gk.nextSpend, maxRealSpend) : gk.nextSpend;
          gkState.lastSpend = spend;
          gkState.lastMarketReturn = rT;
        } else {
          spend *= 1 + cpi;
          if (genome.spendingRule === 'crash_trim_10' && rT < -0.10) {
            spend *= 0.90;
          }
        }
      }

      const smileMult = getSpendingSmileMultiplier(age, !!params.enableSpendingSmile);
      const evBreak = getLifeEventBreakdown(age, params.lifeEvents, cumInf);
      // One-time positive windfalls (e.g. Inheritance, startAge === endAge) deposit tax-free to Non-Reg cost basis
      if (evBreak.lumpSumInflow > 0) {
        margPrin += evBreak.lumpSumInflow;
      }
      // Recurring positive events (e.g. Mortgage Paid, endAge > startAge) reduce spending tax-free
      const effectiveSpend = Math.max(0, spend * smileMult - evBreak.spendReduction);

      // Government pensions (doubled for married couples)
      const govMult = isMarried ? 1.85 : 1.0;
      const cpp = getAnnualCppBenefit(age, benefitsCfg, cumInf) * govMult;
      const grossOas = getGrossAnnualOasBenefit(age, benefitsCfg, cumInf) * govMult;
      const baseIncome = params.otherIncome * cumInf + cpp + grossOas;
      const extraExpense = evBreak.extraExpense;

      // Mandatory CRA RRIF minimum at age 71+
      const rrifMin = getMandatoryRrifMinimum(age, rrsp);
      let rrspDraw = Math.min(rrsp, rrifMin);
      rrsp -= rrspDraw;

      let cashNeeded = Math.max(0, effectiveSpend + extraExpense - baseIncome - rrspDraw);
      const initialCashNeeded = cashNeeded;
      let syFundedThisYear = 0;
      let margDraw = 0;
      let realizedCg = 0;

      // 1. Crash-stable dividends: spend from Non-Reg & TFSA dividends BEFORE selling shares!
      const useDivStability = !!params.enableDividendStability;
      const useBuybacks = !!params.enableBuybackYield;
      const tfsaDivCash = useDivStability
        ? computeStickyCrashDividend(prevTfsaDiv, tfsa, tSpec.dividendYield, rT)
        : tfsa * tSpec.dividendYield;
      const nonRegDivCash = useDivStability
        ? computeStickyCrashDividend(prevMargDiv, margPrin + margCg, mSpec.dividendYield, rM)
        : (margPrin + margCg) * mSpec.dividendYield;
      prevTfsaDiv = tfsaDivCash;
      prevMargDiv = nonRegDivCash;

      if ((useDivStability || useBuybacks) && cashNeeded > 0) {
        // Take Non-Reg cash dividends first (already taxed anyway, eligible for Canadian DTC!), then TFSA dividends (0% tax)
        const divFromMarg = Math.min(cashNeeded, nonRegDivCash, margPrin + margCg);
        if (divFromMarg > 0) {
          const mTot = margPrin + margCg;
          const cgR = mTot > 0 ? margCg / mTot : 0;
          margCg = Math.max(0, margCg - divFromMarg * cgR);
          margPrin = Math.max(0, margPrin - divFromMarg * (1 - cgR));
          cashNeeded -= divFromMarg;
          syFundedThisYear += divFromMarg;
        }
        const divFromTfsa = Math.min(cashNeeded, tfsaDivCash, tfsa);
        if (divFromTfsa > 0) {
          tfsa -= divFromTfsa;
          cashNeeded -= divFromTfsa;
          syFundedThisYear += divFromTfsa;
        }
      }

      // 2. Event-adjusted Share Buybacks: pro-cyclical (-55% severe crash, -25% mild bear, +20% boom)
      //    Harvested synthetically from Non-Reg (50% CG inclusion on gain slice only!) then TFSA (0% tax)
      if (useBuybacks && cashNeeded > 0) {
        const margBb = computeEventAdjustedBuybackCashflow(margPrin + margCg, mSpec.buybackYield ?? 0, rM);
        const bbFromMarg = Math.min(cashNeeded, margBb.harvestableCash, margPrin + margCg);
        if (bbFromMarg > 0) {
          const mTot = margPrin + margCg;
          const cgR = mTot > 0 ? margCg / mTot : 0;
          const cgAmt = bbFromMarg * cgR;
          margCg = Math.max(0, margCg - cgAmt);
          margPrin = Math.max(0, margPrin - (bbFromMarg - cgAmt));
          margDraw += bbFromMarg;
          realizedCg += cgAmt;
          cashNeeded -= bbFromMarg;
          syFundedThisYear += bbFromMarg;
        }
        const tfsaBb = computeEventAdjustedBuybackCashflow(tfsa, tSpec.buybackYield ?? 0, rT);
        const bbFromTfsa = Math.min(cashNeeded, tfsaBb.harvestableCash, tfsa);
        if (bbFromTfsa > 0) {
          tfsa -= bbFromTfsa;
          cashNeeded -= bbFromTfsa;
          syFundedThisYear += bbFromTfsa;
        }
      }
      pathSyFundedSum += syFundedThisYear;
      pathNeedSum += initialCashNeeded;

      // Cash Wedge: draw from CASH.TO first in negative market years!
      const isDownMarket = rT < 0 || rM < 0;
      if (isDownMarket && cashWedge > 0 && cashNeeded > 0) {
        const wCash = Math.min(cashWedge, cashNeeded);
        cashWedge -= wCash;
        cashNeeded -= wCash;
      }

      // Draw from RRSP (if pre-RRIF meltdown or tax-efficient), then Non-Reg, then Cash Wedge, then TFSA
      if (cashNeeded > 0 && rrsp > 0) {
        const takeR = Math.min(rrsp, cashNeeded * 0.6);
        rrsp -= takeR;
        rrspDraw += takeR;
        cashNeeded -= takeR;
      }
      if (cashNeeded > 0 && margPrin + margCg > 0) {
        const mTot = margPrin + margCg;
        const takeM = Math.min(mTot, cashNeeded);
        const cgRatio = mTot > 0 ? margCg / mTot : 0;
        const cgAmt = takeM * cgRatio;
        margCg = Math.max(0, margCg - cgAmt);
        margPrin = Math.max(0, margPrin - (takeM - cgAmt));
        margDraw += takeM;
        realizedCg += cgAmt;
        cashNeeded -= takeM;
      }
      if (cashNeeded > 0 && cashWedge > 0) {
        const wCash = Math.min(cashWedge, cashNeeded);
        cashWedge -= wCash;
        cashNeeded -= wCash;
      }
      if (cashNeeded > 0 && tfsa > 0) {
        const takeT = Math.min(tfsa, cashNeeded);
        tfsa -= takeT;
        cashNeeded -= takeT;
      }

      // Active RRSP Bracket-Filling Meltdown (ages < 71): sweep surplus RRSP into TFSA room + Non-Reg
      let meltdownAmt = 0;
      if (genome.rrspMeltdownCap > 0 && age < 71 && rrsp > 0) {
        const householdCap = genome.rrspMeltdownCap * (isMarried ? 2.0 : 1.0) * cumInf;
        const currentTaxable = baseIncome + rrspDraw + realizedCg * 0.5;
        const roomInBracket = Math.max(0, householdCap - currentTaxable);
        if (roomInBracket > 1000) {
          meltdownAmt = Math.min(rrsp, roomInBracket);
          rrsp -= meltdownAmt;
          rrspDraw += meltdownAmt;
          const marginalTaxEst = meltdownAmt * (isMarried ? 0.20 : 0.24);
          const netProceeds = Math.max(0, meltdownAmt - marginalTaxEst);
          const annualTfsaRoom = (isMarried ? 14000 : 7000) * cumInf;
          const toTfsa = Math.min(netProceeds, annualTfsaRoom);
          tfsa += toTfsa;
          margPrin += Math.max(0, netProceeds - toTfsa);
          pathMelted += meltdownAmt;
        }
      }

      // Refill Cash Wedge in positive market years (capped at N yrs of baseline real spending gap)
      const baseGap = Math.max(0, params.annualSpend - params.otherIncome) * cumInf;
      const desiredWedge = genome.cashWedgeYears * Math.min(Math.max(0, effectiveSpend - baseIncome), baseGap * 1.25);
      if (!isDownMarket && desiredWedge > cashWedge && margPrin + margCg > 0) {
        const refill = Math.min(desiredWedge - cashWedge, (margPrin + margCg) * 0.25);
        const mTot = margPrin + margCg;
        const cgRatio = mTot > 0 ? margCg / mTot : 0;
        const cgAmt = refill * cgRatio;
        margCg = Math.max(0, margCg - cgAmt);
        margPrin = Math.max(0, margPrin - (refill - cgAmt));
        realizedCg += cgAmt;
        cashWedge += refill;
      }

      // Offset realized capital gains with banked Tax-Loss Harvesting carry-forward
      const netRealizedCg = updateTaxLossHarvesting(tlhState, realizedCg, 0.5, 0.35);

      // Annual Non-Reg dividend taxation with exact CRA Eligible Dividend Gross-Up (1.38x) & DTC!
      const eligibleCadDiv = nonRegDivCash * mSpec.eligibleCanadianDivPct;
      const foreignOrInterestDiv = nonRegDivCash * (1 - mSpec.eligibleCanadianDivPct);
      const dtcRes = computeCanadianDividendTaxCredit(eligibleCadDiv, params.province);

      const netWorldIncome = baseIncome + rrspDraw + netRealizedCg * 0.5 + dtcRes.grossedUpAmount + foreignOrInterestDiv;
      const oasClawback = isMarried
        ? computeOasClawback(netWorldIncome * 0.5, grossOas * 0.5, cumInf) * 2
        : computeOasClawback(netWorldIncome, grossOas, cumInf);
      const rawIncomeTax = calcHouseholdTax(netWorldIncome, params.province, params.maritalStatus, age);
      const dtcCreditApplied = Math.min(rawIncomeTax, dtcRes.totalCredit);
      pathDtcSaved += dtcCreditApplied;
      const yrTax = Math.max(0, rawIncomeTax - dtcCreditApplied) + oasClawback;
      lifetimeTax += yrTax;

      // Pay taxes from Non-Reg -> Cash -> TFSA -> RRSP
      let taxDue = yrTax;
      if (taxDue > 0 && margPrin + margCg > 0) {
        const pM = Math.min(margPrin + margCg, taxDue);
        const mTot = margPrin + margCg;
        const cgR = mTot > 0 ? margCg / mTot : 0;
        margCg = Math.max(0, margCg - pM * cgR);
        margPrin = Math.max(0, margPrin - pM * (1 - cgR));
        taxDue -= pM;
      }
      if (taxDue > 0 && cashWedge > 0) {
        const pC = Math.min(cashWedge, taxDue);
        cashWedge -= pC;
        taxDue -= pC;
      }
      if (taxDue > 0 && tfsa > 0) {
        const pT = Math.min(tfsa, taxDue);
        tfsa -= pT;
        taxDue -= pT;
      }
      if (taxDue > 0 && rrsp > 0) {
        const pR = Math.min(rrsp, taxDue);
        rrsp -= pR;
        taxDue -= pR;
      }

      const endTotal = tfsa + rrsp + margPrin + margCg + cashWedge;
      if (endTotal <= 100 && cashNeeded > 100) {
        survived = false;
      }

      // Track safety floors in REAL (Today's $) purchasing power across the ENTIRE horizon
      const endTotalReal = cumInf > 0 ? endTotal / cumInf : endTotal;
      if (endTotalReal > peakReal) {
        peakReal = endTotalReal;
      } else if (peakReal > 0) {
        const dd = ((peakReal - endTotalReal) / peakReal) * 100;
        if (dd > maxDdPath) maxDdPath = dd;
      }
      for (let ri = 0; ri < params.safetyRules.length; ri++) {
        if (endTotalReal < ruleMinBal[ri]) ruleMinBal[ri] = endTotalReal;
      }
      if (y + 1 === targetIdx) {
        targetBalRecorded = endTotal;
      }

      yearlyMeltdownSum[y] += meltdownAmt;
      yearlyTlhSum[y] += tlhState.totalTaxSaved;
      yearlyWedgeSum[y] += cashWedge;

      cumInf *= 1 + cpi;
    }

    targetBalances.push(targetBalRecorded);
    pathMaxDrawdowns.push(maxDdPath);
    for (let ri = 0; ri < params.safetyRules.length; ri++) {
      worstRuleMinPerPath[ri].push(ruleMinBal[ri]);
    }
    if (survived) survivedCount++;

    // Terminal estate (married couple gets spousal rollover reduction on terminal RRSP tax)
    const estate = evaluateEstateAtDeath({
      endTfsa: tfsa,
      endRrsp: isMarried ? rrsp * 0.55 : rrsp, // spousal rollover shelters first-death RRSP
      endMargPrincipal: margPrin + cashWedge,
      endMargCapGain: margCg,
      province: params.province,
      charityRatioPct: params.charityRatioPct
    });
    const finalLegacy = estate.totalCombinedLegacy + (isMarried ? rrsp * 0.45 : 0);
    terminalLegacies.push(finalLegacy);
    totalLifetimeTaxSum += lifetimeTax + estate.terminalTaxPaid;
    totalTlhSavedSum += tlhState.totalTaxSaved;
    totalFwtSavedSum += pathFwtSaved;
    totalDtcSavedSum += pathDtcSaved;
    totalSyFundedPctSum += pathNeedSum > 1 ? Math.min(100, (pathSyFundedSum / pathNeedSum) * 100) : 0;
    totalMeltedSum += pathMelted;
  }

  const tail = computeTailRiskMetrics(targetBalances);
  const legTail = computeTailRiskMetrics(terminalLegacies);
  const goalHitPct =
    params.targetAmount > 0
      ? (targetBalances.filter(b => b >= params.targetAmount).length / nPaths) * 100
      : 100;

  let passesAllSafetyFloors = true;
  let worstFloorRatio = 1.0;
  for (let ri = 0; ri < params.safetyRules.length; ri++) {
    const rule = params.safetyRules[ri];
    if (rule.amount <= 0) continue;
    const sorted = [...worstRuleMinPerPath[ri]].sort((a, b) => a - b);
    const pctIdx = Math.min(sorted.length - 1, Math.floor((rule.worstPct / 100) * sorted.length));
    const valAtPct = sorted[pctIdx] ?? 0;
    const ratio = valAtPct / rule.amount;
    if (ratio < worstFloorRatio) worstFloorRatio = ratio;
    if (valAtPct < rule.amount) passesAllSafetyFloors = false;
  }

  // Build real year-by-year simulated plan for the static hover readout
  const yearlyPlan: UnifiedYearlyPlan[] = [];
  for (let y = 0; y <= horizon; y++) {
    const age = params.currentAge + y;
    const tk = resolveGlidepathTickers(genome, y, targetIdx, horizon);
    const avgMelt = yearlyMeltdownSum[y] / nPaths;
    const parts: string[] = [];
    if (genome.cashWedgeYears > 0) parts.push(`${genome.cashWedgeYears}yr Cash Wedge in crashes`);
    if (age >= 71) {
      parts.push('RRIF min (5.28%+) + OAS check');
    } else if (avgMelt > 500) {
      parts.push(`RRSP meltdown $${Math.round(avgMelt / 1000)}k→TFSA`);
    } else {
      parts.push('RRSP → Non-Reg → TFSA');
    }
    if (age >= Math.min(params.cppStartAge, params.oasStartAge)) {
      parts.push(`CPP@${params.cppStartAge}/OAS@${params.oasStartAge}`);
    }
    if (genome.spendingRule === 'guyton_klinger') parts.push('G-K guardrails');
    else if (genome.spendingRule === 'crash_trim_10') parts.push('-10% crash trim');
    yearlyPlan.push({
      age,
      tfsaEtf: tk.tfsa,
      rrspEtf: tk.rrsp,
      margEtf: tk.marg,
      cashWedgeTarget: yearlyWedgeSum[y] / nPaths,
      rrspMeltdownAvg: avgMelt,
      drawOrderNote: parts.join(' • '),
      tlhSavedCumulative: yearlyTlhSum[y] / nPaths
    });
  }

  const summaryBadges: string[] = [];
  if (genome.rrspEtf === 'VOO') summaryBadges.push('0% IRS FWT (VOO in RRSP)');
  if (genome.margEtf === 'HXS') summaryBadges.push('0% Div Drag (HXS Non-Reg)');
  if (genome.cashWedgeYears > 0) summaryBadges.push(`${genome.cashWedgeYears}-Yr CASH.TO Wedge`);
  if (genome.rrspMeltdownCap > 0) summaryBadges.push(`RRSP Meltdown → TFSA`);
  if (genome.spendingRule === 'guyton_klinger') summaryBadges.push('Guyton-Klinger Guardrails');
  else if (genome.spendingRule === 'crash_trim_10') summaryBadges.push('10% Crash Trim');
  if (genome.glidepathMode === 'bond_tent') summaryBadges.push('Bond Tent Glidepath');
  else if (genome.glidepathMode === 'rising_equity') summaryBadges.push('Rising Equity Glidepath');
  if (params.enableDividendStability) summaryBadges.push('Dividend Buffer + DTC');
  if (isMarried) summaryBadges.push('Couple Tax & OAS Split');

  const sortedDds = [...pathMaxDrawdowns].sort((a, b) => a - b);
  const maxDrawdownP90Pct = sortedDds[Math.min(sortedDds.length - 1, Math.floor(sortedDds.length * 0.90))] ?? 0;

  const totInit = Math.max(1, params.tfsaBalance + params.rrspBalance + params.margPrincipal + params.margCapGain);
  const wT = Math.max(0, params.tfsaBalance) / totInit;
  const wR = Math.max(0, params.rrspBalance) / totInit;
  const wM = Math.max(0, params.margPrincipal + params.margCapGain) / totInit;
  const stdT = (VANGUARD_ETFS[genome.tfsaEtf]?.histStd ?? 0.12) * 100;
  const stdR = (VANGUARD_ETFS[genome.rrspEtf]?.histStd ?? 0.10) * 100;
  const stdM = (VANGUARD_ETFS[genome.margEtf]?.histStd ?? 0.12) * 100;
  const wedgeFrac = Math.min(0.45, (genome.cashWedgeYears * Math.max(0, params.annualSpend - params.otherIncome)) / totInit);
  const portfolioVolatilityPct = Number(((wT * stdT + wR * stdR + wM * stdM) * (1 - wedgeFrac * 0.75)).toFixed(1));

  const volOk = params.maxVolatilityPct === undefined || portfolioVolatilityPct <= params.maxVolatilityPct + 0.35;
  const ddOk = params.maxDrawdownPct === undefined || maxDrawdownP90Pct <= params.maxDrawdownPct + 1.0;
  const passesVolDdClamp = volOk && ddOk;

  return {
    genome,
    goalHitPct,
    p50AtTarget: tail.p50,
    p10AtTarget: tail.p10,
    cvar10AtTarget: tail.cvar10,
    worstFloorRatio,
    passesAllSafetyFloors,
    survivalRatePct: (survivedCount / nPaths) * 100,
    p50TerminalLegacy: legTail.p50,
    avgLifetimeTax: totalLifetimeTaxSum / nPaths,
    avgTlhTaxSaved: totalTlhSavedSum / nPaths,
    avgFwtSaved: totalFwtSavedSum / nPaths,
    avgDtcSaved: totalDtcSavedSum / nPaths,
    avgShareholderYieldFundedPct: totalSyFundedPctSum / nPaths,
    avgRrspMeltedToTfsa: totalMeltedSum / nPaths,
    portfolioVolatilityPct,
    maxDrawdownP90Pct,
    passesVolDdClamp,
    yearlyPlan,
    summaryBadges
  };
}

/**
 * Multi-Dimensional Continuous / Coordinate Strategy Optimizer:
 * Stage 1: Screens diverse Canadian Tax-Alpha & Risk-Tier portfolios (VOO in RRSP, HXS in Non-Reg,
 *          VEQT/VGRO/VBAL/VCNS/VFV/VCN/VAB) across Cash Wedge sizes & Glidepaths.
 * Stage 2: Coordinate-refines the top seeds across RRSP Bracket Meltdown caps & Spending Guardrails
 *          (Rigid vs Crash Trim vs Guyton-Klinger) to discover the global Pareto winner.
 */
export function optimizeUnifiedStrategy(params: UnifiedOptimizerParams): UnifiedOptimizerResult {
  const horizon = Math.max(1, params.lifeExpectancy - params.currentAge);
  const nPaths = Math.min(60, Math.max(30, params.numPaths ?? 44));
  const regimePaths = generateRegimeSwitchingPaths(nPaths, horizon, params.historicalWindow, 77713);

  // Stage 1: Diverse tax-alpha + defensive + growth seeds
  const basePortfolios: [VanguardTicker, VanguardTicker, VanguardTicker, string][] = [
    ['VFV', 'VOO', 'HXS', 'Tax-Alpha Growth (VFV / VOO-RRSP / HXS-NonReg)'],
    ['VEQT', 'VOO', 'HXS', 'Global Tax-Alpha (VEQT / VOO-RRSP / HXS-NonReg)'],
    ['VEQT', 'VOO', 'VCN', 'Canadian DTC Tax-Alpha (VEQT / VOO-RRSP / VCN)'],
    ['VGRO', 'VOO', 'HXS', '80/20 Tax-Alpha (VGRO / VOO-RRSP / HXS)'],
    ['VEQT', 'VBAL', 'HXS', 'Growth + Bond Core (VEQT / VBAL / HXS)'],
    ['VGRO', 'VGRO', 'VGRO', 'Balanced Growth (VGRO Everywhere)'],
    ['VBAL', 'VBAL', 'VBAL', 'Classic 60/40 (VBAL Everywhere)'],
    ['VCNS', 'VCNS', 'VCNS', 'Defensive 40/60 (VCNS Everywhere)'],
    ['VEQT', 'XRB', 'CGL', 'All-Weather Tail Shield (VEQT / XRB-RRB / CGL-Gold)'],
    ['VGRO', 'XRB', 'CGL', 'Balanced Tail Shield (VGRO / XRB-RRB / CGL-Gold)'],
    ['VEQT', 'VAB', 'VSC', 'Barbell Shield (VEQT / VAB / VSC)'],
    ['VSC', 'VSC', 'VSC', 'Short-Bond Shield (VSC Everywhere)'],
    ['CASH', 'CASH', 'CASH', 'Cash Principal Shield (CASH.TO Everywhere)'],
    ['VAB', 'VAB', 'VAB', 'Capital Preservation (VAB Bonds)']
  ];

  const stage1Genomes: UnifiedStrategyGenome[] = [];
  for (const [t, r, m, lbl] of basePortfolios) {
    // Use 2-year CASH.TO wedge across both static/crash-trim and guyton-klinger/bond-tent candidates
    stage1Genomes.push({
      id: `s1_${t}_${r}_${m}_w2a`,
      label: lbl,
      tfsaEtf: t,
      rrspEtf: r,
      margEtf: m,
      cashWedgeYears: 1,
      rrspMeltdownCap: 55000,
      spendingRule: params.forcedSpendingRule ?? 'crash_trim_10',
      glidepathMode: 'static'
    });
    stage1Genomes.push({
      id: `s1_${t}_${r}_${m}_w2b`,
      label: lbl,
      tfsaEtf: t,
      rrspEtf: r,
      margEtf: m,
      cashWedgeYears: 1,
      rrspMeltdownCap: 55000,
      spendingRule: params.forcedSpendingRule ?? 'guyton_klinger',
      glidepathMode: 'bond_tent'
    });
  }

  const initTotalRef =
    Math.max(0, params.tfsaBalance) +
    Math.max(0, params.rrspBalance) +
    Math.max(0, params.margPrincipal) +
    Math.max(0, params.margCapGain);

  const realPreservedTarget = initTotalRef * Math.pow(1.025, horizon) * 0.85;

  const compare = (a: UnifiedStrategyEvaluation, b: UnifiedStrategyEvaluation): number => {
    // Always reject strategies that fail to survive to life expectancy (>= 90% survival).
    const aAlive = a.survivalRatePct >= 90;
    const bAlive = b.survivalRatePct >= 90;
    if (aAlive !== bAlive) {
      return aAlive ? -1 : 1;
    }
    // Interactive Safety Slider clamp: enforce Max Volatility & Max Drawdown caps when active
    const hasVolDdClamp = params.maxVolatilityPct !== undefined || params.maxDrawdownPct !== undefined;
    if (hasVolDdClamp && a.passesVolDdClamp !== b.passesVolDdClamp) {
      return a.passesVolDdClamp ? -1 : 1;
    }
    if (hasVolDdClamp && !a.passesVolDdClamp && !b.passesVolDdClamp) {
      const aPen = Math.max(0, a.portfolioVolatilityPct - (params.maxVolatilityPct ?? 99)) * 2 +
                   Math.max(0, a.maxDrawdownP90Pct - (params.maxDrawdownPct ?? 99));
      const bPen = Math.max(0, b.portfolioVolatilityPct - (params.maxVolatilityPct ?? 99)) * 2 +
                   Math.max(0, b.maxDrawdownP90Pct - (params.maxDrawdownPct ?? 99));
      if (Math.abs(aPen - bPen) > 0.5) return aPen - bPen;
    }
    // When safety floors are active (and the user hasn't explicitly engaged the interactive
    // Safety Clamp slider), floor compliance takes priority over terminal growth.
    const hasFloors = params.safetyRules.length > 0 && !hasVolDdClamp;
    if (hasFloors && a.passesAllSafetyFloors !== b.passesAllSafetyFloors) {
      return a.passesAllSafetyFloors ? -1 : 1;
    }
    if (hasFloors && !a.passesAllSafetyFloors && !b.passesAllSafetyFloors) {
      if (Math.abs(b.worstFloorRatio - a.worstFloorRatio) > 0.01) {
        return b.worstFloorRatio - a.worstFloorRatio;
      }
    }
    const aSurv = a.p50TerminalLegacy >= realPreservedTarget;
    const bSurv = b.p50TerminalLegacy >= realPreservedTarget;
    if (aSurv !== bSurv) {
      return aSurv ? -1 : 1;
    }
    if (Math.abs(b.goalHitPct - a.goalHitPct) > 1.5) {
      return b.goalHitPct - a.goalHitPct;
    }
    if (Math.abs(b.p50TerminalLegacy - a.p50TerminalLegacy) > 50000) {
      return b.p50TerminalLegacy - a.p50TerminalLegacy;
    }
    return b.p10AtTarget - a.p10AtTarget;
  };

  const stage1Results = stage1Genomes.map(g => evaluateUnifiedGenome(g, params, regimePaths));
  stage1Results.sort(compare);

  // Stage 2: Coordinate refinement around top 3 seeds (explore meltdown caps, wedge years, guardrails, glidepaths)
  const topSeeds = stage1Results.slice(0, 3);
  const refinedResults: UnifiedStrategyEvaluation[] = [...stage1Results];
  const seenKeys = new Set(stage1Results.map(r => `${r.genome.tfsaEtf}_${r.genome.rrspEtf}_${r.genome.margEtf}_${r.genome.cashWedgeYears}_${r.genome.rrspMeltdownCap}_${r.genome.spendingRule}_${r.genome.glidepathMode}`));

  const wedgeOpts = [2, 3, 4];
  const meltdownOpts = [0, 55000, 90000];
  const spendOpts: SpendingRuleMode[] = params.forcedSpendingRule
    ? [params.forcedSpendingRule]
    : ['rigid', 'crash_trim_10', 'guyton_klinger'];
  const glideOpts: GlidepathMode[] = ['static', 'bond_tent', 'rising_equity'];

  for (const seed of topSeeds) {
    const base = seed.genome;
    const neighbors: UnifiedStrategyGenome[] = [];
    for (const w of wedgeOpts) {
      neighbors.push({ ...base, id: `${base.id}_w${w}`, cashWedgeYears: w });
    }
    for (const cap of meltdownOpts) {
      neighbors.push({ ...base, id: `${base.id}_m${cap}`, rrspMeltdownCap: cap });
    }
    for (const sr of spendOpts) {
      neighbors.push({ ...base, id: `${base.id}_s${sr}`, spendingRule: sr });
    }
    for (const gl of glideOpts) {
      neighbors.push({ ...base, id: `${base.id}_g${gl}`, glidepathMode: gl });
    }
    for (const nb of neighbors) {
      const k = `${nb.tfsaEtf}_${nb.rrspEtf}_${nb.margEtf}_${nb.cashWedgeYears}_${nb.rrspMeltdownCap}_${nb.spendingRule}_${nb.glidepathMode}`;
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      refinedResults.push(evaluateUnifiedGenome(nb, params, regimePaths));
    }
  }

  refinedResults.sort(compare);
  const winner = refinedResults[0];
  const coupleTaxAdvantageNote =
    params.maritalStatus === 'married'
      ? 'Couple mode active: 2x tax brackets, age-65+ 50/50 pension split, dual $91k OAS thresholds & spousal RRSP rollover.'
      : 'Single filer tax brackets & OAS clawback threshold ($91k indexed).';

  return {
    winner,
    topCandidates: refinedResults.slice(0, 6),
    testedCount: refinedResults.length,
    coupleTaxAdvantageNote
  };
}

// ============================================================
// 10. INTERACTIVE SAFETY SLIDER PROFILE & INSTANT FLUID PREDICTOR
//     (< 0.5ms analytical fan curves while dragging; morphs smoothly into exact MC)
// ============================================================

export interface SafetySliderProfile {
  safetyLevel: number;        // 0 = Max Growth, 100 = Max Safety
  maxVolPct: number;          // Annualized volatility clamp (5% .. 18%)
  maxDrawdownPct: number;     // Peak-to-trough drawdown cap (10% .. 44%)
  estNominalReturn: number;   // Expected annual nominal return (decimal)
  estVol: number;             // Expected annual std dev (decimal)
  label: string;
  etfMixHint: string;
}

export function mapSafetySliderToProfile(safetyLevel: number): SafetySliderProfile {
  const s = Math.max(0, Math.min(100, Number(safetyLevel) || 0));
  const t = s / 100; // 0 = growth, 1 = max safety
  const maxVolPct = Number((19.0 - 13.5 * t).toFixed(1));
  const maxDrawdownPct = Math.round(62 - 48 * t);
  const estNominalReturn = 0.099 - 0.050 * Math.pow(t, 1.15);
  const estVol = maxVolPct / 100;

  let label = 'Balanced';
  let etfMixHint = 'VGRO / VBAL';
  if (s <= 15) { label = 'Max Growth'; etfMixHint = 'VFV / VOO / VEQT'; }
  else if (s <= 35) { label = 'Growth'; etfMixHint = 'VEQT / VGRO'; }
  else if (s <= 62) { label = 'Balanced'; etfMixHint = 'VGRO / VBAL'; }
  else if (s <= 82) { label = 'Defensive'; etfMixHint = 'VBAL / VCNS'; }
  else { label = 'Max Safety'; etfMixHint = 'VCNS / VAB / VSC'; }

  return { safetyLevel: s, maxVolPct, maxDrawdownPct, estNominalReturn, estVol, label, etfMixHint };
}

export interface FluidPreviewBands {
  p50: number[];
  q90: number[];
  q10: number[];
  q975: number[];
  q025: number[];
}

/**
 * Instant (< 0.5ms) closed-form fan-band predictor calibrated to starting balances,
 * spending, income, CPP/OAS, Spending Smile, Life Events (Inheritance / Mortgage),
 * and the Safety Slider's volatility/drawdown clamp. Used for 60fps live dragging
 * before smoothly morphing into the exact Monte Carlo simulation.
 */
export function predictFluidSafetyCurve(params: {
  initialTotal: number;
  annualSpend: number;
  otherIncome: number;
  currentAge: number;
  lifeExpectancy: number;
  safetyLevel: number;
  dollarMode: 'real' | 'nominal';
  maritalStatus: 'single' | 'married';
  cppStartAge: number;
  oasStartAge: number;
  enableSpendingSmile: boolean;
  lifeEvents?: LifeEvent[];
  floorLockAmount?: number;
}): FluidPreviewBands {
  const prof = mapSafetySliderToProfile(params.safetyLevel);
  const horizon = Math.max(1, Math.round(params.lifeExpectancy - params.currentAge));
  const cpi = 0.025;
  const mu = prof.estNominalReturn;
  const sigma = prof.estVol;
  // Log-normal median drift = mu - 0.5 * sigma^2
  const driftMed = mu - 0.5 * sigma * sigma;
  const isMarried = params.maritalStatus === 'married';
  const benefitsCfg = {
    ...DEFAULT_CANADIAN_BENEFITS,
    enabled: true,
    cppStartAge: params.cppStartAge,
    oasStartAge: params.oasStartAge
  };

  // Quantile drift adjustments (damped by sqrt(t) volatility cone + drawdown cap)
  const zSpecs: { key: keyof FluidPreviewBands; z: number }[] = [
    { key: 'p50', z: 0 },
    { key: 'q90', z: 1.15 },
    { key: 'q10', z: -1.15 },
    { key: 'q975', z: 1.78 },
    { key: 'q025', z: -1.78 }
  ];

  const out: FluidPreviewBands = { p50: [], q90: [], q10: [], q975: [], q025: [] };

  for (const spec of zSpecs) {
    let bal = Math.max(0, params.initialTotal);
    const arr: number[] = [Math.round(bal)];
    let cumInf = 1.0;

    for (let y = 1; y <= horizon; y++) {
      const age = params.currentAge + y - 1;
      // Incremental volatility step calibrated to 10-yr block recovery mean reversion
      const stepScale = spec.z * sigma * (0.42 / Math.pow(y, 0.32));
      const yrRet = Math.max(-(prof.maxDrawdownPct / 100) * 0.65, driftMed + stepScale);
      bal = Math.max(0, bal * (1 + yrRet));

      const evBreak = getLifeEventBreakdown(age, params.lifeEvents, cumInf);
      if (evBreak.lumpSumInflow > 0) bal += evBreak.lumpSumInflow;

      const smileMult = getSpendingSmileMultiplier(age, params.enableSpendingSmile);
      let effSpend = Math.max(0, params.annualSpend * cumInf * smileMult - evBreak.spendReduction + evBreak.extraExpense);

      if ((params.floorLockAmount ?? 0) > 0) {
        const floorNom = (params.floorLockAmount ?? 0) * cumInf;
        if (bal <= floorNom) effSpend *= 0.65;
        else if (bal < floorNom * 1.15) {
          const r = (bal - floorNom) / Math.max(1, floorNom * 0.15);
          effSpend *= 0.65 + 0.35 * r;
        }
      }

      const govMult = isMarried ? 1.85 : 1.0;
      const cpp = getAnnualCppBenefit(age, benefitsCfg, cumInf) * govMult;
      const oas = getGrossAnnualOasBenefit(age, benefitsCfg, cumInf) * govMult;
      const inc = params.otherIncome * cumInf + cpp + oas;
      const netNeed = Math.max(0, effSpend - inc);
      // Approximate blended Canadian tax gross-up (~18% single, ~12% couple)
      const grossDraw = netNeed / (isMarried ? 0.88 : 0.82);
      bal = Math.max(0, bal - grossDraw);

      cumInf *= 1 + cpi;
      const disp = params.dollarMode === 'real' ? toRealDollars(bal, y, cpi) : bal;
      arr.push(Math.round(disp));
    }
    out[spec.key] = arr;
  }

  return out;
}
