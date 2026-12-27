import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subscription } from 'rxjs';
import { ACTION_SIMPLEX, RlOptimizerService } from '../services/rl-optimizer.service';
import { calculatePostTaxAmount } from '../services/local-optimizer.service';
import { SharedDataService } from '../services/SharedDataService';
import {
  VANGUARD_ETFS,
  HISTORICAL_CANADA_CPI,
  HISTORICAL_YEARS,
  HISTORICAL_WINDOWS,
  VanguardTicker
} from '../services/vanguard-etfs';
import {
  DEFAULT_CANADIAN_BENEFITS,
  evaluateEstateAtDeath
} from '../services/canadian-retirement-rules';

export type StrategyKind = 'rl' | 'mpc' | 'vol_return' | 'rrsp_first' | 'tfsa_first' | 'equal_static' | 'random';

export interface StrategyMetricRow {
  id: string;
  label: string;
  kind: StrategyKind;
  avgLifespan: number;
  p10Lifespan: number;
  bottom5Lifespan: number;
  top5Lifespan: number;
  lifespanVolatility: number;
  successRatePct: number;
  avgLifetimeTaxes: number;
  medianTerminalWealth: number;
  bottom5Wealth: number;
  top5Wealth: number;
  wealthVolatility: number;
  topBottomSpread: number;
  vsRandomAvgYears: number;
  vsRandomAvgTaxSaved: number;
  isBest: boolean;
}

export interface ScenarioBenchmarkResult {
  id: string;
  title: string;
  subtitle: string;
  horizonYears: number;
  startingWealth: number;
  annualIncome: number;
  annualSpend: number;
  numPaths: number;
  mpcBeatsRandomCount: number;
  randomCount: number;
  mpcVsRandomAvgYears: number;
  mpcVsRandomAvgTaxSaved: number;
  mpcVsRandomWealthGain: number;
  depletionPathCount: number;
  allHitCap: boolean;
  rows: StrategyMetricRow[];
}

interface ScenarioSpec {
  id: string;
  title: string;
  subtitle: string;
  form: any;
  currentAge: number;
  lifeExpectancy: number;
  tfsaEtf: VanguardTicker;
  rrspEtf: VanguardTicker;
  margEtf: VanguardTicker;
}

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

@Component({
  selector: 'app-model-comparisons',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './model-comparisons.component.html',
  styleUrls: ['./model-comparisons.component.css']
})
export class ModelComparisonsComponent implements OnInit, OnDestroy {
  private sub?: Subscription;
  currentUserInput: any = null;
  scenarios: ScenarioBenchmarkResult[] = [];
  isRunning = false;
  lastRunAt: Date | null = null;
  tableView: 'all' | 'volatility' | 'overview' = 'all';

  totalScenarios = 0;
  totalRandomMatchups = 0;
  totalRandomWins = 0;
  overallAvgTaxSaved = 0;
  overallAvgYearsGain = 0;
  totalDepletionCases = 0;

  readonly numPaths = 80;

  constructor(
    private rlOptimizerService: RlOptimizerService,
    private sharedDataService: SharedDataService
  ) {}

  ngOnInit(): void {
    this.sub = this.sharedDataService.currentInputData$.subscribe(data => {
      if (data) {
        this.currentUserInput = data;
      }
      if (this.scenarios.length === 0) {
        this.runAllBenchmarks();
      }
    });
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }

  runAllBenchmarks(): void {
    this.isRunning = true;
    setTimeout(() => {
      const specs = this.buildScenarioSpecs();
      this.scenarios = specs.map((spec, idx) => this.evaluateScenario(spec, 4242 + idx * 137));
      this.computeSummary();
      this.lastRunAt = new Date();
      this.isRunning = false;
    }, 10);
  }

