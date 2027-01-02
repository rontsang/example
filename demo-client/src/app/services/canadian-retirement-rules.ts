/**
 * Canadian Statutory Retirement Rules & Quantitative Tail-Risk Engine.
 *
 * Implements:
 * 1. CRA Mandatory RRIF Minimum Withdrawal Factors (Income Tax Regulations s. 7308).
 * 2. CPP (age 60–70 actuarial adjustment) & OAS (age 65–70 deferral + age 75 10% boost).
 * 3. OAS Recovery Tax (15% clawback above CPI-indexed threshold, using CRA Net Income).
 * 4. Tail-Risk metrics: P10 (VaR 90%), CVaR-10% (Expected Shortfall), Max Drawdown,
 *    and 2D Pareto Efficient Frontier extraction.
 */

export interface CanadianBenefitsConfig {
  enabled: boolean;
  cppStartAge: number;        // 60 to 70 (default 65)
  oasStartAge: number;        // 65 to 70 (default 65)
  cppBaseAt65Annual: number;  // 2024 typical/max ~$13,000–$16,375/yr (default $13,000)
  oasBaseAt65Annual: number;  // 2024 full OAS ~$8,618/yr (default $8,618)
  enableRrifMinimums: boolean;
  cppContributionYears?: number; // CRA mandatory RRIF withdrawal starting at age 71
}

export const DEFAULT_CANADIAN_BENEFITS: CanadianBenefitsConfig = {
  enabled: true,
  cppStartAge: 65,
  oasStartAge: 65,
  cppBaseAt65Annual: 13000,
  oasBaseAt65Annual: 8618,
  enableRrifMinimums: true
};

/**
 * CRA Statutory RRIF Minimum Withdrawal Factors for ages 71 to 95+
 * (Post-2015 federal budget schedule, Income Tax Regulations s. 7308).
 */
const CRA_RRIF_FACTORS_71_PLUS: Record<number, number> = {
  71: 0.0528,
  72: 0.0540,
  73: 0.0553,
  74: 0.0567,
  75: 0.0582,
  76: 0.0598,
  77: 0.0617,
  78: 0.0636,
  79: 0.0658,
  80: 0.0682,
  81: 0.0708,
  82: 0.0738,
  83: 0.0771,
  84: 0.0808,
  85: 0.0851,
  86: 0.0899,
  87: 0.0955,
  88: 0.1021,
  89: 0.1099,
  90: 0.1192,
  91: 0.1306,
  92: 0.1449,
  93: 0.1634,
  94: 0.1879
};

/** 2024 CRA OAS Recovery Tax (Clawback) threshold in base-year dollars. */
export const OAS_CLAWBACK_THRESHOLD_2024 = 90997;
export const OAS_CLAWBACK_RATE = 0.15;

/**
 * Returns the CRA mandatory minimum RRIF withdrawal fraction for a given age.
 * Note: Conversion from RRSP to RRIF is mandatory by Dec 31 of the year turning 71,
 * with the first mandatory minimum withdrawal in the year turning 72 (or 71 if converted early).
 * We apply the statutory schedule starting at age 71.
 */
export function getRrifMinimumRate(age: number): number {
  const a = Math.floor(age);
  if (a < 71) return 0;
  if (a >= 95) return 0.20;
  return CRA_RRIF_FACTORS_71_PLUS[a] ?? 0.20;
}

/**
 * Returns the dollar mandatory RRIF minimum withdrawal for the year.
 */
export function getMandatoryRrifMinimum(age: number, startOfYearRrspBalance: number): number {
  if (startOfYearRrspBalance <= 0) return 0;
  return startOfYearRrspBalance * getRrifMinimumRate(age);
}

/**
 * Computes annual CPP pension in nominal dollars for a given age and cumulative inflation factor.
 * - Early start (60–64): -0.6% per month (-7.2%/yr), max -36% at age 60.
 * - Deferred start (66–70): +0.7% per month (+8.4%/yr), max +42% at age 70.
 */
