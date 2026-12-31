import { Injectable } from '@angular/core';
import {
  Account,
  AccountState,
  calculatePostTaxAmount,
  getPreTaxWithdrawals,
  runMinimizationMain,
  ScenarioNode
} from './local-optimizer.service';
import { PRETRAINED_ACTOR_WEIGHTS } from './pretrained-rl-weights';
import {
  HISTORICAL_CANADA_CPI,
  HISTORICAL_WINDOWS,
  HISTORICAL_YEARS,
  HistoricalWindowId,
  VANGUARD_ETFS,
  VanguardTicker
} from './vanguard-etfs';
import {
  LifeEvent,
  getSpendingSmileMultiplier,
  getLifeEventBreakdown,
  getLifeEventsNetCashflow
} from './north-runway-engines';
import {
  CanadianBenefitsConfig,
  DEFAULT_CANADIAN_BENEFITS,
  EstateRoutingBreakdown,
  evaluateEstateAtDeath,
  computeMaxDrawdownPct,
  computeEventAdjustedBuybackCashflow,
  computeOasClawback,
  computeTailRiskMetrics,
  findParetoOptimalIds,
  getAnnualCppBenefit,
  getGrossAnnualOasBenefit,
  getMandatoryRrifMinimum
} from './canadian-retirement-rules';

export interface RlConfig {
  meanReturn: number;      // decimal, e.g. 0.06
  stdDev: number;          // decimal, e.g. 0.12
  episodes: number;        // e.g. 300 (0 = use pretrained GPU model directly)
  evalRuns: number;        // e.g. 200
  targetYears: number;     // e.g. 30
  maxYears: number;        // e.g. 80
  currentAge?: number;     // e.g. 35
  canadianBenefits?: CanadianBenefitsConfig;
  protectPrincipalP10?: boolean;
  lifeEvents?: LifeEvent[];
  enableSpendingSmile?: boolean;
  enableDividendStability?: boolean;
  enableBuybackYield?: boolean;
  enableTailRiskShield?: boolean;
  rrspMeltdownCeilingReal?: number;
  rrspMeltdownMode?: 'none' | 'tfsa_only' | 'spend_rrsp_first' | 'full_melt';
  floorLockAmount?: number;
  spendPctConfig?: { pct: number; minAmount: number; maxAmount: number; dynamicPct?: boolean; dynamicAggro?: number }; dynamicBudgetConfig?: { leanSpend: number; normalSpend: number; fatSpend: number; leanNw: number; normalNw: number; fatNw: number };
  backToWorkConfig?: { enabled: boolean; years: number; annualIncome: number; triggerBalance: number; recoverBalance?: number; startAge: number; untilRecovery?: boolean };
  learningRate?: number;
  // Real Historical Vanguard ETF Mode (1985–2024 global index returns + Canada CPI)
  useHistoricalVanguard?: boolean;
  historicalWindow?: HistoricalWindowId;
  tfsaEtf?: VanguardTicker;
  rrspEtf?: VanguardTicker;
  margEtf?: VanguardTicker;
  // Optional Per-Account Asset Location (Custom mode)
  tfsaMean?: number;
  tfsaStd?: number;
  rrspMean?: number;
  rrspStd?: number;
  margMean?: number;
  margStd?: number;
}

export interface AccountReturnStep {
  tfsa: number;
  rrsp: number;
  marg: number;
  market: number;
  cpi?: number;            // Real annual Canada CPI inflation for this step
  histYear?: number;
  gold?: number;
  rrb?: number;
  cash?: number;
  vsc?: number;       // Sampled historical calendar year (2000-2024)
}

export interface TrainingProgress {
  episode: number;
  totalEpisodes: number;
  avgLifespan: number;
  avgReward: number;
  avgTaxes: number;
}

export interface PolicyStats {
  name: string;
  avgLifespan: number;
  p10: number;
  p50: number;
  p90: number;
  successRate: number;
  avgLifetimeTaxes: number;
  avgEndBalance?: number;
  avgLifetimeAfterTax?: number;
  avgNetLegacy?: number;
  avgDeathTax?: number;
  lifespans: number[];
}

export interface RegimeAllocation {
  regime: 'Market Crash' | 'Normal Market' | 'Market Boom';
  tfsaPct: number;
  rrspPct: number;
  margPct: number;
  sampleCount: number;
}

export interface YearlyUseStep {
  year: number;
  marketReturnPct: number;
  startTotal: number;
  endTfsa: number;
  endRrsp: number;
  endMarg: number;
  endTotal: number;
  wTfsa: number;
  wRrsp: number;
  wMarg: number;
  totalWithdrawn: number;
  pctTfsa: number;
  pctRrsp: number;
  pctMarg: number;
  taxesPaid: number;
  cumulativeTaxes: number;
  spendingTarget: number;
  survivedFraction: number;
  incomeBase?: number;
  govBenefits?: number;
  dividendsCash?: number;
  rrspTaxable?: number;
  taxableCapGains?: number;
  grossedUpDiv?: number;
  taxableIncome?: number;
  incomeTax?: number;
  oasClawback?: number;
}

export interface ModelTrajectory {
  modelName: string;
  lifespan: number;
  totalTaxes: number;
  steps: YearlyUseStep[];
}

export interface PathComparison {
  pathLabel: string;
  marketReturnsPct: number[];
  rlTrajectory: ModelTrajectory;
  mpcTrajectory: ModelTrajectory;
  detTrajectory: ModelTrajectory;
}

export interface YearlyQuantiles {
  p025: number[];
  p10: number[];
  p25: number[];
  p50: number[];
  p75: number[];
  p90: number[];
  p975: number[];
}

export interface AccountQuantiles {
  tfsa: YearlyQuantiles;
  rrsp: YearlyQuantiles;
  marg: YearlyQuantiles;
}

export interface DensityCloudData {
  maxYear: number;
  rlSamplePaths: number[][];
  mpcSamplePaths: number[][];
  detSamplePaths: number[][];
  rlQuantiles: YearlyQuantiles;
  mpcQuantiles: YearlyQuantiles;
  detQuantiles: YearlyQuantiles;
  rlAccountQuantiles?: AccountQuantiles;
  mpcAccountQuantiles?: AccountQuantiles;
  detAccountQuantiles?: AccountQuantiles;
}

export interface StrategyRecommendation {
  id: string;
  name: string;
  badge: string;
  summary: string;
  allocationRecipe: string;
  tfsaEtf?: VanguardTicker;
  rrspEtf?: VanguardTicker;
  margEtf?: VanguardTicker;
  tfsaMeanPct: number;
  tfsaStdPct: number;
  rrspMeanPct: number;
  rrspStdPct: number;
  margMeanPct: number;
  margStdPct: number;
  confidencePct: number;
  avgLifespan: number;
  p10: number;
  cvar10: number;
  p50: number;
  p90: number;
  lifespanStdDev: number;
  avgTaxes: number;
  avgOasClawback: number;
  avgShiftedToTfsa: number;
  recommended: boolean;
}

export interface SafetyFloorRule {
  amount: number;
  worstPct: number;
}

export interface TargetGoalPlan {
  id: string;
  name: string;
  badge: string;
  allocationRecipe: string;
  withdrawalRule: string;
  tfsaEtf?: VanguardTicker;
  rrspEtf?: VanguardTicker;
  margEtf?: VanguardTicker;
  tfsaMeanPct: number;
  tfsaStdPct: number;
  rrspMeanPct: number;
  rrspStdPct: number;
  margMeanPct: number;
  margStdPct: number;
  hitProbabilityPct: number;   // % of paths with Balance(N) >= targetAmount
  p10BalanceAtN: number;
  cvar10BalanceAtN: number;    // Expected Shortfall: mean of worst 10% outcomes
  p50BalanceAtN: number;
  p90BalanceAtN: number;
  maxDrawdownP90Pct: number;   // 90th-percentile worst peak-to-trough drawdown (%)
  passesPrincipalCheck: boolean;
  principalSafetyMarginPct: number;
  worstFloorBalance?: number;
  safetyFloorDeficitRatio?: number;
  safetyRuleSummary?: string;
  isParetoOptimal: boolean;
  avgTaxesAtN: number;
  avgOasClawbackAtN: number;
  avgShiftedToTfsa: number;
  recommended: boolean;
}

export interface TargetGoalResult {
  targetAmount: number;
  targetYears: number;
  startingPrincipal: number;
  protectPrincipalP10: boolean;
  anyPassedPrincipalCheck: boolean;
  activeSafetyRules?: SafetyFloorRule[];
  windowLabel: string;
  bestPlan: TargetGoalPlan;
  plans: TargetGoalPlan[];
  frontierPoints: TargetGoalPlan[];
  recommendationSummary: string;
}

export interface LegacyEstatePlan {
  id: string;
  name: string;
  badge: string;
  strategyType: 'heir_meltdown' | 'charity_inkind' | 'blended_growth';
  allocationRecipe: string;
  lifetimeRule: string;
  tfsaEtf: VanguardTicker;
  rrspEtf: VanguardTicker;
  margEtf: VanguardTicker;
  tfsaMeanPct: number;
  tfsaStdPct: number;
  rrspMeanPct: number;
  rrspStdPct: number;
  margMeanPct: number;
  margStdPct: number;
  survivalRatePct: number;
  p50GrossEstate: number;
  p50CombinedLegacy: number;    // Median (Heirs Net + Charity Gross)
  p10CombinedLegacy: number;    // Worst-10% Combined Legacy floor
  p50HeirsReceived: number;     // Net after-tax dollars left to people
  p50CharityReceived: number;   // Gross dollars delivered to charity
  p50TerminalTax: number;       // CRA terminal T1 estate tax at death
  avgLifetimeTaxes: number;
  avgTaxSavedByRouting: number; // Dollars saved vs. naive proportional settlement
  avgRouting: EstateRoutingBreakdown;
  recommended: boolean;
}

export interface LegacyEstateResult {
  charityRatioPct: number;      // 0 = 100% Heirs, 100 = 100% Charity
  heirsRatioPct: number;        // 100 - charityRatioPct
  horizonYears: number;
  lifeExpectancy: number;
  windowLabel: string;
  bestPlan: LegacyEstatePlan;
  plans: LegacyEstatePlan[];
  actionBlueprint: string;
}

export interface RlEvaluationResult {
  rlStats: PolicyStats;
  mpcStats: PolicyStats;
  deterministicStats: PolicyStats;
  randomStats: PolicyStats;
  trainingHistory: TrainingProgress[];
  regimeAllocations: RegimeAllocation[];
  winRateVsDeterministic: number;
  winRateVsMpc: number;
  avgLifespanGainVsDet: number;
  avgLifespanGainVsMpc: number;
  pathComparison: PathComparison;
  densityCloud: DensityCloudData;
  strategyPlaybook: StrategyRecommendation[];
}

export type PathScenarioType = 'median' | 'crash' | 'boom' | 'deterministic' | 'random';

export const ACTION_SIMPLEX: [number, number, number][] = [
  [1.0, 0.0, 0.0],
  [0.0, 1.0, 0.0],
  [0.0, 0.0, 1.0],
  [0.75, 0.25, 0.0],
  [0.5, 0.5, 0.0],
  [0.25, 0.75, 0.0],
  [0.75, 0.0, 0.25],
  [0.5, 0.0, 0.5],
  [0.25, 0.0, 0.75],
  [0.0, 0.75, 0.25],
  [0.0, 0.5, 0.5],
  [0.0, 0.25, 0.75],
  [0.34, 0.33, 0.33],
  [0.5, 0.25, 0.25],
  [0.25, 0.5, 0.25],
  [0.25, 0.25, 0.5]
];

const PROVINCES = [
  'Ontario',
  'Alberta',
  'British Columbia',
  'Manitoba',
  'Saskatchewan',
  'Quebec',
  'New Brunswick',
  'Nova Scotia',
  'Prince Edward Island',
  'Newfoundland and Labrador',
  'Yukon',
  'Northwest Territories',
  'Nunavut'
];

const NUM_ACTIONS = ACTION_SIMPLEX.length;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function boxMullerNormal(mean: number, stdDev: number, rng: () => number): number {
  if (stdDev <= 0) return mean;
  let u1 = 0;
  let u2 = 0;
  while (u1 === 0) u1 = rng();
  while (u2 === 0) u2 = rng();
  const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  return clamp(mean + z * stdDev, -0.60, 0.80);
}

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface EnvStepDetail {
  survivedFraction: number;
  taxesPaid: number;
  oasClawback: number;
  rrifMinimumForced: number;
  depleted: boolean;
  wTfsa: number;
  wRrsp: number;
  wMarg: number;
  pctTfsa: number;
  pctRrsp: number;
  pctMarg: number;
  incomeBase?: number;
  govBenefits?: number;
  dividendsCash?: number;
  rrspTaxable?: number;
  taxableCapGains?: number;
  grossedUpDiv?: number;
  taxableIncome?: number;
  incomeTax?: number;
}

export interface StepYearContext {
  age: number;
  cumInflation: number;
  benefits?: CanadianBenefitsConfig;
  lifeEvents?: LifeEvent[];
  enableSpendingSmile?: boolean;
  enableDividendStability?: boolean;
  enableBuybackYield?: boolean;
  enableTailRiskShield?: boolean;
  /** Optional CPI-base floor amount ($). When set, automatically trims discretionary spending
   *  by up to 35% as portfolio approaches 115% of floor, and restores full spend once recovered. */
  floorLockAmount?: number;
  spendPctConfig?: { pct: number; minAmount: number; maxAmount: number; dynamicPct?: boolean; dynamicAggro?: number }; dynamicBudgetConfig?: { leanSpend: number; normalSpend: number; fatSpend: number; leanNw: number; normalNw: number; fatNw: number };
  backToWorkConfig?: { enabled: boolean; years: number; annualIncome: number; triggerBalance: number; recoverBalance?: number; startAge: number; untilRecovery?: boolean };
  yearIndex?: number;
  cashWedgeRef?: { balance: number };
  rrspMeltdownCeilingReal?: number;
  rrspMeltdownMode?: 'none' | 'tfsa_only' | 'spend_rrsp_first' | 'full_melt';
}

@Injectable({
  providedIn: 'root'
})
export class RlOptimizerService {
  private mpcTableCache = new Map<string, number>();

  createAccountStateFromForm(form: any): AccountState {
    const interestRate = Number(form.interestRate ?? 6.0) / 100;
    const dividendYield = Number(form.dividendYield ?? 0) / 100;
    const inflationRate = Number(form.inflationRate ?? 0) / 100;
    const state = new AccountState(
      Number(form.amountPerYear || 0),
      interestRate,
      Number(form.income || 0),
      dividendYield,
      inflationRate
    );
    state.province = form.province || 'Ontario';
    state.accounts.push(new Account(Number(form.tfsaAmount || 0), 0.0, 'TFSA'));
    state.accounts.push(new Account(Number(form.rrspAmount || 0), 0.0, 'RRSP'));
    const margPrincipalInput = Number(form.margAmountPrincipal || 0);
    const margCapitalGainInput = Number(form.margAmountCapitalGain || 0);
    const actualMargPrincipal = Math.max(0, margPrincipalInput - margCapitalGainInput);
    state.accounts.push(new Account(actualMargPrincipal, margCapitalGainInput, 'MARG'));
    return state;
  }

  getValidActionMask(state: AccountState): Uint8Array {
    const mask = new Uint8Array(NUM_ACTIONS);
    const hasTfsa = state.accounts[0].getTotalValue() > 0.01;
    const hasRrsp = state.accounts[1].getTotalValue() > 0.01;
    const hasMarg = state.accounts[2].getTotalValue() > 0.01;

    let anyValid = false;
    for (let i = 0; i < NUM_ACTIONS; i++) {
      const [pT, pR, pM] = ACTION_SIMPLEX[i];
      const activeSum = (hasTfsa ? pT : 0) + (hasRrsp ? pR : 0) + (hasMarg ? pM : 0);
      const usesInactive = (!hasTfsa && pT > 0) || (!hasRrsp && pR > 0) || (!hasMarg && pM > 0);
      if (activeSum > 0 && !usesInactive) {
        mask[i] = 1;
        anyValid = true;
      }
    }
    if (!anyValid) {
      for (let i = 0; i < NUM_ACTIONS; i++) mask[i] = 1;
    }
    return mask;
  }

  private getEffectiveAccountParams(config: RlConfig) {
    if (config.useHistoricalVanguard) {
      const tEtf = VANGUARD_ETFS[config.tfsaEtf || 'VEQT'];
      const rEtf = VANGUARD_ETFS[config.rrspEtf || 'VBAL'];
      const mEtf = VANGUARD_ETFS[config.margEtf || 'VCN'];
      return {
        tfsaMean: tEtf.histMean,
        rrspMean: rEtf.histMean,
        margMean: mEtf.histMean,
        tfsaStd: tEtf.histStd,
        rrspStd: rEtf.histStd,
        margStd: mEtf.histStd,
        isUniform: tEtf.ticker === rEtf.ticker && tEtf.ticker === mEtf.ticker
      };
    }
    const tfsaMean = config.tfsaMean ?? config.meanReturn;
    const rrspMean = config.rrspMean ?? config.meanReturn;
    const margMean = config.margMean ?? config.meanReturn;
    const tfsaStd = config.tfsaStd ?? config.stdDev;
    const rrspStd = config.rrspStd ?? config.stdDev;
    const margStd = config.margStd ?? config.stdDev;
    const isUniform =
      Math.abs(tfsaMean - rrspMean) < 1e-6 &&
      Math.abs(tfsaMean - margMean) < 1e-6 &&
      Math.abs(tfsaStd - rrspStd) < 1e-6 &&
      Math.abs(tfsaStd - margStd) < 1e-6;
    return { tfsaMean, rrspMean, margMean, tfsaStd, rrspStd, margStd, isUniform };
  }

  private drawMarketPath(config: RlConfig, rng: () => number): AccountReturnStep[] {
    if (config.useHistoricalVanguard) {
      const tEtf = VANGUARD_ETFS[config.tfsaEtf || 'VEQT'];
      const rEtf = VANGUARD_ETFS[config.rrspEtf || 'VBAL'];
      const mEtf = VANGUARD_ETFS[config.margEtf || 'VCN'];
      const win = HISTORICAL_WINDOWS[config.historicalWindow || 'modern_40yr'];
      const startOff = win.startIdx;
      const spanLen = HISTORICAL_YEARS.length - startOff;
      const path: AccountReturnStep[] = [];
      let y = 0;
      // 10-year historical block bootstrap preserves real crash + recovery cycles
      const blockLen = Math.min(10, spanLen);
      while (y < config.maxYears) {
        const relStart = Math.floor(rng() * spanLen);
        for (let b = 0; b < blockLen && y < config.maxYears; b++) {
          const idx = startOff + ((relStart + b) % spanLen);
          const rT = tEtf.annualReturns[idx];
          const rR = rEtf.annualReturns[idx];
          const rM = mEtf.annualReturns[idx];
          path.push({
            tfsa: rT,
            rrsp: rR,
            marg: rM,
            market: VANGUARD_ETFS.VEQT.annualReturns[idx],
            cpi: HISTORICAL_CANADA_CPI[idx],
            histYear: HISTORICAL_YEARS[idx],
            gold: VANGUARD_ETFS.CGL.annualReturns[idx],
            rrb: VANGUARD_ETFS.XRB.annualReturns[idx],
            cash: VANGUARD_ETFS.CASH.annualReturns[idx],
            vsc: VANGUARD_ETFS.VSC.annualReturns[idx]
          });
          y++;
        }
      }
      return path;
    }

    const p = this.getEffectiveAccountParams(config);
    const path: AccountReturnStep[] = [];
    for (let y = 0; y < config.maxYears; y++) {
      if (p.isUniform) {
        const r = boxMullerNormal(config.meanReturn, config.stdDev, rng);
        path.push({ tfsa: r, rrsp: r, marg: r, market: r });
      } else {
        const zMkt = boxMullerNormal(0, 1, rng);
        const zBond = boxMullerNormal(0, 1, rng);
        const rTfsa = clamp(p.tfsaMean + p.tfsaStd * zMkt, -0.60, 0.80);
        const rMarg = clamp(p.margMean + p.margStd * zMkt, -0.60, 0.80);
        const zRrsp =
          p.rrspStd < Math.max(p.tfsaStd, p.margStd) * 0.6
            ? 0.25 * zMkt + 0.9682 * zBond
            : zMkt;
        const rRrsp = clamp(p.rrspMean + p.rrspStd * zRrsp, -0.60, 0.80);
        const market = p.tfsaStd >= p.rrspStd ? rTfsa : rRrsp;
        path.push({ tfsa: rTfsa, rrsp: rRrsp, marg: rMarg, market });
      }
    }
    return path;
  }

  encodeObs20(
    state: AccountState,
    year: number,
    lastReturn: number,
    config: RlConfig
  ): number[] {
    const tfsa = state.accounts[0].getTotalValue();
    const rrsp = state.accounts[1].getTotalValue();
    const margAcc = state.accounts[2];
    const marg = margAcc.getTotalValue();
    const total = Math.max(1, tfsa + rrsp + marg);

    const p = this.getEffectiveAccountParams(config);
    const effStd = Math.max(p.tfsaStd, p.rrspStd, p.margStd, config.stdDev);
    const effMean = (p.tfsaMean + p.rrspMean + p.margMean) / 3.0;

    const runway = clamp(total / Math.max(1, state.postTaxAmountNeededPerYear * 30), 0, 1);
    const margCgRatio = marg > 0 ? clamp(margAcc.capitalGainsAmount / marg, 0, 1) : 0;
    const zRet = effStd > 0.01
      ? clamp((lastReturn - effMean) / effStd, -3, 3) / 3
      : 0;
    const timeFrac = clamp(year / Math.max(1, config.maxYears), 0, 1);
    const provIdx = Math.max(0, PROVINCES.indexOf(state.province));

    return [
      tfsa / total,
      rrsp / total,
      marg / total,
      runway,
      margCgRatio,
      zRet,
      timeFrac,
      clamp(effMean / 0.15, 0, 1),
      clamp(effStd / 0.30, 0, 1),
      clamp(state.inflationRate / 0.10, 0, 1),
      clamp(state.dividendYield / 0.10, 0, 1),
      provIdx / (PROVINCES.length - 1),
      clamp(state.postTaxAmountNeededPerYear / 150000.0, 0, 1),
      clamp(state.income / 100000.0, 0, 1),
      clamp(p.tfsaMean / 0.15, 0, 1),
      clamp(p.rrspMean / 0.15, 0, 1),
      clamp(p.margMean / 0.15, 0, 1),
      clamp(p.tfsaStd / 0.30, 0, 1),
      clamp(p.rrspStd / 0.30, 0, 1),
      clamp(p.margStd / 0.30, 0, 1)
    ];
  }