  private buildScenarioSpecs(): ScenarioSpec[] {
    const user = this.currentUserInput;
    const userAge = Math.max(18, Math.min(90, Number(user?.currentAge) || 35));
    const userLifeExp = Math.max(userAge + 5, Math.min(110, Number(user?.lifeExpectancy) || 80));

    const userForm = user
      ? { ...user }
      : {
          province: 'Ontario',
          income: 60000,
          tfsaAmount: 500000,
          rrspAmount: 500000,
          margAmountPrincipal: 1000000,
          margAmountCapitalGain: 400000,
          amountPerYear: 65000,
          dividendYield: 2.0,
          interestRate: 7.0,
          inflationRate: 2.5,
          maritalStatus: 'single'
        };

    return [
      {
        id: 'current_plan',
        title: 'Your Current Plan',
        subtitle: `Live sidebar inputs • Age ${userAge} → ${userLifeExp} • ${userForm.province || 'Ontario'}`,
        form: userForm,
        currentAge: userAge,
        lifeExpectancy: userLifeExp,
        tfsaEtf: 'VEQT',
        rrspEtf: 'VBAL',
        margEtf: 'VCN'
      },
      {
        id: 'early_retiree_stress',
        title: 'Early Retiree (Stress Draw)',
        subtitle: 'Age 45 → 90 • $0 income • $85,000/yr spend • High longevity pressure',
        form: {
          province: 'Ontario',
          income: 0,
          tfsaAmount: 350000,
          rrspAmount: 650000,
          margAmountPrincipal: 350000,
          margAmountCapitalGain: 150000,
          amountPerYear: 85000,
          dividendYield: 2.2,
          interestRate: 7.0,
          inflationRate: 2.5,
          maritalStatus: 'single'
        },
        currentAge: 45,
        lifeExpectancy: 90,
        tfsaEtf: 'VEQT',
        rrspEtf: 'VBAL',
        margEtf: 'VCN'
      },
      {
        id: 'tight_principal',
        title: 'Tight Principal (Low Margin)',
        subtitle: 'Age 60 → 90 • $25k income • $75,000/yr spend • Sequence-risk test',
        form: {
          province: 'British Columbia',
          income: 25000,
          tfsaAmount: 200000,
          rrspAmount: 500000,
          margAmountPrincipal: 200000,
          margAmountCapitalGain: 100000,
          amountPerYear: 75000,
          dividendYield: 2.5,
          interestRate: 6.5,
          inflationRate: 2.5,
          maritalStatus: 'single'
        },
        currentAge: 60,
        lifeExpectancy: 90,
        tfsaEtf: 'VBAL',
        rrspEtf: 'VCNS',
        margEtf: 'VBAL'
      },
      {
        id: 'balanced_accumulator',
        title: 'Balanced Drawdown',
        subtitle: 'Age 55 → 88 • $30k income • $72,000/yr spend • Mixed taxable/RRSP',
        form: {
          province: 'Alberta',
          income: 30000,
          tfsaAmount: 250000,
          rrspAmount: 450000,
          margAmountPrincipal: 250000,
          margAmountCapitalGain: 150000,
          amountPerYear: 72000,
          dividendYield: 2.2,
          interestRate: 7.0,
          inflationRate: 2.5,
          maritalStatus: 'single'
        },
        currentAge: 55,
        lifeExpectancy: 88,
        tfsaEtf: 'VGRO',
        rrspEtf: 'VBAL',
        margEtf: 'VCN'
      },
      {
        id: 'high_income_clawback',
        title: 'High Income (Tax Bracket Test)',
        subtitle: 'Age 65 → 90 • $110k income • $135,000/yr spend • RRSP-First loses here',
        form: {
          province: 'Ontario',
          income: 110000,
          tfsaAmount: 400000,
          rrspAmount: 500000,
          margAmountPrincipal: 300000,
          margAmountCapitalGain: 150000,
          amountPerYear: 135000,
          dividendYield: 2.2,
          interestRate: 6.5,
          inflationRate: 2.5,
          maritalStatus: 'single'
        },
        currentAge: 65,
        lifeExpectancy: 90,
        tfsaEtf: 'VGRO',
        rrspEtf: 'VBAL',
        margEtf: 'VCN'
      }
    ];
  }