export function getAnnualCppBenefit(
  age: number,
  config: CanadianBenefitsConfig,
  cumulativeInflationFactor: number
): number {
  if (!config.enabled) return 0;
  const startAge = Math.max(60, Math.min(70, Math.round(config.cppStartAge)));
  if (age < startAge) return 0;

  let adjustment = 1.0;
  if (startAge < 65) {
    adjustment = 1.0 - (65 - startAge) * 0.072;
  } else if (startAge > 65) {
    adjustment = 1.0 + (startAge - 65) * 0.084;
  }
  const contribFrac = config.cppContributionYears !== undefined ? Math.max(0.25, Math.min(1.0, config.cppContributionYears / 39)) : 1.0;
  return Math.max(0, config.cppBaseAt65Annual * contribFrac * adjustment * cumulativeInflationFactor);
}

/**
 * Computes gross annual OAS pension in nominal dollars before clawback.
 * - Deferred start (66–70): +0.6% per month (+7.2%/yr), max +36% at age 70.
 * - Statutory 10% permanent increase starting at age 75 (enacted July 2022).
 */
export function getGrossAnnualOasBenefit(
  age: number,
  config: CanadianBenefitsConfig,
  cumulativeInflationFactor: number
): number {
  if (!config.enabled) return 0;
  const startAge = Math.max(65, Math.min(70, Math.round(config.oasStartAge)));
  if (age < startAge) return 0;

  const deferralMult = 1.0 + (startAge - 65) * 0.072;
  const age75Boost = age >= 75 ? 1.10 : 1.0;
  return Math.max(0, config.oasBaseAt65Annual * deferralMult * age75Boost * cumulativeInflationFactor);
}

/**
 * Computes CRA OAS Recovery Tax (15% clawback) based on Line 23400 Net World Income
 * (which includes grossed-up eligible dividends, taxable capital gains, RRSP/RRIF, CPP, and gross OAS).
 */

/**
 * Computes tax-free CRA Guaranteed Income Supplement (GIS, Age 65+, 2025/2026 rules).
 * Single max ~$13,032/yr; Couple max ~$7,848/yr per spouse.
 * Clawed back at 50% on taxable income EXCLUDING OAS (TFSA withdrawals = 0% clawback).
 */
export function computeAnnualGisBenefit(
  age: number,
  taxableIncomeExclOas: number,
  isCouple: boolean,
  cumulativeInflationFactor: number
): number {
  if (age < 65) return 0;
  const idx = Math.max(1.0, cumulativeInflationFactor);
  const maxGis = (isCouple ? 7848 : 13032) * idx;
  const clawback = Math.max(0, taxableIncomeExclOas) * 0.50;
  return Math.max(0, maxGis - clawback);
}

export function computeOasClawback(
  netWorldIncome: number,
  grossOas: number,
  cumulativeInflationFactor: number
): number {
  if (grossOas <= 0) return 0;
  const indexedThreshold = OAS_CLAWBACK_THRESHOLD_2024 * Math.max(1.0, cumulativeInflationFactor);
  if (netWorldIncome <= indexedThreshold) return 0;
  const rawClawback = (netWorldIncome - indexedThreshold) * OAS_CLAWBACK_RATE;
  return Math.min(grossOas, Math.max(0, rawClawback));
}

export interface TailRiskMetrics {
  p10: number;
  cvar10: number; // Expected Shortfall: mean of the worst 10% outcomes (always <= p10)
  p50: number;
  p90: number;
  mean: number;
  stdDev: number;
}

/**
 * Computes VaR (P10), Conditional Value at Risk / Expected Shortfall (CVaR-10%),
 * Median (P50), P90, Mean, and StdDev from an array of terminal outcomes.
 */