  /**
   * Runs the GPU-pretrained PyTorch/ONNX Actor (`20 -> 128 -> 128 -> 16`)
   * directly in the browser.
   */
  predictPretrainedAction(obs: number[], mask: Uint8Array): number {
    const w0 = PRETRAINED_ACTOR_WEIGHTS['actor.0.weight'];
    const b0 = PRETRAINED_ACTOR_WEIGHTS['actor.0.bias'];
    const w2 = PRETRAINED_ACTOR_WEIGHTS['actor.2.weight'];
    const b2 = PRETRAINED_ACTOR_WEIGHTS['actor.2.bias'];
    const w4 = PRETRAINED_ACTOR_WEIGHTS['actor.4.weight'];
    const b4 = PRETRAINED_ACTOR_WEIGHTS['actor.4.bias'];

    const inDim = w0[0].length;
    const h1 = new Float64Array(128);
    for (let i = 0; i < 128; i++) {
      let s = b0[i];
      const row = w0[i];
      for (let j = 0; j < inDim; j++) s += row[j] * obs[j];
      h1[i] = Math.tanh(s);
    }

    const h2 = new Float64Array(128);
    for (let i = 0; i < 128; i++) {
      let s = b2[i];
      const row = w2[i];
      for (let j = 0; j < 128; j++) s += row[j] * h1[j];
      h2[i] = Math.tanh(s);
    }

    let bestIdx = 0;
    let bestLogit = -Infinity;
    for (let i = 0; i < NUM_ACTIONS; i++) {
      if (!mask[i]) continue;
      let s = b4[i];
      const row = w4[i];
      for (let j = 0; j < 128; j++) s += row[j] * h2[j];
      if (s > bestLogit) {
        bestLogit = s;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  /**
   * Tabulated/cached Dynamic MPC solver: finds the optimal withdrawal action
   * from the current state assuming `meanReturn` going forward.
   */
  solveDeterministicActionCached(
    state: AccountState,
    config: RlConfig,
    remYears: number
  ): number {
    const p = this.getEffectiveAccountParams(config);
    const tfsa = state.accounts[0].getTotalValue();
    const rrsp = state.accounts[1].getTotalValue();
    const margP = state.accounts[2].principalAmount;
    const margCg = state.accounts[2].capitalGainsAmount;

    const total = Math.max(1, tfsa + rrsp + margP + margCg);
    const spend = Math.max(1, state.postTaxAmountNeededPerYear);
    const key = [
      Math.round((tfsa / total) * 20),
      Math.round((rrsp / total) * 20),
      Math.round((margCg / Math.max(1, margP + margCg)) * 10),
      Math.round(Math.min(60, total / spend) / 2),
      Math.round(Math.min(2, state.income / spend) * 10),
      Math.round(p.tfsaMean * 200),
      Math.round(p.rrspMean * 200),
      Math.round(p.margMean * 200),
      state.province,
      Math.min(3, Math.floor(remYears / 8))
    ].join(':');

    const cached = this.mpcTableCache.get(key);
    const validMask = this.getValidActionMask(state);
    if (cached !== undefined && validMask[cached]) {
      return cached;
    }

    let bestAct = 0;
    let bestLife = -1;
    let bestEndWealth = -1;
    let bestTaxes = Infinity;
    const horizon = Math.min(12, Math.max(1, remYears));
    const detRet: AccountReturnStep = {
      tfsa: p.tfsaMean,
      rrsp: p.rrspMean,
      marg: p.margMean,
      market: config.meanReturn
    };

    for (let a = 0; a < NUM_ACTIONS; a++) {
      if (!validMask[a]) continue;
      const simState = state.cloneAccountState();
      let life = 0;
      let taxes = 0;
      for (let y = 0; y < horizon; y++) {
        const res = this.stepEnvironment(simState, ACTION_SIMPLEX[a], detRet, {
          age: (config.currentAge ?? 35) + Math.max(0, config.maxYears - remYears) + y,
          cumInflation: Math.pow(1 + (simState.inflationRate ?? 0.025), Math.max(0, config.maxYears - remYears) + y),
          benefits: config.canadianBenefits,
          enableSpendingSmile: config.enableSpendingSmile,
          enableDividendStability: config.enableDividendStability !== false,
          enableBuybackYield: config.enableBuybackYield !== false,
          enableTailRiskShield: config.enableTailRiskShield !== false,
          yearIndex: y
        });
        life += res.survivedFraction;
        taxes += res.taxesPaid;
        if (res.depleted) break;
      }
      // Estimate after-tax ending wealth (TFSA 100%, RRSP ~72%, MARG principal + 85% gains)
      const endWealth =
        simState.accounts[0].getTotalValue() +
        simState.accounts[1].getTotalValue() * 0.72 +
        simState.accounts[2].principalAmount +
        simState.accounts[2].capitalGainsAmount * 0.85;

      const betterLife = life > bestLife + 1e-5;
      const tiedLifeBetterWealth =
        Math.abs(life - bestLife) <= 1e-5 &&
        (endWealth > bestEndWealth + 100 ||
          (Math.abs(endWealth - bestEndWealth) <= 100 && taxes < bestTaxes));

      if (betterLife || tiedLifeBetterWealth) {
        bestLife = life;
        bestEndWealth = endWealth;
        bestTaxes = taxes;
        bestAct = a;
      }
    }

    if (this.mpcTableCache.size > 20000) {
      this.mpcTableCache.clear();
    }
    this.mpcTableCache.set(key, bestAct);
    return bestAct;
  }

  private normalizeActionForState(
    rawPercentages: [number, number, number],
    state: AccountState
  ): [number, number, number] {
    const balances = [
      state.accounts[0].getTotalValue(),
      state.accounts[1].getTotalValue(),
      state.accounts[2].getTotalValue()
    ];
    const masked = [
      balances[0] > 0.01 ? rawPercentages[0] : 0,
      balances[1] > 0.01 ? rawPercentages[1] : 0,
      balances[2] > 0.01 ? rawPercentages[2] : 0
    ];
    const sum = masked[0] + masked[1] + masked[2];
    if (sum <= 1e-6) {
      const activeCount = balances.filter(b => b > 0.01).length;
      if (activeCount === 0) return [0, 0, 0];
      return [
        balances[0] > 0.01 ? 1 / activeCount : 0,
        balances[1] > 0.01 ? 1 / activeCount : 0,
        balances[2] > 0.01 ? 1 / activeCount : 0
      ];
    }
    return [masked[0] / sum, masked[1] / sum, masked[2] / sum];
  }

  stepEnvironment(
    state: AccountState,
    percentages: [number, number, number],
    annualReturn: number | AccountReturnStep,
    yearContext?: StepYearContext
  ): EnvStepDetail {
    let rTfsa = typeof annualReturn === 'number' ? annualReturn : annualReturn.tfsa;
    let rRrsp = typeof annualReturn === 'number' ? annualReturn : annualReturn.rrsp;
    let rMarg = typeof annualReturn === 'number' ? annualReturn : annualReturn.marg;
    const rMkt = typeof annualReturn === 'number' ? annualReturn : annualReturn.market;
    const rGold = typeof annualReturn === 'number' ? 0.06 : (annualReturn.gold ?? 0.06);
    const rRrb = typeof annualReturn === 'number' ? 0.04 : (annualReturn.rrb ?? 0.04);
    const rCash = typeof annualReturn === 'number' ? 0.032 : (annualReturn.cash ?? 0.032);
    const rVsc = typeof annualReturn === 'number' ? 0.036 : (annualReturn.vsc ?? 0.036);
    if (yearContext?.enableTailRiskShield) {
      // #4: 15% Uncorrelated Tail Sleeve (10% CGL Gold + 5% XRB Real Return Bonds)
      const tailBlend = 0.10 * rGold + 0.05 * rRrb;
      rTfsa = 0.85 * rTfsa + tailBlend;
      rRrsp = 0.85 * rRrsp + tailBlend;
      rMarg = 0.85 * rMarg + tailBlend;
      // #2: 7-Year Dynamic Bond Tent Glidepath (starts 35% VSC shield in Year 0, tapers linearly to 0% by Year 7)
      const yrIdx = yearContext.yearIndex ?? 99;
      if (yrIdx < 7) {
        const tentW = 0.35 * (1 - yrIdx / 7);
        rTfsa = (1 - tentW) * rTfsa + tentW * rVsc;
        rRrsp = (1 - tentW) * rRrsp + tentW * rVsc;
        rMarg = (1 - tentW) * rMarg + tentW * rVsc;
      }
    }
    const effMargGrowth = rMarg - state.dividendYield;

    const tfsa = state.accounts[0];
    const rrsp = state.accounts[1];
    const marg = state.accounts[2];

    // CRA RRIF minimum is calculated on start-of-year (Jan 1) RRSP/RRIF FMV
    const startOfYearRrsp = rrsp.getTotalValue();
    const benefits = yearContext?.benefits;
    const age = yearContext?.age ?? 65;
    const cumInf = yearContext?.cumInflation ?? 1.0;
    const cppBenefit = benefits ? getAnnualCppBenefit(age, benefits, cumInf) : 0;
    const grossOas = benefits ? getGrossAnnualOasBenefit(age, benefits, cumInf) : 0;
    const govBenefitsTotal = cppBenefit + grossOas;

    if (tfsa.getTotalValue() > 0) {
      tfsa.principalAmount = Math.max(0, tfsa.getTotalValue() * (1 + rTfsa));
      tfsa.capitalGainsAmount = 0;
    }
    if (rrsp.getTotalValue() > 0) {
      rrsp.principalAmount = Math.max(0, rrsp.getTotalValue() * (1 + rRrsp));
      rrsp.capitalGainsAmount = 0;
    }
    let margDividends = 0;
    if (marg.getTotalValue() > 0) {
      const oldTotal = marg.getTotalValue();
      margDividends = oldTotal * state.dividendYield;
      const newTotal = Math.max(0, oldTotal * (1 + effMargGrowth));
      if (newTotal <= marg.principalAmount) {
        marg.principalAmount = newTotal;
        marg.capitalGainsAmount = 0;
      } else {
        marg.capitalGainsAmount = newTotal - marg.principalAmount;
      }
    }

    if (yearContext?.cashWedgeRef && yearContext.cashWedgeRef.balance > 0) {
      yearContext.cashWedgeRef.balance *= 1 + Math.max(0.012, rCash);
    }
    const wedgeBalNow = yearContext?.cashWedgeRef?.balance ?? 0;
    const totalPortfolio = tfsa.getTotalValue() + rrsp.getTotalValue() + marg.getTotalValue() + wedgeBalNow;
    if (totalPortfolio <= 0.01) {
      return {
        survivedFraction: 0,
        taxesPaid: 0,
        oasClawback: 0,
        rrifMinimumForced: 0,
        depleted: true,
        wTfsa: 0,
        wRrsp: 0,
        wMarg: 0,
        pctTfsa: 0,
        pctRrsp: 0,
        pctMarg: 0
      };
    }

    // Apply Spending Smile (65+) and Life Events (e.g. Mortgage Paid) to this year's cash need
    const baseSpend = state.postTaxAmountNeededPerYear;
    const smileMult = yearContext?.enableSpendingSmile
      ? getSpendingSmileMultiplier(age, true)
      : 1.0;
    const evBreak = yearContext?.lifeEvents?.length
      ? getLifeEventBreakdown(age, yearContext.lifeEvents, cumInf)
      : { lumpSumInflow: 0, spendReduction: 0, extraExpense: 0 };
    // One-time positive windfalls (e.g. Inheritance, startAge === endAge) deposit tax-free straight into Non-Reg
    if (evBreak.lumpSumInflow > 0) {
      marg.principalAmount += evBreak.lumpSumInflow;
    }
    // Recurring positive events (e.g. Mortgage Paid, endAge > startAge) reduce spending tax-free
    let targetSpend = baseSpend;
    if (yearContext?.dynamicBudgetConfig) {
      const db = yearContext.dynamicBudgetConfig;
      const leanNw = db.leanNw * cumInf;
      const normNw = Math.max(leanNw, db.normalNw * cumInf);
      const fatNw = Math.max(normNw, db.fatNw * cumInf);
      const leanS = db.leanSpend * cumInf;
      const normS = db.normalSpend * cumInf;
      const fatS = db.fatSpend * cumInf;
      if (totalPortfolio <= leanNw) {
        targetSpend = leanS;
      } else if (totalPortfolio <= normNw) {
        const t = normNw > leanNw ? (totalPortfolio - leanNw) / (normNw - leanNw) : 1;
        targetSpend = leanS + (normS - leanS) * t;
      } else if (totalPortfolio < fatNw) {
        const t = fatNw > normNw ? (totalPortfolio - normNw) / (fatNw - normNw) : 1;
        targetSpend = normS + (fatS - normS) * t;
      } else {
        targetSpend = fatS;
      }
    } else if (yearContext?.spendPctConfig && yearContext.spendPctConfig.pct > 0) {
      const sc = yearContext.spendPctConfig;
      const minNom = Math.max(0, sc.minAmount) * cumInf;
      const maxNom = sc.maxAmount > 0 ? sc.maxAmount * cumInf : Infinity;
      let effPct = sc.pct;
      if (sc.dynamicPct) {
        const rYr = Number.isFinite(effMargGrowth) ? effMargGrowth : 0;
        const band = Math.max(0.05, Math.min(0.50, (Number(sc.dynamicAggro) || 25) / 100));
        const scaleSlope = band / 0.20;
        const mult = rYr < -0.05
          ? Math.max(1 - band, 1 + (rYr + 0.05) * scaleSlope)
          : rYr > 0.10
            ? Math.min(1 + band, 1 + (rYr - 0.10) * scaleSlope)
            : 1.0;
        effPct = sc.pct * mult;
      }
      targetSpend = Math.min(maxNom, Math.max(minNom, totalPortfolio * (effPct / 100)));
    }
    let effectiveSpend = Math.max(0, targetSpend * smileMult - evBreak.spendReduction + evBreak.extraExpense);
    const floorLockBase = yearContext?.floorLockAmount ?? 0;
    if (floorLockBase > 0 && effectiveSpend > 0) {
      const floorNominal = floorLockBase * cumInf;
      const triggerBand = floorNominal * 1.15;
      if (totalPortfolio <= floorNominal) {
        // At or below floor: trim discretionary spend by 35% (live off income + CPP/OAS + reduced draw)
        effectiveSpend *= 0.65;
      } else if (totalPortfolio < triggerBand) {
        // Smooth linear taper from 100% down to 65% as portfolio approaches the floor
        const ratio = (totalPortfolio - floorNominal) / Math.max(1, triggerBand - floorNominal);
        const mult = 0.65 + 0.35 * ratio;
        effectiveSpend *= mult;
      }
    }

    if (yearContext?.dynamicBudgetConfig) { const db = yearContext.dynamicBudgetConfig; effectiveSpend = Math.min(db.fatSpend * cumInf, Math.max(db.leanSpend * cumInf, effectiveSpend)); }
    // Crash-stable dividends & event-adjusted buybacks ONLY cover the net gap AFTER income + CPP + OAS
    // (prevents needlessly draining tax-free TFSA when income/pensions already cover part of spending)
    let tfsaDividendsUsed = 0;
    let nonRegDivUsedForSpend = 0;
    let buybackMargCgRealized = 0;
    let buybackMargDrawn = 0;
    let buybackTfsaDrawn = 0;
    let cashWedgeDrawn = 0;
    let netGapForDivBb = Math.max(0, effectiveSpend - (state.income + govBenefitsTotal));
    if (yearContext?.enableDividendStability && netGapForDivBb > 0) {
      nonRegDivUsedForSpend = Math.min(netGapForDivBb, margDividends);
      const tfsaDivAvail = Math.min(tfsa.principalAmount, tfsa.getTotalValue() * Math.max(0.015, state.dividendYield));
      const crashDivBonus = (rTfsa < -0.05 || rMarg < -0.05) ? 1.12 : 1.0;
      tfsaDividendsUsed = Math.min(Math.max(0, netGapForDivBb - nonRegDivUsedForSpend), tfsaDivAvail * crashDivBonus, tfsa.principalAmount);
      if (tfsaDividendsUsed > 0) {
        tfsa.principalAmount -= tfsaDividendsUsed;
      }
      const coveredByDiv = nonRegDivUsedForSpend + tfsaDividendsUsed;
      netGapForDivBb = Math.max(0, netGapForDivBb - coveredByDiv);
      effectiveSpend = Math.max(0, effectiveSpend - coveredByDiv);
    }
    if (yearContext?.enableBuybackYield && netGapForDivBb > 0) {
      const margBb = computeEventAdjustedBuybackCashflow(marg.getTotalValue(), 0.012, rMarg);
      const takeMargBb = Math.min(netGapForDivBb, margBb.harvestableCash, marg.getTotalValue());
      if (takeMargBb > 0) {
        const mTot = marg.getTotalValue();
        const cgRatio = mTot > 0 ? marg.capitalGainsAmount / mTot : 0;
        buybackMargDrawn += takeMargBb;
        buybackMargCgRealized = takeMargBb * cgRatio;
        marg.capitalGainsAmount = Math.max(0, marg.capitalGainsAmount - buybackMargCgRealized);
        marg.principalAmount = Math.max(0, marg.principalAmount - (takeMargBb - buybackMargCgRealized));
        netGapForDivBb = Math.max(0, netGapForDivBb - takeMargBb);
        effectiveSpend = Math.max(0, effectiveSpend - takeMargBb);
      }
      const tfsaBb = computeEventAdjustedBuybackCashflow(tfsa.principalAmount, 0.012, rTfsa);
      const takeTfsaBb = Math.min(netGapForDivBb, tfsaBb.harvestableCash, tfsa.principalAmount);
      if (takeTfsaBb > 0) {
        buybackTfsaDrawn += takeTfsaBb;
        tfsa.principalAmount -= takeTfsaBb;
        netGapForDivBb = Math.max(0, netGapForDivBb - takeTfsaBb);
        effectiveSpend = Math.max(0, effectiveSpend - takeTfsaBb);
      }
    }

    // #1: Real 2-Yr CASH.TO Wedge — spend cash wedge FIRST in negative market years; refill in booms!
    if (yearContext?.enableTailRiskShield && yearContext.cashWedgeRef) {
      const wedge = yearContext.cashWedgeRef;
      const isDownYr = rMkt < 0 || rTfsa < 0 || rMarg < 0;
      if (isDownYr && wedge.balance > 0 && netGapForDivBb > 0) {
        const wCash = Math.min(wedge.balance, netGapForDivBb);
        cashWedgeDrawn += wCash;
        wedge.balance -= wCash;
        netGapForDivBb = Math.max(0, netGapForDivBb - wCash);
        effectiveSpend = Math.max(0, effectiveSpend - wCash);
      } else if (!isDownYr && rMkt > 0.06) {
        const desiredWedge = 2.0 * Math.max(0, baseSpend - state.income);
        if (wedge.balance < desiredWedge && marg.getTotalValue() > 10000) {
          const refill = Math.min(desiredWedge - wedge.balance, marg.getTotalValue() * 0.15);
          const mTot = marg.getTotalValue();
          const cgR = mTot > 0 ? marg.capitalGainsAmount / mTot : 0;
          marg.capitalGainsAmount = Math.max(0, marg.capitalGainsAmount - refill * cgR);
          marg.principalAmount = Math.max(0, marg.principalAmount - refill * (1 - cgR));
          wedge.balance += refill;
        }
      }
    }

    // Temporarily include CPP + OAS in state.income and effectiveSpend in state.postTaxAmountNeededPerYear
    let fallbackWorkIncome = 0;
    const btw = yearContext?.backToWorkConfig;
    if (btw?.enabled && btw.annualIncome > 0 && btw.years > 0) {
      const yrsElapsed = age - btw.startAge;
      const triggerNom = btw.triggerBalance * cumInf;
      const recoverNom = (btw.recoverBalance ?? btw.triggerBalance / 0.8) * cumInf;
      const stAny = state as any;
      if (yrsElapsed >= 0 && yrsElapsed < btw.years && totalPortfolio < triggerNom) {
        stAny._btwActive = true;
      }
      if (stAny._btwActive) {
        if (totalPortfolio >= recoverNom) {
          stAny._btwActive = false;
        } else {
          fallbackWorkIncome = btw.annualIncome * cumInf;
        }
      }
    }
    let preForcedRrif = 0; if (benefits && benefits.enableRrifMinimums && age >= 71 && rrsp.principalAmount > 0.01) { const mandatoryMin = getMandatoryRrifMinimum(age, startOfYearRrsp); preForcedRrif = Math.min(rrsp.principalAmount, mandatoryMin); rrsp.principalAmount -= preForcedRrif; } const origIncome = state.income;
    const baseIncome = origIncome + fallbackWorkIncome;
    state.income = baseIncome + govBenefitsTotal + preForcedRrif;
    state.postTaxAmountNeededPerYear = effectiveSpend;
    let actionPct = percentages;
    const meltMode = yearContext?.rrspMeltdownMode || (yearContext?.rrspMeltdownCeilingReal ? 'full_melt' : 'none');
    const meltCeil = yearContext?.rrspMeltdownCeilingReal || 0;
    if (meltMode === 'spend_rrsp_first' && meltCeil > 0 && age < 71 && rrsp.principalAmount > 500 && effectiveSpend > 100) {
      const curBaseTaxable = baseIncome + govBenefitsTotal + margDividends * 1.38;
      const roomNom = Math.max(0, meltCeil * cumInf - curBaseTaxable);
      if (roomNom > 2000) {
        // Prioritize RRSP for spending while inside the low-to-mid tax bracket (avoids Non-Reg dividend drag & slashes post-71 RRIF bomb)
        const rrspShare = Math.min(1, roomNom / Math.max(1, effectiveSpend * 1.25));
        const rem = Math.max(0, 1 - rrspShare);
        const nonRrspSum = Math.max(1e-6, (percentages[0] || 0) + (percentages[2] || 0));
        actionPct = [
          rem * ((percentages[0] || 0) / nonRrspSum),
          rrspShare,
          rem * ((percentages[2] || 0) / nonRrspSum)
        ];
      }
    }
    const effPct = this.normalizeActionForState(actionPct, state);
    const preTax = getPreTaxWithdrawals(state, effPct, true, cumInf, nonRegDivUsedForSpend);
    state.income = origIncome;
    state.postTaxAmountNeededPerYear = baseSpend;

    const wTfsaTarget = Math.max(0, preTax[0] || 0);
    const wRrspTarget = Math.max(0, preTax[1] || 0);
    const wMargTarget = Math.max(0, preTax[2] || 0);

    let actualTfsa = Math.min(tfsa.principalAmount, wTfsaTarget);
    tfsa.principalAmount -= actualTfsa;

    let actualRrsp = Math.min(rrsp.principalAmount, wRrspTarget);
    rrsp.principalAmount -= actualRrsp;

    const margTotal = marg.getTotalValue();
    let actualMarg = Math.min(margTotal, wMargTarget);
    let actualMargCgWithdrawn = 0;
    if (margTotal > 0 && actualMarg > 0) {
      const cgShare = marg.capitalGainsAmount / margTotal;
      actualMargCgWithdrawn = actualMarg * cgShare;
      marg.capitalGainsAmount = Math.max(0, marg.capitalGainsAmount - actualMargCgWithdrawn);
      marg.principalAmount = Math.max(0, marg.principalAmount - (actualMarg - actualMargCgWithdrawn));
    }

    const targetTotal = wTfsaTarget + wRrspTarget + wMargTarget;
    let actualTotal = actualTfsa + actualRrsp + actualMarg;
    let extraRrsp = 0;
    let extraMargCg = 0;

    if (targetTotal > 1.0 && actualTotal < targetTotal - 1.0) {
      let shortfall = targetTotal - actualTotal;

      if (shortfall > 0.01 && marg.getTotalValue() > 0.01) {
        const mBal = marg.getTotalValue();
        const extra = Math.min(mBal, shortfall);
        const cgShare = marg.capitalGainsAmount / mBal;
        extraMargCg = extra * cgShare;
        marg.capitalGainsAmount = Math.max(0, marg.capitalGainsAmount - extraMargCg);
        marg.principalAmount = Math.max(0, marg.principalAmount - (extra - extraMargCg));
        actualMarg += extra;
        actualTotal += extra;
        shortfall -= extra;
      }

      if (shortfall > 0.01 && tfsa.principalAmount > 0.01) {
        const extra = Math.min(tfsa.principalAmount, shortfall);
        tfsa.principalAmount -= extra;
        actualTfsa += extra;
        actualTotal += extra;
        shortfall -= extra;
      }

      if (shortfall > 0.01 && rrsp.principalAmount > 0.01) {
        extraRrsp = Math.min(rrsp.principalAmount, shortfall / 0.78);
        rrsp.principalAmount -= extraRrsp;
        actualRrsp += extraRrsp;
        const netAdded = extraRrsp * 0.78;
        actualTotal += netAdded;
        shortfall -= netAdded;
      }
    }

    // CRA Mandatory RRIF Minimum Withdrawal (Age 71+)
    let rrifMinimumForced = preForcedRrif; actualRrsp += preForcedRrif;
    if (false) {
      const mandatoryMin = getMandatoryRrifMinimum(age, startOfYearRrsp);
      if (actualRrsp < mandatoryMin) {
        const forcedExtra = Math.min(rrsp.principalAmount, mandatoryMin - actualRrsp);
        rrsp.principalAmount -= forcedExtra;
        actualRrsp += forcedExtra;
        rrifMinimumForced = forcedExtra;
      }
    }

    const grossedUpDiv = margDividends * 1.38;
    const taxableCapGains = (actualMargCgWithdrawn + extraMargCg + buybackMargCgRealized) * marg.capitalGainsTaxablePercentage;
    let taxableIncome =
      baseIncome +
      govBenefitsTotal +
      actualRrsp +
      taxableCapGains +
      grossedUpDiv;
    let postTax = calculatePostTaxAmount(taxableIncome, true, state.province, grossedUpDiv, cumInf);
    let oasClawback =
      grossOas > 0 ? computeOasClawback(taxableIncome, grossOas, cumInf) : 0;
    let incomeTax = Math.max(0, taxableIncome - postTax);
    let taxesPaid = incomeTax + oasClawback;

    // Proactive pre-71 RRSP meltdown: fill lower tax brackets early, transfer after-tax proceeds to TFSA ($7k/yr indexed) then Non-Reg ACB
    let meltdownGross = 0;
    let meltdownTax = 0;
    const meltCeilingReal = yearContext?.rrspMeltdownCeilingReal || 0;
    const tfsaOnlyShift = meltMode === 'tfsa_only' || meltMode === 'spend_rrsp_first';
    if (meltCeilingReal > 0 && meltMode !== 'none' && age < 71 && rrsp.principalAmount > 500) {
      const yrsTo71 = Math.max(1, 71 - age);
      const inflEst = Math.max(0.015, state.inflationRate || 0.025);
      const projAt71Real = (rrsp.principalAmount * Math.pow(1 + Math.max(0.03, state.interestRate), yrsTo71)) / (cumInf * Math.pow(1 + inflEst, yrsTo71));
      const tfsaAnnualRoom = 7000 * cumInf;
      const rawHeadroom = Math.max(0, meltCeilingReal * cumInf - taxableIncome);
      // In tfsa_only / spend_rrsp_first mode, only shift enough extra RRSP to fill annual TFSA room (~1.4x gross to net $7k indexed)
      const capHeadroom = tfsaOnlyShift ? Math.min(rawHeadroom, tfsaAnnualRoom * 1.45) : rawHeadroom;
      if (capHeadroom > 500 && projAt71Real > 250_000) {
        meltdownGross = Math.min(rrsp.principalAmount, capHeadroom);
        rrsp.principalAmount -= meltdownGross;
        actualRrsp += meltdownGross;
        const nextTaxable = taxableIncome + meltdownGross;
        const nextPost = calculatePostTaxAmount(nextTaxable, true, state.province, grossedUpDiv, cumInf);
        const nextOas = grossOas > 0 ? computeOasClawback(nextTaxable, grossOas, cumInf) : 0;
        const nextIncTax = Math.max(0, nextTaxable - nextPost);
        const nextTotalTax = nextIncTax + nextOas;
        meltdownTax = Math.max(0, nextTotalTax - taxesPaid);
        const netShift = Math.max(0, meltdownGross - meltdownTax);
        const toTfsa = Math.min(netShift, tfsaAnnualRoom);
        const toNonReg = Math.max(0, netShift - toTfsa);
        tfsa.principalAmount += toTfsa;
        marg.principalAmount += toNonReg;
        taxableIncome = nextTaxable;
        postTax = nextPost;
        oasClawback = nextOas;
        incomeTax = nextIncTax;
        taxesPaid = nextTotalTax;
      }
    }

    // Reinvest any unspent after-tax cashflow (surplus income + CPP/OAS + forced RRIF + DRIP dividends) into Non-Reg ACB
    const netCashInHand =
      baseIncome + govBenefitsTotal + Math.max(0, margDividends - nonRegDivUsedForSpend) + actualTfsa + (actualRrsp - meltdownGross) + actualMarg - (taxesPaid - meltdownTax);
    const surplusCash = netCashInHand - effectiveSpend;
    if (surplusCash > 1.0) {
      marg.principalAmount += surplusCash;
    }

    const stepInflation =
      typeof annualReturn !== 'number' && annualReturn.cpi !== undefined
        ? annualReturn.cpi
        : state.inflationRate;
    if (stepInflation > 0) {
      state.postTaxAmountNeededPerYear *= 1 + stepInflation;
    }

    const totalWTfsa = actualTfsa + tfsaDividendsUsed + buybackTfsaDrawn;
    const totalWMarg = actualMarg + buybackMargDrawn + cashWedgeDrawn;
    const sumW = Math.max(1e-6, totalWTfsa + actualRrsp + totalWMarg);
    const pT = (totalWTfsa / sumW) * 100;
    const pR = (actualRrsp / sumW) * 100;
    const pM = (totalWMarg / sumW) * 100;

    if (targetTotal > 1.0 && actualTotal < targetTotal - 1.0) {
      const fraction = clamp(actualTotal / targetTotal, 0, 0.99);
      return {
        survivedFraction: fraction,
        taxesPaid,
        oasClawback,
        rrifMinimumForced,
        depleted: true,
        wTfsa: totalWTfsa,
        wRrsp: actualRrsp,
        wMarg: totalWMarg,
        pctTfsa: pT,
        pctRrsp: pR,
        pctMarg: pM,
        incomeBase: baseIncome,
        govBenefits: govBenefitsTotal,
        dividendsCash: margDividends,
        rrspTaxable: actualRrsp,
        taxableCapGains,
        grossedUpDiv,
        taxableIncome,
        incomeTax
      };
    }

    return {
      survivedFraction: 1.0,
      taxesPaid,
      oasClawback,
      rrifMinimumForced,
      depleted: false,
      wTfsa: totalWTfsa,
      wRrsp: actualRrsp,
      wMarg: totalWMarg,
      pctTfsa: pT,
      pctRrsp: pR,
      pctMarg: pM,
      incomeBase: baseIncome,
      govBenefits: govBenefitsTotal,
      dividendsCash: margDividends,
      rrspTaxable: actualRrsp,
      taxableCapGains,
      grossedUpDiv,
      taxableIncome,
      incomeTax
    };
  }

  extractDeterministicSchedule(initialState: AccountState): {
    endYear: number;
    percentages: [number, number, number];
  }[] {
    const root: ScenarioNode | null = runMinimizationMain(initialState.cloneAccountState(), true);
    const stages: { endYear: number; percentages: [number, number, number] }[] = [];
    if (!root || !root.optimalChild) {
      return [{ endYear: 100, percentages: [0.34, 0.33, 0.33] }];
    }

    let curr: ScenarioNode | null = root.optimalChild;
    let cumYear = 0;
    while (curr) {
      const names = curr.startingAccountState.accountsList;
      const pct: [number, number, number] = [0, 0, 0];
      names.forEach((n, idx) => {
        const w = curr!.scenario.calculationPoint[idx] || 0;
        if (n === 'TFSA') pct[0] = w;
        else if (n === 'RRSP') pct[1] = w;
        else if (n === 'MARG' || n === 'NON-REG') pct[2] = w;
      });
      const dt = curr.scenario.yearsToFirstAccountDepletion;
      cumYear += isFinite(dt) ? dt : 100;
      stages.push({ endYear: cumYear, percentages: pct });
      curr = curr.optimalChild;
    }
    return stages;
  }

  simulateTrajectoryOnPath(
    baseState: AccountState,
    marketPath: AccountReturnStep[],
    config: RlConfig,
    modelType: 'rl' | 'mpc' | 'deterministic',
    detSchedule: { endYear: number; percentages: [number, number, number] }[]
  ): ModelTrajectory {
    const state = baseState.cloneAccountState();
    let lastReturn = config.meanReturn;
    let lifespan = 0;
    let cumTaxes = 0;
    let cumInflation = 1.0;
    const startAge = config.currentAge ?? 35;
    const steps: YearlyUseStep[] = [];

    const initCashWedge = (() => {
      if (config.enableTailRiskShield === false) return undefined;
      const target = 2.0 * Math.max(0, state.postTaxAmountNeededPerYear - state.income);
      let bal = 0;
      const m = state.accounts[2];
      if (m.getTotalValue() > 0 && target > 0) {
        const take = Math.min(m.getTotalValue() * 0.45, target);
        const cgR = m.capitalGainsAmount / Math.max(1, m.getTotalValue());
        m.capitalGainsAmount = Math.max(0, m.capitalGainsAmount - take * cgR);
        m.principalAmount = Math.max(0, m.principalAmount - take * (1 - cgR));
        bal += take;
      }
      const rem = target - bal;
      const r = state.accounts[1];
      if (rem > 0 && r.principalAmount > 0) {
        const take = Math.min(r.principalAmount * 0.35, rem);
        r.principalAmount -= take;
        bal += take;
      }
      return { balance: bal };
    })();
    const initTfsa = state.accounts[0].getTotalValue();
    const initRrsp = state.accounts[1].getTotalValue();
    const initMarg = state.accounts[2].getTotalValue() + (initCashWedge?.balance ?? 0);
    steps.push({
      year: 0,
      marketReturnPct: config.meanReturn * 100,
      startTotal: initTfsa + initRrsp + initMarg,
      endTfsa: initTfsa,
      endRrsp: initRrsp,
      endMarg: initMarg,
      endTotal: initTfsa + initRrsp + initMarg,
      wTfsa: 0,
      wRrsp: 0,
      wMarg: 0,
      totalWithdrawn: 0,
      pctTfsa: 0,
      pctRrsp: 0,
      pctMarg: 0,
      taxesPaid: 0,
      cumulativeTaxes: 0,
      spendingTarget: state.postTaxAmountNeededPerYear,
      survivedFraction: 1
    });

    for (let year = 0; year < config.maxYears; year++) {
      const startTotal =
        state.accounts[0].getTotalValue() +
        state.accounts[1].getTotalValue() +
        state.accounts[2].getTotalValue();
      const spendingTarget = state.postTaxAmountNeededPerYear;
      let chosenPct: [number, number, number] = [0.34, 0.33, 0.33];

      if (modelType === 'rl') {
        const obs20 = this.encodeObs20(state, year, lastReturn, config);
        const mask = this.getValidActionMask(state);
        const actIdx = this.predictPretrainedAction(obs20, mask);
        chosenPct = ACTION_SIMPLEX[actIdx];
      } else if (modelType === 'mpc') {
        const actIdx = this.solveDeterministicActionCached(
          state,
          config,
          config.maxYears - year
        );
        chosenPct = ACTION_SIMPLEX[actIdx];
      } else {
        // Match stage by currently active accounts (or fallback to stage endYear)
        const hasTfsa = state.accounts[0].getTotalValue() > 0.02;
        const hasRrsp = state.accounts[1].getTotalValue() > 0.02;
        const hasMarg = state.accounts[2].getTotalValue() > 0.02;
        chosenPct = detSchedule[detSchedule.length - 1].percentages;
        for (const st of detSchedule) {
          const stUsesDead =
            (!hasTfsa && st.percentages[0] > 0.01) ||
            (!hasRrsp && st.percentages[1] > 0.01) ||
            (!hasMarg && st.percentages[2] > 0.01);
          if (!stUsesDead) {
            chosenPct = st.percentages;
            break;
          }
        }
      }

      const p = this.getEffectiveAccountParams(config);
      const rStep = marketPath[year] ?? {
        tfsa: p.tfsaMean,
        rrsp: p.rrspMean,
        marg: p.margMean,
        market: config.meanReturn
      };
      const stepRes = this.stepEnvironment(state, chosenPct, rStep, {
        age: startAge + year,
        cumInflation,
        benefits: config.canadianBenefits,
        lifeEvents: config.lifeEvents,
        enableSpendingSmile: config.enableSpendingSmile,
        enableDividendStability: config.enableDividendStability,
        enableBuybackYield: config.enableBuybackYield,
        enableTailRiskShield: config.enableTailRiskShield,
        yearIndex: year,
        cashWedgeRef: initCashWedge,
        floorLockAmount: config.floorLockAmount,
        spendPctConfig: config.spendPctConfig, dynamicBudgetConfig: config.dynamicBudgetConfig,
        backToWorkConfig: config.backToWorkConfig,
        rrspMeltdownCeilingReal: (modelType === 'rl' || modelType === 'mpc') ? (config.rrspMeltdownCeilingReal || 0) : 0,
        rrspMeltdownMode: (modelType === 'rl' || modelType === 'mpc') ? (config.rrspMeltdownMode || 'none') : 'none'
      });
      const stepInf = rStep.cpi !== undefined ? rStep.cpi : state.inflationRate;
      if (stepInf > 0) cumInflation *= 1 + stepInf;
      lifespan += stepRes.survivedFraction;
      cumTaxes += stepRes.taxesPaid;
      lastReturn = rStep.market;

      const endTfsa = state.accounts[0].getTotalValue();
      const endRrsp = state.accounts[1].getTotalValue();
      const endMarg = state.accounts[2].getTotalValue() + (initCashWedge?.balance ?? 0);

      steps.push({
        year: year + 1,
        marketReturnPct: rStep.market * 100,
        startTotal,
        endTfsa,
        endRrsp,
        endMarg,
        endTotal: endTfsa + endRrsp + endMarg,
        wTfsa: stepRes.wTfsa,
        wRrsp: stepRes.wRrsp,
        wMarg: stepRes.wMarg,
        totalWithdrawn: stepRes.wTfsa + stepRes.wRrsp + stepRes.wMarg,
        pctTfsa: stepRes.pctTfsa,
        pctRrsp: stepRes.pctRrsp,
        pctMarg: stepRes.pctMarg,
        taxesPaid: stepRes.taxesPaid,
        cumulativeTaxes: cumTaxes,
        spendingTarget,
        survivedFraction: stepRes.survivedFraction,
        incomeBase: stepRes.incomeBase,
        govBenefits: stepRes.govBenefits,
        dividendsCash: stepRes.dividendsCash,
        rrspTaxable: stepRes.rrspTaxable,
        taxableCapGains: stepRes.taxableCapGains,
        grossedUpDiv: stepRes.grossedUpDiv,
        taxableIncome: stepRes.taxableIncome,
        incomeTax: stepRes.incomeTax,
        oasClawback: stepRes.oasClawback
      });

      if (stepRes.depleted) break;
    }

    const labelMap = {
      rl: 'Stochastic RL (GPU Policy)',
      mpc: 'Dynamic MPC (Year-by-Year)',
      deterministic: 'Static Deterministic (Year-0)'
    };

    return {
      modelName: labelMap[modelType],
      lifespan,
      totalTaxes: cumTaxes,
      steps
    };
  }

  buildPathComparison(
    form: any,
    config: RlConfig,
    scenarioType: PathScenarioType = 'median',
    customSeed: number = 2026
  ): PathComparison {
    const baseState = this.createAccountStateFromForm(form);
    if (config.useHistoricalVanguard) {
      const mEtf = VANGUARD_ETFS[config.margEtf || 'VCN'];
      baseState.dividendYield = mEtf.dividendYield;
      baseState.inflationRate = 0.023; // 25-yr Canada CPI avg for deterministic baseline
    }
    baseState.interestRate = config.meanReturn;
    const detSchedule = this.extractDeterministicSchedule(baseState);
    const p = this.getEffectiveAccountParams(config);
    let chosenPath: AccountReturnStep[] = [];
    let pathLabel = '';

    if (scenarioType === 'deterministic') {
      chosenPath = Array.from({ length: config.maxYears }, () => ({
        tfsa: p.tfsaMean,
        rrsp: p.rrspMean,
        marg: p.margMean,
        market: config.meanReturn
      }));
      pathLabel = p.isUniform
        ? `Non-Stochastic Constant Return (${(config.meanReturn * 100).toFixed(1)}%/yr, 0% Vol)`
        : `Non-Stochastic Asset Location (TFSA ${(p.tfsaMean * 100).toFixed(1)}% / RRSP ${(p.rrspMean * 100).toFixed(1)}% / MARG ${(p.margMean * 100).toFixed(1)}%)`;
    } else if (scenarioType === 'random') {
      const rng = createSeededRng(customSeed);
      chosenPath = this.drawMarketPath(config, rng);
      pathLabel = `Random Market Sequence (Seed #${customSeed})`;
    } else {
      const rng = createSeededRng(1337);
      const candidates: { path: AccountReturnStep[]; lifeScore: number }[] = [];
      for (let i = 0; i < 31; i++) {
        const path = this.drawMarketPath(config, rng);
        const simTraj = this.simulateTrajectoryOnPath(baseState, path, config, 'deterministic', detSchedule);
        candidates.push({ path, lifeScore: simTraj.lifespan });
      }
      candidates.sort((a, b) => a.lifeScore - b.lifeScore);
      const maxVol = Math.max(p.tfsaStd, p.rrspStd, p.margStd, config.stdDev);
      if (scenarioType === 'crash') {
        chosenPath = candidates[4].path;
        pathLabel = `Early Bear Crash Path (15th Percentile, σ = ${(maxVol * 100).toFixed(0)}%)`;
      } else if (scenarioType === 'boom') {
        chosenPath = candidates[26].path;
        pathLabel = `Bull Market Boom Path (85th Percentile, σ = ${(maxVol * 100).toFixed(0)}%)`;
      } else {
        chosenPath = candidates[15].path;
        pathLabel = `Median Volatility Market Path (50th Percentile, σ = ${(maxVol * 100).toFixed(0)}%)`;
      }
    }

    const effConfig =
      scenarioType === 'deterministic'
        ? { ...config, stdDev: 0, tfsaStd: 0, rrspStd: 0, margStd: 0 }
        : config;

    return {
      pathLabel,
      marketReturnsPct: chosenPath.map(r => r.market * 100),
      rlTrajectory: this.simulateTrajectoryOnPath(baseState, chosenPath, effConfig, 'rl', detSchedule),
      mpcTrajectory: this.simulateTrajectoryOnPath(baseState, chosenPath, effConfig, 'mpc', detSchedule),
      detTrajectory: this.simulateTrajectoryOnPath(
        baseState,
        chosenPath,
        effConfig,
        'deterministic',
        detSchedule
      )
    };
  }

  private computeStats(
    name: string,
    lifespans: number[],
    taxes: number[],
    targetYears: number
  ): PolicyStats {
    const sorted = [...lifespans].sort((a, b) => a - b);
    const n = sorted.length;
    const avgLifespan = lifespans.reduce((a, b) => a + b, 0) / Math.max(1, n);
    const avgLifetimeTaxes = taxes.reduce((a, b) => a + b, 0) / Math.max(1, n);
    const p10 = sorted[Math.floor(n * 0.1)] || 0;
    const p50 = sorted[Math.floor(n * 0.5)] || 0;
    const p90 = sorted[Math.floor(n * 0.9)] || 0;
    const successRate = lifespans.filter(y => y >= targetYears).length / Math.max(1, n);

    return {
      name,
      avgLifespan,
      p10,
      p50,
      p90,
      successRate,
      avgLifetimeTaxes,
      lifespans
    };
  }

  /** Evaluates a user-defined withdrawal rule (waterfall or fixed % split) over real Monte Carlo paths using stepEnvironment. */
  async evaluateSelfRule(
    form: any,
    config: RlConfig,
    rule: { mode: 'waterfall' | 'fixed_pct'; order: ('tfsa' | 'rrsp' | 'marg')[]; tfsaPct: number; rrspPct: number; margPct: number; runs?: number }
  ): Promise<{
    quantiles: { p50: number[]; q90: number[]; q10: number[]; q975: number[]; q025: number[]; q01: number[]; q001: number[] };
    samplePaths: number[][];
    stats: { avgLifespan: number; successRate: number; avgLifetimeTaxes: number; p50End: number; runs: number };
    medianSteps: any[];
  }> {
    const baseState = this.createAccountStateFromForm(form);
    if (config.useHistoricalVanguard) {
      const mEtf = VANGUARD_ETFS[config.margEtf || 'VCN'];
      baseState.dividendYield = mEtf.dividendYield;
      baseState.inflationRate = 0.023;
    }
    baseState.interestRate = config.meanReturn;
    const initTotal =
      baseState.accounts[0].getTotalValue() +
      baseState.accounts[1].getTotalValue() +
      baseState.accounts[2].getTotalValue();
    const runs = Math.max(40, Math.min(400, rule.runs || 160));
    const maxY = Math.max(1, config.maxYears);
    const allSeries: number[][] = [];
    const lifespans: number[] = [];
    const taxesArr: number[] = [];
    const allSteps: any[][] = [];

    const pickAction = (state: AccountState): [number, number, number] => {
      const alive = [
        state.accounts[0].getTotalValue() > 0.02,
        state.accounts[1].getTotalValue() > 0.02,
        state.accounts[2].getTotalValue() > 0.02
      ];
      if (!alive[0] && !alive[1] && !alive[2]) return [0, 0, 1];
      if (rule.mode === 'waterfall') {
        const idxMap: Record<string, number> = { tfsa: 0, rrsp: 1, marg: 2 };
        for (const k of rule.order) {
          const i = idxMap[k];
          if (i !== undefined && alive[i]) {
            const p: [number, number, number] = [0, 0, 0];
            p[i] = 1;
            return p;
          }
        }
        return [alive[0] ? 1 : 0, alive[1] ? 1 : 0, alive[2] ? 1 : 0];
      }
      const raw: [number, number, number] = [
        alive[0] ? Math.max(0, Number(rule.tfsaPct) || 0) : 0,
        alive[1] ? Math.max(0, Number(rule.rrspPct) || 0) : 0,
        alive[2] ? Math.max(0, Number(rule.margPct) || 0) : 0
      ];
      const sum = raw[0] + raw[1] + raw[2];
      if (sum <= 0.0001) {
        const cnt = (alive[0] ? 1 : 0) + (alive[1] ? 1 : 0) + (alive[2] ? 1 : 0);
        return [alive[0] ? 1 / cnt : 0, alive[1] ? 1 / cnt : 0, alive[2] ? 1 / cnt : 0];
      }
      return [raw[0] / sum, raw[1] / sum, raw[2] / sum];
    };

    const startAge = Number(form?.currentAge) || 35;
    const inflRate = (Number(form?.inflationRate) || 2.5) / 100;
    const tailOn = config.enableTailRiskShield !== undefined ? config.enableTailRiskShield : (form?.enableTailRiskShield !== false);
    const floorLock = form?.protectPrincipalP10 && form?.floorLockGuardrail ? (Number(String(form?.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0;
    const spendPctCfg = form?.spendMode === 'pct' && Number(form?.spendPctOfNetWorth) > 0
      ? { pct: Number(form.spendPctOfNetWorth), minAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMinAmount) || 0), maxAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMaxAmount) || 0), dynamicPct: Boolean(form?.spendDynamicPct), dynamicAggro: Math.max(5, Math.min(50, Number(form?.spendDynamicAggro) || 25)) }
      : undefined;
    const btwCfg = form?.enableBackToWork
      ? { enabled: true, years: Math.max(1, Math.min(30, Number(form?.backToWorkYears) || 10)), annualIncome: Math.max(0, Number(String(form?.backToWorkIncome ?? 40000).replace(/[^0-9.-]/g, '')) || 0), triggerBalance: initTotal * (1 - Math.max(5, Math.min(80, Number(form?.backToWorkCrashPct) || 20)) / 100), recoverBalance: initTotal * ((form?.backToWorkEndMode === 'pct' ? Math.max(50, Math.min(200, Number(form?.backToWorkRecoverPct) || 100)) : 100) / 100), startAge, untilRecovery: true }
      : undefined;

    for (let r = 0; r < runs; r++) {
      const pathRng = createSeededRng(1337 + r * 7919);
      const path = this.drawMarketPath(config, pathRng);
      const state = baseState.cloneAccountState();
      const cashWedgeRef = tailOn ? { balance: 0 } : undefined;
      const series = new Array<number>(maxY + 1).fill(0);
      series[0] = Math.round(initTotal);
      let life = 0;
      let taxes = 0;
      const steps: any[] = [];
      for (let year = 0; year < maxY; year++) {
        const pct = pickAction(state);
        const stepRes = this.stepEnvironment(state, pct, path[year], {
          age: startAge + year,
          cumInflation: Math.pow(1 + inflRate, year),
          lifeEvents: Array.isArray(form?.lifeEvents) ? form.lifeEvents : undefined,
          enableSpendingSmile: !!form?.enableSpendingSmile,
          enableDividendStability: form?.enableDividendStability !== false,
          enableBuybackYield: form?.enableBuybackYield !== false,
          enableTailRiskShield: tailOn,
          yearIndex: year,
          cashWedgeRef,
          floorLockAmount: floorLock,
          spendPctConfig: spendPctCfg,
          backToWorkConfig: btwCfg
        });
        life += stepRes.survivedFraction;
        taxes += stepRes.taxesPaid;
        const endTfsa = Math.max(0, state.accounts[0].getTotalValue());
        const endRrsp = Math.max(0, state.accounts[1].getTotalValue());
        const endMarg = Math.max(0, state.accounts[2].getTotalValue());
        const endBal = endTfsa + endRrsp + endMarg + (cashWedgeRef?.balance ?? 0);
        series[year + 1] = stepRes.depleted ? 0 : Math.round(endBal);
        if (r < 25) {
          steps.push({
            year: year + 1,
            age: startAge + year,
            endTfsa,
            endRrsp,
            endMarg,
            tfsaWithdrawn: stepRes.wTfsa || 0,
            rrspWithdrawn: stepRes.wRrsp || 0,
            margWithdrawn: stepRes.wMarg || 0,
            taxesPaid: stepRes.taxesPaid || 0
          });
        }
        if (stepRes.depleted) break;
      }
      allSeries.push(series);
      lifespans.push(life);
      taxesArr.push(taxes);
      if (r < 25) allSteps.push(steps);
    }

    const qAt = (arr: number[], p: number) => {
      if (!arr.length) return 0;
      const idx = Math.max(0, Math.min(arr.length - 1, Math.floor(p * (arr.length - 1))));
      return Math.round(arr[idx]);
    };
    const p50: number[] = [], q90: number[] = [], q10: number[] = [], q975: number[] = [], q025: number[] = [], q01: number[] = [], q001: number[] = [];
    for (let y = 0; y <= maxY; y++) {
      const col = allSeries.map(row => row[y] ?? 0).sort((a, b) => a - b);
      p50.push(qAt(col, 0.5));
      q90.push(qAt(col, 0.9));
      q10.push(qAt(col, 0.1));
      q975.push(qAt(col, 0.975));
      q025.push(qAt(col, 0.025));
      q01.push(qAt(col, 0.01));
      q001.push(qAt(col, 0.001));
    }
    const targetEnd = p50[maxY] ?? 0;
    let bestIdx = 0, bestDist = Infinity;
    for (let i = 0; i < Math.min(25, allSeries.length); i++) {
      const d = Math.abs((allSeries[i][maxY] ?? 0) - targetEnd);
      if (d < bestDist) { bestDist = d; bestIdx = i; }
    }
    const avgLifespan = lifespans.reduce((a, b) => a + b, 0) / runs;
    const successRate = lifespans.filter(l => l >= config.targetYears - 0.05).length / runs;
    const avgLifetimeTaxes = taxesArr.reduce((a, b) => a + b, 0) / runs;

    return {
      quantiles: { p50, q90, q10, q975, q025, q01, q001 },
      samplePaths: allSeries.slice(0, 24),
      stats: { avgLifespan, successRate, avgLifetimeTaxes, p50End: targetEnd, runs },
      medianSteps: allSteps[bestIdx] || []
    };
  }

  async trainAndEvaluate(
    form: any,
    config: RlConfig,
    onProgress?: (progress: TrainingProgress) => void,
    scenarioType: PathScenarioType = 'median'
  ): Promise<RlEvaluationResult> {
    const baseState = this.createAccountStateFromForm(form);
    if (config.useHistoricalVanguard) {
      const mEtf = VANGUARD_ETFS[config.margEtf || 'VCN'];
      baseState.dividendYield = mEtf.dividendYield;
      baseState.inflationRate = 0.023;
    }
    baseState.interestRate = config.meanReturn;
    const detSchedule = this.extractDeterministicSchedule(baseState);
    const evalRng = createSeededRng(1337);
    const marketPaths: AccountReturnStep[][] = [];
    for (let r = 0; r < config.evalRuns; r++) {
      // Per-path deterministic RNG so changing Life Expectancy (X-axis max) never shifts earlier years
      const pathRng = createSeededRng(1337 + r * 7919);
      marketPaths.push(this.drawMarketPath(config, pathRng));
    }

    // Optimize pre-71 RRSP meltdown bracket ceiling (today's $) for this exact user profile
    let optimalMeltdownCeilingReal = config.rrspMeltdownCeilingReal ?? 0;
    let optimalMeltdownMode: 'none' | 'tfsa_only' | 'spend_rrsp_first' | 'full_melt' = config.rrspMeltdownMode ?? 'none';
    if (config.rrspMeltdownMode === undefined && baseState.accounts[1].getTotalValue() > 25_000 && (Number(form?.currentAge) || 35) < 70) {
      const candSpecs: { ceil: number; mode: 'none' | 'tfsa_only' | 'spend_rrsp_first' | 'full_melt' }[] = [
        { ceil: 0, mode: 'none' },
        { ceil: 95_000, mode: 'tfsa_only' },
        { ceil: 90_000, mode: 'spend_rrsp_first' },
        { ceil: 111_000, mode: 'spend_rrsp_first' }
      ];
      const probePaths = marketPaths.slice(0, Math.min(3, marketPaths.length));
      let bestScore = -Infinity;
      const startAge0 = Number(form?.currentAge) || 35;
      const infl0 = (Number(form?.inflationRate) || 2.5) / 100;
      const tailOn0 = config.enableTailRiskShield !== undefined ? config.enableTailRiskShield : (form?.enableTailRiskShield !== false);
      const floor0 = form?.protectPrincipalP10 && form?.floorLockGuardrail ? (Number(String(form?.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0;
      const spendPct0 = form?.spendMode === 'pct' && Number(form?.spendPctOfNetWorth) > 0
        ? { pct: Number(form.spendPctOfNetWorth), minAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMinAmount) || 0), maxAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMaxAmount) || 0), dynamicPct: Boolean(form?.spendDynamicPct), dynamicAggro: Math.max(5, Math.min(50, Number(form?.spendDynamicAggro) || 25)) }
        : undefined;
      const initTot0 = baseState.accounts[0].getTotalValue() + baseState.accounts[1].getTotalValue() + baseState.accounts[2].getTotalValue();
      const btw0 = form?.enableBackToWork
        ? { enabled: true, years: Math.max(1, Math.min(30, Number(form?.backToWorkYears) || 10)), annualIncome: Math.max(0, Number(String(form?.backToWorkIncome ?? 40000).replace(/[^0-9.-]/g, '')) || 0), triggerBalance: initTot0 * (1 - Math.max(5, Math.min(80, Number(form?.backToWorkCrashPct) || 20)) / 100), recoverBalance: initTot0 * ((form?.backToWorkEndMode === 'pct' ? Math.max(50, Math.min(200, Number(form?.backToWorkRecoverPct) || 100)) : 100) / 100), startAge: startAge0, untilRecovery: true }
        : undefined;
      for (const spec of candSpecs) {
        await new Promise(resolve => setTimeout(resolve, 0));
        const ceil = spec.ceil;
        let scoreSum = 0;
        for (const pth of probePaths) {
          const st = baseState.cloneAccountState();
          const cw = tailOn0 ? { balance: 0 } : undefined;
          let life = 0, lastR = config.meanReturn;
          for (let y = 0; y < config.maxYears; y++) {
            const obs = this.encodeObs20(st, y, lastR, config);
            const msk = this.getValidActionMask(st);
            const act = this.predictPretrainedAction(obs, msk);
            const sr = this.stepEnvironment(st, ACTION_SIMPLEX[act], pth[y], {
              age: startAge0 + y,
              cumInflation: Math.pow(1 + infl0, y),
              benefits: config.canadianBenefits,
              lifeEvents: Array.isArray(form?.lifeEvents) ? form.lifeEvents : undefined,
              enableSpendingSmile: !!form?.enableSpendingSmile,
              enableDividendStability: form?.enableDividendStability !== false,
              enableBuybackYield: form?.enableBuybackYield !== false,
              enableTailRiskShield: tailOn0,
              yearIndex: y,
              cashWedgeRef: cw,
              floorLockAmount: floor0,
              spendPctConfig: spendPct0,
              backToWorkConfig: btw0,
              rrspMeltdownCeilingReal: ceil,
              rrspMeltdownMode: spec.mode
            });
            life += sr.survivedFraction;
            lastR = pth[y].market;
            if (sr.depleted) break;
          }
          // Score by true after-tax terminal estate (accounts for 53.5% RRIF tax bomb at death!) + survival priority
          const est = evaluateEstateAtDeath({
            endTfsa: st.accounts[0].getTotalValue(),
            endRrsp: st.accounts[1].getTotalValue(),
            endMargPrincipal: st.accounts[2].principalAmount + (cw?.balance ?? 0),
            endMargCapGain: st.accounts[2].capitalGainsAmount,
            province: st.province,
            charityRatioPct: 0
          });
          scoreSum += life * 1e7 + est.totalCombinedLegacy;
        }
        if (scoreSum > bestScore) {
          bestScore = scoreSum;
          optimalMeltdownCeilingReal = ceil;
          optimalMeltdownMode = spec.mode;
        }
      }
    }
    config = { ...config, rrspMeltdownCeilingReal: optimalMeltdownCeilingReal, rrspMeltdownMode: optimalMeltdownMode };

    const rlLifespans: number[] = [];
    const rlTaxes: number[] = [];
    const mpcLifespans: number[] = [];
    const mpcTaxes: number[] = [];
    const detLifespans: number[] = [];
    const detTaxes: number[] = [];
    const randLifespans: number[] = [];
    const randTaxes: number[] = [];
    const rlAfterTaxArr: number[] = [];
    const rlNetLegacyArr: number[] = [];
    const rlDeathTaxArr: number[] = [];
    const randAfterTaxArr: number[] = [];
    const randNetLegacyArr: number[] = [];
    const randDeathTaxArr: number[] = [];
    const evalProvince = baseState.province || 'Ontario';
    const evalComputeProvTax = (taxableIncome: number) => {
      if (taxableIncome <= 0) return 0;
      const post = calculatePostTaxAmount(taxableIncome, true, evalProvince, 0);
      return Math.max(0, taxableIncome - post);
    };
    const evalCharityPct = Math.max(0, Math.min(100, Number(form?.charityRatioPct) || 0));

    const rlAllSeries: number[][] = [];
    const mpcAllSeries: number[][] = [];
    const detAllSeries: number[][] = [];
    const randAllSeries: number[][] = [];
    const rlTfsaSeries: number[][] = []; const rlRrspSeries: number[][] = []; const rlMargSeries: number[][] = [];
    const mpcTfsaSeries: number[][] = []; const mpcRrspSeries: number[][] = []; const mpcMargSeries: number[][] = [];
    const detTfsaSeries: number[][] = []; const detRrspSeries: number[][] = []; const detMargSeries: number[][] = [];
    const initTfsaBal = Math.round(baseState.accounts[0].getTotalValue());
    const initRrspBal = Math.round(baseState.accounts[1].getTotalValue());
    const initMargBal = Math.round(baseState.accounts[2].getTotalValue());
    const initTotal = initTfsaBal + initRrspBal + initMargBal;

    const regimeSums = {
      crash: { tfsa: 0, rrsp: 0, marg: 0, count: 0 },
      normal: { tfsa: 0, rrsp: 0, marg: 0, count: 0 },
      boom: { tfsa: 0, rrsp: 0, marg: 0, count: 0 }
    };

    const trainingHistory: TrainingProgress[] = [];

    for (let r = 0; r < config.evalRuns; r++) {
      const path = marketPaths[r];

      const initCashWedge = (st: AccountState): { balance: number } | undefined => {
        const shieldOn = config.enableTailRiskShield !== undefined ? config.enableTailRiskShield : (form?.enableTailRiskShield !== false);
        if (!shieldOn) return undefined;
        const target = 2.0 * Math.max(0, st.postTaxAmountNeededPerYear - st.income);
        let bal = 0;
        const m = st.accounts[2];
        if (m.getTotalValue() > 0 && target > 0) {
          const take = Math.min(m.getTotalValue() * 0.45, target);
          const cgR = m.capitalGainsAmount / Math.max(1, m.getTotalValue());
          m.capitalGainsAmount = Math.max(0, m.capitalGainsAmount - take * cgR);
          m.principalAmount = Math.max(0, m.principalAmount - take * (1 - cgR));
          bal += take;
        }
        const rem = target - bal;
        const r = st.accounts[1];
        if (rem > 0 && r.principalAmount > 0) {
          const take = Math.min(r.principalAmount * 0.35, rem);
          r.principalAmount -= take;
          bal += take;
        }
        return { balance: bal };
      };

      // 1. Pretrained GPU Stochastic RL Policy
      {
        const state = baseState.cloneAccountState();
        const cashWedgeRef = initCashWedge(state);
        let lastReturn = config.meanReturn;
        let lifespan = 0;
        let taxes = 0;
        let afterTaxDrawn = 0;
        let rlDepleted = false;
        const series = new Array<number>(config.maxYears + 1).fill(0);
        const sTfsa = new Array<number>(config.maxYears + 1).fill(0);
        const sRrsp = new Array<number>(config.maxYears + 1).fill(0);
        const sMarg = new Array<number>(config.maxYears + 1).fill(0);
        series[0] = Math.round(initTotal);
        sTfsa[0] = Math.round(state.accounts[0].getTotalValue());
        sRrsp[0] = Math.round(state.accounts[1].getTotalValue());
        sMarg[0] = Math.round(state.accounts[2].getTotalValue() + (cashWedgeRef?.balance ?? 0));

        for (let year = 0; year < config.maxYears; year++) {
          const obs20 = this.encodeObs20(state, year, lastReturn, config);
          const mask = this.getValidActionMask(state);
          const bestIdx = this.predictPretrainedAction(obs20, mask);

          const chosenPct = this.normalizeActionForState(ACTION_SIMPLEX[bestIdx], state);
          if (lastReturn < config.meanReturn - config.stdDev * 0.75) {
            regimeSums.crash.tfsa += chosenPct[0];
            regimeSums.crash.rrsp += chosenPct[1];
            regimeSums.crash.marg += chosenPct[2];
            regimeSums.crash.count++;
          } else if (lastReturn > config.meanReturn + config.stdDev * 0.75) {
            regimeSums.boom.tfsa += chosenPct[0];
            regimeSums.boom.rrsp += chosenPct[1];
            regimeSums.boom.marg += chosenPct[2];
            regimeSums.boom.count++;
          } else {
            regimeSums.normal.tfsa += chosenPct[0];
            regimeSums.normal.rrsp += chosenPct[1];
            regimeSums.normal.marg += chosenPct[2];
            regimeSums.normal.count++;
          }

          const stepRes = this.stepEnvironment(state, ACTION_SIMPLEX[bestIdx], path[year], {
            age: (Number(form?.currentAge) || 35) + year,
            cumInflation: Math.pow(1 + (Number(form?.inflationRate) || 2.5) / 100, year),
            benefits: config.canadianBenefits,
            lifeEvents: Array.isArray(form?.lifeEvents) ? form.lifeEvents : undefined,
            enableSpendingSmile: !!form?.enableSpendingSmile,
            enableDividendStability: form?.enableDividendStability !== false,
            enableBuybackYield: form?.enableBuybackYield !== false,
            enableTailRiskShield: config.enableTailRiskShield !== undefined ? config.enableTailRiskShield : (form?.enableTailRiskShield !== false),
            yearIndex: year,
            cashWedgeRef,
            rrspMeltdownCeilingReal: optimalMeltdownCeilingReal,
            rrspMeltdownMode: optimalMeltdownMode,
            floorLockAmount: form?.protectPrincipalP10 && form?.floorLockGuardrail ? (Number(String(form?.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0, spendPctConfig: form?.spendMode === 'pct' && Number(form?.spendPctOfNetWorth) > 0 ? { pct: Number(form.spendPctOfNetWorth), minAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMinAmount) || 0), maxAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMaxAmount) || 0), dynamicPct: Boolean(form?.spendDynamicPct), dynamicAggro: Math.max(5, Math.min(50, Number(form?.spendDynamicAggro) || 25)) } : undefined, dynamicBudgetConfig: form?.dynamicBudgetConfig, backToWorkConfig: form?.enableBackToWork ? { enabled: true, years: Math.max(1, Math.min(30, Number(form?.backToWorkYears) || 10)), annualIncome: Math.max(0, Number(String(form?.backToWorkIncome ?? 40000).replace(/[^0-9.-]/g, '')) || 0), triggerBalance: ((Number(String(form?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * (1 - Math.max(5, Math.min(80, Number(form?.backToWorkCrashPct) || 20)) / 100), recoverBalance: ((Number(String(form?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * ((form?.backToWorkEndMode === 'pct' ? Math.max(50, Math.min(200, Number(form?.backToWorkRecoverPct) || 100)) : 100) / 100), startAge: Number(form?.currentAge) || 35, untilRecovery: true } : undefined
          });
          lifespan += stepRes.survivedFraction;
          taxes += stepRes.taxesPaid;
          afterTaxDrawn += Math.max(0, stepRes.wTfsa + stepRes.wRrsp + stepRes.wMarg + (stepRes.incomeBase || 0) + (stepRes.govBenefits || 0) + (stepRes.dividendsCash || 0) - stepRes.taxesPaid);
          lastReturn = path[year].market;
          const endBal =
            state.accounts[0].getTotalValue() +
            state.accounts[1].getTotalValue() +
            state.accounts[2].getTotalValue() + (cashWedgeRef?.balance ?? 0);
          series[year + 1] = stepRes.depleted ? 0 : Math.round(endBal);
          sTfsa[year + 1] = stepRes.depleted ? 0 : Math.round(state.accounts[0].getTotalValue());
          sRrsp[year + 1] = stepRes.depleted ? 0 : Math.round(state.accounts[1].getTotalValue());
          sMarg[year + 1] = stepRes.depleted ? 0 : Math.round(state.accounts[2].getTotalValue() + (cashWedgeRef?.balance ?? 0));
          if (stepRes.depleted) { rlDepleted = true; break; }
        }
        rlLifespans.push(lifespan);
        rlTaxes.push(taxes);
        rlAfterTaxArr.push(afterTaxDrawn);
        if (!rlDepleted) {
          const est = evaluateEstateAtDeath({
            endTfsa: state.accounts[0].getTotalValue(),
            endRrsp: state.accounts[1].getTotalValue(),
            endMargPrincipal: state.accounts[2].principalAmount + (cashWedgeRef?.balance ?? 0),
            endMargCapGain: state.accounts[2].capitalGainsAmount,
            province: evalProvince,
            charityRatioPct: evalCharityPct,
            capitalGainsInclusionRate: state.accounts[2].capitalGainsTaxablePercentage,
            computeTax: evalComputeProvTax
          });
          rlNetLegacyArr.push(est.totalCombinedLegacy);
          rlDeathTaxArr.push(est.terminalTaxPaid);
        } else {
          rlNetLegacyArr.push(0);
          rlDeathTaxArr.push(0);
        }
        rlAllSeries.push(series);
        rlTfsaSeries.push(sTfsa); rlRrspSeries.push(sRrsp); rlMargSeries.push(sMarg);
      }

      // 2. Dynamic MPC (Year-by-Year Re-Optimizing Deterministic)
      {
        const state = baseState.cloneAccountState();
        const cashWedgeRef = initCashWedge(state);
        let lifespan = 0;
        let taxes = 0;
        const series = new Array<number>(config.maxYears + 1).fill(0);
        const sTfsa = new Array<number>(config.maxYears + 1).fill(0);
        const sRrsp = new Array<number>(config.maxYears + 1).fill(0);
        const sMarg = new Array<number>(config.maxYears + 1).fill(0);
        series[0] = Math.round(initTotal);
        sTfsa[0] = Math.round(state.accounts[0].getTotalValue());
        sRrsp[0] = Math.round(state.accounts[1].getTotalValue());
        sMarg[0] = Math.round(state.accounts[2].getTotalValue() + (cashWedgeRef?.balance ?? 0));

        for (let year = 0; year < config.maxYears; year++) {
          const actIdx = this.solveDeterministicActionCached(
            state,
            config,
            config.maxYears - year
          );
          const stepRes = this.stepEnvironment(state, ACTION_SIMPLEX[actIdx], path[year], {
            age: (Number(form?.currentAge) || 35) + year,
            cumInflation: Math.pow(1 + (Number(form?.inflationRate) || 2.5) / 100, year),
            benefits: config.canadianBenefits,
            lifeEvents: Array.isArray(form?.lifeEvents) ? form.lifeEvents : undefined,
            enableSpendingSmile: !!form?.enableSpendingSmile,
            enableDividendStability: form?.enableDividendStability !== false,
            enableBuybackYield: form?.enableBuybackYield !== false,
            enableTailRiskShield: config.enableTailRiskShield !== undefined ? config.enableTailRiskShield : (form?.enableTailRiskShield !== false),
            yearIndex: year,
            cashWedgeRef,
            rrspMeltdownCeilingReal: optimalMeltdownCeilingReal,
            rrspMeltdownMode: optimalMeltdownMode,
            floorLockAmount: form?.protectPrincipalP10 && form?.floorLockGuardrail ? (Number(String(form?.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0, spendPctConfig: form?.spendMode === 'pct' && Number(form?.spendPctOfNetWorth) > 0 ? { pct: Number(form.spendPctOfNetWorth), minAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMinAmount) || 0), maxAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMaxAmount) || 0), dynamicPct: Boolean(form?.spendDynamicPct), dynamicAggro: Math.max(5, Math.min(50, Number(form?.spendDynamicAggro) || 25)) } : undefined, dynamicBudgetConfig: form?.dynamicBudgetConfig, backToWorkConfig: form?.enableBackToWork ? { enabled: true, years: Math.max(1, Math.min(30, Number(form?.backToWorkYears) || 10)), annualIncome: Math.max(0, Number(String(form?.backToWorkIncome ?? 40000).replace(/[^0-9.-]/g, '')) || 0), triggerBalance: ((Number(String(form?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * (1 - Math.max(5, Math.min(80, Number(form?.backToWorkCrashPct) || 20)) / 100), recoverBalance: ((Number(String(form?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * ((form?.backToWorkEndMode === 'pct' ? Math.max(50, Math.min(200, Number(form?.backToWorkRecoverPct) || 100)) : 100) / 100), startAge: Number(form?.currentAge) || 35, untilRecovery: true } : undefined
          });
          lifespan += stepRes.survivedFraction;
          taxes += stepRes.taxesPaid;
          const endBal =
            state.accounts[0].getTotalValue() +
            state.accounts[1].getTotalValue() +
            state.accounts[2].getTotalValue() + (cashWedgeRef?.balance ?? 0);
          series[year + 1] = stepRes.depleted ? 0 : Math.round(endBal);
          sTfsa[year + 1] = stepRes.depleted ? 0 : Math.round(state.accounts[0].getTotalValue());
          sRrsp[year + 1] = stepRes.depleted ? 0 : Math.round(state.accounts[1].getTotalValue());
          sMarg[year + 1] = stepRes.depleted ? 0 : Math.round(state.accounts[2].getTotalValue() + (cashWedgeRef?.balance ?? 0));
          if (stepRes.depleted) break;
        }
        mpcLifespans.push(lifespan);
        mpcTaxes.push(taxes);
        mpcAllSeries.push(series);
        mpcTfsaSeries.push(sTfsa); mpcRrspSeries.push(sRrsp); mpcMargSeries.push(sMarg);
      }

      // 3. Static Deterministic (Year-0 Schedule)
      {
        const state = baseState.cloneAccountState();
        const cashWedgeRef = initCashWedge(state);
        let lifespan = 0;
        let taxes = 0;
        const series = new Array<number>(config.maxYears + 1).fill(0);
        const sTfsa = new Array<number>(config.maxYears + 1).fill(0);
        const sRrsp = new Array<number>(config.maxYears + 1).fill(0);
        const sMarg = new Array<number>(config.maxYears + 1).fill(0);
        series[0] = Math.round(initTotal);
        sTfsa[0] = Math.round(state.accounts[0].getTotalValue());
        sRrsp[0] = Math.round(state.accounts[1].getTotalValue());
        sMarg[0] = Math.round(state.accounts[2].getTotalValue() + (cashWedgeRef?.balance ?? 0));

        for (let year = 0; year < config.maxYears; year++) {
          const hasTfsa = state.accounts[0].getTotalValue() > 0.02;
          const hasRrsp = state.accounts[1].getTotalValue() > 0.02;
          const hasMarg = state.accounts[2].getTotalValue() > 0.02;
          let pct: [number, number, number] = detSchedule[detSchedule.length - 1].percentages;
          for (const stage of detSchedule) {
            const stUsesDead =
              (!hasTfsa && stage.percentages[0] > 0.01) ||
              (!hasRrsp && stage.percentages[1] > 0.01) ||
              (!hasMarg && stage.percentages[2] > 0.01);
            if (!stUsesDead) {
              pct = stage.percentages;
              break;
            }
          }
          const stepRes = this.stepEnvironment(state, pct, path[year], {
            age: (Number(form?.currentAge) || 35) + year,
            cumInflation: Math.pow(1 + (Number(form?.inflationRate) || 2.5) / 100, year),
            benefits: config.canadianBenefits,
            lifeEvents: Array.isArray(form?.lifeEvents) ? form.lifeEvents : undefined,
            enableSpendingSmile: !!form?.enableSpendingSmile,
            enableDividendStability: form?.enableDividendStability !== false,
            enableBuybackYield: form?.enableBuybackYield !== false,
            enableTailRiskShield: config.enableTailRiskShield !== undefined ? config.enableTailRiskShield : (form?.enableTailRiskShield !== false),
            yearIndex: year,
            cashWedgeRef,
            floorLockAmount: form?.protectPrincipalP10 && form?.floorLockGuardrail ? (Number(String(form?.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0, spendPctConfig: form?.spendMode === 'pct' && Number(form?.spendPctOfNetWorth) > 0 ? { pct: Number(form.spendPctOfNetWorth), minAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMinAmount) || 0), maxAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMaxAmount) || 0), dynamicPct: Boolean(form?.spendDynamicPct), dynamicAggro: Math.max(5, Math.min(50, Number(form?.spendDynamicAggro) || 25)) } : undefined, dynamicBudgetConfig: form?.dynamicBudgetConfig, backToWorkConfig: form?.enableBackToWork ? { enabled: true, years: Math.max(1, Math.min(30, Number(form?.backToWorkYears) || 10)), annualIncome: Math.max(0, Number(String(form?.backToWorkIncome ?? 40000).replace(/[^0-9.-]/g, '')) || 0), triggerBalance: ((Number(String(form?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * (1 - Math.max(5, Math.min(80, Number(form?.backToWorkCrashPct) || 20)) / 100), recoverBalance: ((Number(String(form?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * ((form?.backToWorkEndMode === 'pct' ? Math.max(50, Math.min(200, Number(form?.backToWorkRecoverPct) || 100)) : 100) / 100), startAge: Number(form?.currentAge) || 35, untilRecovery: true } : undefined
          });
          lifespan += stepRes.survivedFraction;
          taxes += stepRes.taxesPaid;
          const endBal =
            state.accounts[0].getTotalValue() +
            state.accounts[1].getTotalValue() +
            state.accounts[2].getTotalValue() + (cashWedgeRef?.balance ?? 0);
          series[year + 1] = stepRes.depleted ? 0 : Math.round(endBal);
          sTfsa[year + 1] = stepRes.depleted ? 0 : Math.round(state.accounts[0].getTotalValue());
          sRrsp[year + 1] = stepRes.depleted ? 0 : Math.round(state.accounts[1].getTotalValue());
          sMarg[year + 1] = stepRes.depleted ? 0 : Math.round(state.accounts[2].getTotalValue() + (cashWedgeRef?.balance ?? 0));
          if (stepRes.depleted) break;
        }
        detLifespans.push(lifespan);
        detTaxes.push(taxes);
        detAllSeries.push(series);
        detTfsaSeries.push(sTfsa); detRrspSeries.push(sRrsp); detMargSeries.push(sMarg);
      }

      // 4. Random Baseline
      {
        const state = baseState.cloneAccountState();
        const cashWedgeRef = initCashWedge(state);
        let lifespan = 0;
        let taxes = 0;
        let afterTaxDrawn = 0;
        let randDepleted = false;
        const series = new Array<number>(config.maxYears + 1).fill(0);
        series[0] = Math.round(initTotal);

        for (let year = 0; year < config.maxYears; year++) {
          const mask = this.getValidActionMask(state);
          const validIndices: number[] = [];
          for (let i = 0; i < NUM_ACTIONS; i++) if (mask[i]) validIndices.push(i);
          const randIdx = validIndices[Math.floor(evalRng() * validIndices.length)] || 0;

          const stepRes = this.stepEnvironment(state, ACTION_SIMPLEX[randIdx], path[year], {
            age: (Number(form?.currentAge) || 35) + year,
            cumInflation: Math.pow(1 + (Number(form?.inflationRate) || 2.5) / 100, year),
            benefits: config.canadianBenefits,
            lifeEvents: Array.isArray(form?.lifeEvents) ? form.lifeEvents : undefined,
            enableSpendingSmile: !!form?.enableSpendingSmile,
            enableDividendStability: form?.enableDividendStability !== false,
            enableBuybackYield: form?.enableBuybackYield !== false,
            enableTailRiskShield: config.enableTailRiskShield !== undefined ? config.enableTailRiskShield : (form?.enableTailRiskShield !== false),
            yearIndex: year,
            cashWedgeRef,
            floorLockAmount: form?.protectPrincipalP10 && form?.floorLockGuardrail ? (Number(String(form?.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0,
            spendPctConfig: form?.spendMode === 'pct' && Number(form?.spendPctOfNetWorth) > 0 ? { pct: Number(form.spendPctOfNetWorth), minAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMinAmount) || 0), maxAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMaxAmount) || 0), dynamicPct: Boolean(form?.spendDynamicPct), dynamicAggro: Math.max(5, Math.min(50, Number(form?.spendDynamicAggro) || 25)) } : undefined,
            backToWorkConfig: form?.enableBackToWork ? { enabled: true, years: Math.max(1, Math.min(30, Number(form?.backToWorkYears) || 10)), annualIncome: Math.max(0, Number(String(form?.backToWorkIncome ?? 40000).replace(/[^0-9.-]/g, '')) || 0), triggerBalance: ((Number(String(form?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * (1 - Math.max(5, Math.min(80, Number(form?.backToWorkCrashPct) || 20)) / 100), recoverBalance: ((Number(String(form?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * ((form?.backToWorkEndMode === 'pct' ? Math.max(50, Math.min(200, Number(form?.backToWorkRecoverPct) || 100)) : 100) / 100), startAge: Number(form?.currentAge) || 35, untilRecovery: true } : undefined
          });
          lifespan += stepRes.survivedFraction;
          taxes += stepRes.taxesPaid;
          afterTaxDrawn += Math.max(0, stepRes.wTfsa + stepRes.wRrsp + stepRes.wMarg + (stepRes.incomeBase || 0) + (stepRes.govBenefits || 0) + (stepRes.dividendsCash || 0) - stepRes.taxesPaid);
          const endBal =
            state.accounts[0].getTotalValue() +
            state.accounts[1].getTotalValue() +
            state.accounts[2].getTotalValue() + (cashWedgeRef?.balance ?? 0);
          series[year + 1] = stepRes.depleted ? 0 : Math.round(endBal);
          if (stepRes.depleted) { randDepleted = true; break; }
        }
        randLifespans.push(lifespan);
        randTaxes.push(taxes);
        randAllSeries.push(series);
        randAfterTaxArr.push(afterTaxDrawn);
        if (!randDepleted) {
          const est = evaluateEstateAtDeath({
            endTfsa: state.accounts[0].getTotalValue(),
            endRrsp: state.accounts[1].getTotalValue(),
            endMargPrincipal: state.accounts[2].principalAmount + (cashWedgeRef?.balance ?? 0),
            endMargCapGain: state.accounts[2].capitalGainsAmount,
            province: evalProvince,
            charityRatioPct: evalCharityPct,
            capitalGainsInclusionRate: state.accounts[2].capitalGainsTaxablePercentage,
            computeTax: evalComputeProvTax
          });
          randNetLegacyArr.push(est.totalCombinedLegacy);
          randDeathTaxArr.push(est.terminalTaxPaid);
        } else {
          randNetLegacyArr.push(0);
          randDeathTaxArr.push(0);
        }
      }

      if ((r + 1) % 10 === 0 || r === config.evalRuns - 1) {
        const avgLifeSoFar = rlLifespans.reduce((a, b) => a + b, 0) / rlLifespans.length;
        const avgTaxSoFar = rlTaxes.reduce((a, b) => a + b, 0) / rlTaxes.length;
        const prog: TrainingProgress = {
          episode: r + 1,
          totalEpisodes: config.evalRuns,
          avgLifespan: avgLifeSoFar,
          avgReward: avgLifeSoFar,
          avgTaxes: avgTaxSoFar
        };
        trainingHistory.push(prog);
        if (onProgress) {
          onProgress(prog);
        }
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }

    const meanEnd = (all: number[][]) => all.length ? all.reduce((acc, row) => acc + (row[Math.min(config.maxYears, row.length - 1)] || 0), 0) / all.length : 0;
    const meanArr = (arr: number[]) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
    const rlStats = {
      ...this.computeStats('Stochastic RL (GPU Policy)', rlLifespans, rlTaxes, config.targetYears),
      avgEndBalance: meanEnd(rlAllSeries),
      avgLifetimeAfterTax: meanArr(rlAfterTaxArr),
      avgNetLegacy: meanArr(rlNetLegacyArr),
      avgDeathTax: meanArr(rlDeathTaxArr)
    };
    const mpcStats = { ...this.computeStats('Dynamic MPC (Year-by-Year)', mpcLifespans, mpcTaxes, config.targetYears), avgEndBalance: meanEnd(mpcAllSeries) };
    const deterministicStats = {
      ...this.computeStats(
        'Static Deterministic (Year-0)',
        detLifespans,
        detTaxes,
        config.targetYears
      ),
      avgEndBalance: meanEnd(detAllSeries)
    };
    const randomStats = {
      ...this.computeStats('Random Baseline', randLifespans, randTaxes, config.targetYears),
      avgEndBalance: meanEnd(randAllSeries),
      avgLifetimeAfterTax: meanArr(randAfterTaxArr),
      avgNetLegacy: meanArr(randNetLegacyArr),
      avgDeathTax: meanArr(randDeathTaxArr)
    };

    let tiesOrWinsVsDet = 0;
    let tiesOrWinsVsMpc = 0;
    for (let i = 0; i < config.evalRuns; i++) {
      if (rlLifespans[i] >= detLifespans[i] - 0.05) tiesOrWinsVsDet++;
      if (rlLifespans[i] >= mpcLifespans[i] - 0.05) tiesOrWinsVsMpc++;
    }

    const toRegime = (
      regime: 'Market Crash' | 'Normal Market' | 'Market Boom',
      d: { tfsa: number; rrsp: number; marg: number; count: number }
    ): RegimeAllocation => ({
      regime,
      tfsaPct: d.count > 0 ? (d.tfsa / d.count) * 100 : 0,
      rrspPct: d.count > 0 ? (d.rrsp / d.count) * 100 : 0,
      margPct: d.count > 0 ? (d.marg / d.count) * 100 : 0,
      sampleCount: d.count
    });

    const pathComparison = this.buildPathComparison(form, config, scenarioType);
    const densityCloud = this.buildDensityCloud(rlAllSeries, mpcAllSeries, detAllSeries, config.maxYears, {
      rl: { tfsa: rlTfsaSeries, rrsp: rlRrspSeries, marg: rlMargSeries },
      mpc: { tfsa: mpcTfsaSeries, rrsp: mpcRrspSeries, marg: mpcMargSeries },
      det: { tfsa: detTfsaSeries, rrsp: detRrspSeries, marg: detMargSeries }
    });
    const strategyPlaybook = this.evaluateStrategyPlaybook(form, config, detSchedule);

    return {
      rlStats,
      mpcStats,
      deterministicStats,
      randomStats,
      trainingHistory,
      regimeAllocations: [
        toRegime('Market Crash', regimeSums.crash),
        toRegime('Normal Market', regimeSums.normal),
        toRegime('Market Boom', regimeSums.boom)
      ],
      winRateVsDeterministic: tiesOrWinsVsDet / Math.max(1, config.evalRuns),
      winRateVsMpc: tiesOrWinsVsMpc / Math.max(1, config.evalRuns),
      avgLifespanGainVsDet: rlStats.avgLifespan - deterministicStats.avgLifespan,
      avgLifespanGainVsMpc: rlStats.avgLifespan - mpcStats.avgLifespan,
      pathComparison,
      densityCloud,
      strategyPlaybook
    };
  }

  /**
   * Unbiased Real-Vanguard Asset-Location Optimizer:
   * Searches ALL 6 permutations of [VEQT, VBAL, VAB] across (TFSA, RRSP, Non-Reg)
   * plus Canadian tax-smart & balanced Vanguard ETF mixes on identical 2-year block-bootstrapped
   * historical paths from the selected Global Market Window + real Canada CPI + CRA RRIF/CPP/OAS rules —
   * without assuming which account should hold high-risk vs safe assets —
   * then tests RRSP->TFSA low-bracket shifting & crash guardrails on the discovered #1 allocation.
   */
  private evaluateStrategyPlaybook(
    form: any,
    config: RlConfig,
    detSchedule: { endYear: number; percentages: [number, number, number] }[]
  ): StrategyRecommendation[] {
    const baseState = this.createAccountStateFromForm(form);
    const nPaths = Math.min(24, Math.max(16, config.evalRuns));
    const maxY = config.maxYears;
    const startAge = config.currentAge ?? 35;
    const benefits = config.canadianBenefits ?? DEFAULT_CANADIAN_BENEFITS;
    const win = HISTORICAL_WINDOWS[config.historicalWindow || 'modern_40yr'] || HISTORICAL_WINDOWS.modern_40yr;
    const startOff = win.startIdx;
    const spanLen = HISTORICAL_YEARS.length - startOff;
    const rng = createSeededRng(7777);

    // Pre-sample shared 2-year historical calendar blocks so all ETF placements face identical market worlds
    const histIdxPaths: number[][] = [];
    for (let p = 0; p < nPaths; p++) {
      const seq: number[] = [];
      while (seq.length < maxY) {
        const relStart = Math.floor(rng() * spanLen);
        seq.push(startOff + relStart);
        if (seq.length < maxY) seq.push(startOff + ((relStart + 1) % spanLen));
      }
      histIdxPaths.push(seq);
    }

    interface EtfPlaybookSpec {
      id: string;
      name: string;
      summary: string;
      tfsaEtf: VanguardTicker;
      rrspEtf: VanguardTicker;
      margEtf: VanguardTicker;
      useAdaptiveBucketDraw: boolean;
      enableRrspToTfsaShift: boolean;
      crashGuardrailCut: number;
    }

    const evalCandidate = (spec: EtfPlaybookSpec): StrategyRecommendation => {
      const tEtf = VANGUARD_ETFS[spec.tfsaEtf];
      const rEtf = VANGUARD_ETFS[spec.rrspEtf];
      const mEtf = VANGUARD_ETFS[spec.margEtf];
      const stds = [tEtf.histStd, rEtf.histStd, mEtf.histStd];
      const means = [tEtf.histMean, rEtf.histMean, mEtf.histMean];

      const lifespans: number[] = [];
      const taxesArr: number[] = [];
      const clawbackArr: number[] = [];
      const shiftedArr: number[] = [];

      for (let p = 0; p < nPaths; p++) {
        const state = baseState.cloneAccountState();
        state.dividendYield = mEtf.dividendYield;
        let lifespan = 0;
        let totalTaxes = 0;
        let totalClawback = 0;
        let totalShifted = 0;
        let tfsaRoom = 7000;
        let lastYearTfsaWithdrawn = 0;
        let cumInf = 1.0;

        for (let y = 0; y < maxY; y++) {
          const idx = histIdxPaths[p][y];
          const rTfsa = tEtf.annualReturns[idx];
          const rRrsp = rEtf.annualReturns[idx];
          const rMarg = mEtf.annualReturns[idx];
          const cpi = HISTORICAL_CANADA_CPI[idx];
          const eqShock = VANGUARD_ETFS.VEQT.annualReturns[idx];

          if (y > 0) {
            tfsaRoom += 7000 + lastYearTfsaWithdrawn;
          }

          const origSpend = state.postTaxAmountNeededPerYear;
          if (spec.crashGuardrailCut > 0 && eqShock < -0.10) {
            state.postTaxAmountNeededPerYear = origSpend * (1 - spec.crashGuardrailCut);
          }

          const active = [
            state.accounts[0].getTotalValue() > 0.02,
            state.accounts[1].getTotalValue() > 0.02,
            state.accounts[2].getTotalValue() > 0.02
          ];
          let chosenPct: [number, number, number] = [0.34, 0.33, 0.33];

          if (spec.useAdaptiveBucketDraw) {
            const activeIndices = [0, 1, 2].filter(i => active[i]);
            if (activeIndices.length === 1) {
              chosenPct = [0, 0, 0];
              chosenPct[activeIndices[0]] = 1.0;
            } else if (activeIndices.length >= 2) {
              if (eqShock < -0.02) {
                // Bear market: draw 80% from whichever active account holds the lowest-volatility ETF
                const sortedBySafe = [...activeIndices].sort((a, b) => stds[a] - stds[b]);
                chosenPct = [0, 0, 0];
                chosenPct[sortedBySafe[0]] = 0.80;
                chosenPct[sortedBySafe[1]] = 0.20;
              } else if (eqShock > 0.14) {
                // Bull market: harvest 60% from highest-growth active ETF + 40% second
                const sortedByGrowth = [...activeIndices].sort((a, b) => means[b] - means[a]);
                chosenPct = [0, 0, 0];
                chosenPct[sortedByGrowth[0]] = 0.60;
                chosenPct[sortedByGrowth[1]] = 0.40;
              } else {
                // Normal year: draw lower-growth active ETF first so high-growth ETF compounds
                const sortedByLowMean = [...activeIndices].sort((a, b) => means[a] - means[b]);
                chosenPct = [0, 0, 0];
                chosenPct[sortedByLowMean[0]] = 0.65;
                chosenPct[sortedByLowMean[1]] = 0.35;
              }
            }
          } else {
            chosenPct = detSchedule[detSchedule.length - 1].percentages;
            for (const st of detSchedule) {
              const stUsesDead =
                (!active[0] && st.percentages[0] > 0.01) ||
                (!active[1] && st.percentages[1] > 0.01) ||
                (!active[2] && st.percentages[2] > 0.01);
              if (!stUsesDead) {
                chosenPct = st.percentages;
                break;
              }
            }
          }

          const stepRes = this.stepEnvironment(
            state,
            chosenPct,
            { tfsa: rTfsa, rrsp: rRrsp, marg: rMarg, market: eqShock, cpi },
            { age: startAge + y, cumInflation: cumInf, benefits }
          );

          if (spec.crashGuardrailCut > 0 && eqShock < -0.10) {
            state.postTaxAmountNeededPerYear = origSpend * (1 + cpi);
          }

          if (cpi > 0) cumInf *= 1 + cpi;
          lifespan += stepRes.survivedFraction;
          totalTaxes += stepRes.taxesPaid;
          totalClawback += stepRes.oasClawback;
          lastYearTfsaWithdrawn = stepRes.wTfsa;

          // Low-bracket RRSP -> TFSA meltdown (pre-71 avoids RRIF forced-draw & OAS 15% clawback)
          if (!stepRes.depleted && spec.enableRrspToTfsaShift && tfsaRoom > 500) {
            const rrspAcc = state.accounts[1];
            const tfsaAcc = state.accounts[0];
            const lowBracketCeiling = 55867 * cumInf;
            const currentTaxableEst = state.income + stepRes.wRrsp;
            const bracketHeadroom = Math.max(0, lowBracketCeiling - currentTaxableEst);
            if (rrspAcc.principalAmount > 1000 && bracketHeadroom > 1000) {
              const desiredPreTaxShift = Math.min(rrspAcc.principalAmount, bracketHeadroom, tfsaRoom / 0.80);
              const postBefore = calculatePostTaxAmount(currentTaxableEst, true, state.province, 0);
              const postAfter = calculatePostTaxAmount(currentTaxableEst + desiredPreTaxShift, true, state.province, 0);
              const extraTax = Math.max(0, desiredPreTaxShift - (postAfter - postBefore));
              const netDeposit = Math.max(0, desiredPreTaxShift - extraTax);
              const actualDeposit = Math.min(tfsaRoom, netDeposit);
              if (actualDeposit > 100) {
                rrspAcc.principalAmount -= desiredPreTaxShift;
                tfsaAcc.principalAmount += actualDeposit;
                tfsaRoom -= actualDeposit;
                totalTaxes += extraTax;
                totalShifted += actualDeposit;
              }
            }
          }

          if (stepRes.depleted) break;
        }

        lifespans.push(lifespan);
        taxesArr.push(totalTaxes);
        clawbackArr.push(totalClawback);
        shiftedArr.push(totalShifted);
      }

      const tail = computeTailRiskMetrics(lifespans);
      const confidencePct = (lifespans.filter(y => y >= config.targetYears).length / nPaths) * 100;
      const baseRecipe =
        `TFSA: ${tEtf.ticker} (${(tEtf.histMean * 100).toFixed(1)}% / ${(tEtf.histStd * 100).toFixed(0)}%σ) • ` +
        `RRSP: ${rEtf.ticker} (${(rEtf.histMean * 100).toFixed(1)}% / ${(rEtf.histStd * 100).toFixed(0)}%σ) • ` +
        `Non-Reg: ${mEtf.ticker} (${(mEtf.histMean * 100).toFixed(1)}% / ${(mEtf.dividendYield * 100).toFixed(1)}% div)`;

      return {
        id: spec.id,
        name: spec.name,
        badge: '',
        summary: spec.summary,
        allocationRecipe: spec.enableRrspToTfsaShift
          ? `${baseRecipe} • RRSP→TFSA Shift • 10% Crash Trim`
          : baseRecipe,
        tfsaEtf: spec.tfsaEtf,
        rrspEtf: spec.rrspEtf,
        margEtf: spec.margEtf,
        tfsaMeanPct: Number((tEtf.histMean * 100).toFixed(1)),
        tfsaStdPct: Number((tEtf.histStd * 100).toFixed(1)),
        rrspMeanPct: Number((rEtf.histMean * 100).toFixed(1)),
        rrspStdPct: Number((rEtf.histStd * 100).toFixed(1)),
        margMeanPct: Number((mEtf.histMean * 100).toFixed(1)),
        margStdPct: Number((mEtf.histStd * 100).toFixed(1)),
        confidencePct,
        avgLifespan: tail.mean,
        p10: tail.p10,
        cvar10: tail.cvar10,
        p50: tail.p50,
        p90: tail.p90,
        lifespanStdDev: tail.stdDev,
        avgTaxes: taxesArr.reduce((a, b) => a + b, 0) / nPaths,
        avgOasClawback: clawbackArr.reduce((a, b) => a + b, 0) / nPaths,
        avgShiftedToTfsa: shiftedArr.reduce((a, b) => a + b, 0) / nPaths,
        recommended: false
      };
    };

    // 1. Search ALL 6 permutations of [VEQT, VBAL, VAB] + Canadian tax-smart & growth Vanguard ETF combos
    const perms: [VanguardTicker, VanguardTicker, VanguardTicker, string][] = [
      ['VEQT', 'VAB', 'VBAL', 'VEQT (TFSA) / VAB (RRSP) / VBAL (Non-Reg)'],
      ['VEQT', 'VBAL', 'VAB', 'VEQT (TFSA) / VBAL (RRSP) / VAB (Non-Reg)'],
      ['VAB', 'VEQT', 'VBAL', 'VAB (TFSA) / VEQT (RRSP) / VBAL (Non-Reg)'],
      ['VBAL', 'VEQT', 'VAB', 'VBAL (TFSA) / VEQT (RRSP) / VAB (Non-Reg)'],
      ['VAB', 'VBAL', 'VEQT', 'VAB (TFSA) / VBAL (RRSP) / VEQT (Non-Reg)'],
      ['VBAL', 'VAB', 'VEQT', 'VBAL (TFSA) / VAB (RRSP) / VEQT (Non-Reg)'],
      ['VFV', 'VAB', 'VCN', 'VFV S&P500 (TFSA) / VAB Bonds (RRSP) / VCN CAD Div (Non-Reg)'],
      ['VFV', 'VFV', 'VCN', 'VFV S&P500 (TFSA/RRSP) / VCN CAD Div (Non-Reg)']
    ];

    const permResults: { spec: EtfPlaybookSpec; res: StrategyRecommendation }[] = [];
    for (const [kT, kR, kM, label] of perms) {
      const spec: EtfPlaybookSpec = {
        id: `etf_perm_${kT}_${kR}_${kM}`,
        name: `Discovered: ${label}`,
        summary: `Evaluated on ${win.label} Vanguard ETF returns + Canada CPI + CRA RRIF/OAS rules. Draws from whichever account holds the lowest-volatility ETF in crashes.`,
        tfsaEtf: kT,
        rrspEtf: kR,
        margEtf: kM,
        useAdaptiveBucketDraw: true,
        enableRrspToTfsaShift: false,
        crashGuardrailCut: 0
      };
      permResults.push({ spec, res: evalCandidate(spec) });
    }

    // Rank by Confidence, then CVaR-10% (Expected Shortfall), then lowest lifetime taxes
    permResults.sort((a, b) => {
      if (Math.abs(b.res.confidencePct - a.res.confidencePct) > 0.5) {
        return b.res.confidencePct - a.res.confidencePct;
      }
      if (Math.abs(b.res.cvar10 - a.res.cvar10) > 0.25) {
        return b.res.cvar10 - a.res.cvar10;
      }
      if (Math.abs(b.res.p10 - a.res.p10) > 0.2) {
        return b.res.p10 - a.res.p10;
      }
      return a.res.avgTaxes - b.res.avgTaxes;
    });

    const bestPerm = permResults[0];
    const lowestVarPerm = [...permResults].sort((a, b) => a.res.lifespanStdDev - b.res.lifespanStdDev)[0];

    // 2. Test the discovered #1 ETF placement WITH RRSP->TFSA shifting + 10% crash guardrail
    const bestWithShiftSpec: EtfPlaybookSpec = {
      ...bestPerm.spec,
      id: `${bestPerm.spec.id}_shift_guardrail`,
      name: `Optimal Vanguard + RRSP → TFSA Shift & Crash Guardrail`,
      summary: `Takes the #1 discovered Vanguard placement (${bestPerm.spec.tfsaEtf}/${bestPerm.spec.rrspEtf}/${bestPerm.spec.margEtf}) and adds pre-71 RRSP→TFSA low-bracket shifting to curb RRIF minimums & OAS clawback, plus a 10% bear trim.`,
      enableRrspToTfsaShift: true,
      crashGuardrailCut: 0.10
    };
    const bestWithShiftRes = evalCandidate(bestWithShiftSpec);

    // 3. Evaluate User's Current ETF Selection, All-VBAL, All-VAB, and All-VEQT for comparison
    const curT = config.tfsaEtf || 'VEQT';
    const curR = config.rrspEtf || 'VBAL';
    const curM = config.margEtf || 'VCN';
    const baselineRes = evalCandidate({
      id: 'baseline_current_etfs',
      name: `Current Selection (${curT} / ${curR} / ${curM})`,
      summary: `Your currently selected Vanguard ETFs across TFSA, RRSP, and Non-Reg on ${win.label} using the static Year-0 withdrawal schedule.`,
      tfsaEtf: curT,
      rrspEtf: curR,
      margEtf: curM,
      useAdaptiveBucketDraw: false,
      enableRrspToTfsaShift: false,
      crashGuardrailCut: 0
    });

    const allBalancedRes = evalCandidate({
      id: 'all_vbal',
      name: 'All-In-One VBAL (60/40 Balanced Everywhere)',
      summary: 'Holds VBAL (60% Global Equity / 40% CAD Bonds) across all 3 accounts. Strong principal floor with low sequence-of-returns variance.',
      tfsaEtf: 'VBAL',
      rrspEtf: 'VBAL',
      margEtf: 'VBAL',
      useAdaptiveBucketDraw: false,
      enableRrspToTfsaShift: false,
      crashGuardrailCut: 0
    });

    const allEqRes = evalCandidate({
      id: 'all_veqt',
      name: 'All-In-One VEQT (100% Global Equity Everywhere)',
      summary: 'Holds VEQT (100% Global Equity) everywhere. High long-run compounding, wider drawdown spread.',
      tfsaEtf: 'VEQT',
      rrspEtf: 'VEQT',
      margEtf: 'VEQT',
      useAdaptiveBucketDraw: false,
      enableRrspToTfsaShift: false,
      crashGuardrailCut: 0
    });

    const finalList: StrategyRecommendation[] = [bestWithShiftRes, bestPerm.res];
    if (lowestVarPerm.spec.id !== bestPerm.spec.id) {
      finalList.push(lowestVarPerm.res);
    }
    finalList.push(baselineRes, allBalancedRes, allEqRes);

    let topConf = finalList[0];
    let minVar = finalList[0];
    let lowestTax = finalList[0];
    for (const r of finalList) {
      if (
        r.confidencePct > topConf.confidencePct ||
        (Math.abs(r.confidencePct - topConf.confidencePct) <= 0.5 && r.cvar10 > topConf.cvar10) ||
        (Math.abs(r.confidencePct - topConf.confidencePct) <= 0.5 &&
          Math.abs(r.cvar10 - topConf.cvar10) <= 0.25 &&
          r.avgTaxes < topConf.avgTaxes)
      ) {
        topConf = r;
      }
      if (r.lifespanStdDev < minVar.lifespanStdDev) minVar = r;
      if (r.avgTaxes < lowestTax.avgTaxes) lowestTax = r;
    }

    topConf.recommended = true;
    topConf.badge = 'Highest Confidence';
    if (minVar.id !== topConf.id) minVar.badge = 'Lowest Variance';
    if (lowestTax.id !== topConf.id && lowestTax.id !== minVar.id) lowestTax.badge = 'Lowest Tax Drag';
    baselineRes.badge = baselineRes.badge || 'Current Selection';
    for (const r of finalList) {
      if (!r.badge) r.badge = 'Top Discovered';
    }

    return finalList;
  }

  /**
   * Goal-Based Target Wealth & Pareto Efficient Frontier Optimizer:
   * - Evaluates real historical Vanguard ETF placements + Dynamic Milestone Glidepath across
   *   the selected Global Market Window + real Statistics Canada CPI + CRA RRIF/CPP/OAS rules.
   * - Enforces optional hard Principal-Protection Check (Worst-10% P10 >= Starting Principal).
   * - Computes VaR (P10), Expected Shortfall (CVaR-10%), P90 Max Drawdown, OAS Clawback,
   *   and extracts the 2D Pareto Efficient Frontier (Safety Floor vs. Goal Hit Probability).
   */
  optimizeForTargetWealth(
    form: any,
    targetAmount: number,
    targetYears: number,
    numPaths: number = 80,
    historicalWindow: HistoricalWindowId = 'modern_40yr',
    protectPrincipalP10: boolean = true,
    currentAge: number = 35,
    canadianBenefits: CanadianBenefitsConfig = DEFAULT_CANADIAN_BENEFITS,
    safetyRules?: SafetyFloorRule[],
    safetyHorizonYears?: number
  ): TargetGoalResult {
    const baseState = this.createAccountStateFromForm(form);
    const startingPrincipal =
      baseState.accounts[0].getTotalValue() +
      baseState.accounts[1].getTotalValue() +
      baseState.accounts[2].getTotalValue();
    const nPaths = Math.max(30, Math.min(50, numPaths));
    const horizon = Math.max(1, Math.min(80, Math.round(targetYears)));
    const activeRules: SafetyFloorRule[] =
      protectPrincipalP10 && Array.isArray(safetyRules) && safetyRules.length > 0
        ? safetyRules
            .map(r => ({
              amount: Math.max(0, Number(r.amount) || 0),
              worstPct: Math.max(1, Math.min(50, Number(r.worstPct) || 10))
            }))
            .filter(r => r.amount > 0)
        : [];
    const win = HISTORICAL_WINDOWS[historicalWindow] || HISTORICAL_WINDOWS.modern_40yr;
    const startOff = win.startIdx;
    const spanLen = HISTORICAL_YEARS.length - startOff;
    const rng = createSeededRng(9090);

    // Safety floor ALWAYS spans the full lifespan (lifeExpectancy - currentAge), not just goal year
    const simYears =
      activeRules.length > 0
        ? Math.max(horizon, Math.min(80, Math.round(safetyHorizonYears ?? horizon)))
        : horizon;

    // Pre-sample shared 2-year historical calendar blocks from selected global window
    const histIdxPaths: number[][] = [];
    for (let p = 0; p < nPaths; p++) {
      const seq: number[] = [];
      while (seq.length < simYears) {
        const relStart = Math.floor(rng() * spanLen);
        seq.push(startOff + relStart);
        if (seq.length < simYears) seq.push(startOff + ((relStart + 1) % spanLen));
      }
      histIdxPaths.push(seq);
    }

    interface EtfGoalSpec {
      id: string;
      name: string;
      tfsaEtf: VanguardTicker;
      rrspEtf: VanguardTicker;
      margEtf: VanguardTicker;
      withdrawalRule: string;
      enableShift: boolean;
      crashCut: number;
      useDynamicGlidepath?: boolean;
    }

    const evalGoal = (spec: EtfGoalSpec): TargetGoalPlan => {
      const tEtfBase = VANGUARD_ETFS[spec.tfsaEtf];
      const rEtfBase = VANGUARD_ETFS[spec.rrspEtf];
      const mEtfBase = VANGUARD_ETFS[spec.margEtf];

      const balancesAtN: number[] = [];
      const balancesByYear: number[][] = Array.from({ length: simYears }, () => []);
      const taxesArr: number[] = [];
      const clawbackArr: number[] = [];
      const shiftedArr: number[] = [];
      const maxDdArr: number[] = [];

      for (let p = 0; p < nPaths; p++) {
        const state = baseState.cloneAccountState();
        state.dividendYield = mEtfBase.dividendYield;
        let totalTaxes = 0;
        let totalClawback = 0;
        let totalShifted = 0;
        let tfsaRoom = 7000;
        let lastYearTfsaWithdrawn = 0;
        let cumInf = 1.0;
        let depleted = false;
        const balPath: number[] = [startingPrincipal];

        for (let y = 0; y < simYears; y++) {
          const idx = histIdxPaths[p][y];
          const curBal =
            state.accounts[0].getTotalValue() +
            state.accounts[1].getTotalValue() +
            state.accounts[2].getTotalValue();

          // Dynamic Milestone Glidepath: automatically de-risks into VGRO/VBAL/VCNS when
          // goal is locked in (>=95% of target) or in final 2 years with principal cushion
          let tEtf = tEtfBase;
          let rEtf = rEtfBase;
          let mEtf = mEtfBase;
          if (spec.useDynamicGlidepath) {
            const yearsLeft = horizon - y;
            if (targetAmount > 0 && curBal >= targetAmount * 0.96) {
              tEtf = VANGUARD_ETFS.VCNS;
              rEtf = VANGUARD_ETFS.VAB;
              mEtf = VANGUARD_ETFS.VBAL;
            } else if (yearsLeft <= 1) {
              tEtf = VANGUARD_ETFS.VBAL;
              rEtf = VANGUARD_ETFS.VSC;
              mEtf = VANGUARD_ETFS.VBAL;
            } else if (yearsLeft <= 2) {
              tEtf = VANGUARD_ETFS.VGRO;
              rEtf = VANGUARD_ETFS.VBAL;
              mEtf = VANGUARD_ETFS.VGRO;
            }
            state.dividendYield = mEtf.dividendYield;
          }

          const stds = [tEtf.histStd, rEtf.histStd, mEtf.histStd];
          const means = [tEtf.histMean, rEtf.histMean, mEtf.histMean];
          const rTfsa = tEtf.annualReturns[idx];
          const rRrsp = rEtf.annualReturns[idx];
          const rMarg = mEtf.annualReturns[idx];
          const cpi = HISTORICAL_CANADA_CPI[idx];
          const eqShock = VANGUARD_ETFS.VEQT.annualReturns[idx];

          if (y > 0) tfsaRoom += 7000 + lastYearTfsaWithdrawn;

          const origSpend = state.postTaxAmountNeededPerYear;
          if (spec.crashCut > 0 && eqShock < -0.10) {
            state.postTaxAmountNeededPerYear = origSpend * (1 - spec.crashCut);
          }

          const active = [
            state.accounts[0].getTotalValue() > 0.02,
            state.accounts[1].getTotalValue() > 0.02,
            state.accounts[2].getTotalValue() > 0.02
          ];
          const activeIdx = [0, 1, 2].filter(i => active[i]);
          let chosenPct: [number, number, number] = [0.34, 0.33, 0.33];

          if (activeIdx.length === 1) {
            chosenPct = [0, 0, 0];
            chosenPct[activeIdx[0]] = 1.0;
          } else if (activeIdx.length >= 2) {
            if (eqShock < -0.02) {
              const bySafe = [...activeIdx].sort((a, b) => stds[a] - stds[b]);
              chosenPct = [0, 0, 0];
              chosenPct[bySafe[0]] = 0.80;
              chosenPct[bySafe[1]] = 0.20;
            } else {
              const byLowGrowth = [...activeIdx].sort((a, b) => means[a] - means[b]);
              chosenPct = [0, 0, 0];
              chosenPct[byLowGrowth[0]] = 0.70;
              chosenPct[byLowGrowth[1]] = 0.30;
            }
          }

          const stepRes = this.stepEnvironment(
            state,
            chosenPct,
            { tfsa: rTfsa, rrsp: rRrsp, marg: rMarg, market: eqShock, cpi },
            {
              age: currentAge + y,
              cumInflation: cumInf,
              benefits: canadianBenefits,
              lifeEvents: Array.isArray(form?.lifeEvents) ? form.lifeEvents : undefined,
              enableSpendingSmile: !!form?.enableSpendingSmile,
            enableDividendStability: form?.enableDividendStability !== false,
            enableBuybackYield: form?.enableBuybackYield !== false,
            enableTailRiskShield: form?.enableTailRiskShield !== false,
              yearIndex: y,

              floorLockAmount: form?.protectPrincipalP10 && form?.floorLockGuardrail ? (Number(String(form?.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0, spendPctConfig: form?.spendMode === 'pct' && Number(form?.spendPctOfNetWorth) > 0 ? { pct: Number(form.spendPctOfNetWorth), minAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMinAmount) || 0), maxAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMaxAmount) || 0), dynamicPct: Boolean(form?.spendDynamicPct), dynamicAggro: Math.max(5, Math.min(50, Number(form?.spendDynamicAggro) || 25)) } : undefined, dynamicBudgetConfig: form?.dynamicBudgetConfig, backToWorkConfig: form?.enableBackToWork ? { enabled: true, years: Math.max(1, Math.min(30, Number(form?.backToWorkYears) || 10)), annualIncome: Math.max(0, Number(String(form?.backToWorkIncome ?? 40000).replace(/[^0-9.-]/g, '')) || 0), triggerBalance: ((Number(String(form?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * (1 - Math.max(5, Math.min(80, Number(form?.backToWorkCrashPct) || 20)) / 100), recoverBalance: ((Number(String(form?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * ((form?.backToWorkEndMode === 'pct' ? Math.max(50, Math.min(200, Number(form?.backToWorkRecoverPct) || 100)) : 100) / 100), startAge: Number(form?.currentAge) || 35, untilRecovery: true } : undefined
            }
          );

          if (spec.crashCut > 0 && eqShock < -0.10) {
            state.postTaxAmountNeededPerYear = origSpend * (1 + cpi);
          }

          if (cpi > 0) cumInf *= 1 + cpi;
          totalTaxes += stepRes.taxesPaid;
          totalClawback += stepRes.oasClawback;
          lastYearTfsaWithdrawn = stepRes.wTfsa;

          if (!stepRes.depleted && spec.enableShift && tfsaRoom > 500) {
            const rrspAcc = state.accounts[1];
            const tfsaAcc = state.accounts[0];
            const lowBracketCeiling = 55867 * cumInf;
            const currentTaxableEst = state.income + stepRes.wRrsp;
            const bracketHeadroom = Math.max(0, lowBracketCeiling - currentTaxableEst);
            if (rrspAcc.principalAmount > 1000 && bracketHeadroom > 1000) {
              const desiredPreTaxShift = Math.min(rrspAcc.principalAmount, bracketHeadroom, tfsaRoom / 0.80);
              const postBefore = calculatePostTaxAmount(currentTaxableEst, true, state.province, 0);
              const postAfter = calculatePostTaxAmount(currentTaxableEst + desiredPreTaxShift, true, state.province, 0);
              const extraTax = Math.max(0, desiredPreTaxShift - (postAfter - postBefore));
              const actualDeposit = Math.min(tfsaRoom, Math.max(0, desiredPreTaxShift - extraTax));
              if (actualDeposit > 100) {
                rrspAcc.principalAmount -= desiredPreTaxShift;
                tfsaAcc.principalAmount += actualDeposit;
                tfsaRoom -= actualDeposit;
                totalTaxes += extraTax;
                totalShifted += actualDeposit;
              }
            }
          }

          const stepEndBal = stepRes.depleted
            ? 0
            : state.accounts[0].getTotalValue() +
              state.accounts[1].getTotalValue() +
              state.accounts[2].getTotalValue();
          balPath.push(stepEndBal);
          balancesByYear[y].push(stepEndBal);

          if (stepRes.depleted) {
            for (let remY = y + 1; remY < simYears; remY++) {
              balancesByYear[remY].push(0);
            }
            depleted = true;
            break;
          }
        }

        const endBal = balPath.length > horizon ? balPath[horizon] : (depleted ? 0 : balPath[balPath.length - 1]);
        balancesAtN.push(endBal);
        taxesArr.push(totalTaxes);
        clawbackArr.push(totalClawback);
        shiftedArr.push(totalShifted);
        maxDdArr.push(computeMaxDrawdownPct(balPath));
      }

      const tail = computeTailRiskMetrics(balancesAtN);
      const ddSorted = [...maxDdArr].sort((a, b) => a - b);
      const maxDrawdownP90Pct = ddSorted[Math.min(nPaths - 1, Math.floor(nPaths * 0.90))] || 0;
      const hitProb = (balancesAtN.filter(b => b >= targetAmount).length / nPaths) * 100;

      let passesPrincipalCheck = tail.p10 >= startingPrincipal - 1.0;
      let principalSafetyMarginPct =
        startingPrincipal > 0 ? ((tail.p10 - startingPrincipal) / startingPrincipal) * 100 : 0;
      let worstFloorBalance = tail.p10;
      let safetyFloorDeficitRatio =
        startingPrincipal > 0 ? (tail.p10 - startingPrincipal) / startingPrincipal : 0;
      let safetyRuleSummary: string | undefined;

      if (activeRules.length > 0) {
        let allPassed = true;
        let tightestRatio = Infinity;
        let tightestBal = tail.p10;
        let tightestRule = activeRules[0];

        for (const rule of activeRules) {
          let minPctBal = Infinity;
          for (let y = 0; y < simYears; y++) {
            const yrSorted = [...balancesByYear[y]].sort((a, b) => a - b);
            const pctIdx = Math.min(
              yrSorted.length - 1,
              Math.max(0, Math.floor((yrSorted.length - 1) * (rule.worstPct / 100)))
            );
            const val = yrSorted[pctIdx] ?? 0;
            if (val < minPctBal) minPctBal = val;
          }
          if (!Number.isFinite(minPctBal)) minPctBal = 0;
          const ratio = rule.amount > 0 ? (minPctBal - rule.amount) / rule.amount : 0;
          if (minPctBal < rule.amount - 1.0) allPassed = false;
          if (ratio < tightestRatio) {
            tightestRatio = ratio;
            tightestBal = minPctBal;
            tightestRule = rule;
          }
        }

        passesPrincipalCheck = allPassed;
        worstFloorBalance = tightestBal;
        safetyFloorDeficitRatio = tightestRatio;
        principalSafetyMarginPct = tightestRatio * 100;
        const fmtFloor = (v: number) =>
          v >= 1_000_000 ? '$' + (v / 1_000_000).toFixed(2) + 'M' : '$' + Math.round(v / 1000) + 'k';
        safetyRuleSummary = allPassed
          ? 'Floor met: worst ' + tightestRule.worstPct + '% min ' + fmtFloor(tightestBal) + ' (>= ' + fmtFloor(tightestRule.amount) + ')'
          : 'Floor breached: worst ' + tightestRule.worstPct + '% min ' + fmtFloor(tightestBal) + ' (< ' + fmtFloor(tightestRule.amount) + ')';
      }

      const baseRecipe = spec.useDynamicGlidepath
        ? `Dynamic Glidepath: Starts ${tEtfBase.ticker}/${rEtfBase.ticker}/${mEtfBase.ticker} → Steps down to VGRO → VBAL → VCNS/VAB near milestone`
        : `TFSA: ${tEtfBase.ticker} (${(tEtfBase.histMean * 100).toFixed(1)}% / ${(tEtfBase.dividendYield * 100).toFixed(1)}% div) • ` +
          `RRSP: ${rEtfBase.ticker} (${(rEtfBase.histMean * 100).toFixed(1)}%) • ` +
          `Non-Reg: ${mEtfBase.ticker} (${(mEtfBase.histMean * 100).toFixed(1)}% / ${(mEtfBase.dividendYield * 100).toFixed(1)}% div)`;

      return {
        id: spec.id,
        name: spec.name,
        badge: '',
        allocationRecipe: spec.enableShift ? `${baseRecipe} • RRSP→TFSA Shift + 10% Crash Trim` : baseRecipe,
        withdrawalRule: spec.withdrawalRule,
        tfsaEtf: spec.tfsaEtf,
        rrspEtf: spec.rrspEtf,
        margEtf: spec.margEtf,
        tfsaMeanPct: Number((tEtfBase.histMean * 100).toFixed(1)),
        tfsaStdPct: Number((tEtfBase.histStd * 100).toFixed(1)),
        rrspMeanPct: Number((rEtfBase.histMean * 100).toFixed(1)),
        rrspStdPct: Number((rEtfBase.histStd * 100).toFixed(1)),
        margMeanPct: Number((mEtfBase.histMean * 100).toFixed(1)),
        margStdPct: Number((mEtfBase.histStd * 100).toFixed(1)),
        hitProbabilityPct: hitProb,
        p10BalanceAtN: tail.p10,
        cvar10BalanceAtN: tail.cvar10,
        p50BalanceAtN: tail.p50,
        p90BalanceAtN: tail.p90,
        maxDrawdownP90Pct,
        passesPrincipalCheck,
        principalSafetyMarginPct,
        worstFloorBalance,
        safetyFloorDeficitRatio,
        safetyRuleSummary,
        isParetoOptimal: false,
        avgTaxesAtN: taxesArr.reduce((a, b) => a + b, 0) / nPaths,
        avgOasClawbackAtN: clawbackArr.reduce((a, b) => a + b, 0) / nPaths,
        avgShiftedToTfsa: shiftedArr.reduce((a, b) => a + b, 0) / nPaths,
        recommended: false
      };
    };

    // Unbiased Vanguard ETF search: all 6 permutations of [VEQT, VBAL, VAB] + Canadian tax-smart + defensive principal-floor mixes
    const etfCombos: [VanguardTicker, VanguardTicker, VanguardTicker, string][] = [
      ['VEQT', 'VAB', 'VBAL', 'VEQT (TFSA) / VAB (RRSP) / VBAL (Non-Reg)'],
      ['VEQT', 'VBAL', 'VAB', 'VEQT (TFSA) / VBAL (RRSP) / VAB (Non-Reg)'],
      ['VAB', 'VEQT', 'VBAL', 'VAB (TFSA) / VEQT (RRSP) / VBAL (Non-Reg)'],
      ['VBAL', 'VEQT', 'VAB', 'VBAL (TFSA) / VEQT (RRSP) / VAB (Non-Reg)'],
      ['VAB', 'VBAL', 'VEQT', 'VAB (TFSA) / VBAL (RRSP) / VEQT (Non-Reg)'],
      ['VBAL', 'VAB', 'VEQT', 'VBAL (TFSA) / VAB (RRSP) / VEQT (Non-Reg)'],
      ['VFV', 'VAB', 'VCN', 'VFV S&P500 (TFSA) / VAB Bonds (RRSP) / VCN CAD Div (Non-Reg)'],
      ['VFV', 'VAB', 'VBAL', 'VFV S&P500 (TFSA) / VAB Bonds (RRSP) / VBAL Balanced (Non-Reg)'],
      ['VGRO', 'VAB', 'VBAL', 'VGRO 80/20 (TFSA) / VAB Bonds (RRSP) / VBAL 60/40 (Non-Reg)'],
      ['VEQT', 'VSC', 'VCN', 'VEQT (TFSA) / VSC Short-Bond (RRSP) / VCN CAD Div (Non-Reg)'],
      ['VCN', 'VFV', 'VAB', 'VCN (TFSA) / VFV S&P500 (RRSP) / VAB Bonds (Non-Reg)'],
      ['VFV', 'VFV', 'VFV', 'All-In-One VFV (100% US S&P 500 Everywhere)'],
      ['VFV', 'VFV', 'VCN', 'VFV S&P500 (TFSA/RRSP) / VCN CAD Div (Non-Reg)'],
      ['VEQT', 'VEQT', 'VEQT', 'All-In-One VEQT (100% Equity Everywhere)'],
      ['VGRO', 'VGRO', 'VGRO', 'All-In-One VGRO (80/20 Everywhere)'],
      ['VBAL', 'VBAL', 'VBAL', 'All-In-One VBAL (60/40 Everywhere)'],
      ['VCNS', 'VCNS', 'VCNS', 'All-Defensive VCNS (40/60 Principal Floor)'],
      ['VAB', 'VAB', 'VAB', 'All-Conservative VAB (100% Bonds Everywhere)']
    ];

    const windowShortLabel = win.label.split('(')[0].trim();
    const candidates: { spec: EtfGoalSpec; plan: TargetGoalPlan }[] = etfCombos.map(([t, r, m, label]) => {
      const spec: EtfGoalSpec = {
        id: `etf_${t}_${r}_${m}`,
        name: label,
        tfsaEtf: t,
        rrspEtf: r,
        margEtf: m,
        withdrawalRule: `${windowShortLabel} Vanguard + Canada CPI • Crash-safe bucket draw`,
        enableShift: false,
        crashCut: 0
      };
      return { spec, plan: evalGoal(spec) };
    });

    // Dynamic Milestone Glidepath (starts aggressive VFV/VEQT/VCN, steps down into VGRO/VBAL/VCNS to lock in principal)
    const glidepathSpec: EtfGoalSpec = {
      id: 'etf_dynamic_glidepath',
      name: 'Dynamic Milestone Glidepath (VFV/VEQT → VBAL/VCNS Lock-In)',
      tfsaEtf: 'VFV',
      rrspEtf: 'VEQT',
      margEtf: 'VCN',
      withdrawalRule: `${windowShortLabel} Vanguard + Canada CPI • Auto de-risks into bonds as goal nears`,
      enableShift: false,
      crashCut: 0.10,
      useDynamicGlidepath: true
    };
    candidates.push({ spec: glidepathSpec, plan: evalGoal(glidepathSpec) });

    const anyPassedPrincipalCheck = candidates.some(c => c.plan.passesPrincipalCheck);

    const comparePlans = (a: TargetGoalPlan, b: TargetGoalPlan): number => {
      if (protectPrincipalP10) {
        if (a.passesPrincipalCheck !== b.passesPrincipalCheck) {
          return a.passesPrincipalCheck ? -1 : 1;
        }
        // If NO plan passed the safety floor, prioritize the highest minimum floor ratio first
        if (!anyPassedPrincipalCheck) {
          const aRatio = a.safetyFloorDeficitRatio ?? 0;
          const bRatio = b.safetyFloorDeficitRatio ?? 0;
          if (activeRules.length > 0 && Math.abs(bRatio - aRatio) > 0.002) {
            return bRatio - aRatio;
          }
          if (Math.abs(b.p10BalanceAtN - a.p10BalanceAtN) > 5000) {
            return b.p10BalanceAtN - a.p10BalanceAtN;
          }
        }
      }
      if (Math.abs(b.hitProbabilityPct - a.hitProbabilityPct) > 0.5) {
        return b.hitProbabilityPct - a.hitProbabilityPct;
      }
      if (Math.abs(b.p10BalanceAtN - a.p10BalanceAtN) > 5000) {
        return b.p10BalanceAtN - a.p10BalanceAtN;
      }
      if (Math.abs(b.cvar10BalanceAtN - a.cvar10BalanceAtN) > 5000) {
        return b.cvar10BalanceAtN - a.cvar10BalanceAtN;
      }
      return b.p50BalanceAtN - a.p50BalanceAtN;
    };

    candidates.sort((a, b) => comparePlans(a.plan, b.plan));

    const topWinner = candidates[0];
    const boostedSpec: EtfGoalSpec = {
      ...topWinner.spec,
      id: `${topWinner.spec.id}_boosted`,
      name: `${topWinner.spec.name} + RRSP→TFSA Shift & Guardrail`,
      withdrawalRule: `${windowShortLabel} Vanguard + Canada CPI • RRSP→TFSA shift ($7k+/yr) + 10% bear trim`,
      enableShift: true,
      crashCut: 0.10
    };
    const boostedPlan = evalGoal(boostedSpec);

    // Compute 2D Pareto Efficient Frontier across all evaluated strategies:
    // Maximize both Downside Floor (P10 Balance) and Upside (Hit Goal Probability %)
    const allEvaluatedPlans = [...candidates.map(c => c.plan), boostedPlan];
    const paretoIds = findParetoOptimalIds(
      allEvaluatedPlans.map(pl => ({
        id: pl.id,
        downsideFloor: pl.p10BalanceAtN,
        upsideMetric: pl.hitProbabilityPct
      }))
    );
    for (const pl of allEvaluatedPlans) {
      pl.isParetoOptimal = paretoIds.has(pl.id);
    }

    const rankedPlans = [boostedPlan, ...candidates.slice(0, 4).map(c => c.plan)];
    rankedPlans.sort(comparePlans);

    const bestPlan = rankedPlans[0];
    bestPlan.recommended = true;
    bestPlan.badge =
      protectPrincipalP10 && bestPlan.passesPrincipalCheck
        ? 'Best Principal-Safe Mix'
        : protectPrincipalP10
          ? 'Closest Principal Floor'
          : 'Best Vanguard Mix';
    for (let i = 1; i < rankedPlans.length; i++) {
      rankedPlans[i].badge = i === 1 ? 'Runner-Up' : `Rank #${i + 1}`;
    }

    const fmtM = (v: number) =>
      v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(2)}M` : `$${Math.round(v / 1000)}k`;

    let guardNote = '';
    if (protectPrincipalP10) {
      guardNote = anyPassedPrincipalCheck
        ? ` Principal Guardrail ON (P10 ≥ ${fmtM(startingPrincipal)}): PASSED (+${bestPlan.principalSafetyMarginPct.toFixed(1)}% above principal).`
        : ` Principal Guardrail ON (P10 ≥ ${fmtM(startingPrincipal)}): WARNING — no ETF mix stayed above starting principal in the worst 10% under this spend/horizon; showing the highest P10 floor available (${fmtM(bestPlan.p10BalanceAtN)}).`;
    }

    const recommendationSummary =
      `Using ${win.label} global Vanguard ETF data & Canada CPI, ` +
      `the top mix to hit ${fmtM(targetAmount)} in ${horizon} years is "${bestPlan.name}" ` +
      `(${bestPlan.hitProbabilityPct.toFixed(1)}% hit rate, Median P50 = ${fmtM(bestPlan.p50BalanceAtN)}, ` +
      `Worst-10% P10 = ${fmtM(bestPlan.p10BalanceAtN)}, CVaR-10% = ${fmtM(bestPlan.cvar10BalanceAtN)}).` +
      guardNote;

    return {
      targetAmount,
      targetYears: horizon,
      startingPrincipal,
      protectPrincipalP10,
      anyPassedPrincipalCheck: anyPassedPrincipalCheck || boostedPlan.passesPrincipalCheck,
      activeSafetyRules: activeRules,
      windowLabel: win.label,
      bestPlan,
      plans: rankedPlans,
      frontierPoints: allEvaluatedPlans,
      recommendationSummary
    };
  }
  /**
   * End-of-Life Legacy & Charitable Bequest Optimizer (If Money Doesn't Run Out):
   * Optimizes BOTH lifetime ETF placement / RRSP-meltdown strategy AND terminal CRA asset routing
   * at death (`lifeExpectancy`) for any user-selected ratio between:
   *   - Leave to People (Heirs): minimize terminal ~53.5% RRSP tax bomb via early RRSP->TFSA meltdown & tax-free TFSA growth.
   *   - Maximize Charitable Donations: preserve appreciated Non-Reg ETFs for 0% capital-gains IN-KIND donation (ITA s. 38(a.1))
   *     + designate RRSP/RRIF to charity so the 100%-of-net-income year-of-death donation tax credit wipes out terminal tax.
   */
  optimizeLegacyEstate(
    form: any,
    charityRatioPct: number,
    currentAge: number = 35,
    lifeExpectancy: number = 85,
    numPaths: number = 80,
    historicalWindow: HistoricalWindowId = 'modern_40yr',
    canadianBenefits: CanadianBenefitsConfig = DEFAULT_CANADIAN_BENEFITS
  ): LegacyEstateResult {
    const baseState = this.createAccountStateFromForm(form);
    const ratioCharity = Math.max(0, Math.min(100, Math.round(charityRatioPct)));
    const ratioHeirs = 100 - ratioCharity;
    const horizon = Math.max(5, Math.min(80, Math.round(lifeExpectancy - currentAge)));
    const nPaths = Math.max(25, Math.min(40, numPaths));
    const win = HISTORICAL_WINDOWS[historicalWindow] || HISTORICAL_WINDOWS.modern_40yr;
    const windowShort = win.label.split('(')[0].trim();
    const startOff = win.startIdx;
    const spanLen = HISTORICAL_YEARS.length - startOff;
    const rng = createSeededRng(4242);

    // Pre-sample shared 2-year historical calendar blocks over the full life expectancy horizon
    const histIdxPaths: number[][] = [];
    for (let p = 0; p < nPaths; p++) {
      const seq: number[] = [];
      while (seq.length < horizon) {
        const relStart = Math.floor(rng() * spanLen);
        seq.push(startOff + relStart);
        if (seq.length < horizon) seq.push(startOff + ((relStart + 1) % spanLen));
      }
      histIdxPaths.push(seq);
    }

    const province = baseState.province || 'Ontario';
    const computeProvTax = (taxableIncome: number) => {
      if (taxableIncome <= 0) return 0;
      const post = calculatePostTaxAmount(taxableIncome, true, province, 0);
      return Math.max(0, taxableIncome - post);
    };

    interface LegacySpec {
      id: string;
      name: string;
      strategyType: 'heir_meltdown' | 'charity_inkind' | 'blended_growth';
      tfsaEtf: VanguardTicker;
      rrspEtf: VanguardTicker;
      margEtf: VanguardTicker;
      lifetimeRule: string;
      drawMode: 'meltdown_rrsp' | 'preserve_nonreg_rrsp' | 'adaptive_balanced';
      enableRrspToTfsaShift: boolean;
    }

    const evalLegacy = (spec: LegacySpec): LegacyEstatePlan => {
      const tEtf = VANGUARD_ETFS[spec.tfsaEtf];
      const rEtf = VANGUARD_ETFS[spec.rrspEtf];
      const mEtf = VANGUARD_ETFS[spec.margEtf];
      const stds = [tEtf.histStd, rEtf.histStd, mEtf.histStd];
      const means = [tEtf.histMean, rEtf.histMean, mEtf.histMean];

      const grossArr: number[] = [];
      const combinedArr: number[] = [];
      const heirsArr: number[] = [];
      const charityArr: number[] = [];
      const termTaxArr: number[] = [];
      const lifeTaxArr: number[] = [];
      const taxSavedArr: number[] = [];
      let survivedCount = 0;

      const routingSum: EstateRoutingBreakdown = {
        nonRegInKindToCharity: 0,
        rrspToCharity: 0,
        tfsaToCharity: 0,
        tfsaToHeirs: 0,
        nonRegToHeirsGross: 0,
        rrspToHeirsGross: 0
      };

      for (let p = 0; p < nPaths; p++) {
        const state = baseState.cloneAccountState();
        state.dividendYield = mEtf.dividendYield;
        let lifeTax = 0;
        let tfsaRoom = 7000;
        let lastTfsaW = 0;
        let cumInf = 1.0;
        let depleted = false;

        for (let y = 0; y < horizon; y++) {
          const idx = histIdxPaths[p][y];
          const rTfsa = tEtf.annualReturns[idx];
          const rRrsp = rEtf.annualReturns[idx];
          const rMarg = mEtf.annualReturns[idx];
          const cpi = HISTORICAL_CANADA_CPI[idx];
          const eqShock = VANGUARD_ETFS.VEQT.annualReturns[idx];

          if (y > 0) tfsaRoom += 7000 + lastTfsaW;

          const active = [
            state.accounts[0].getTotalValue() > 0.02,
            state.accounts[1].getTotalValue() > 0.02,
            state.accounts[2].getTotalValue() > 0.02
          ];
          const activeIdx = [0, 1, 2].filter(i => active[i]);
          let chosenPct: [number, number, number] = [0.34, 0.33, 0.33];

          if (activeIdx.length === 1) {
            chosenPct = [0, 0, 0];
            chosenPct[activeIdx[0]] = 1.0;
          } else if (activeIdx.length >= 2) {
            if (spec.drawMode === 'meltdown_rrsp') {
              // Heir-optimized: drain RRSP first (avoid ~53.5% death tax bomb), then Non-Reg, preserve TFSA forever!
              if (active[1] && active[2]) chosenPct = [0.0, 0.70, 0.30];
              else if (active[1]) chosenPct = [0.15, 0.85, 0.0];
              else if (active[2]) chosenPct = [0.10, 0.0, 0.90];
              else chosenPct = [1.0, 0.0, 0.0];
            } else if (spec.drawMode === 'preserve_nonreg_rrsp') {
              // Charity-optimized: preserve Non-Reg (0% CG in-kind at death) & RRSP (credit-sheltered at death); spend TFSA/low-gain first
              if (eqShock < -0.05) {
                const bySafe = [...activeIdx].sort((a, b) => stds[a] - stds[b]);
                chosenPct = [0, 0, 0];
                chosenPct[bySafe[0]] = 0.75;
                chosenPct[bySafe[1]] = 0.25;
              } else if (active[0] && active[2]) {
                chosenPct = [0.65, 0.15, 0.20];
              } else if (active[0]) {
                chosenPct = [0.80, 0.20, 0.0];
              } else {
                chosenPct = [0.0, 0.50, 0.50];
              }
            } else {
              // Adaptive balanced: draw safest account in crashes, lower-growth account in normal years
              if (eqShock < -0.02) {
                const bySafe = [...activeIdx].sort((a, b) => stds[a] - stds[b]);
                chosenPct = [0, 0, 0];
                chosenPct[bySafe[0]] = 0.80;
                chosenPct[bySafe[1]] = 0.20;
              } else {
                const byLowGrowth = [...activeIdx].sort((a, b) => means[a] - means[b]);
                chosenPct = [0, 0, 0];
                chosenPct[byLowGrowth[0]] = 0.65;
                chosenPct[byLowGrowth[1]] = 0.35;
              }
            }
          }

          const stepRes = this.stepEnvironment(
            state,
            chosenPct,
            { tfsa: rTfsa, rrsp: rRrsp, marg: rMarg, market: eqShock, cpi },
            {
              age: currentAge + y,
              cumInflation: cumInf,
              benefits: canadianBenefits,
              lifeEvents: Array.isArray(form?.lifeEvents) ? form.lifeEvents : undefined,
              enableSpendingSmile: !!form?.enableSpendingSmile,
            enableDividendStability: form?.enableDividendStability !== false,
            enableBuybackYield: form?.enableBuybackYield !== false,
            enableTailRiskShield: form?.enableTailRiskShield !== false,
              yearIndex: y,

              floorLockAmount: form?.protectPrincipalP10 && form?.floorLockGuardrail ? (Number(String(form?.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0, spendPctConfig: form?.spendMode === 'pct' && Number(form?.spendPctOfNetWorth) > 0 ? { pct: Number(form.spendPctOfNetWorth), minAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMinAmount) || 0), maxAmount: form?.spendLimitsEnabled === false ? 0 : Math.max(0, Number(form?.spendMaxAmount) || 0), dynamicPct: Boolean(form?.spendDynamicPct), dynamicAggro: Math.max(5, Math.min(50, Number(form?.spendDynamicAggro) || 25)) } : undefined, dynamicBudgetConfig: form?.dynamicBudgetConfig, backToWorkConfig: form?.enableBackToWork ? { enabled: true, years: Math.max(1, Math.min(30, Number(form?.backToWorkYears) || 10)), annualIncome: Math.max(0, Number(String(form?.backToWorkIncome ?? 40000).replace(/[^0-9.-]/g, '')) || 0), triggerBalance: ((Number(String(form?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * (1 - Math.max(5, Math.min(80, Number(form?.backToWorkCrashPct) || 20)) / 100), recoverBalance: ((Number(String(form?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(form?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * ((form?.backToWorkEndMode === 'pct' ? Math.max(50, Math.min(200, Number(form?.backToWorkRecoverPct) || 100)) : 100) / 100), startAge: Number(form?.currentAge) || 35, untilRecovery: true } : undefined
            }
          );

          if (cpi > 0) cumInf *= 1 + cpi;
          lifeTax += stepRes.taxesPaid;
          lastTfsaW = stepRes.wTfsa;

          // Optional pre-death RRSP -> TFSA bracket-filling meltdown
          if (!stepRes.depleted && spec.enableRrspToTfsaShift && tfsaRoom > 500) {
            const rrspAcc = state.accounts[1];
            const tfsaAcc = state.accounts[0];
            const lowBracketCeiling = 55867 * cumInf;
            const curTaxable = state.income + stepRes.wRrsp;
            const headroom = Math.max(0, lowBracketCeiling - curTaxable);
            if (rrspAcc.principalAmount > 1000 && headroom > 1000) {
              const shiftPreTax = Math.min(rrspAcc.principalAmount, headroom, tfsaRoom / 0.80);
              const postBefore = calculatePostTaxAmount(curTaxable, true, province, 0);
              const postAfter = calculatePostTaxAmount(curTaxable + shiftPreTax, true, province, 0);
              const extraTax = Math.max(0, shiftPreTax - (postAfter - postBefore));
              const netDep = Math.min(tfsaRoom, Math.max(0, shiftPreTax - extraTax));
              if (netDep > 100) {
                rrspAcc.principalAmount -= shiftPreTax;
                tfsaAcc.principalAmount += netDep;
                tfsaRoom -= netDep;
                lifeTax += extraTax;
              }
            }
          }

          if (stepRes.depleted) {
            depleted = true;
            break;
          }
        }

        if (!depleted) {
          survivedCount++;
          const estate = evaluateEstateAtDeath({
            endTfsa: state.accounts[0].getTotalValue(),
            endRrsp: state.accounts[1].getTotalValue(),
            endMargPrincipal: state.accounts[2].principalAmount,
            endMargCapGain: state.accounts[2].capitalGainsAmount,
            province,
            charityRatioPct: ratioCharity,
            capitalGainsInclusionRate: state.accounts[2].capitalGainsTaxablePercentage,
            computeTax: computeProvTax
          });
          grossArr.push(estate.grossEstate);
          combinedArr.push(estate.totalCombinedLegacy);
          heirsArr.push(estate.heirsReceived);
          charityArr.push(estate.charityReceived);
          termTaxArr.push(estate.terminalTaxPaid);
          taxSavedArr.push(estate.taxSavedByRouting);
          routingSum.nonRegInKindToCharity += estate.routing.nonRegInKindToCharity;
          routingSum.rrspToCharity += estate.routing.rrspToCharity;
          routingSum.tfsaToCharity += estate.routing.tfsaToCharity;
          routingSum.tfsaToHeirs += estate.routing.tfsaToHeirs;
          routingSum.nonRegToHeirsGross += estate.routing.nonRegToHeirsGross;
          routingSum.rrspToHeirsGross += estate.routing.rrspToHeirsGross;
        } else {
          grossArr.push(0);
          combinedArr.push(0);
          heirsArr.push(0);
          charityArr.push(0);
          termTaxArr.push(0);
          taxSavedArr.push(0);
        }
        lifeTaxArr.push(lifeTax);
      }

      const med = (arr: number[]) => computeTailRiskMetrics(arr).p50;
      const combTail = computeTailRiskMetrics(combinedArr);
      const survDiv = Math.max(1, survivedCount);

      const recipe =
        `TFSA: ${tEtf.ticker} (${(tEtf.histMean * 100).toFixed(1)}%) • ` +
        `RRSP: ${rEtf.ticker} (${(rEtf.histMean * 100).toFixed(1)}%) • ` +
        `Non-Reg: ${mEtf.ticker} (${(mEtf.histMean * 100).toFixed(1)}%)` +
        (spec.enableRrspToTfsaShift ? ' • RRSP→TFSA Meltdown' : '');

      return {
        id: spec.id,
        name: spec.name,
        badge: '',
        strategyType: spec.strategyType,
        allocationRecipe: recipe,
        lifetimeRule: spec.lifetimeRule,
        tfsaEtf: spec.tfsaEtf,
        rrspEtf: spec.rrspEtf,
        margEtf: spec.margEtf,
        tfsaMeanPct: Number((tEtf.histMean * 100).toFixed(1)),
        tfsaStdPct: Number((tEtf.histStd * 100).toFixed(1)),
        rrspMeanPct: Number((rEtf.histMean * 100).toFixed(1)),
        rrspStdPct: Number((rEtf.histStd * 100).toFixed(1)),
        margMeanPct: Number((mEtf.histMean * 100).toFixed(1)),
        margStdPct: Number((mEtf.histStd * 100).toFixed(1)),
        survivalRatePct: (survivedCount / nPaths) * 100,
        p50GrossEstate: med(grossArr),
        p50CombinedLegacy: combTail.p50,
        p10CombinedLegacy: combTail.p10,
        p50HeirsReceived: med(heirsArr),
        p50CharityReceived: med(charityArr),
        p50TerminalTax: med(termTaxArr),
        avgLifetimeTaxes: lifeTaxArr.reduce((a, b) => a + b, 0) / nPaths,
        avgTaxSavedByRouting: taxSavedArr.reduce((a, b) => a + b, 0) / nPaths,
        avgRouting: {
          nonRegInKindToCharity: routingSum.nonRegInKindToCharity / survDiv,
          rrspToCharity: routingSum.rrspToCharity / survDiv,
          tfsaToCharity: routingSum.tfsaToCharity / survDiv,
          tfsaToHeirs: routingSum.tfsaToHeirs / survDiv,
          nonRegToHeirsGross: routingSum.nonRegToHeirsGross / survDiv,
          rrspToHeirsGross: routingSum.rrspToHeirsGross / survDiv
        },
        recommended: false
      };
    };

    const specs: LegacySpec[] = [
      {
        id: 'legacy_heir_meltdown_vfv',
        name: 'Heir-Maximizer: RRSP Meltdown + VFV (TFSA) / VCN (Non-Reg)',
        strategyType: 'heir_meltdown',
        tfsaEtf: 'VFV',
        rrspEtf: 'VBAL',
        margEtf: 'VCN',
        lifetimeRule: `${windowShort} • Drains RRSP early & shifts RRSP→TFSA to dodge ~53.5% terminal RRSP tax bomb`,
        drawMode: 'meltdown_rrsp',
        enableRrspToTfsaShift: true
      },
      {
        id: 'legacy_charity_inkind_vfv',
        name: 'Charity In-Kind Maximizer: VFV Compounder (No RRSP Meltdown)',
        strategyType: 'charity_inkind',
        tfsaEtf: 'VEQT',
        rrspEtf: 'VFV',
        margEtf: 'VFV',
        lifetimeRule: `${windowShort} • Preserves Non-Reg gains (0% CG in-kind donation) & RRSP (sheltered by 100% death credit)`,
        drawMode: 'preserve_nonreg_rrsp',
        enableRrspToTfsaShift: false
      },
      {
        id: 'legacy_all_vfv_meltdown',
        name: 'All-VFV (S&P 500) + RRSP→TFSA Meltdown',
        strategyType: 'heir_meltdown',
        tfsaEtf: 'VFV',
        rrspEtf: 'VFV',
        margEtf: 'VFV',
        lifetimeRule: `${windowShort} • Maximum S&P 500 compounding + systematic RRSP→TFSA meltdown`,
        drawMode: 'meltdown_rrsp',
        enableRrspToTfsaShift: true
      },
      {
        id: 'legacy_all_vfv_hold',
        name: 'All-VFV (S&P 500) + Adaptive Bucket Draw (No Meltdown)',
        strategyType: 'blended_growth',
        tfsaEtf: 'VFV',
        rrspEtf: 'VFV',
        margEtf: 'VFV',
        lifetimeRule: `${windowShort} • Maximum S&P 500 compounding; avoids paying lifetime meltdown tax`,
        drawMode: 'adaptive_balanced',
        enableRrspToTfsaShift: false
      },
      {
        id: 'legacy_all_veqt_meltdown',
        name: 'All-VEQT (Global Equity) + RRSP→TFSA Meltdown',
        strategyType: 'heir_meltdown',
        tfsaEtf: 'VEQT',
        rrspEtf: 'VEQT',
        margEtf: 'VEQT',
        lifetimeRule: `${windowShort} • Globally diversified 100% equity + RRSP meltdown for tax-free heir legacy`,
        drawMode: 'meltdown_rrsp',
        enableRrspToTfsaShift: true
      },
      {
        id: 'legacy_all_veqt_charity',
        name: 'All-VEQT (Global Equity) + In-Kind Charity Preservation',
        strategyType: 'charity_inkind',
        tfsaEtf: 'VEQT',
        rrspEtf: 'VEQT',
        margEtf: 'VEQT',
        lifetimeRule: `${windowShort} • Globally diversified equity; preserves Non-Reg & RRSP for tax-free charitable bequest`,
        drawMode: 'preserve_nonreg_rrsp',
        enableRrspToTfsaShift: false
      },
      {
        id: 'legacy_taxsmart_vab',
        name: 'Tax-Smart Shield: VEQT (TFSA) / VAB (RRSP) / VBAL (Non-Reg)',
        strategyType: 'blended_growth',
        tfsaEtf: 'VEQT',
        rrspEtf: 'VAB',
        margEtf: 'VBAL',
        lifetimeRule: `${windowShort} • Low-volatility RRSP bond cushion + crash-safe bucket draws`,
        drawMode: 'adaptive_balanced',
        enableRrspToTfsaShift: true
      },
      {
        id: 'legacy_vgro_balanced',
        name: 'All-In-One VGRO (80/20 Growth Everywhere)',
        strategyType: 'blended_growth',
        tfsaEtf: 'VGRO',
        rrspEtf: 'VGRO',
        margEtf: 'VGRO',
        lifetimeRule: `${windowShort} • 80/20 equity/bond growth with lower terminal variance`,
        drawMode: 'adaptive_balanced',
        enableRrspToTfsaShift: ratioCharity < 50
      }
    ];

    const plans = specs.map(evalLegacy);
    const anySafe = plans.some(pl => pl.survivalRatePct >= 85);

    plans.sort((a, b) => {
      if (anySafe) {
        const aSafe = a.survivalRatePct >= 85;
        const bSafe = b.survivalRatePct >= 85;
        if (aSafe !== bSafe) return aSafe ? -1 : 1;
      } else if (Math.abs(b.survivalRatePct - a.survivalRatePct) > 2.0) {
        return b.survivalRatePct - a.survivalRatePct;
      }
      if (Math.abs(b.p50CombinedLegacy - a.p50CombinedLegacy) > 10000) {
        return b.p50CombinedLegacy - a.p50CombinedLegacy;
      }
      return b.p10CombinedLegacy - a.p10CombinedLegacy;
    });

    const topPlans = plans.slice(0, 5);
    const bestPlan = topPlans[0];
    bestPlan.recommended = true;
    bestPlan.badge =
      ratioCharity === 0
        ? 'Best for Heirs (100%)'
        : ratioCharity === 100
          ? 'Best for Charity (100%)'
          : `Best Overall (${ratioHeirs}/${ratioCharity})`;
    for (let i = 1; i < topPlans.length; i++) {
      topPlans[i].badge = i === 1 ? 'Runner-Up' : `Rank #${i + 1}`;
    }

    const fmtM = (v: number) =>
      v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(2)}M` : `$${Math.round(v / 1000)}k`;

    let actionBlueprint = '';
    if (ratioCharity === 0) {
      actionBlueprint =
        `100% Leave to People (Age ${lifeExpectancy}): "${bestPlan.name}" maximizes after-tax wealth to heirs at ${fmtM(bestPlan.p50HeirsReceived)} median ` +
        `(Terminal CRA Tax: ${fmtM(bestPlan.p50TerminalTax)}). Key move: melt down RRSP in low brackets & shift RRSP→TFSA during life so your heirs inherit tax-free TFSA dollars instead of a ~53.5%-taxed RRSP.`;
    } else if (ratioCharity === 100) {
      actionBlueprint =
        `100% Maximize Charitable Donations (Age ${lifeExpectancy}): "${bestPlan.name}" delivers ${fmtM(bestPlan.p50CharityReceived)} to charity ` +
        `(saving ${fmtM(bestPlan.avgTaxSavedByRouting)} in CRA tax vs. naive cash giving). Key move: donate appreciated Non-Reg ETFs IN-KIND (0% capital gains tax) and designate RRSP/RRIF directly to charity so the 100%-of-income death credit wipes out terminal tax.`;
    } else {
      actionBlueprint =
        `Blended Legacy (${ratioHeirs}% People / ${ratioCharity}% Charity at Age ${lifeExpectancy}): "${bestPlan.name}" maximizes combined after-tax money at ${fmtM(bestPlan.p50CombinedLegacy)} ` +
        `(${fmtM(bestPlan.p50HeirsReceived)} net to heirs + ${fmtM(bestPlan.p50CharityReceived)} to charity, saving ${fmtM(bestPlan.avgTaxSavedByRouting)} in CRA terminal tax). ` +
        `Optimal routing at death: send Non-Reg appreciated ETFs in-kind (${fmtM(bestPlan.avgRouting.nonRegInKindToCharity)}) + RRSP (${fmtM(bestPlan.avgRouting.rrspToCharity)}) to charity FIRST, and leave tax-free TFSA (${fmtM(bestPlan.avgRouting.tfsaToHeirs)}) to people!`;
    }

    return {
      charityRatioPct: ratioCharity,
      heirsRatioPct: ratioHeirs,
      horizonYears: horizon,
      lifeExpectancy,
      windowLabel: win.label,
      bestPlan,
      plans: topPlans,
      actionBlueprint
    };
  }

  private buildDensityCloud(
    rlSeries: number[][],
    mpcSeries: number[][],
    detSeries: number[][],
    maxYears: number,
    acctSeries?: {
      rl: { tfsa: number[][]; rrsp: number[][]; marg: number[][] };
      mpc: { tfsa: number[][]; rrsp: number[][]; marg: number[][] };
      det: { tfsa: number[][]; rrsp: number[][]; marg: number[][] };
    }
  ): DensityCloudData {
    const computeQuantiles = (seriesList: number[][], horizon: number): YearlyQuantiles => {
      const p025: number[] = [];
      const p10: number[] = [];
      const p25: number[] = [];
      const p50: number[] = [];
      const p75: number[] = [];
      const p90: number[] = [];
      const p975: number[] = [];
      const n = Math.max(1, seriesList.length);

      for (let y = 0; y <= horizon; y++) {
        const col = seriesList.map(s => s[y] || 0).sort((a, b) => a - b);
        p025.push(col[Math.floor(n * 0.025)] || 0);
        p10.push(col[Math.floor(n * 0.10)] || 0);
        p25.push(col[Math.floor(n * 0.25)] || 0);
        p50.push(col[Math.floor(n * 0.50)] || 0);
        p75.push(col[Math.floor(n * 0.75)] || 0);
        p90.push(col[Math.floor(n * 0.90)] || 0);
        p975.push(col[Math.min(n - 1, Math.floor(n * 0.975))] || 0);
      }
      return { p025, p10, p25, p50, p75, p90, p975 };
    };

    const fullRlQ = computeQuantiles(rlSeries, maxYears);
    const fullMpcQ = computeQuantiles(mpcSeries, maxYears);
    const fullDetQ = computeQuantiles(detSeries, maxYears);

    // Cut X-axis where P75 across models has depleted (plus a 4-year margin), capped at maxYears
    let maxActiveYear = 15;
    for (let y = maxYears; y >= 1; y--) {
      if ((fullRlQ.p75[y] || 0) > 1000 || (fullMpcQ.p75[y] || 0) > 1000 || (fullDetQ.p75[y] || 0) > 1000) {
        maxActiveYear = Math.min(maxYears, y + 4);
        break;
      }
    }

    const maxSpaghetti = Math.min(45, rlSeries.length);
    return {
      maxYear: maxActiveYear,
      rlSamplePaths: rlSeries.slice(0, maxSpaghetti).map(s => s.slice(0, maxActiveYear + 1)),
      mpcSamplePaths: mpcSeries.slice(0, maxSpaghetti).map(s => s.slice(0, maxActiveYear + 1)),
      detSamplePaths: detSeries.slice(0, maxSpaghetti).map(s => s.slice(0, maxActiveYear + 1)),
      rlQuantiles: computeQuantiles(rlSeries, maxActiveYear),
      mpcQuantiles: computeQuantiles(mpcSeries, maxActiveYear),
      detQuantiles: computeQuantiles(detSeries, maxActiveYear),
      rlAccountQuantiles: acctSeries ? {
        tfsa: computeQuantiles(acctSeries.rl.tfsa, maxActiveYear),
        rrsp: computeQuantiles(acctSeries.rl.rrsp, maxActiveYear),
        marg: computeQuantiles(acctSeries.rl.marg, maxActiveYear)
      } : undefined,
      mpcAccountQuantiles: acctSeries ? {
        tfsa: computeQuantiles(acctSeries.mpc.tfsa, maxActiveYear),
        rrsp: computeQuantiles(acctSeries.mpc.rrsp, maxActiveYear),
        marg: computeQuantiles(acctSeries.mpc.marg, maxActiveYear)
      } : undefined,
      detAccountQuantiles: acctSeries ? {
        tfsa: computeQuantiles(acctSeries.det.tfsa, maxActiveYear),
        rrsp: computeQuantiles(acctSeries.det.rrsp, maxActiveYear),
        marg: computeQuantiles(acctSeries.det.marg, maxActiveYear)
      } : undefined
    };
  }
}