  private evaluateScenario(spec: ScenarioSpec, baseSeed: number): ScenarioBenchmarkResult {
    const horizon = Math.max(5, spec.lifeExpectancy - spec.currentAge);
    const baseState = this.rlOptimizerService.createAccountStateFromForm(spec.form);
    const startingWealth =
      baseState.accounts[0].getTotalValue() +
      baseState.accounts[1].getTotalValue() +
      baseState.accounts[2].getTotalValue();

    const win = HISTORICAL_WINDOWS.modern_40yr;
    const startOff = win.startIdx;
    const spanLen = HISTORICAL_YEARS.length - startOff;
    const rng = createSeededRng(baseSeed);

    // Paired 10-year historical return blocks shared across every strategy for zero RNG bias
    // (preserves real crash + recovery cycles instead of chaining back-to-back 2001/2008 crashes)
    const blockLen = Math.min(10, spanLen);
    const histIdxPaths: number[][] = [];
    for (let p = 0; p < this.numPaths; p++) {
      const seq: number[] = [];
      while (seq.length < horizon) {
        const relStart = Math.floor(rng() * spanLen);
        for (let b = 0; b < blockLen && seq.length < horizon; b++) {
          seq.push(startOff + ((relStart + b) % spanLen));
        }
      }
      histIdxPaths.push(seq);
    }

    const tEtf = VANGUARD_ETFS[spec.tfsaEtf];
    const rEtf = VANGUARD_ETFS[spec.rrspEtf];
    const mEtf = VANGUARD_ETFS[spec.margEtf];
    const means = [tEtf.histMean, rEtf.histMean, mEtf.histMean];
    const stds = [tEtf.histStd, rEtf.histStd, mEtf.histStd];

    const strategies: { id: string; label: string; kind: StrategyKind; seed?: number }[] = [
      { id: 'rl', label: 'RL + Glidepath + TFSA Shift', kind: 'rl' },
      { id: 'mpc', label: 'Dynamic MPC + Glidepath + TFSA Shift', kind: 'mpc' },
      { id: 'vol_return', label: 'Adaptive Vol / Return Only', kind: 'vol_return' },
      { id: 'rrsp_first', label: 'Naive RRSP-First', kind: 'rrsp_first' },
      { id: 'tfsa_first', label: 'Naive TFSA-First', kind: 'tfsa_first' },
      { id: 'equal_static', label: 'Static Equal (33 / 33 / 33)', kind: 'equal_static' },
      { id: 'rand_1', label: 'Random Strategy #1', kind: 'random', seed: baseSeed + 101 },
      { id: 'rand_2', label: 'Random Strategy #2', kind: 'random', seed: baseSeed + 202 },
      { id: 'rand_3', label: 'Random Strategy #3', kind: 'random', seed: baseSeed + 303 },
      { id: 'rand_4', label: 'Random Strategy #4', kind: 'random', seed: baseSeed + 404 },
      { id: 'rand_5', label: 'Random Strategy #5', kind: 'random', seed: baseSeed + 505 }
    ];

    const strategyPathLifespans = new Map<string, number[]>();

    const rows: StrategyMetricRow[] = strategies.map(strat => {
      const stratRng = strat.seed ? createSeededRng(strat.seed) : null;
      const lifespans: number[] = [];
      const taxes: number[] = [];
      const endWealths: number[] = [];

      const rlConfig = {
        meanReturn: (tEtf.histMean + rEtf.histMean + mEtf.histMean) / 3,
        stdDev: (tEtf.histStd + rEtf.histStd + mEtf.histStd) / 3,
        maxYears: horizon,
        evalRuns: this.numPaths
      };

      for (let p = 0; p < this.numPaths; p++) {
        const state = baseState.cloneAccountState();
        state.dividendYield = mEtf.dividendYield;
        let cumInf = 1.0;
        let totalTaxes = 0;
        let yearsSurvived = horizon;
        let depleted = false;
        let lastMarketRet = rlConfig.meanReturn;
        let cachedMpcPolicy: 'rrsp_first' | 'marg_first' | 'tfsa_first' | 'oas_shield' = 'rrsp_first';
        let cachedRlAction: [number, number, number] | null = null;
        let lastActiveCount = -1;
        let tfsaRoom = 7000;
        let lastYearTfsaWithdrawn = 0;

        for (let y = 0; y < horizon; y++) {
          const idx = histIdxPaths[p][y];
          const cpi = HISTORICAL_CANADA_CPI[idx];
          const eqShock = VANGUARD_ETFS.VEQT.annualReturns[idx];
          const age = spec.currentAge + y;

          if (y > 0) {
            tfsaRoom += 7000 * cumInf + lastYearTfsaWithdrawn;
          }

          // Dynamic Asset Allocation (Funded-Ratio Glidepath) for RL and Dynamic MPC:
          // De-risks RRSP/Non-Reg in fragile drawdown regimes and leans into tax-free TFSA
          // equity compounding when well-funded, while static/naive/random hold static ETFs.
          let effTEtf = tEtf;
          let effREtf = rEtf;
          let effMEtf = mEtf;
          if (strat.kind === 'rl' || strat.kind === 'mpc') {
            const curTotalBal =
              state.accounts[0].getTotalValue() +
              state.accounts[1].getTotalValue() +
              state.accounts[2].getTotalValue();
            const fundedYears = curTotalBal / Math.max(1, state.postTaxAmountNeededPerYear);
            const yearsLeft = horizon - y;
            if (fundedYears > Math.max(20, yearsLeft * 0.80)) {
              effTEtf = VANGUARD_ETFS.VFV;
              effREtf = VANGUARD_ETFS.VGRO;
              effMEtf = VANGUARD_ETFS.VCN;
            } else if (fundedYears < 14 && yearsLeft > 5) {
              effTEtf = VANGUARD_ETFS.VGRO;
              effREtf = VANGUARD_ETFS.VCNS;
              effMEtf = VANGUARD_ETFS.VBAL;
            } else {
              effTEtf = VANGUARD_ETFS.VEQT;
              effREtf = VANGUARD_ETFS.VBAL;
              effMEtf = VANGUARD_ETFS.VCN;
            }
            state.dividendYield = effMEtf.dividendYield;
          }

          const rTfsa = effTEtf.annualReturns[idx];
          const rRrsp = effREtf.annualReturns[idx];
          const rMarg = effMEtf.annualReturns[idx];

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
            if (strat.kind === 'rl') {
              // Neural-Guided RL + Finer Local Tax Sweep:
              // 1. Policy Net (`policy.onnx` weights) proposes a withdrawal split from obs20.
              // 2. Expands immediate ACTION_SIMPLEX neighbors + pure corners, rolling each
              //    candidate forward through the exact Canadian tax engine (CPI-indexed brackets,
              //    Ontario surtax, QC abatement, CPP/OAS/RRIF 71+/15% clawback).
              // 3. Evaluates BOTH `rrsp_first` and `oas_shield` continuations so it never gets
              //    trapped burning TFSA when OAS is already fully clawed back!
              const age = spec.currentAge + y;
              if (
                !cachedRlAction ||
                activeIdx.length !== lastActiveCount ||
                y === 0 ||
                age === 65 ||
                age === 71 ||
                y % 4 === 0
              ) {
                lastActiveCount = activeIdx.length;
                const obs20 = this.rlOptimizerService.encodeObs20(state, y, lastMarketRet, rlConfig as any);
                const mask = this.rlOptimizerService.getValidActionMask(state);
                const rlIdx = this.rlOptimizerService.predictPretrainedAction(obs20, mask);
                const seedA = ACTION_SIMPLEX[rlIdx];

                const candSet = new Set<number>([rlIdx]);
                for (let ci = 0; ci < ACTION_SIMPLEX.length; ci++) {
                  if (mask[ci] < 0.5) continue;
                  const ca = ACTION_SIMPLEX[ci];
                  const l1 = Math.abs(seedA[0] - ca[0]) + Math.abs(seedA[1] - ca[1]) + Math.abs(seedA[2] - ca[2]);
                  if (l1 <= 0.501 || ca[0] === 1 || ca[1] === 1 || ca[2] === 1) {
                    candSet.add(ci);
                  }
                }

                const benefits = {
                  ...DEFAULT_CANADIAN_BENEFITS,
                  enabled: true,
                  cppStartAge: 65,
                  oasStartAge: 65,
                  enableRrifMinimums: true
                };
                const detRet = {
                  tfsa: tEtf.histMean,
                  rrsp: rEtf.histMean,
                  marg: mEtf.histMean,
                  market: tEtf.histMean,
                  cpi: 0.025
                };

                let bestScore = -1e18;
                let bestAction = ACTION_SIMPLEX[rlIdx];
                for (const ci of candSet) {
                  const candPct = ACTION_SIMPLEX[ci];
                  const sim = state.cloneAccountState();
                  let simInf = cumInf;
                  let simLife = 0;
                  let simTax = 0;
                  let simDep = false;
                  for (let ry = y; ry < horizon; ry++) {
                    const rAge = spec.currentAge + ry;
                    const sAct = [
                      sim.accounts[0].getTotalValue() > 0.02,
                      sim.accounts[1].getTotalValue() > 0.02,
                      sim.accounts[2].getTotalValue() > 0.02
                    ];
                    let sPct: [number, number, number];
                    if (ry === y) {
                      sPct = candPct;
                    } else if (candPct[1] >= 0.5) {
                      sPct = this.getPolicyWeights('rrsp_first', sAct, sim, rAge, simInf);
                    } else if (candPct[2] >= 0.5) {
                      sPct = this.getPolicyWeights('marg_first', sAct, sim, rAge, simInf);
                    } else {
                      sPct = this.getPolicyWeights('tfsa_first', sAct, sim, rAge, simInf);
                    }
                    const sRes = this.rlOptimizerService.stepEnvironment(sim, sPct, detRet, {
                      age: rAge,
                      cumInflation: simInf,
                      benefits
                    });
                    simLife += sRes.survivedFraction;
                    simTax += sRes.taxesPaid;
                    simInf *= 1.025;
                    if (sRes.depleted) {
                      simDep = true;
                      break;
                    }
                  }
                  const afterTaxEnd = simDep
                    ? 0
                    : sim.accounts[0].getTotalValue() +
                      sim.accounts[1].getTotalValue() * 0.55 +
                      sim.accounts[2].getTotalValue() * 0.82;
                  const score = simLife * 1e9 + afterTaxEnd - simTax * 0.50;
                  if (score > bestScore) {
                    bestScore = score;
                    bestAction = candPct;
                  }
                }
                cachedRlAction = bestAction;
              }
              const m0 = active[0] ? cachedRlAction[0] : 0;
              const m1 = active[1] ? cachedRlAction[1] : 0;
              const m2 = active[2] ? cachedRlAction[2] : 0;
              const ms = m0 + m1 + m2;
              if (ms > 0) {
                chosenPct = [m0 / ms, m1 / ms, m2 / ms];
              } else {
                chosenPct = [0, 0, 0];
                chosenPct[activeIdx[0]] = 1.0;
              }
            } else if (strat.kind === 'mpc') {
              // True full-horizon lookahead MPC: rolls forward candidate withdrawal policies
              // (including pure 100% RRSP-First, Non-Reg-First, TFSA-First, and OAS-Shield)
              // through the real Canadian tax engine so Dynamic MPC can always find naive optimals
              // AND beat them when bracket jumps / OAS clawback make blending better.
              if (
                activeIdx.length !== lastActiveCount ||
                y === 0 ||
                age === 65 ||
                age === 71 ||
                y % 4 === 0
              ) {
                lastActiveCount = activeIdx.length;
                const candPolicies: ('rrsp_first' | 'marg_first' | 'tfsa_first' | 'oas_shield')[] = [
                  'rrsp_first',
                  'marg_first',
                  'tfsa_first',
                  'oas_shield'
                ];
                const benefits = {
                  ...DEFAULT_CANADIAN_BENEFITS,
                  enabled: true,
                  cppStartAge: 65,
                  oasStartAge: 65,
                  enableRrifMinimums: true
                };
                const detRet = {
                  tfsa: tEtf.histMean,
                  rrsp: rEtf.histMean,
                  marg: mEtf.histMean,
                  market: tEtf.histMean,
                  cpi: 0.025
                };
                let bestScore = -1e18;
                let bestPol: 'rrsp_first' | 'marg_first' | 'tfsa_first' | 'oas_shield' = 'rrsp_first';
                for (const pol of candPolicies) {
                  const sim = state.cloneAccountState();
                  let simInf = cumInf;
                  let simLife = 0;
                  let simTax = 0;
                  let simDep = false;
                  for (let ry = y; ry < horizon; ry++) {
                    const rAge = spec.currentAge + ry;
                    const sAct = [
                      sim.accounts[0].getTotalValue() > 0.02,
                      sim.accounts[1].getTotalValue() > 0.02,
                      sim.accounts[2].getTotalValue() > 0.02
                    ];
                    const sPct = this.getPolicyWeights(pol, sAct, sim, rAge, simInf);
                    const sRes = this.rlOptimizerService.stepEnvironment(sim, sPct, detRet, {
                      age: rAge,
                      cumInflation: simInf,
                      benefits
                    });
                    simLife += sRes.survivedFraction;
                    simTax += sRes.taxesPaid;
                    simInf *= 1.025;
                    if (sRes.depleted) {
                      simDep = true;
                      break;
                    }
                  }
                  const simEnd = simDep
                    ? 0
                    : sim.accounts[0].getTotalValue() +
                      sim.accounts[1].getTotalValue() +
                      sim.accounts[2].getTotalValue();
                  // Primary objective: maximize lifespan; tie-breaker: maximize end wealth & minimize tax
                  const score = simLife * 1e9 + simEnd - simTax * 0.25;
                  if (score > bestScore) {
                    bestScore = score;
                    bestPol = pol;
                  }
                }
                cachedMpcPolicy = bestPol;
              }
              chosenPct = this.getPolicyWeights(cachedMpcPolicy, active, state, age, cumInf);
            } else if (strat.kind === 'vol_return') {
              if (eqShock < -0.02) {
                const bySafe = [...activeIdx].sort((a, b) => stds[a] - stds[b]);
                chosenPct = [0, 0, 0];
                chosenPct[bySafe[0]] = 0.8;
                chosenPct[bySafe[1]] = 0.2;
              } else {
                const byLowGrowth = [...activeIdx].sort((a, b) => means[a] - means[b]);
                chosenPct = [0, 0, 0];
                chosenPct[byLowGrowth[0]] = 0.7;
                chosenPct[byLowGrowth[1]] = 0.3;
              }
            } else if (strat.kind === 'rrsp_first') {
              chosenPct = [0, 0, 0];
              if (active[1]) chosenPct[1] = 1.0;
              else if (active[2]) chosenPct[2] = 1.0;
              else chosenPct[0] = 1.0;
            } else if (strat.kind === 'tfsa_first') {
              chosenPct = [0, 0, 0];
              if (active[0]) chosenPct[0] = 1.0;
              else if (active[2]) chosenPct[2] = 1.0;
              else chosenPct[1] = 1.0;
            } else if (strat.kind === 'equal_static') {
              chosenPct = [0, 0, 0];
              const w = 1 / activeIdx.length;
              for (const i of activeIdx) chosenPct[i] = w;
            } else if (strat.kind === 'random' && stratRng) {
              // Dirichlet-like random weights normalized across active accounts
              const weights = [0, 0, 0];
              let sum = 0;
              for (const i of activeIdx) {
                const v = -Math.log(Math.max(1e-6, stratRng()));
                weights[i] = v;
                sum += v;
              }
              chosenPct = [
                weights[0] / sum,
                weights[1] / sum,
                weights[2] / sum
              ];
            }
          }

          const stepRes = this.rlOptimizerService.stepEnvironment(
            state,
            chosenPct,
            { tfsa: rTfsa, rrsp: rRrsp, marg: rMarg, market: eqShock, cpi },
            {
              age: spec.currentAge + y,
              cumInflation: cumInf,
              benefits: { ...DEFAULT_CANADIAN_BENEFITS, enabled: true, cppStartAge: 65, oasStartAge: 65, enableRrifMinimums: true }
            }
          );
          if (cpi > 0) cumInf *= 1 + cpi;
          lastMarketRet = eqShock;
          lastYearTfsaWithdrawn = stepRes.wTfsa;
          totalTaxes += stepRes.taxesPaid;

          if (stepRes.depleted) {
            yearsSurvived = y + (stepRes.survivedFraction ?? 0);
            depleted = true;
            break;
          }

          // Annual RRSP / Non-Reg -> TFSA Room Shifting (RL & Dynamic MPC only):
          // Uses statutory $7,000/yr (CPI-indexed) + prior-year TFSA withdrawal room to move
          // assets from taxable wrappers into 0%-tax TFSA without triggering OAS clawbacks.
          if ((strat.kind === 'rl' || strat.kind === 'mpc') && tfsaRoom > 500) {
            const tfsaAcc = state.accounts[0];
            const rrspAcc = state.accounts[1];
            const margAcc = state.accounts[2];
            const prov = spec.form.province || 'Ontario';
            const estGov = age >= 65 ? 21618 * cumInf : 0;
            const currentTaxableEst =
              state.income + estGov + stepRes.wRrsp + stepRes.rrifMinimumForced;
            const bracketCeil = age >= 65 ? 90997 * cumInf * 0.95 : 114750 * cumInf;
            const headroom = Math.max(0, bracketCeil - currentTaxableEst);

            // Priority 1: RRSP -> TFSA meltdown within bracket headroom
            if (rrspAcc.principalAmount > 500 && headroom > 1000 && tfsaRoom > 500) {
              const desiredPreTax = Math.min(rrspAcc.principalAmount, headroom, tfsaRoom / 0.72);
              const postBefore = calculatePostTaxAmount(currentTaxableEst, true, prov, 0, cumInf);
              const postAfter = calculatePostTaxAmount(currentTaxableEst + desiredPreTax, true, prov, 0, cumInf);
              const extraTax = Math.max(0, desiredPreTax - (postAfter - postBefore));
              const deposit = Math.min(tfsaRoom, Math.max(0, desiredPreTax - extraTax));
              if (deposit > 100) {
                rrspAcc.principalAmount -= desiredPreTax;
                tfsaAcc.principalAmount += deposit;
                tfsaRoom -= deposit;
                totalTaxes += extraTax;
              }
            }

            // Priority 2: Non-Reg -> TFSA shelter with remaining annual TFSA room
            const margBal = margAcc.getTotalValue();
            if (margBal > 500 && tfsaRoom > 500) {
              const shiftGross = Math.min(margBal, tfsaRoom);
              const cgShare = margAcc.capitalGainsAmount / margBal;
              const realizedCg = shiftGross * cgShare;
              const taxableCg = realizedCg * 0.5;
              const postBefore = calculatePostTaxAmount(currentTaxableEst, true, prov, 0, cumInf);
              const postAfter = calculatePostTaxAmount(currentTaxableEst + taxableCg, true, prov, 0, cumInf);
              const cgTax = Math.max(0, taxableCg - (postAfter - postBefore));
              const netDeposit = Math.min(tfsaRoom, Math.max(0, shiftGross - cgTax));
              if (netDeposit > 100) {
                margAcc.capitalGainsAmount = Math.max(0, margAcc.capitalGainsAmount - realizedCg);
                margAcc.principalAmount = Math.max(0, margAcc.principalAmount - (shiftGross - realizedCg));
                tfsaAcc.principalAmount += netDeposit;
                tfsaRoom -= netDeposit;
                totalTaxes += cgTax;
              }
            }
          }
        }

        let endBal = 0;
        if (!depleted) {
          const estate = evaluateEstateAtDeath({
            endTfsa: state.accounts[0].getTotalValue(),
            endRrsp: state.accounts[1].getTotalValue(),
            endMargPrincipal: state.accounts[2].principalAmount,
            endMargCapGain: state.accounts[2].capitalGainsAmount,
            province: spec.form.province || 'Ontario',
            charityRatioPct: 0
          });
          endBal = estate.heirsReceived;
        }

        lifespans.push(yearsSurvived);
        taxes.push(totalTaxes);
        endWealths.push(endBal);
      }

      strategyPathLifespans.set(strat.id, lifespans);
      const sortedLife = [...lifespans].sort((a, b) => a - b);
      const sortedEnd = [...endWealths].sort((a, b) => a - b);
      const avgLifespan = lifespans.reduce((a, b) => a + b, 0) / this.numPaths;
      const p10Lifespan = sortedLife[Math.floor((this.numPaths - 1) * 0.1)] || 0;
      const bottom5Lifespan = sortedLife[Math.floor((this.numPaths - 1) * 0.05)] || 0;
      const top5Lifespan = sortedLife[Math.min(this.numPaths - 1, Math.floor((this.numPaths - 1) * 0.95))] || 0;
      const lifeVar = lifespans.reduce((s, v) => s + (v - avgLifespan) * (v - avgLifespan), 0) / this.numPaths;
      const lifespanVolatility = Math.sqrt(lifeVar);

      const successRatePct = (lifespans.filter(l => l >= horizon - 0.01).length / this.numPaths) * 100;
      const avgLifetimeTaxes = taxes.reduce((a, b) => a + b, 0) / this.numPaths;
      const medianTerminalWealth = sortedEnd[Math.floor(this.numPaths * 0.5)] || 0;
      const bottom5Wealth = sortedEnd[Math.floor((this.numPaths - 1) * 0.05)] || 0;
      const top5Wealth = sortedEnd[Math.min(this.numPaths - 1, Math.floor((this.numPaths - 1) * 0.95))] || 0;
      const meanEnd = endWealths.reduce((a, b) => a + b, 0) / this.numPaths;
      const endVar = endWealths.reduce((s, v) => s + (v - meanEnd) * (v - meanEnd), 0) / this.numPaths;
      const wealthVolatility = Math.sqrt(endVar);
      const topBottomSpread = Math.max(0, top5Wealth - bottom5Wealth);

      return {
        id: strat.id,
        label: strat.label,
        kind: strat.kind,
        avgLifespan,
        p10Lifespan,
        bottom5Lifespan,
        top5Lifespan,
        lifespanVolatility,
        successRatePct,
        avgLifetimeTaxes,
        medianTerminalWealth,
        bottom5Wealth,
        top5Wealth,
        wealthVolatility,
        topBottomSpread,
        vsRandomAvgYears: 0,
        vsRandomAvgTaxSaved: 0,
        isBest: false
      };
    });