export function computeTailRiskMetrics(values: number[]): TailRiskMetrics {
  if (!values || values.length === 0) {
    return { p10: 0, cvar10: 0, p50: 0, p90: 0, mean: 0, stdDev: 0 };
  }
  const n = values.length;
  const sorted = [...values].sort((a, b) => a - b);
  const p10Idx = Math.min(n - 1, Math.floor(n * 0.10));
  const p50Idx = Math.min(n - 1, Math.floor(n * 0.50));
  const p90Idx = Math.min(n - 1, Math.floor(n * 0.90));

  // Worst 10% tail count: include indices [0 .. tailCount - 1]
  const tailCount = Math.max(1, Math.floor(n * 0.10));
  let tailSum = 0;
  for (let i = 0; i < tailCount; i++) {
    tailSum += sorted[i];
  }
  const cvar10 = tailSum / tailCount;
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  const variance = sorted.reduce((s, v) => s + (v - mean) * (v - mean), 0) / n;

  return {
    p10: sorted[p10Idx],
    cvar10,
    p50: sorted[p50Idx],
    p90: sorted[p90Idx],
    mean,
    stdDev: Math.sqrt(variance)
  };
}

/**
 * Computes maximum peak-to-trough percentage drawdown (0 to 100) for a balance path.
 */
export function computeMaxDrawdownPct(balancePath: number[]): number {
  if (!balancePath || balancePath.length < 2) return 0;
  let peak = balancePath[0];
  let maxDd = 0;
  for (let i = 1; i < balancePath.length; i++) {
    const v = balancePath[i];
    if (v > peak) {
      peak = v;
    } else if (peak > 0) {
      const dd = ((peak - v) / peak) * 100;
      if (dd > maxDd) maxDd = dd;
    }
  }
  return maxDd;
}

export interface ParetoCandidate {
  id: string;
  downsideFloor: number; // Higher is better (e.g., P10 or CVaR-10% balance)
  upsideMetric: number;  // Higher is better (e.g., Hit Goal Prob % or P50 balance)
}

/**
 * Extracts the set of Pareto-optimal (non-dominated) candidate IDs maximizing both
 * `downsideFloor` (safety) and `upsideMetric` (growth/hit probability).
 */
export function findParetoOptimalIds(candidates: ParetoCandidate[]): Set<string> {
  const optimal = new Set<string>();
  const epsFloor = 1e-3;
  const epsUpside = 1e-3;

  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i];
    let dominated = false;
    for (let j = 0; j < candidates.length; j++) {
      if (i === j) continue;
      const b = candidates[j];
      const bAtLeastAsGood =
        b.downsideFloor >= a.downsideFloor - epsFloor &&
        b.upsideMetric >= a.upsideMetric - epsUpside;
      const bStrictlyBetter =
        b.downsideFloor > a.downsideFloor + epsFloor ||
        b.upsideMetric > a.upsideMetric + epsUpside;
      if (bAtLeastAsGood && bStrictlyBetter) {
        dominated = true;
        break;
      }
    }
    if (!dominated) {
      optimal.add(a.id);
    }
  }
  return optimal;
}

/**
 * Combined Federal + Provincial top-bracket charitable donation tax credit rate
 * (applies to donations above $200 in the year of death, up to 100% of Net Income under ITA s. 118.1).
 */
const PROVINCIAL_CHARITY_CREDIT_RATE: Record<string, number> = {
  Ontario: 0.5041,                  // 33% Fed + 11.16% ON * 1.56 surtax
  Alberta: 0.5000,                  // 33% Fed + 21% AB (first $200 at 60%, over $200 combined ~50-54%)
  'British Columbia': 0.5350,       // 33% Fed + 20.5% BC
  Quebec: 0.5331,                   // Federal (after 16.5% abatement) + 25.75% QC
  Manitoba: 0.5040,
  Saskatchewan: 0.4750,
  'New Brunswick': 0.5095,
  'Nova Scotia': 0.5400,
  'Prince Edward Island': 0.5000,
  'Newfoundland and Labrador': 0.5480,
  Yukon: 0.4800,
  'Northwest Territories': 0.4705,
  Nunavut: 0.4450
};

export function getCharitableTaxCreditRate(province: string): number {
  return PROVINCIAL_CHARITY_CREDIT_RATE[province] ?? 0.5041;
}

export interface EstateRoutingBreakdown {
  nonRegInKindToCharity: number; // Donated in-kind (0% CG inclusion + full donation tax credit)
  rrspToCharity: number;         // Designated to charity (tax credit offsets RRSP inclusion)
  tfsaToCharity: number;         // Only used if charity target exceeds Non-Reg + RRSP
  tfsaToHeirs: number;           // 100% tax-free to heirs
  nonRegToHeirsGross: number;    // Remaining Non-Reg to heirs (50% CG inclusion on remaining gain)
  rrspToHeirsGross: number;      // Remaining RRSP to heirs (100% income inclusion at death)
}

export interface EstateEvaluation {
  grossEstate: number;
  charityReceived: number;
  heirsReceived: number;
  totalCombinedLegacy: number;   // charityReceived + heirsReceived
  terminalTaxPaid: number;
  donationTaxCreditUsed: number;
  inKindCapGainTaxSaved: number;
  naiveCombinedLegacy: number;   // Unoptimized proportional split without in-kind CG exemption
  taxSavedByRouting: number;     // totalCombinedLegacy - naiveCombinedLegacy
  routing: EstateRoutingBreakdown;
}

/**
 * Canadian Terminal Estate & Charitable Bequest Tax Solver (Death Deemed Disposition):
 *
 * Models CRA terminal T1 rules:
 * - TFSA: 0% tax at death.
 * - RRSP/RRIF: 100% of remaining FMV included as ordinary income on Final T1 Return.
 * - Non-Registered: Deemed disposition at FMV -> 50% capital gains inclusion on unrealized gains.
 * - In-Kind Charitable Donation of Publicly Traded Securities (ITA s. 38(a.1)):
 *   0% capital gains inclusion rate + full FMV charitable donation tax credit.
 * - Year-of-Death Donation Limit (ITA s. 118.1):
 *   Up to 100% of terminal Net Income can be claimed for donation tax credits (non-refundable).
 *
 * Optimal routing priority for `charityRatioPct` (0% = 100% Heirs, 100% = 100% Charity):
 *   1. Donate Non-Reg appreciated securities IN-KIND first (eliminates CG tax + creates credit to shelter RRSP).
 *   2. Designate RRSP/RRIF to charity next (donation credit neutralizes ~95%+ of RRSP terminal tax).
 *   3. Donate TFSA last (since TFSA is already 100% tax-free to heirs).
 */