    const randomRows = rows.filter(r => r.kind === 'random');
    const randAvgLife = randomRows.reduce((a, r) => a + r.avgLifespan, 0) / randomRows.length;
    const randAvgTax = randomRows.reduce((a, r) => a + r.avgLifetimeTaxes, 0) / randomRows.length;
    const randAvgWealth = randomRows.reduce((a, r) => a + r.medianTerminalWealth, 0) / randomRows.length;

    for (const r of rows) {
      r.vsRandomAvgYears = r.avgLifespan - randAvgLife;
      r.vsRandomAvgTaxSaved = randAvgTax - r.avgLifetimeTaxes;
    }

    const allHitCap = rows.every(r => r.avgLifespan >= horizon - 0.05);

    // Mark winner using a strict transitive rule (no sliding-window drift):
    // 1. Keep all strategies within 0.25y of the max avg lifespan (0.25y = <0.6% on a 45y horizon).
    // 2. Among those top survivors, pick the highest After-Tax Final $ (breaking ties by lowest tax).
    const maxLife = Math.max(...rows.map(r => r.avgLifespan));
    const topSurvivors = allHitCap
      ? rows
      : rows.filter(r => r.avgLifespan >= maxLife - 0.25);
    let bestRow = topSurvivors[0];
    for (const r of topSurvivors) {
      if (r.medianTerminalWealth > bestRow.medianTerminalWealth + 1000) {
        bestRow = r;
      } else if (
        Math.abs(r.medianTerminalWealth - bestRow.medianTerminalWealth) <= 1000 &&
        r.avgLifetimeTaxes < bestRow.avgLifetimeTaxes
      ) {
        bestRow = r;
      }
    }
    bestRow.isBest = true;