export function evaluateEstateAtDeath(params: {
  endTfsa: number;
  endRrsp: number;
  endMargPrincipal: number;
  endMargCapGain: number;
  province: string;
  charityRatioPct: number; // 0 = 100% Heirs, 100 = 100% Charity
  capitalGainsInclusionRate?: number;
  computeTax?: (taxableIncome: number) => number;
}): EstateEvaluation {
  const tfsa = Math.max(0, params.endTfsa);
  const rrsp = Math.max(0, params.endRrsp);
  const margPrin = Math.max(0, params.endMargPrincipal);
  const margCg = Math.max(0, params.endMargCapGain);
  const margTotal = margPrin + margCg;
  const grossEstate = tfsa + rrsp + margTotal;

  const emptyRouting: EstateRoutingBreakdown = {
    nonRegInKindToCharity: 0,
    rrspToCharity: 0,
    tfsaToCharity: 0,
    tfsaToHeirs: 0,
    nonRegToHeirsGross: 0,
    rrspToHeirsGross: 0
  };

  if (grossEstate <= 1.0) {
    return {
      grossEstate: 0,
      charityReceived: 0,
      heirsReceived: 0,
      totalCombinedLegacy: 0,
      terminalTaxPaid: 0,
      donationTaxCreditUsed: 0,
      inKindCapGainTaxSaved: 0,
      naiveCombinedLegacy: 0,
      taxSavedByRouting: 0,
      routing: emptyRouting
    };
  }

  const cgRate = params.capitalGainsInclusionRate ?? 0.5;
  const creditRate = getCharitableTaxCreditRate(params.province);
  const charityRatio = Math.max(0, Math.min(1, params.charityRatioPct / 100));

  // Default progressive Canadian terminal tax approximation if caller doesn't pass provincial engine
  const calcTax =
    params.computeTax ??
    ((inc: number) => {
      if (inc <= 15705) return 0;
      let tax = 0;
      const brackets: [number, number][] = [
        [55867, 0.2005],
        [111733, 0.3148],
        [173205, 0.4341],
        [246752, 0.4835],
        [Infinity, 0.5353]
      ];
      let prev = 15705;
      for (const [cap, rate] of brackets) {
        if (inc <= prev) break;
        const slice = Math.min(inc, cap) - prev;
        tax += slice * rate;
        prev = cap;
      }
      return tax;
    });

  // --- 1. NAIVE BASELINE (Proportional split from all accounts, cash donation without in-kind CG exemption) ---
  const naiveTaxableIncome = rrsp + margCg * cgRate;
  const naiveGrossTax = calcTax(naiveTaxableIncome);
  const naiveDonationGross = grossEstate * charityRatio;
  // Year-of-death donation claim capped at 100% of terminal net income
  const naiveClaimableDonation = Math.min(naiveDonationGross, naiveTaxableIncome);
  const naiveCredit = Math.min(naiveGrossTax, naiveClaimableDonation * creditRate);
  const naiveTerminalTax = Math.max(0, naiveGrossTax - naiveCredit);
  const naiveCombinedLegacy = Math.max(0, grossEstate - naiveTerminalTax);

  // --- 2. TAX-OPTIMIZED ROUTING ---
  // Target charity dollars = charityRatio * grossEstate
  let remainingCharityTarget = grossEstate * charityRatio;

  // Priority 1: Non-Reg appreciated securities IN-KIND (only prioritize if unrealized gains exist;
  // if Non-Reg has gains, donating in-kind wipes out 100% of CG tax on the donated share AND gives full FMV credit!)
  let nonRegInKindToCharity = 0;
  let rrspToCharity = 0;
  let tfsaToCharity = 0;

  const hasAppreciatedNonReg = margTotal > 1.0 && margCg / margTotal > 0.05;
  if (hasAppreciatedNonReg && remainingCharityTarget > 0) {
    nonRegInKindToCharity = Math.min(margTotal, remainingCharityTarget);
    remainingCharityTarget -= nonRegInKindToCharity;
  }

  // Priority 2: RRSP/RRIF designated to charity (credit offsets ~95%+ of terminal RRSP inclusion tax)
  if (remainingCharityTarget > 0 && rrsp > 0) {
    rrspToCharity = Math.min(rrsp, remainingCharityTarget);
    remainingCharityTarget -= rrspToCharity;
  }

  // Priority 3: Remaining Non-Reg (if it had little/no unrealized gain)
  if (remainingCharityTarget > 0 && margTotal - nonRegInKindToCharity > 0) {
    const extraNonReg = Math.min(margTotal - nonRegInKindToCharity, remainingCharityTarget);
    nonRegInKindToCharity += extraNonReg;
    remainingCharityTarget -= extraNonReg;
  }

  // Priority 4: TFSA (last resort for charity since TFSA is 100% tax-free to heirs)
  if (remainingCharityTarget > 0 && tfsa > 0) {
    tfsaToCharity = Math.min(tfsa, remainingCharityTarget);
    remainingCharityTarget -= tfsaToCharity;
  }

  const tfsaToHeirs = Math.max(0, tfsa - tfsaToCharity);
  const nonRegToHeirsGross = Math.max(0, margTotal - nonRegInKindToCharity);
  const rrspToHeirsGross = Math.max(0, rrsp - rrspToCharity);

  // Capital gains on the IN-KIND donated portion of Non-Reg are 100% EXEMPT (0% inclusion under ITA s. 38(a.1))
  const nonRegKeptFraction = margTotal > 0 ? nonRegToHeirsGross / margTotal : 0;
  const taxableNonRegCapGain = margCg * nonRegKeptFraction * cgRate;
  const exemptedNonRegCapGain = margCg * (1 - nonRegKeptFraction) * cgRate;

  // Terminal T1 Net Income: 100% of RRSP (whether designated to charity or heirs, it's included in income,
  // and the charity receipt generates the offsetting credit) + taxable CG on non-donated Non-Reg
  const optTaxableIncome = rrsp + taxableNonRegCapGain;
  const optGrossTax = calcTax(optTaxableIncome);

  const totalCharityDonated = nonRegInKindToCharity + rrspToCharity + tfsaToCharity;
  const optClaimableDonation = Math.min(totalCharityDonated, optTaxableIncome);
  const donationTaxCreditUsed = Math.min(optGrossTax, optClaimableDonation * creditRate);
  const terminalTaxPaid = Math.max(0, optGrossTax - donationTaxCreditUsed);

  // If 100% charity and there's a tiny residual tax (e.g., 53.53% top rate vs 50.41% credit rate on RRSP),
  // estate pays terminalTaxPaid out of gross estate before final distribution.
  const totalCombinedLegacy = Math.max(0, grossEstate - terminalTaxPaid);
  const charityReceived = Math.min(totalCharityDonated, totalCombinedLegacy);
  const heirsReceived = Math.max(0, totalCombinedLegacy - charityReceived);

  // Compute exact tax saved from in-kind CG exemption alone
  const taxWithoutInKindExemption = calcTax(rrsp + margCg * cgRate);
  const inKindCapGainTaxSaved = Math.max(0, taxWithoutInKindExemption - optGrossTax);
  const taxSavedByRouting = Math.max(0, totalCombinedLegacy - naiveCombinedLegacy);

  return {
    grossEstate,
    charityReceived,
    heirsReceived,
    totalCombinedLegacy,
    terminalTaxPaid,
    donationTaxCreditUsed,
    inKindCapGainTaxSaved,
    naiveCombinedLegacy,
    taxSavedByRouting,
    routing: {
      nonRegInKindToCharity,
      rrspToCharity,
      tfsaToCharity,
      tfsaToHeirs,
      nonRegToHeirsGross,
      rrspToHeirsGross
    }
  };
}

/**
 * Provincial Enhanced Eligible Dividend Tax Credit (DTC) rates as % of the 1.38x grossed-up dividend (2025/2026 CRA).
 */
const PROVINCIAL_ELIGIBLE_DTC_RATE: Record<string, number> = {
  Ontario: 0.1000,
  'British Columbia': 0.1200,
  Alberta: 0.0812,
  Quebec: 0.1170,
  Manitoba: 0.0800,
  Saskatchewan: 0.1100,
  'Nova Scotia': 0.0885,
  'New Brunswick': 0.1400,
  'Prince Edward Island': 0.1050,
  'Newfoundland and Labrador': 0.0630,
  Yukon: 0.1202,
  'Northwest Territories': 0.1150,
  Nunavut: 0.0551
};

export const FEDERAL_ELIGIBLE_DTC_RATE = 0.150198; // 6/11 of 38% gross-up = 15.0198% of grossed-up amount
export const ELIGIBLE_DIVIDEND_GROSS_UP = 1.38;

export interface CanadianDividendCreditResult {
  cashDividend: number;
  grossedUpAmount: number;
  federalCredit: number;
  provincialCredit: number;
  totalCredit: number;
}

/**
 * Computes exact CRA Eligible Canadian Dividend gross-up (38%) and combined Federal + Provincial
 * Enhanced Dividend Tax Credit (DTC). Note: grossedUpAmount still counts toward CRA Line 23400
 * Net World Income (and OAS clawback), while totalCredit directly reduces tax payable.
 */