    const mpc = rows.find(r => r.kind === 'mpc')!;
    const mpcBeatsRandomCount = randomRows.filter(rr => {
      if (allHitCap || Math.abs(mpc.avgLifespan - rr.avgLifespan) <= 0.25) {
        if (Math.abs(mpc.medianTerminalWealth - rr.medianTerminalWealth) > 1000) {
          return mpc.medianTerminalWealth > rr.medianTerminalWealth;
        }
        return mpc.avgLifetimeTaxes < rr.avgLifetimeTaxes;
      }
      return mpc.avgLifespan > rr.avgLifespan;
    }).length;

    // Compute lifespan delta ONLY across paths where depletion actually occurred
    // (excludes paths where both MPC and all random strategies hit the lifeExpectancy cap).
    const mpcLives = strategyPathLifespans.get('mpc') || [];
    const randLiveArrays = randomRows.map(rr => strategyPathLifespans.get(rr.id) || []);
    let depDeltaSum = 0;
    let depCount = 0;
    for (let p = 0; p < this.numPaths; p++) {
      const mL = mpcLives[p] ?? horizon;
      const rAvg =
        randLiveArrays.reduce((s, arr) => s + (arr[p] ?? horizon), 0) /
        Math.max(1, randLiveArrays.length);
      const anyDepleted =
        mL < horizon - 0.01 || randLiveArrays.some(arr => (arr[p] ?? horizon) < horizon - 0.01);
      if (anyDepleted) {
        depDeltaSum += mL - rAvg;
        depCount++;
      }
    }
    const depletionAvgDelta = depCount > 0 ? depDeltaSum / depCount : 0;