export function computeCanadianDividendTaxCredit(
  eligibleCashDividend: number,
  province: string = 'Ontario'
): CanadianDividendCreditResult {
  const cash = Math.max(0, Number(eligibleCashDividend) || 0);
  if (cash <= 0) {
    return { cashDividend: 0, grossedUpAmount: 0, federalCredit: 0, provincialCredit: 0, totalCredit: 0 };
  }
  const grossedUpAmount = cash * ELIGIBLE_DIVIDEND_GROSS_UP;
  const provRate = PROVINCIAL_ELIGIBLE_DTC_RATE[province] ?? 0.1000;
  const federalCredit = grossedUpAmount * FEDERAL_ELIGIBLE_DTC_RATE;
  const provincialCredit = grossedUpAmount * provRate;
  return {
    cashDividend: cash,
    grossedUpAmount,
    federalCredit,
    provincialCredit,
    totalCredit: federalCredit + provincialCredit
  };
}

/**
 * Models real-world broad-market dividend stability during crashes:
 * Share prices can fall 25–35% in a bear market, while aggregate corporate dividends
 * typically dip at most ~5–8% (sticky per-share payouts).
 * - In up/normal markets: dividend cashflow scales naturally with balance * yield.
 * - In crash years (marketReturn < 0): floor at 94% of prior year's dividend cashflow
 *   (capped so yield never exceeds 12% of a nearly depleted account).
 */
export function computeStickyCrashDividend(
  prevAnnualDiv: number,
  currentBalance: number,
  dividendYield: number,
  marketReturn: number
): number {
  if (currentBalance <= 1 || dividendYield <= 0) return 0;
  const naturalDiv = currentBalance * dividendYield;
  if (prevAnnualDiv <= 0 || marketReturn >= 0) {
    return naturalDiv;
  }
  // Crash year: dividend is sticky (max ~6% cut per crash year, capped at 10% of remaining balance)
  const stickyFloor = Math.min(prevAnnualDiv * 0.94, currentBalance * 0.10);
  return Math.max(naturalDiv, stickyFloor);
}

export type BuybackEventRegime = 'severe_crash' | 'mild_bear' | 'normal' | 'boom';

export interface BuybackEventResult {
  regime: BuybackEventRegime;
  multiplier: number;
  effectiveBuybackYield: number;
  harvestableCash: number;
}

/**
 * Models real-world corporate share buyback volatility across market events:
 * Unlike sticky dividends (-6% max dip), buybacks are highly pro-cyclical:
 * - Severe crash (return < -18%, e.g. 2008 GFC / 2001–02): companies hoard cash -> buybacks drop -55% (0.45x)
 * - Mild bear / inflation shock (-18% to -3%, e.g. 2022): buybacks pull back -25% (0.75x)
 * - Normal market (-3% to +14%): 1.00x baseline buyback yield
 * - Boom (> +14%): flush corporate cashflows -> buybacks expand +20% (1.20x)
 */
export function computeEventAdjustedBuybackCashflow(
  currentBalance: number,
  baseBuybackYield: number,
  marketReturn: number
): BuybackEventResult {
  if (currentBalance <= 1 || baseBuybackYield <= 0) {
    return { regime: 'normal', multiplier: 1.0, effectiveBuybackYield: 0, harvestableCash: 0 };
  }
  let regime: BuybackEventRegime = 'normal';
  let multiplier = 1.0;
  if (marketReturn < -0.18) {
    regime = 'severe_crash';
    multiplier = 0.45;
  } else if (marketReturn < -0.03) {
    regime = 'mild_bear';
    multiplier = 0.75;
  } else if (marketReturn > 0.14) {
    regime = 'boom';
    multiplier = 1.20;
  }
  const effectiveBuybackYield = baseBuybackYield * multiplier;
  return {
    regime,
    multiplier,
    effectiveBuybackYield,
    harvestableCash: currentBalance * effectiveBuybackYield
  };
}