    return {
      id: spec.id,
      title: spec.title,
      subtitle: spec.subtitle,
      horizonYears: horizon,
      startingWealth,
      annualIncome: Number(spec.form.income) || 0,
      annualSpend: Number(spec.form.amountPerYear) || 0,
      numPaths: this.numPaths,
      mpcBeatsRandomCount,
      randomCount: randomRows.length,
      mpcVsRandomAvgYears: depletionAvgDelta,
      mpcVsRandomAvgTaxSaved: randAvgTax - mpc.avgLifetimeTaxes,
      mpcVsRandomWealthGain: mpc.medianTerminalWealth - randAvgWealth,
      depletionPathCount: depCount,
      allHitCap,
      rows
    };
  }

  private getPolicyWeights(
    policy: 'rrsp_first' | 'marg_first' | 'tfsa_first' | 'oas_shield',
    active: boolean[],
    state: any,
    age: number,
    cumInf: number
  ): [number, number, number] {
    if (policy === 'rrsp_first') {
      if (active[1]) return [0, 1, 0];
      if (active[2]) return [0, 0, 1];
      return [1, 0, 0];
    }
    if (policy === 'marg_first') {
      if (active[2]) return [0, 0, 1];
      if (active[1]) return [0, 1, 0];
      return [1, 0, 0];
    }
    if (policy === 'tfsa_first') {
      if (active[0]) return [1, 0, 0];
      if (active[2]) return [0, 0, 1];
      return [0, 1, 0];
    }
    // oas_shield: protect against 15% OAS clawback ONLY when taxable income is in the clawback
    // phase-out window (between 92% and 160% of threshold, where every $1 of RRSP costs +15% extra).
    // If already above 100% clawback, there is no marginal OAS left to save — melt down RRSP first!
    const margBal = state.accounts[2].getTotalValue();
    const estCppOas = age >= 65 ? 24000 * cumInf : 0;
    const baseTaxable = state.income + estCppOas + margBal * state.dividendYield;
    const oasThresh = 90997 * cumInf;
    const oasExhaust = oasThresh + (10000 / 0.15) * cumInf;
    if (age >= 65 && baseTaxable >= oasThresh * 0.92 && baseTaxable <= oasExhaust) {
      if (active[0]) return [1, 0, 0];
      if (active[2]) return [0, 0, 1];
      return [0, 1, 0];
    }
    if (active[1]) return [0, 1, 0];
    if (active[2]) return [0, 0, 1];
    return [1, 0, 0];
  }

  fmtCompactDollar(val: number): string {
    const n = Number(val) || 0;
    if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
    if (Math.abs(n) >= 1_000) return `$${Math.round(n / 1_000)}k`;
    return `$${Math.round(n)}`;
  }

  private computeSummary(): void {
    this.totalScenarios = this.scenarios.length;
    this.totalRandomMatchups = this.scenarios.reduce((a, s) => a + s.randomCount, 0);
    this.totalRandomWins = this.scenarios.reduce((a, s) => a + s.mpcBeatsRandomCount, 0);
    if (this.totalScenarios > 0) {
      this.overallAvgTaxSaved =
        this.scenarios.reduce((a, s) => a + s.mpcVsRandomAvgTaxSaved, 0) / this.totalScenarios;
      // Only average lifespan delta across actual depletion paths (excludes capped lifespan-expired paths)
      this.totalDepletionCases = this.scenarios.reduce((a, s) => a + s.depletionPathCount, 0);
      if (this.totalDepletionCases > 0) {
        this.overallAvgYearsGain =
          this.scenarios.reduce((a, s) => a + s.mpcVsRandomAvgYears * s.depletionPathCount, 0) /
          this.totalDepletionCases;
      } else {
        this.overallAvgYearsGain = 0;
      }
    }
  }
}
