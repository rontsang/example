import { Component, Input, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { Chart, registerables } from 'chart.js';
import { SharedDataService } from '../services/SharedDataService';
import { SharedService, GoalLineItem, DEFAULT_GOAL_LINES } from '../services/SharedService';
import { predictJointRlAction } from '../services/pretrained-joint-rl-weights';
import { RunHistoryService, SavedOptimizationRun, SimulationInputLog, SimulationOutputLog } from '../services/run-history.service';
import { ScenarioService } from '../services/scenario.service';
import {
  RlOptimizerService,
  RlEvaluationResult,
  TrainingProgress,
  PathScenarioType,
  PathComparison,
  YearlyUseStep,
  StrategyRecommendation,
  TargetGoalPlan,
  SafetyFloorRule,
  TargetGoalResult,
  LegacyEstatePlan,
  LegacyEstateResult
} from '../services/rl-optimizer.service';
import {
  HISTORICAL_WINDOWS,
  HistoricalWindowId,
  VANGUARD_ETFS,
  VANGUARD_TICKER_LIST,
  VanguardTicker
} from '../services/vanguard-etfs';
import {
  CanadianBenefitsConfig,
  DEFAULT_CANADIAN_BENEFITS,
  evaluateEstateAtDeath
} from '../services/canadian-retirement-rules';
import {
  CppOasOptimizationResult,
  CoupleSplitResult,
  MaxSafeSpendResult,
  SdpResult,
  LifeEvent,
  UnifiedOptimizerResult,
  optimizeUnifiedStrategy,
  SafetySliderProfile,
  FluidPreviewBands,
  mapSafetySliderToProfile,
  predictFluidSafetyCurve,
  evaluateCoupleIncomeSplitting,
  optimizeCppOasTiming,
  solveBackwardInductionSdp,
  solveMaxSafeSpend,
  toRealDollars
} from '../services/north-runway-engines';

Chart.register(...registerables);

export interface CombinedAnnualRow {
  year: number;
  marketReturnPct: number;
  rl?: YearlyUseStep;
  mpc?: YearlyUseStep;
  det?: YearlyUseStep;
}

@Component({
  selector: 'app-rl-optimizer',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './rl-optimizer.component.html',
  styleUrl: './rl-optimizer.component.css'
})
export class RlOptimizerComponent implements OnInit, OnDestroy {
  private subscription?: Subscription;
  inputData: any = null;

  interestRatePct: number = 6;
  volatilityPct: number = 12;
  evalRuns: number = 100;
  currentAge: number = 35;
  lifeExpectancy: number = 80;
  targetYears: number = 45;
  readonly currentCalendarYear: number = new Date().getFullYear();
  targetFutureAmount: number = 3000000;
  targetEndYear: number = new Date().getFullYear() + 5;
  protectPrincipalP10: boolean = true;
  plottedFloorPasses: boolean = true;
  plottedFloorRatioPct: number = 100;
  xAxisMaxAge: number | null = null;
  readonly tailWorstOptions: { pct: number; label: string; z: number }[] = [
    { pct: 0.1, label: '0.1%', z: 3.09 },
    { pct: 1, label: '1%', z: 2.33 },
    { pct: 2.5, label: '2.5%', z: 1.96 },
    { pct: 5, label: '5%', z: 1.645 },
    { pct: 10, label: '10%', z: 1.28 },
    { pct: 25, label: '25%', z: 0.674 }
  ];
  tailWorstIdx: number = 2;
  mcRefiningActive = false;
  mcRefiningCount = 0;
  private mcRefineSeq = 0;
  liveGoalHitPct: number | null = null;
  liveBrokePct: number | null = null;
  liveLegacyVal: number | null = null;
  private readonly XAXIS_ZOOM_STORAGE_KEY = 'northrunway_xaxis_max_age_v1';
  jointRlRec: { withdrawalOrder: string; equityPct: number; bondPct: number } | null = null;
  plottedFloorMin: number = 0;
  safetyFloorAmount: number = 2000000;
  safetyFloorWorstPct: number = 10;
  extraSafetyRules: SafetyFloorRule[] = [];
  enableCanadianBenefits: boolean = true;
  cppStartAge: number = 65;
  oasStartAge: number = 65;
  goalResult: TargetGoalResult | null = null;
  charityRatioPct: number = 30;
  legacyResult: LegacyEstateResult | null = null; enableAnnualGifting: boolean = false; annualGiftAmount: number = 25000; enableEstateFreeze: boolean = false; estateFreezeAge: number = 55; burndownBackToWork: boolean = false; noBtwResult: RlEvaluationResult | null = null; noBtwLoading: boolean = false; private noBtwKey: string = '';

  // Clean Progressive-Disclosure UI State
  activeSection: 'summary' | 'goal' | 'legacy' | 'details' = 'summary';
  showAdvancedControls: boolean = false;
  dollarMode: 'real' | 'nominal' = 'real';
  safetyMode: 'standard' | 'conservative' = 'standard';
  showAllTestedStrategies: boolean = false;
  showRunHistory: boolean = false;
  savedRuns: SavedOptimizationRun[] = [];
  bestSavedRun: SavedOptimizationRun | null = null;
  maxSafeSpendResult: MaxSafeSpendResult | null = null;
  cppOasResult: CppOasOptimizationResult | null = null;
  coupleSplitResult: CoupleSplitResult | null = null;
  sdpResult: SdpResult | null = null;
  unifiedResult: UnifiedOptimizerResult | null = null;
  private userOverrodeBenefits: boolean = false;
  spendingRuleOverride: 'auto' | 'guyton_klinger' | 'crash_trim_10' | 'rigid' = 'auto';
  safetySliderVal: number = 50;
  safetySliderActive: boolean = false;
  safetyProfile: SafetySliderProfile = mapSafetySliderToProfile(50);
  fluidSyncState: 'exact' | 'preview' | 'refining' = 'exact';
  outputTab: 'networth' | 'burndown' | 'allocation' | 'frontier' | 'log' = 'networth';
  pinnedBaselineId: string | null = null;
  expandedLogId: string | null = null;
  logTagDraft: string = '';
  logFilterText: string = '';
  private lastRunDurationMs: number = 0;
  safetyFrontierChart: any = null;
  frontierXMetric: 'curves' | 'dd' | 'p10' = 'curves';
  accountBurndownChart: any = null;
  showHeatmap: boolean = true;
  showLines: boolean = true;
  get chartVisualMode(): 'lines' | 'heatmap' { return this.showHeatmap ? 'heatmap' : 'lines'; }
  chartSettingsOpen = false;
  private chartSettingsHoverTimer: any = null;
  goalLines: GoalLineItem[] = DEFAULT_GOAL_LINES.map(g => ({ ...g }));
  private currentDisplayedBands: FluidPreviewBands | null = null;
  private morphRafId: number | null = null;
  private sliderDebounceTimer: any = null;
  private sliderRefineSeq: number = 0;
  bellCurveFillPath: string = "";
  bellCurveStrokePath: string = "";
  bellGradPeakPct: string = "50%";
  bellGradLeftBluePct: string = "25%";
  bellGradRightBluePct: string = "75%";
  bellGradTailLeftPct: string = "8%";
  bellGradTailRightPct: string = "92%";
  bellCurveMarkers: { dotX: number; dotY: number; labelX: number; pctX: number; key: "btm01" | "btm1" | "bottom5" | "bottom10" | "median" | "top10" | "top5"; pct: string; color: string }[] = [];

  private computeDynamicBellCurve(raw: { btm01: number; btm1: number; bottom5: number; bottom10: number; median: number; top10: number; top5: number }): void {
    const baseY = 54;
    const minX = 14;
    const maxX = 626;
    const selTail = this.activeTailOption;

    // Always match the active TAIL slider setting (never show 0.1% if Tail is set to 1%, etc.)
    const allStops: { key: "btm01" | "btm1" | "bottom5" | "bottom10" | "median" | "top10" | "top5"; pctNum: number; pct: string; z: number; color: string }[] = [
      { key: "btm01",    pctNum: 0.1,  pct: "0.1%",  z: -3.09, color: "#fb7185" },
      { key: "btm1",     pctNum: 1.0,  pct: "1%",    z: -2.33, color: "#f87171" },
      { key: "bottom5",  pctNum: 2.5,  pct: "2.5%",  z: -1.96, color: "#fb923c" },
      { key: "bottom10", pctNum: 10.0, pct: "10%",   z: -1.28, color: "#38bdf8" },
      { key: "median",   pctNum: 50.0, pct: "50%",   z:  0.00, color: "#fde047" },
      { key: "top10",    pctNum: 90.0, pct: "90%",   z:  1.28, color: "#60a5fa" },
      { key: "top5",     pctNum: 97.5, pct: "97.5%", z:  1.96, color: "#93c5fd" }
    ];
    const activeStops = allStops.filter(s => s.pctNum >= 50 || s.pctNum >= selTail.pct - 0.001);

    // Fixed global log-dollar axis across the full horizon for true left->right growth & widening,
    // with the gradient dynamically centered on peakX so the 50% median peak is ALWAYS gold!
    const med = Math.max(1000, raw.median || 1000);
    const lo10 = Math.max(1000, Math.min(med, raw.bottom10 || med));
    const hi90 = Math.max(med, raw.top10 || med);
    const lo025 = Math.max(1000, Math.min(lo10, raw.bottom5 || lo10));
    const hi975 = Math.max(hi90, raw.top5 || hi90);

    let globalMin = lo025;
    let globalMax = hi975;
    if (this.lastDensitySeries && this.lastDensitySeries.p50.length > 1) {
      const ds = this.lastDensitySeries;
      let gLo = Infinity;
      let gHi = 0;
      for (let i = 0; i < ds.p50.length; i++) {
        const m = Math.max(1000, ds.p50[i] || 1000);
        const lo = Math.max(1000, ds.q025[i] || m * 0.5);
        const hi = Math.max(m, ds.q975[i] || m * 1.1);
        if (lo < gLo) gLo = lo;
        if (hi > gHi) gHi = hi;
      }
      if (Number.isFinite(gLo) && gHi > gLo) {
        globalMin = gLo * 0.85;
        globalMax = gHi * 1.12;
      }
    }
    const logMin = Math.log(Math.max(1000, globalMin));
    const logMax = Math.log(Math.max(globalMin * 1.2, globalMax));
    const logSpan = Math.max(0.15, logMax - logMin);
    const xOf = (v: number) => minX + ((Math.log(Math.max(1000, v)) - logMin) / logSpan) * (maxX - minX);

    // Always give the bell generous horizontal breathing room so dots/labels stay readable at every age
    // while still physically widening, flattening, and shifting right as wealth grows!
    const rawSigL = Math.max(0, (xOf(med) - xOf(lo10)) / 1.2816);
    const rawSigR = Math.max(0, (xOf(hi90) - xOf(med)) / 1.2816);
    const spreadRatio = Math.max(0, Math.min(1, Math.log(hi975 / lo025) / logSpan));
    const sigPxL = Math.max(46, Math.min(110, 46 + rawSigL * 0.72));
    const sigPxR = Math.max(46, Math.min(130, 46 + rawSigR * 0.85));
    // Keep peak safely inside [minX + 2.6*sigPxL, maxX - 2.3*sigPxR] so the full bell fits with zero crowding
    const minPeak = Math.min(310, minX + Math.min(200, sigPxL * 2.5));
    const maxPeak = Math.max(330, maxX - Math.min(180, sigPxR * 2.2));
    const peakX = +Math.max(minPeak, Math.min(maxPeak, 210 + ((Math.log(med) - logMin) / logSpan) * 240)).toFixed(1);
    const amp = +(48 - 14 * spreadRatio).toFixed(2);

    // Always taper smoothly down to the baseline (never hard-clip with a vertical cliff!)
    const leftTailZ = Math.max(selTail.z + 1.0, 3.25);
    const curveLeftX = Math.max(minX, Math.round(peakX - leftTailZ * sigPxL));
    const curveRightX = Math.min(maxX, Math.round(peakX + 3.05 * sigPxR));

    const yAtX = (x: number) => {
      const dx = x - peakX;
      const sig = dx < 0 ? sigPxL : sigPxR;
      const z = dx / sig;
      return +(baseY - amp * Math.exp(-0.5 * z * z)).toFixed(2);
    };

    // Sync gradient stops directly to peakX so the median peak is ALWAYS bright gold
    const pctOfX = (x: number) => `${Math.max(0, Math.min(100, (x / 640) * 100)).toFixed(1)}%`;
    this.bellGradPeakPct = pctOfX(peakX);
    this.bellGradLeftBluePct = pctOfX(peakX - 1.25 * sigPxL);
    this.bellGradRightBluePct = pctOfX(peakX + 1.25 * sigPxR);
    this.bellGradTailLeftPct = pctOfX(Math.max(curveLeftX, peakX - selTail.z * sigPxL));
    this.bellGradTailRightPct = pctOfX(curveRightX);

    const pts: string[] = [];
    for (let x = curveLeftX; x <= curveRightX; x += 4) {
      pts.push(`${x},${yAtX(x)}`);
    }
    if (pts.length >= 2) {
      this.bellCurveStrokePath = `M ${pts[0]} L ${pts.slice(1).join(" L ")}`;
      this.bellCurveFillPath = `M ${curveLeftX},${baseY} L ${pts.join(" L ")} L ${curveRightX},${baseY} Z`;
    }

    const rawMarkers = activeStops.map(m => {
      const sig = m.z < 0 ? sigPxL : sigPxR;
      const dotX = +Math.max(curveLeftX, Math.min(curveRightX, peakX + m.z * sig)).toFixed(1);
      return {
        dotX,
        dotY: yAtX(dotX),
        labelX: dotX,
        pctX: dotX,
        key: m.key,
        pct: m.pct,
        color: m.color
      };
    });
    // Median-anchored two-sided outward solver (docs/bell-curve-design.md Section 3.3)
    // Anchors 50% median at exact dotX and resolves overlaps outward using actual text widths.
    const medIdx = Math.max(0, rawMarkers.findIndex(m => m.key === 'median'));
    const fmtShortBell = (v: number) => {
      const n = Number(v) || 0;
      if (n <= 1) return '$0';
      return n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(2)}M` : `$${Math.round(n / 1_000)}k`;
    };
    const estDolW = (m: any) => fmtShortBell(raw[m.key as keyof typeof raw] || 0).length * 6.5 + 8;
    const estPctW = (m: any) => m.pct.length * 5.6 + 8;
    const solveOutward = (prop: 'labelX' | 'pctX', widthFn: (m: any) => number, loBound: number, hiBound: number) => {
      for (let i = medIdx - 1; i >= 0; i--) {
        const minSep = (widthFn(rawMarkers[i]) + widthFn(rawMarkers[i + 1])) / 2;
        if (rawMarkers[i + 1][prop] - rawMarkers[i][prop] < minSep) {
          rawMarkers[i][prop] = +(rawMarkers[i + 1][prop] - minSep).toFixed(1);
        }
      }
      for (let i = medIdx + 1; i < rawMarkers.length; i++) {
        const minSep = (widthFn(rawMarkers[i - 1]) + widthFn(rawMarkers[i])) / 2;
        if (rawMarkers[i][prop] - rawMarkers[i - 1][prop] < minSep) {
          rawMarkers[i][prop] = +(rawMarkers[i - 1][prop] + minSep).toFixed(1);
        }
      }
      if (rawMarkers.length && rawMarkers[0][prop] < loBound) {
        rawMarkers[0][prop] = loBound;
        for (let i = 1; i < rawMarkers.length; i++) {
          const minSep = (widthFn(rawMarkers[i - 1]) + widthFn(rawMarkers[i])) / 2;
          if (rawMarkers[i][prop] - rawMarkers[i - 1][prop] < minSep) {
            rawMarkers[i][prop] = +(rawMarkers[i - 1][prop] + minSep).toFixed(1);
          }
        }
      }
      if (rawMarkers.length && rawMarkers[rawMarkers.length - 1][prop] > hiBound) {
        rawMarkers[rawMarkers.length - 1][prop] = hiBound;
        for (let i = rawMarkers.length - 2; i >= 0; i--) {
          const minSep = (widthFn(rawMarkers[i]) + widthFn(rawMarkers[i + 1])) / 2;
          if (rawMarkers[i + 1][prop] - rawMarkers[i][prop] < minSep) {
            rawMarkers[i][prop] = +(rawMarkers[i + 1][prop] - minSep).toFixed(1);
          }
        }
      }
    };
    solveOutward('labelX', estDolW, 30, 610);
    solveOutward('pctX', estPctW, 22, 618);
    this.bellCurveMarkers = rawMarkers;
  }
  get hoveredAnnualCalendar(): number {
    const baseYear = new Date().getFullYear();
    const age = this.hoveredAnnualReadout?.age ?? this.currentAge;
    return baseYear + Math.max(0, Math.round(age - (Number(this.currentAge) || 35)));
  }

  get hoveredYearCalendar(): number {
    const baseYear = new Date().getFullYear();
    const age = this.hoveredYearReadout?.age ?? this.currentAge;
    return baseYear + Math.max(0, Math.round(age - (Number(this.currentAge) || 35)));
  }

  hoveredYearReadout: { age: number; median: string; top10: string; bottom10: string; top5: string; bottom5: string; btm1: string; btm01: string; hold: string; draw: string; holdingsBar: { label: string; ticker: string; pct: number; color: string }[] } | null = null;
  hoveredAnnualReadout: {
    age: number;
    income: string;
    div: string;
    tfsa: string;
    rrsp: string;
    marg: string;
    taxes: string;
    total: string;
    afterTax: string;
    afterTaxNote?: string;
    reinvested?: string;
    isRrifForced?: boolean;
    taxBreakdown: {
      incomeBase: string;
      govBenefits: string;
      rrspTaxable: string;
      taxableCapGains: string;
      grossedUpDiv: string;
      taxableIncome: string;
      incomeTax: string;
      oasClawback: string;
      oasClawbackNum: number;
      totalTax: string;
      effectiveRate: string;
    };
  } | null = null;
  private lastAnnualSeries: {
    ages: number[];
    income: number[];
    div: number[];
    tfsa: number[];
    rrsp: number[];
    marg: number[];
    taxes: number[];
    rawBreakdown: {
      incomeBase: number;
      govBenefits: number;
      rrspTaxable: number;
      taxableCapGains: number;
      grossedUpDiv: number;
      taxableIncome: number;
      incomeTax: number;
      oasClawback: number;
      totalTax: number;
    }[];
  } | null = null;
  private lastDensitySeries: { p50: number[]; q90: number[]; q10: number[]; q975: number[]; q025: number[] } | null = null;

  @Input() set requestedSection(val: 'summary' | 'goal' | 'legacy' | 'details' | undefined) {
    if (val && val !== this.activeSection) {
      this.setActiveSection(val);
    }
  }

  // Real Historical Vanguard ETF Mode (default) vs Custom Assumptions
  assetLocationMode: 'vanguard_etf' | 'uniform' | 'custom' = 'vanguard_etf';
  historicalWindow: HistoricalWindowId = 'modern_40yr';
  historicalWindowList = Object.values(HISTORICAL_WINDOWS);
  vanguardTickers = VANGUARD_TICKER_LIST;
  vanguardCatalog = VANGUARD_ETFS;
  tfsaEtf: VanguardTicker = 'VEQT';
  rrspEtf: VanguardTicker = 'VBAL';
  margEtf: VanguardTicker = 'VCN';

  tfsaMeanPct: number = 8.0;
  tfsaStdPct: number = 16.0;
  rrspMeanPct: number = 4.0;
  rrspStdPct: number = 4.0;
  margMeanPct: number = 6.5;
  margStdPct: number = 12.0;

  selectedPathScenario: PathScenarioType = 'median';
  burndownViewMode: 'density' | 'single' = 'density';
  densityFocusModel: 'rl' | 'mpc' | 'deterministic' | 'all' = 'rl';
  selfRuleActive = false;
  selfRuleRunning = false;
  selfRuleMode: 'waterfall' | 'fixed_pct' = 'waterfall';
  selfRuleOrderKey = 'rrsp,marg,tfsa';
  selfRuleTfsaPct = 0;
  selfRuleRrspPct = 60;
  selfRuleMargPct = 40;
  selfRuleResult: {
    quantiles: { p50: number[]; q90: number[]; q10: number[]; q975: number[]; q025: number[]; q01: number[]; q001: number[] };
    samplePaths: number[][];
    stats: { avgLifespan: number; successRate: number; avgLifetimeTaxes: number; p50End: number; runs: number };
    medianSteps: any[];
  } | null = null;
  densityHorizonMode: 'target' | 'full' = 'target';
  densityYScale: 'linear' | 'logarithmic' = 'logarithmic';
  showSpaghettiPaths: boolean = false;
  selectedAnnualModel: 'rl' | 'mpc' | 'deterministic' = 'rl';
  randomSeed: number = 2026;

  isTraining: boolean = false;
  progressPct: number = 0;
  currentEpisode: number = 0;
  latestAvgLifespan: number = 0;

  result: RlEvaluationResult | null = null;
  pathComparison: PathComparison | null = null;
  annualTableRows: CombinedAnnualRow[] = [];

  burndownChart: any = null;
  annualUseChart: any = null;
  comparisonChart: any = null;
  frontierChart: any = null;

  private readonly RL_STORAGE_KEY = 'nestegg_rl_settings_v1';
  private readonly EVAL_CACHE_KEY = 'northrunway_eval_cache_v10';

  private computeEvalCacheKey(): string {
    try {
      const payload = JSON.stringify({
        in: this.inputData,
        mode: this.assetLocationMode,
        rule: this.spendingRuleOverride,
        sVal: this.safetySliderVal,
        sAct: this.safetySliderActive,
        scen: this.selectedPathScenario,
        incInf: !!this.inputData?.indexIncomeToInflation
      });
      let h = 5381;
      for (let i = 0; i < payload.length; i++) {
        h = ((h << 5) + h) ^ payload.charCodeAt(i);
      }
      return 'ec_' + (h >>> 0).toString(36) + '_' + payload.length;
    } catch {
      return '';
    }
  }

  private loadCachedEval(key: string): any | null {
    if (!key) return null;
    try {
      const raw = localStorage.getItem(this.EVAL_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.key === key && parsed.result) return parsed;
    } catch {}
    return null;
  }

  private saveCachedEval(key: string, res: any): void {
    if (!key || !res) return;
    try {
      const compact: any = { ...res };
      if (compact.densityCloud) {
        compact.densityCloud = { ...compact.densityCloud, rlPaths: undefined, mpcPaths: undefined, detPaths: undefined };
      }
      const entry = {
        key,
        savedAt: Date.now(),
        tfsaEtf: this.tfsaEtf,
        rrspEtf: this.rrspEtf,
        margEtf: this.margEtf,
        unifiedResult: this.unifiedResult,
        goalResult: this.goalResult,
        legacyResult: this.legacyResult,
        result: compact
      };
      localStorage.setItem(this.EVAL_CACHE_KEY, JSON.stringify(entry));
    } catch {}
  }

  constructor(
    private sharedDataService: SharedDataService,
    private sharedService: SharedService,
    private rlOptimizerService: RlOptimizerService,
    private runHistoryService: RunHistoryService,
    private scenarioService: ScenarioService
  ) {
    this.savedRuns = this.runHistoryService.getRuns();
    this.bestSavedRun = this.runHistoryService.getBestRun(this.savedRuns);
    this.pinnedBaselineId = this.runHistoryService.getPinnedBaselineId();
  }

  private loadSavedRlSettings(): void {
    try {
      const savedZoom = localStorage.getItem(this.XAXIS_ZOOM_STORAGE_KEY);
      if (savedZoom !== null && !isNaN(Number(savedZoom)) && Number(savedZoom) > 0) {
        this.xAxisMaxAge = Math.round(Number(savedZoom));
      }
      const savedOutTab = localStorage.getItem('northrunway_output_tab_v1');
      try { const savedBtw = localStorage.getItem('northrunway_burndown_btw_v1'); if (savedBtw === '1' || savedBtw === '0') this.burndownBackToWork = savedBtw === '1'; } catch {}
      try { const rawLp = localStorage.getItem('northrunway_legacy_planning_v1'); if (rawLp) { const lp = JSON.parse(rawLp); if (typeof lp.enableAnnualGifting === 'boolean') this.enableAnnualGifting = lp.enableAnnualGifting; if (Number.isFinite(Number(lp.annualGiftAmount)) && Number(lp.annualGiftAmount) >= 0) this.annualGiftAmount = Math.round(Number(lp.annualGiftAmount)); if (typeof lp.enableEstateFreeze === 'boolean') this.enableEstateFreeze = lp.enableEstateFreeze; if (Number.isFinite(Number(lp.estateFreezeAge)) && Number(lp.estateFreezeAge) >= 18) this.estateFreezeAge = Math.round(Number(lp.estateFreezeAge)); } } catch {}
      if (savedOutTab === 'networth' || savedOutTab === 'burndown' || savedOutTab === 'allocation' || savedOutTab === 'frontier' || savedOutTab === 'log') this.outputTab = savedOutTab;
      const savedHeat = localStorage.getItem('northrunway_show_heatmap_v1');
      const savedLines = localStorage.getItem('northrunway_show_lines_v1');
      if (savedHeat === '0' || savedHeat === '1') this.showHeatmap = savedHeat === '1';
      if (savedLines === '0' || savedLines === '1') this.showLines = savedLines === '1';
      const savedLegMode = localStorage.getItem('northrunway_legacy_mode_v1');
      if (savedLegMode === 'pct' || savedLegMode === 'heirs_fixed' || savedLegMode === 'charity_fixed') this.legacyGiveMode = savedLegMode;
      const savedLegAmt = localStorage.getItem('northrunway_legacy_fixed_amt_v1');
      if (savedLegAmt !== null && !isNaN(Number(savedLegAmt)) && Number(savedLegAmt) >= 0) this.legacyFixedAmount = Math.round(Number(savedLegAmt));
      const savedYScale = localStorage.getItem('northrunway_density_y_scale_v1');
      if (savedYScale === 'linear' || savedYScale === 'logarithmic') this.densityYScale = savedYScale;
      const savedSpendRule = localStorage.getItem('northrunway_spending_rule_v1');
      if (savedSpendRule === 'auto' || savedSpendRule === 'guyton_klinger' || savedSpendRule === 'crash_trim_10' || savedSpendRule === 'rigid') {
        this.spendingRuleOverride = savedSpendRule;
      }
      const savedSafety = localStorage.getItem('northrunway_safety_slider_v1');
      if (savedSafety !== null && !isNaN(Number(savedSafety))) {
        const clamped = Math.max(0, Math.min(100, Math.round(Number(savedSafety))));
        this.safetySliderVal = clamped;
        this.safetyProfile = mapSafetySliderToProfile(clamped);
        this.safetySliderActive = localStorage.getItem('northrunway_safety_slider_active_v1') !== '0';
      }
      const raw = localStorage.getItem(this.RL_STORAGE_KEY);
      if (!raw) return;
      const s = JSON.parse(raw);
      if (s.assetLocationMode) this.assetLocationMode = s.assetLocationMode;
      if (s.historicalWindow && HISTORICAL_WINDOWS[s.historicalWindow as HistoricalWindowId]) {
        this.historicalWindow = s.historicalWindow;
      }
      if (s.tfsaEtf && VANGUARD_ETFS[s.tfsaEtf as VanguardTicker]) this.tfsaEtf = s.tfsaEtf;
      if (s.rrspEtf && VANGUARD_ETFS[s.rrspEtf as VanguardTicker]) this.rrspEtf = s.rrspEtf;
      if (s.margEtf && VANGUARD_ETFS[s.margEtf as VanguardTicker]) this.margEtf = s.margEtf;
      if (typeof s.currentAge === 'number') this.currentAge = s.currentAge;
      if (typeof s.lifeExpectancy === 'number') {
        this.lifeExpectancy = s.lifeExpV2 ? s.lifeExpectancy : 80;
      }
      this.targetYears = Math.max(1, this.lifeExpectancy - this.currentAge);
      if (typeof s.targetFutureAmount === 'number') this.targetFutureAmount = s.targetFutureAmount;
      if (typeof s.targetEndYear === 'number') this.targetEndYear = s.targetEndYear;
      if (typeof s.protectPrincipalP10 === 'boolean') this.protectPrincipalP10 = s.protectPrincipalP10;
      if (typeof s.safetyFloorAmount === 'number') this.safetyFloorAmount = s.safetyFloorAmount;
      if (typeof s.safetyFloorWorstPct === 'number') this.safetyFloorWorstPct = s.safetyFloorWorstPct;
      if (Array.isArray(s.extraSafetyRules)) this.extraSafetyRules = s.extraSafetyRules;
      if (typeof s.enableCanadianBenefits === 'boolean') this.enableCanadianBenefits = s.enableCanadianBenefits;
      if (typeof s.cppStartAge === 'number') this.cppStartAge = s.cppStartAge;
      if (typeof s.oasStartAge === 'number') this.oasStartAge = s.oasStartAge;
      if (typeof s.charityRatioPct === 'number') this.charityRatioPct = s.charityRatioPct;
      if (typeof s.evalRuns === 'number') this.evalRuns = s.evalRuns;
      if (typeof s.interestRatePct === 'number') this.interestRatePct = s.interestRatePct;
      if (typeof s.volatilityPct === 'number') this.volatilityPct = s.volatilityPct;
      if (typeof s.tfsaMeanPct === 'number') this.tfsaMeanPct = s.tfsaMeanPct;
      if (typeof s.tfsaStdPct === 'number') this.tfsaStdPct = s.tfsaStdPct;
      if (typeof s.rrspMeanPct === 'number') this.rrspMeanPct = s.rrspMeanPct;
      if (typeof s.rrspStdPct === 'number') this.rrspStdPct = s.rrspStdPct;
      if (typeof s.margMeanPct === 'number') this.margMeanPct = s.margMeanPct;
      if (typeof s.margStdPct === 'number') this.margStdPct = s.margStdPct;
      // Always default to smooth Density Fan (Median + 95% Band) unless user switches in-session
      this.burndownViewMode = 'density';
      if (typeof s.showSpaghettiPaths === 'boolean') this.showSpaghettiPaths = s.showSpaghettiPaths;
      if (savedHeat !== '0' && savedHeat !== '1' && typeof s.showHeatmap === 'boolean') this.showHeatmap = s.showHeatmap;
      if (savedLines !== '0' && savedLines !== '1' && typeof s.showLines === 'boolean') this.showLines = s.showLines;
      if (s.dollarMode === 'real' || s.dollarMode === 'nominal') this.dollarMode = s.dollarMode;
      if (typeof s.safetySliderVal === 'number') this.safetySliderVal = Math.max(0, Math.min(100, s.safetySliderVal));
      if (typeof s.safetySliderActive === 'boolean') this.safetySliderActive = s.safetySliderActive;
      if (typeof s.tailWorstIdx === 'number') this.tailWorstIdx = Math.max(0, Math.min(this.tailWorstOptions.length - 1, Math.round(s.tailWorstIdx)));
      try { const tw = localStorage.getItem('northrunway_tail_worst_idx_v1'); if (tw !== null && Number.isFinite(Number(tw))) this.tailWorstIdx = Math.max(0, Math.min(this.tailWorstOptions.length - 1, Math.round(Number(tw)))); } catch {}
      if (s.densityFocusModel) this.densityFocusModel = s.densityFocusModel;
      if (s.densityHorizonMode) this.densityHorizonMode = s.densityHorizonMode;
      if (savedYScale !== 'linear' && savedYScale !== 'logarithmic' && (s.densityYScale === 'linear' || s.densityYScale === 'logarithmic')) this.densityYScale = s.densityYScale;
    } catch (e) {
      console.error('Failed to load RL settings from localStorage:', e);
    }
  }

  saveRlSettings(): void {
    // Also persist legacy planning toggles
    try { localStorage.setItem('northrunway_legacy_planning_v1', JSON.stringify({ enableAnnualGifting: this.enableAnnualGifting, annualGiftAmount: this.annualGiftAmount, enableEstateFreeze: this.enableEstateFreeze, estateFreezeAge: this.estateFreezeAge })); } catch {}
    try {
      const payload = {
        assetLocationMode: this.assetLocationMode,
        historicalWindow: this.historicalWindow,
        tfsaEtf: this.tfsaEtf,
        rrspEtf: this.rrspEtf,
        margEtf: this.margEtf,
        currentAge: Number(this.currentAge),
        lifeExpectancy: Number(this.lifeExpectancy),
        lifeExpV2: true,
        targetYears: Number(this.targetYears),
        targetFutureAmount: Number(this.targetFutureAmount),
        targetEndYear: Number(this.targetEndYear),
        protectPrincipalP10: this.protectPrincipalP10,
      enableTailRiskShield: !!this.inputData?.enableTailRiskShield && !(this.safetySliderActive && this.safetySliderVal <= 25),
      lifeEvents: Array.isArray(this.inputData?.lifeEvents) ? this.inputData.lifeEvents : [],
      enableSpendingSmile: !!this.inputData?.enableSpendingSmile,
      enableDividendStability: this.inputData?.enableDividendStability !== false,
      enableBuybackYield: this.inputData?.enableBuybackYield !== false,
      forcedSpendingRule: this.spendingRuleOverride === 'auto' ? undefined : this.spendingRuleOverride,
      maxVolatilityPct: this.safetySliderActive ? this.safetyProfile.maxVolPct : undefined,
      maxDrawdownPct: this.safetySliderActive ? this.safetyProfile.maxDrawdownPct : undefined,
      floorLockAmount: (this.protectPrincipalP10 && this.inputData?.floorLockGuardrail) ? (Number(this.safetyFloorAmount) || 0) : 0,
        safetyFloorAmount: Number(this.safetyFloorAmount),
        safetyFloorWorstPct: Number(this.safetyFloorWorstPct),
        extraSafetyRules: this.extraSafetyRules,
        enableCanadianBenefits: this.enableCanadianBenefits,
        cppStartAge: Number(this.cppStartAge),
        oasStartAge: Number(this.oasStartAge),
        charityRatioPct: Number(this.charityRatioPct),
        evalRuns: Math.min(80, Math.max(40, Number(this.evalRuns) || 60)),
        interestRatePct: Number(this.interestRatePct),
        volatilityPct: Number(this.volatilityPct),
        tfsaMeanPct: Number(this.tfsaMeanPct),
        tfsaStdPct: Number(this.tfsaStdPct),
        rrspMeanPct: Number(this.rrspMeanPct),
        rrspStdPct: Number(this.rrspStdPct),
        margMeanPct: Number(this.margMeanPct),
        margStdPct: Number(this.margStdPct),
        burndownViewMode: this.burndownViewMode,
        densityFocusModel: this.densityFocusModel,
        densityHorizonMode: this.densityHorizonMode,
        densityYScale: this.densityYScale,
        showSpaghettiPaths: this.showSpaghettiPaths,
        showHeatmap: this.showHeatmap,
      showLines: this.showLines,
        dollarMode: this.dollarMode,
        safetySliderVal: this.safetySliderVal,
        safetySliderActive: this.safetySliderActive,
        tailWorstIdx: this.tailWorstIdx
      };
      localStorage.setItem(this.RL_STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {
      console.error('Failed to save RL settings to localStorage:', e);
    }
  }

  ngOnInit(): void {
    this.sharedService.outputStrategy$.subscribe(mode => {
      if (mode === 'self') {
        this.selfRuleActive = true;
        if (this.result) this.runSelfRuleMonteCarlo();
        return;
      }
      const wasSelf = this.selfRuleActive;
      this.selfRuleActive = false;
      if (wasSelf || this.densityFocusModel !== mode) {
        this.densityFocusModel = mode;
        if (mode !== 'all') this.selectedAnnualModel = mode;
        if (this.result) {
          this.renderBurndownChart();
          this.renderAccountBurndownChart();
          this.renderAnnualUseChart();
        }
      }
    });
    this.sharedService.goalLines$.subscribe(list => {
      this.goalLines = list;
      if (this.result) this.renderBurndownChart();
    });
    this.sharedService.safetySlider$.subscribe(val => {
      if (this.safetySliderVal !== val) {
        this.onSafetySliderInput(val);
      }
    });
    this.sharedService.dollarMode$.subscribe(mode => {
      if (this.dollarMode !== mode) {
        this.dollarMode = mode;
        this.saveRlSettings();
        this.renderBurndownChart();
        this.renderAnnualUseChart();
      }
    });
    this.loadSavedRlSettings();
    this.subscription = this.sharedDataService.currentInputData$.subscribe(input => {
      if (input) {
        this.inputData = input;
        // Sync all unified plan/goal/safety/legacy inputs from the left sidebar
        if (input.currentAge !== undefined && input.currentAge !== null) {
          this.currentAge = Math.max(18, Math.min(99, Number(input.currentAge) || 35));
        }
        if (input.lifeExpectancy !== undefined && input.lifeExpectancy !== null) {
          this.lifeExpectancy = Math.max(this.currentAge + 1, Math.min(115, Number(input.lifeExpectancy) || 80));
        }
        this.targetYears = Math.max(1, this.lifeExpectancy - this.currentAge);
        // Safety mode: Conservative = stress-heavy 2000-2024 window, Standard = full 1985-2024
        const wantedMode = input.safetyMode === 'conservative' ? 'conservative' : 'standard';
        if (wantedMode !== this.safetyMode) {
          this.safetyMode = wantedMode;
          this.historicalWindow = wantedMode === 'conservative' ? 'stress_25yr' : 'modern_40yr';
        }
        if (input.targetFutureAmount !== undefined && input.targetFutureAmount !== null) {
          this.targetFutureAmount = Math.max(0, Number(input.targetFutureAmount) || 0);
        }
        if (input.targetEndYear !== undefined && input.targetEndYear !== null) {
          this.targetEndYear = Number(input.targetEndYear) || (this.currentCalendarYear + 5);
        }
        if (input.charityRatioPct !== undefined && input.charityRatioPct !== null) {
          this.charityRatioPct = Math.max(0, Math.min(100, Number(input.charityRatioPct)));
        }
        if (input.spendingRuleOverride && (input.spendingRuleOverride === 'auto' || input.spendingRuleOverride === 'guyton_klinger' || input.spendingRuleOverride === 'crash_trim_10' || input.spendingRuleOverride === 'rigid')) {
          this.spendingRuleOverride = input.spendingRuleOverride;
        }
        if (typeof input.protectPrincipalP10 === 'boolean') {
          this.protectPrincipalP10 = input.protectPrincipalP10;
        }
        if (input.safetyFloorAmount !== undefined && input.safetyFloorAmount !== null) {
          this.safetyFloorAmount = Math.max(0, Number(input.safetyFloorAmount) || 0);
        }
        if (input.safetyFloorWorstPct !== undefined && input.safetyFloorWorstPct !== null) {
          this.safetyFloorWorstPct = Math.max(1, Math.min(50, Number(input.safetyFloorWorstPct) || 10));
        }
        if (Array.isArray(input.extraSafetyRules)) {
          this.extraSafetyRules = input.extraSafetyRules
            .map((r: any) => ({
              amount: Math.max(0, Number(r?.amount) || 0),
              worstPct: Math.max(1, Math.min(50, Number(r?.worstPct) || 10))
            }))
            .filter((r: SafetyFloorRule) => r.amount > 0);
        }
        if (!localStorage.getItem(this.RL_STORAGE_KEY)) {
          if (input.interestRate !== undefined && input.interestRate !== null) {
            this.interestRatePct = Number(input.interestRate);
          }
          if (input.variance !== undefined && input.variance !== null) {
            this.volatilityPct = Number(input.variance) > 0 ? Number(input.variance) : 12;
          }
        }
        if (!this.isTraining) {
          this.trainAgent();
        }
      }
    });
  }

  ngOnDestroy(): void {
    if (this.morphRafId !== null) { cancelAnimationFrame(this.morphRafId); this.morphRafId = null; }
    if (this.sliderDebounceTimer) { clearTimeout(this.sliderDebounceTimer); this.sliderDebounceTimer = null; }
    this.subscription?.unsubscribe();
    this.burndownChart?.destroy();
    this.annualUseChart?.destroy();
    this.comparisonChart?.destroy();
    this.frontierChart?.destroy();
    this.safetyFrontierChart?.destroy();
  }

  applyStrategyAllocation(strat: StrategyRecommendation | TargetGoalPlan | LegacyEstatePlan): void {
    const asGoal = strat as TargetGoalPlan;
    if (asGoal.tfsaEtf && asGoal.rrspEtf && asGoal.margEtf) {
      this.assetLocationMode = 'vanguard_etf';
      this.tfsaEtf = asGoal.tfsaEtf;
      this.rrspEtf = asGoal.rrspEtf;
      this.margEtf = asGoal.margEtf;
    } else {
      this.assetLocationMode = 'custom';
      this.tfsaMeanPct = strat.tfsaMeanPct;
      this.tfsaStdPct = strat.tfsaStdPct;
      this.rrspMeanPct = strat.rrspMeanPct;
      this.rrspStdPct = strat.rrspStdPct;
      this.margMeanPct = strat.margMeanPct;
      this.margStdPct = strat.margStdPct;
    }
    this.saveRlSettings();
    if (!this.isTraining) {
      this.trainAgent();
    }
  }

  onEtfSelectionChange(): void {
    this.saveRlSettings();
    if (!this.isTraining) {
      this.trainAgent();
    }
  }

  onAgeChange(): void {
    const age = Math.max(18, Math.min(99, Number(this.currentAge) || 35));
    const life = Math.max(age + 1, Math.min(115, Number(this.lifeExpectancy) || 85));
    this.currentAge = age;
    this.lifeExpectancy = life;
    this.targetYears = life - age;
    this.saveRlSettings();
    if (this.inputData && !this.isTraining) {
      this.trainAgent();
    }
  }

  get goalHorizonYears(): number {
    return Math.max(1, Math.min(80, Math.round(Number(this.targetEndYear) - this.currentCalendarYear) || 10));
  }

  get medianSpentPerYear(): number | null {
    const traj =
      this.densityFocusModel === 'mpc'
        ? this.pathComparison?.mpcTrajectory
        : this.densityFocusModel === 'deterministic'
          ? this.pathComparison?.detTrajectory
          : this.pathComparison?.rlTrajectory;
    const steps = traj?.steps?.slice(1);
    if (!steps?.length) return null;
    const isReal = this.dollarMode === 'real';
    const vals = steps
      .map(s => {
        const raw = Number(s.spendingTarget) || 0;
        return isReal && s.year > 0 ? toRealDollars(raw, s.year, 0.023) : raw;
      })
      .filter(v => Number.isFinite(v) && v >= 0)
      .sort((a, b) => a - b);
    if (!vals.length) return null;
    const mid = Math.floor(vals.length / 2);
    return Math.round(vals.length % 2 === 1 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2);
  }

  get taxesSavedVsRandom(): number | null {
    if (!this.result?.randomStats || !this.result?.rlStats) return null;
    const randTax = Number(this.result.randomStats.avgLifetimeTaxes) || 0;
    const optTax = Number(this.result.rlStats.avgLifetimeTaxes) || 0;
    const diff = randTax - optTax;
    if (this.dollarMode === 'real') {
      const midYrs = Math.max(1, ((Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35)) * 0.6);
      return Math.round(diff / Math.pow(1.023, midYrs));
    }
    return Math.round(diff);
  }

  private _rlVsRandCacheKey = '';
  private _rlVsRandCacheVal: { label: string; rl: string; rand: string; delta: string; positive: boolean; emphasize?: boolean }[] | null = null;

  get rlVsRandomComparison(): { label: string; rl: string; rand: string; delta: string; positive: boolean; emphasize?: boolean }[] | null {
    const rl = this.result?.rlStats;
    const rnd = this.result?.randomStats;
    if (!rl || !rnd || typeof rl.avgNetLegacy !== 'number' || typeof rnd.avgNetLegacy !== 'number') return null;
    const cKey = `${rl.avgLifetimeTaxes}|${rl.avgNetLegacy}|${rnd.avgLifetimeTaxes}|${rnd.avgNetLegacy}|${this.dollarMode}|${this.currentAge}|${this.lifeExpectancy}`;
    if (cKey === this._rlVsRandCacheKey && this._rlVsRandCacheVal) return this._rlVsRandCacheVal;
    const horizon = Math.max(1, (Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35));
    const dLife = this.dollarMode === 'real' ? Math.pow(1.023, horizon * 0.6) : 1;
    const dEnd = this.dollarMode === 'real' ? Math.pow(1.023, horizon) : 1;
    const rlLifeAt = (rl.avgLifetimeAfterTax || 0) / dLife;
    const rndLifeAt = (rnd.avgLifetimeAfterTax || 0) / dLife;
    const rlLeg = (rl.avgNetLegacy || 0) / dEnd;
    const rndLeg = (rnd.avgNetLegacy || 0) / dEnd;
    const rlTax = (rl.avgLifetimeTaxes || 0) / dLife;
    const rndTax = (rnd.avgLifetimeTaxes || 0) / dLife;
    const rlDTax = (rl.avgDeathTax || 0) / dEnd;
    const rndDTax = (rnd.avgDeathTax || 0) / dEnd;
    const rlTotal = rlLifeAt + rlLeg;
    const rndTotal = rndLifeAt + rndLeg;
    const fmt = (v: number) => this.fmtShort(Math.round(v));
    const fmtD = (v: number) => this.fmtSignedShort(Math.round(v));
    const rows = [
      { label: 'After-Tax Taken Out (Lifetime)', rl: fmt(rlLifeAt), rand: fmt(rndLifeAt), delta: fmtD(rlLifeAt - rndLifeAt), positive: rlLifeAt >= rndLifeAt - 500 },
      { label: 'Legacy at Age ' + this.lifeExpectancy + ' (After Death Tax)', rl: fmt(rlLeg), rand: fmt(rndLeg), delta: fmtD(rlLeg - rndLeg), positive: rlLeg >= rndLeg - 500 },
      { label: 'Lifetime Taxes Paid', rl: fmt(rlTax), rand: fmt(rndTax), delta: fmtD(rlTax - rndTax), positive: rlTax <= rndTax + 500 },
      { label: 'Death Tax Paid (CRA Terminal)', rl: fmt(rlDTax), rand: fmt(rndDTax), delta: fmtD(rlDTax - rndDTax), positive: rlDTax <= rndDTax + 500 },
      { label: 'Total After-Tax Value (Out + Legacy)', rl: fmt(rlTotal), rand: fmt(rndTotal), delta: fmtD(rlTotal - rndTotal), positive: rlTotal >= rndTotal - 500, emphasize: true }
    ];
    this._rlVsRandCacheKey = cKey;
    this._rlVsRandCacheVal = rows;
    return rows;
  }

  get taxesSavedRandomTooltip(): string {
    if (!this.result?.randomStats || !this.result?.rlStats) return 'Estimated lifetime taxes saved vs average random withdrawal strategy';
    const d = this.dollarMode === 'real' ? Math.pow(1.023, Math.max(1, ((Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35)) * 0.6)) : 1;
    const dEnd = this.dollarMode === 'real' ? Math.pow(1.023, Math.max(1, (Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35))) : 1;
    const rTax = (Number(this.result.rlStats.avgLifetimeTaxes) || 0) / d;
    const rndTax = (Number(this.result.randomStats.avgLifetimeTaxes) || 0) / d;
    const rEnd = Number((this.result.rlStats as any).avgEndBalance || 0) / dEnd;
    const rndEnd = Number((this.result.randomStats as any).avgEndBalance || 0) / dEnd;
    return `RL tax ${this.fmtShort(Math.round(rTax))} vs Random tax ${this.fmtShort(Math.round(rndTax))} | Avg ending balance: RL ${this.fmtShort(Math.round(rEnd))} vs Random ${this.fmtShort(Math.round(rndEnd))}`;
  }

  get taxesSavedVsStatic(): number | null {
    if (!this.result?.deterministicStats || !this.result?.rlStats) return null;
    const detTax = Number(this.result.deterministicStats.avgLifetimeTaxes) || 0;
    const activeStats = this.densityFocusModel === 'mpc' && this.result.mpcStats
      ? this.result.mpcStats
      : this.densityFocusModel === 'deterministic'
        ? this.result.deterministicStats
        : this.result.rlStats;
    const optTax = Number(activeStats.avgLifetimeTaxes) || 0;
    const diff = detTax - optTax;
    if (this.dollarMode === 'real') {
      const midYrs = Math.max(1, ((Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35)) * 0.6);
      return Math.round(diff / Math.pow(1.023, midYrs));
    }
    return Math.round(diff);
  }

  get extraGainsVsStatic(): number | null {
    const cloud: any = this.result?.densityCloud;
    if (!cloud?.detQuantiles?.p50?.length) return null;
    const eolIdx = Math.max(1, (Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35));
    const atEol = (arr: number[] | undefined) => {
      if (!arr?.length) return 0;
      return Number(arr[Math.min(eolIdx, arr.length - 1)]) || 0;
    };
    const vals = [
      atEol(cloud.detQuantiles?.p50),
      atEol(cloud.mpcQuantiles?.p50),
      atEol(cloud.rlQuantiles?.p50)
    ].filter(v => v > 0);
    if (vals.length < 2) return null;
    // Apples-to-apples: best winning strategy vs weakest unoptimized policy at the SAME safety level & inputs
    const winnerEnd = Math.max(...vals);
    const unoptEnd = Math.min(...vals);
    const rawDiff = Math.max(0, winnerEnd - unoptEnd);
    if (this.dollarMode === 'real') {
      return Math.round(toRealDollars(rawDiff, eolIdx, 0.025));
    }
    return Math.round(rawDiff);
  }

  fmtSignedShort(v: number | null): string {
    if (v === null) return '—';
    const abs = Math.abs(v);
    const sign = v > 0 ? '+' : (v < 0 ? '-' : '');
    const body = abs >= 1_000_000 ? (abs / 1_000_000).toFixed(2) + 'M' : Math.round(abs / 1000) + 'k';
    return sign + String.fromCharCode(36) + body;
  }

  /** Effective lifetime tax-drag delta vs Static (mean-to-mean for the active strategy, so larger/skewed portfolios are never falsely penalized). */
  get taxEfficiencyVsStaticPct(): number | null {
    const cloud: any = this.result?.densityCloud;
    if (!this.result?.deterministicStats || !this.result?.rlStats) return null;
    if (this.densityFocusModel === 'deterministic') return 0;
    const activeStats = this.densityFocusModel === 'mpc' && this.result.mpcStats
      ? this.result.mpcStats
      : this.result.rlStats;
    const activeQ = this.densityFocusModel === 'mpc' && cloud?.mpcQuantiles?.p50?.length
      ? cloud.mpcQuantiles
      : cloud?.rlQuantiles;
    const eolIdx = Math.max(1, (Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35));
    const atEol = (arr: number[] | undefined) => (arr?.length ? Number(arr[Math.min(eolIdx, arr.length - 1)]) || 0 : 0);
    const actTax = Number(activeStats.avgLifetimeTaxes) || 0;
    const detTax = Number(this.result.deterministicStats.avgLifetimeTaxes) || 0;
    const actEnd = typeof activeStats.avgEndBalance === 'number' ? activeStats.avgEndBalance : atEol(activeQ?.p50);
    const detEnd = typeof this.result.deterministicStats.avgEndBalance === 'number' ? this.result.deterministicStats.avgEndBalance : atEol(cloud?.detQuantiles?.p50);
    const actTot = Math.max(1, actTax + actEnd);
    const detTot = Math.max(1, detTax + detEnd);
    return (detTax / detTot - actTax / actTot) * 100;
  }

  fmtTaxEffPct(v: number | null): string {
    if (v === null || !Number.isFinite(v)) return '?';
    const sign = v > 0.005 ? '+' : (v < -0.005 ? '-' : '');
    return sign + Math.abs(v).toFixed(2) + '%';
  }

  get taxesSavedFormatted(): string {
    const v = this.taxesSavedVsRandom;
    if (v === null) return '—';
    const abs = Math.abs(v);
    const sign = v < 0 ? '-' : '';
    const body = abs >= 1_000_000 ? (abs / 1_000_000).toFixed(2) + 'M' : Math.round(abs / 1000) + 'k';
    return sign + String.fromCharCode(36) + body;
  }

  get goalTargetAge(): number {
    return this.currentAge + this.goalHorizonYears;
  }

  private getCurrentBenefitsConfig(): CanadianBenefitsConfig {
    return {
      ...DEFAULT_CANADIAN_BENEFITS,
      enabled: this.enableCanadianBenefits,
      cppStartAge: Number(this.cppStartAge) || 65,
      oasStartAge: Number(this.oasStartAge) || 65,
      enableRrifMinimums: this.enableCanadianBenefits,
      cppContributionYears: Math.max(12, Math.min(39, (Number(this.currentAge) || 35) - 20))
    };
  }

  runTargetGoalOptimizer(): void {
    this.saveRlSettings();
    if (!this.inputData) return;
    const activeSafetyRules: SafetyFloorRule[] = this.protectPrincipalP10
      ? [
          {
            amount: Math.max(0, Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0),
            worstPct: Math.max(1, Math.min(50, Number(this.safetyFloorWorstPct) || 10))
          },
          ...this.extraSafetyRules
        ].filter(r => r.amount > 0)
      : [];
    this.goalResult = this.rlOptimizerService.optimizeForTargetWealth(
      this.inputData,
      Math.max(0, Number(this.targetFutureAmount) || 0),
      this.goalHorizonYears,
      Math.min(100, Math.max(50, Number(this.evalRuns) || 80)),
      this.historicalWindow,
      this.protectPrincipalP10,
      Number(this.currentAge) || 35,
      this.getCurrentBenefitsConfig(),
      activeSafetyRules,
      this.targetYears
    );
    // Automatically adopt the winning Vanguard ETF mix (user never has to pick manually)
    if (this.assetLocationMode === 'vanguard_etf' && this.goalResult?.bestPlan) {
      const bp = this.goalResult.bestPlan;
      if (bp.tfsaEtf && bp.rrspEtf && bp.margEtf) {
        this.tfsaEtf = bp.tfsaEtf;
        this.rrspEtf = bp.rrspEtf;
        this.margEtf = bp.margEtf;
        this.saveRlSettings();
      }
    }
    this.runLegacyOptimizer();
    this.runNorthRunwayEngines();
    this.cachedActionPlanSteps = this.buildActionPlanSteps();
    setTimeout(() => this.renderFrontierChart(), 0);
  }

  fmtShort(amount: number): string {
    const a = Number(amount) || 0;
    const abs = Math.abs(a);
    const sign = a < 0 ? '-' : '';
    if (abs >= 1_000_000) { const m = abs / 1_000_000; const s = m >= 100 ? m.toFixed(1) : (Math.abs(m - Math.round(m)) < 0.005 ? String(Math.round(m)) : m.toFixed(2).replace(/0$/, '')); return `${sign}$${s}M`; }
    if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}k`;
    return `${sign}$${Math.round(abs)}`;
  }

  fmtDollars(amount: number, yearsFromNow: number = 0): number {
    if (this.dollarMode === 'real' && yearsFromNow > 0) {
      return toRealDollars(amount, yearsFromNow, 0.025);
    }
    return amount;
  }

  setSpendingRuleOverride(mode: 'auto' | 'guyton_klinger' | 'crash_trim_10' | 'rigid'): void {
    this.spendingRuleOverride = mode;
    try { localStorage.setItem('northrunway_spending_rule_v1', mode); } catch {}
    this.runNorthRunwayEngines();
    this.renderBurndownChart();
    this.renderAnnualUseChart();
  }

  onSafetySliderInput(val: number): void {
    const s = Math.max(0, Math.min(100, Math.round(Number(val) || 0)));
    this.safetySliderVal = s;
    this.safetySliderActive = true;
    this.saveRlSettings();
    this.safetyProfile = mapSafetySliderToProfile(s);
    this.fluidSyncState = 'preview';
    try {
      localStorage.setItem('northrunway_safety_slider_v1', String(s));
      localStorage.setItem('northrunway_safety_slider_active_v1', '1');
    } catch {}

    // Stage 1: Instant (<0.5ms) analytical prediction + 60fps smooth morph
    if (this.inputData && this.burndownChart && this.burndownViewMode === 'density') {
      const tfsa = Number(String(this.inputData.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0;
      const rrsp = Number(String(this.inputData.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0;
      const marg = Number(String(this.inputData.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0;
      const spend = Number(String(this.inputData.amountPerYear ?? 0).replace(/[^0-9.-]/g, '')) || 0;
      const inc = Number(String(this.inputData.income ?? 0).replace(/[^0-9.-]/g, '')) || 0;
      const floorAmt = (this.protectPrincipalP10 && this.inputData?.floorLockGuardrail) ? (Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0;
      const predicted = predictFluidSafetyCurve({
        initialTotal: tfsa + rrsp + marg,
        annualSpend: spend,
        otherIncome: inc,
        currentAge: Number(this.currentAge) || 35,
        lifeExpectancy: Number(this.lifeExpectancy) || 80,
        safetyLevel: s,
        dollarMode: this.dollarMode,
        maritalStatus: this.inputData?.maritalStatus === 'married' ? 'married' : 'single',
        cppStartAge: this.cppStartAge,
        oasStartAge: this.oasStartAge,
        enableSpendingSmile: !!this.inputData?.enableSpendingSmile,
        lifeEvents: Array.isArray(this.inputData?.lifeEvents) ? this.inputData.lifeEvents : [],
        floorLockAmount: floorAmt
      });
      this.morphBurndownBands(predicted, 110);
    }

    // Stage 2: Debounced exact Monte Carlo refinement + smooth morph into exact bands
    if (this.sliderDebounceTimer) clearTimeout(this.sliderDebounceTimer);
    const seq = ++this.sliderRefineSeq;
    this.sliderDebounceTimer = setTimeout(() => {
      this.refineSafetySliderExact(seq);
    }, 220);
  }

  private syncLiveKpisFromBands(bands: { p50: number[]; q90: number[]; q10: number[]; q975: number[]; q025: number[] }): void {
    if (!bands?.p50?.length) return;
    const tgt = Math.max(0, Number(this.targetFutureAmount) || 0);
    const gIdx = Math.max(0, Math.min(this.goalHorizonYears, bands.p50.length - 1));
    if (tgt > 0) {
      const pts: [number, number][] = [
        [bands.q025[gIdx] ?? 0, 97.5],
        [bands.q10[gIdx] ?? 0, 90],
        [bands.p50[gIdx] ?? 0, 50],
        [bands.q90[gIdx] ?? 0, 10],
        [bands.q975[gIdx] ?? 0, 2.5]
      ];
      let prob = 50;
      if (tgt <= pts[0][0]) prob = 99;
      else if (tgt >= pts[pts.length - 1][0]) prob = 1;
      else {
        for (let i = 0; i < pts.length - 1; i++) {
          const [v0, p0] = pts[i];
          const [v1, p1] = pts[i + 1];
          if (tgt >= v0 && tgt <= v1) {
            const frac = v1 > v0 ? (tgt - v0) / (v1 - v0) : 0.5;
            prob = p0 + (p1 - p0) * frac;
            break;
          }
        }
      }
      this.liveGoalHitPct = Math.max(0, Math.min(100, Math.round(prob)));
    }
    const min025 = Math.min(...bands.q025);
    const min10 = Math.min(...bands.q10);
    const min50 = Math.min(...bands.p50);
    if (min025 > 1000) this.liveBrokePct = 0;
    else if (min10 > 1000) this.liveBrokePct = 2.5;
    else if (min50 > 1000) this.liveBrokePct = 10;
    else this.liveBrokePct = 50;
    // ALWAYS use full end-of-life horizon (lifeExpectancy) for Legacy KPI — after CRA terminal taxes at death!
    const eolIdx = Math.max(1, (Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35));
    if (bands.p50.length > eolIdx) {
      const grossP50 = Math.max(0, Number(bands.p50[eolIdx]) || 0);
      const cloud: any = this.result?.densityCloud;
      const acctQ = this.densityFocusModel === 'mpc'
        ? cloud?.mpcAccountQuantiles
        : this.densityFocusModel === 'deterministic'
          ? cloud?.detAccountQuantiles
          : cloud?.rlAccountQuantiles;
      const atY = (arr: number[] | undefined) => (arr?.length ? Math.max(0, Number(arr[Math.min(eolIdx, arr.length - 1)]) || 0) : 0);
      let endTfsa = 0, endRrsp = 0, endMarg = 0;
      if (acctQ?.tfsa?.p50?.length && acctQ?.rrsp?.p50?.length && acctQ?.marg?.p50?.length) {
        const rt = atY(acctQ.tfsa.p50), rr = atY(acctQ.rrsp.p50), rm = atY(acctQ.marg.p50);
        const rSum = rt + rr + rm;
        if (rSum > 1) {
          const scale = grossP50 / rSum;
          endTfsa = rt * scale; endRrsp = rr * scale; endMarg = rm * scale;
        }
      } else {
        const it = Math.max(0, Number(String(this.inputData?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0);
        const ir = Math.max(0, Number(String(this.inputData?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0);
        const im = Math.max(0, Number(String(this.inputData?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0);
        const iSum = Math.max(1, it + ir + im);
        endTfsa = grossP50 * (it / iSum); endRrsp = grossP50 * (ir / iSum); endMarg = grossP50 * (im / iSum);
      }
      const initMargTot = Math.max(1, Number(String(this.inputData?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0);
      const initMargCg = Math.max(0, Math.min(initMargTot, Number(String(this.inputData?.margAmountCapGains ?? 0).replace(/[^0-9.-]/g, '')) || 0));
      // Estimate embedded gain fraction in ending Non-Reg balance (starts at user ratio, grows toward realized compounding)
      const estCgRatio = Math.max(initMargCg / initMargTot, endMarg > initMargTot ? Math.min(0.85, (endMarg - (initMargTot - initMargCg)) / endMarg) : 0.25);
      const endMargCg = endMarg * estCgRatio;
      const endMargPrin = Math.max(0, endMarg - endMargCg);
      const estate = evaluateEstateAtDeath({
        endTfsa,
        endRrsp,
        endMargPrincipal: endMargPrin,
        endMargCapGain: endMargCg,
        province: String(this.inputData?.province || 'Ontario'),
        charityRatioPct: Number(this.charityRatioPct) || 0
      });
      this.liveLegacyVal = Math.round(estate.totalCombinedLegacy);
    }
  }

  private morphBurndownBands(target: FluidPreviewBands, durationMs: number): void {
    if (!this.burndownChart) return;
    (this.burndownChart as any)._fullLifeMed = target.p50;
    const ds = this.burndownChart.data.datasets;
    if (!ds || ds.length < 5) return;
    const n = Math.min(ds[0].data.length, target.p50.length);
    if (n < 2) return;

    const from: FluidPreviewBands = this.currentDisplayedBands && this.currentDisplayedBands.p50.length >= n
      ? {
          p50: this.currentDisplayedBands.p50.slice(0, n),
          q90: this.currentDisplayedBands.q90.slice(0, n),
          q10: this.currentDisplayedBands.q10.slice(0, n),
          q975: this.currentDisplayedBands.q975.slice(0, n),
          q025: this.currentDisplayedBands.q025.slice(0, n)
        }
      : {
          p50: target.p50.slice(0, n),
          q90: target.q90.slice(0, n),
          q10: target.q10.slice(0, n),
          q975: target.q975.slice(0, n),
          q025: target.q025.slice(0, n)
        };

    if (this.morphRafId !== null) {
      cancelAnimationFrame(this.morphRafId);
      this.morphRafId = null;
    }

    const startT = performance.now();
    const isLog = this.densityYScale === 'logarithmic';
    const clampArr = (arr: number[]) => (isLog ? arr.map(v => Math.max(50_000, v)) : arr);
    const lerpArr = (a: number[], b: number[], t: number) => {
      const res = new Array<number>(n);
      for (let i = 0; i < n; i++) res[i] = Math.round(a[i] + (b[i] - a[i]) * t);
      return res;
    };

    const step = (now: number) => {
      if (!this.burndownChart) return;
    (this.burndownChart as any)._fullLifeMed = target.p50;
      const raw = durationMs <= 0 ? 1 : Math.min(1, (now - startT) / durationMs);
      // Ease-out cubic for silky fluid deceleration
      const ease = 1 - Math.pow(1 - raw, 3);
      const curP50 = lerpArr(from.p50, target.p50, ease);
      const curQ90 = lerpArr(from.q90, target.q90, ease);
      const curQ10 = lerpArr(from.q10, target.q10, ease);
      const curQ975 = lerpArr(from.q975, target.q975, ease);
      const curQ025 = lerpArr(from.q025, target.q025, ease);

      this.currentDisplayedBands = { p50: curP50, q90: curQ90, q10: curQ10, q975: curQ975, q025: curQ025 };
      this.lastDensitySeries = this.currentDisplayedBands;

      ds[0].data = clampArr(curP50);
      ds[1].data = clampArr(curQ90);
      ds[2].data = clampArr(curQ10);
      ds[3].data = clampArr(curQ975);
      ds[4].data = clampArr(curQ025);

      // Update goal-crossing subtitle smoothly
      const findCross = (g: number) => {
        const ix = curP50.findIndex(v => v >= g);
        return ix === -1 ? `>${this.lifeExpectancy}` : `${this.currentAge + ix}`;
      };
      const floorAmt = Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0;
      const sub = (this.protectPrincipalP10 && floorAmt > 0 ? `Floor ${floorAmt >= 1_000_000 ? (floorAmt / 1_000_000).toFixed(floorAmt % 1_000_000 === 0 ? 0 : 1) + 'M' : Math.round(floorAmt / 1000) + 'k'} · ` : '') +
        `$3M @ ${findCross(3_000_000)} · $5M @ ${findCross(5_000_000)} · $10M @ ${findCross(10_000_000)}`;
      const titleOpts = (this.burndownChart.options?.plugins as any)?.title;
      if (titleOpts && Array.isArray(titleOpts.text) && titleOpts.text.length >= 2) {
        titleOpts.text[1] = sub;
      }

      this.burndownChart.update('none');
      const curAgeIdx = this.hoveredYearReadout ? Math.max(0, this.hoveredYearReadout.age - this.currentAge) : Math.min(5, n - 1);
      this.updateHoveredYearReadout(curAgeIdx);
      this.syncLiveKpisFromBands(target.p50.length >= (Math.max(1, (Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35)) + 1) ? target : this.currentDisplayedBands);

      if (raw < 1) {
        this.morphRafId = requestAnimationFrame(step);
      } else {
        this.morphRafId = null;
      }
    };
    this.morphRafId = requestAnimationFrame(step);
  }

  private async refineSafetySliderExact(seq: number): Promise<void> {
    if (!this.inputData || seq !== this.sliderRefineSeq) return;
    this.fluidSyncState = 'refining';
    // Yield one frame so the "Refining..." pill paints cleanly
    await new Promise(r => setTimeout(r, 16));
    if (seq !== this.sliderRefineSeq) return;

    this.runNorthRunwayEngines();
    const cfg = this.getCurrentConfig();
    cfg.evalRuns = Math.min(56, Math.max(40, cfg.evalRuns));
    try {
      const evalResult = await this.rlOptimizerService.trainAndEvaluate(
        this.inputData,
        cfg,
        undefined,
        this.selectedPathScenario
      );
      if (seq !== this.sliderRefineSeq) return;
      this.result = evalResult;
      this.pathComparison = evalResult.pathComparison;
      this.buildCombinedAnnualRows();

      const cloud = evalResult.densityCloud;
      const lifeHorizon = Math.max(1, Math.round((Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35)));
      const viewMaxYear = Math.min(cloud.maxYear, lifeHorizon);
      const sliceY = (arr: number[]) =>
        arr.slice(0, viewMaxYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.023) : v));
      // Pick true winning model quantiles
      const q = evalResult.mpcStats.avgLifespan >= evalResult.rlStats.avgLifespan ? cloud.mpcQuantiles : cloud.rlQuantiles;
      const exactBands: FluidPreviewBands = {
        p50: sliceY(q.p50),
        q90: sliceY(q.p90),
        q10: sliceY(q.p10),
        q975: sliceY(q.p975 ?? q.p90),
        q025: sliceY(q.p025 ?? q.p10)
      };
      // Smoothly morph from instant preview directly into exact Monte Carlo simulation!
      this.morphBurndownBands(exactBands, 380);
      this.renderAnnualUseChart();
      this.fluidSyncState = 'exact';
    } catch (err) {
      console.error('Fluid safety refine failed:', err);
      this.fluidSyncState = 'exact';
    }
  }

  openChartSettings(): void {
    if (this.chartSettingsHoverTimer) { clearTimeout(this.chartSettingsHoverTimer); this.chartSettingsHoverTimer = null; }
    this.chartSettingsOpen = true;
  }

  scheduleCloseChartSettings(): void {
    if (this.chartSettingsHoverTimer) clearTimeout(this.chartSettingsHoverTimer);
    this.chartSettingsHoverTimer = setTimeout(() => {
      this.chartSettingsOpen = false;
      this.chartSettingsHoverTimer = null;
    }, 220);
  }

  setBurndownBackToWork(withBtw: boolean): void {
    this.burndownBackToWork = withBtw;
    try { localStorage.setItem('northrunway_burndown_btw_v1', withBtw ? '1' : '0'); } catch {}
    if (!withBtw && this.inputData?.enableBackToWork) { void this.ensureNoBtwBurndown(); }
    this.renderAccountBurndownChart();
    this.renderAnnualUseChart();
  }
  private async ensureNoBtwBurndown(): Promise<void> {
    if (!this.inputData?.enableBackToWork || this.noBtwLoading) return;
    const key = JSON.stringify([this.inputData.tfsaAmount, this.inputData.rrspAmount, this.inputData.margAmountPrincipal, this.inputData.amountPerYear, this.inputData.income, this.currentAge, this.lifeExpectancy, this.selectedPathScenario, this.assetLocationMode, this.tfsaEtf, this.rrspEtf, this.margEtf, this.safetySliderVal]);
    if (this.noBtwResult && this.noBtwKey === key) return;
    this.noBtwLoading = true;
    try {
      const noBtwForm = { ...this.inputData, enableBackToWork: false };
      const cfg = { ...this.getCurrentConfig(), backToWorkConfig: undefined, evalRuns: Math.min(80, Math.max(40, Number(this.evalRuns) || 60)) };
      const res = await this.rlOptimizerService.trainAndEvaluate(noBtwForm, cfg, undefined, this.selectedPathScenario);
      this.noBtwResult = res;
      this.noBtwKey = key;
      if (this.outputTab === 'burndown' && !this.burndownBackToWork) this.renderAccountBurndownChart();
      if (this.outputTab === 'allocation' && !this.burndownBackToWork) this.renderAnnualUseChart();
    } catch {} finally {
      this.noBtwLoading = false;
    }
  }
  renderAccountBurndownChart(): void {
    const canvas = document.getElementById('RlAccountBurndownChart') as HTMLCanvasElement | null;
    if (!canvas) return;
    if (this.inputData?.enableBackToWork && !this.burndownBackToWork) {
      const curKey = JSON.stringify([this.inputData.tfsaAmount, this.inputData.rrspAmount, this.inputData.margAmountPrincipal, this.inputData.amountPerYear, this.inputData.income, this.currentAge, this.lifeExpectancy, this.selectedPathScenario, this.assetLocationMode, this.tfsaEtf, this.rrspEtf, this.margEtf, this.safetySliderVal]);
      if (!this.noBtwResult || this.noBtwKey !== curKey) { void this.ensureNoBtwBurndown(); }
    }
    const activeRes: any = (this.inputData?.enableBackToWork && !this.burndownBackToWork && this.noBtwResult) ? this.noBtwResult : this.result;
    const activePath: any = activeRes?.pathComparison || this.pathComparison;
    const cloud: any = activeRes?.densityCloud;
    const acctQ = this.densityFocusModel === 'mpc'
      ? cloud?.mpcAccountQuantiles
      : this.densityFocusModel === 'deterministic'
        ? cloud?.detAccountQuantiles
        : cloud?.rlAccountQuantiles;
    const steps = (this.densityFocusModel === 'mpc'
      ? activePath?.mpcTrajectory?.steps
      : this.densityFocusModel === 'deterministic'
        ? activePath?.detTrajectory?.steps
        : activePath?.rlTrajectory?.steps) || activePath?.rlTrajectory?.steps || [];
    const hasMc = Boolean(acctQ?.tfsa?.p50?.length && acctQ?.rrsp?.p50?.length && acctQ?.marg?.p50?.length);
    if (!hasMc && !steps.length) return;
    if (this.accountBurndownChart) { this.accountBurndownChart.destroy(); this.accountBurndownChart = null; }
    const isReal = this.dollarMode === 'real';
    const deflate = (v: number, idx: number) => Math.round(isReal && idx > 0 ? toRealDollars(v, idx, 0.023) : v);
    const COLORS = ['#3b82f6', '#8b5cf6', '#10b981'];
    const BAND_OUTER = ['rgba(59, 130, 246, 0.11)', 'rgba(139, 92, 246, 0.11)', 'rgba(16, 185, 129, 0.11)'];
    const BAND_INNER = ['rgba(59, 130, 246, 0.24)', 'rgba(139, 92, 246, 0.24)', 'rgba(16, 185, 129, 0.24)'];
    const NAMES = ['TFSA', 'RRSP', 'Non-Reg'];
    const fmtVal = (n: number) => n >= 1e6 ? '$' + (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? '$' + Math.round(n / 1e3) + 'k' : '$' + Math.round(n);

    const len = hasMc ? acctQ.tfsa.p50.length : steps.length;
    const agesArr = Array.from({ length: len }, (_, i) => hasMc ? (this.currentAge + i) : Number((steps[i] as any)?.age ?? (this.currentAge + i)));
    const labels = agesArr.map(a => `Age ${a}`);

    // Gentle regime-respecting smoothing so MC quantile lines read cleanly without smearing Age 71 RRIF shift
    const smoothLine = (arr: number[]) => {
      if (arr.length < 5) return arr;
      const w = [1, 2, 3, 2, 1];
      const half = 2;
      return arr.map((_, i) => {
        if (i === 0) return arr[0];
        const isRrif = agesArr[i] >= 71;
        let sum = 0, wSum = 0;
        for (let k = -half; k <= half; k++) {
          const j = i + k;
          if (j < 0 || j >= arr.length) continue;
          if ((agesArr[j] >= 71) !== isRrif) continue;
          sum += (arr[j] || 0) * w[k + half];
          wSum += w[k + half];
        }
        return wSum > 0 ? Math.round(sum / wSum) : arr[i];
      });
    };

    const datasets: any[] = [];
    const tooltipRanges: Array<{ p10: number[]; p25: number[]; p50: number[]; p75: number[]; p90: number[] }> = [];
    if (hasMc) {
      const qs = [acctQ.tfsa, acctQ.rrsp, acctQ.marg];
      for (let i = 0; i < 3; i++) {
        const q = qs[i];
        const p10 = smoothLine(q.p10.map((v: number, y: number) => deflate(Number(v ?? 0), y)));
        const p25 = smoothLine(q.p25.map((v: number, y: number) => deflate(Number(v ?? 0), y)));
        const p50 = smoothLine(q.p50.map((v: number, y: number) => deflate(Number(v ?? 0), y)));
        const p75 = smoothLine(q.p75.map((v: number, y: number) => deflate(Number(v ?? 0), y)));
        const p90 = smoothLine(q.p90.map((v: number, y: number) => deflate(Number(v ?? 0), y)));
        tooltipRanges.push({ p10, p25, p50, p75, p90 });
        const baseIdx = datasets.length;
        // Order: p10 (invisible anchor), p90 (fills down to p10), p25 (anchor), p75 (fills down to p25), p50 (crisp median)
        datasets.push({ label: NAMES[i] + '_p10', data: p10, borderWidth: 0, pointRadius: 0, fill: false, tension: 0.35, accountIdx: i, isBand: true });
        datasets.push({ label: NAMES[i] + '_p90', data: p90, borderWidth: 0, pointRadius: 0, backgroundColor: BAND_OUTER[i], fill: baseIdx, tension: 0.35, accountIdx: i, isBand: true });
        datasets.push({ label: NAMES[i] + '_p25', data: p25, borderWidth: 0, pointRadius: 0, fill: false, tension: 0.35, accountIdx: i, isBand: true });
        datasets.push({ label: NAMES[i] + '_p75', data: p75, borderWidth: 0, pointRadius: 0, backgroundColor: BAND_INNER[i], fill: baseIdx + 2, tension: 0.35, accountIdx: i, isBand: true });
        datasets.push({
          label: NAMES[i],
          data: p50,
          borderColor: COLORS[i],
          backgroundColor: COLORS[i],
          pointBackgroundColor: COLORS[i],
          pointBorderColor: '#ffffff',
          pointHoverBackgroundColor: COLORS[i],
          pointHoverBorderColor: '#ffffff',
          pointHoverBorderWidth: 1.5,
          fill: false,
          tension: 0.35,
          pointRadius: 0,
          pointHoverRadius: 4.5,
          borderWidth: 2.3,
          accountIdx: i,
          isBand: false
        });
      }
    } else {
      const raws = [
        smoothLine(steps.map((r: any, i: number) => deflate(Number(r.endTfsa ?? 0), i))),
        smoothLine(steps.map((r: any, i: number) => deflate(Number(r.endRrsp ?? 0), i))),
        smoothLine(steps.map((r: any, i: number) => deflate(Number(r.endMarg ?? 0), i)))
      ];
      for (let i = 0; i < 3; i++) {
        datasets.push({
          label: NAMES[i],
          data: raws[i],
          borderColor: COLORS[i],
          backgroundColor: BAND_OUTER[i],
          pointBackgroundColor: COLORS[i],
          pointBorderColor: '#ffffff',
          pointHoverBackgroundColor: COLORS[i],
          pointHoverBorderColor: '#ffffff',
          pointHoverBorderWidth: 1.5,
          fill: 'origin',
          tension: 0.35,
          pointRadius: 0,
          pointHoverRadius: 4.5,
          borderWidth: 2.2,
          accountIdx: i,
          isBand: false
        });
      }
    }

    this.accountBurndownChart = new Chart(canvas, {
      type: 'line',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          colors: { enabled: false },
          title: {
            display: true,
            color: '#ffffff',
            text: hasMc
              ? 'Account Balances Over Time (MC Median, P25–P75 & P10–P90 Density Bands)'
              : 'Account Balances Over Time (Smoothed Drain vs Growth)',
            font: { size: 12 }
          },
          legend: {
            position: 'top',
            onClick: (_e: any, item: any, legend: any) => {
              const chart = legend.chart;
              const acctIdx = datasets[item.datasetIndex]?.accountIdx ?? item.datasetIndex;
              const anyVisible = datasets.some((d, di) => d.accountIdx === acctIdx && chart.isDatasetVisible(di));
              datasets.forEach((d, di) => {
                if (d.accountIdx === acctIdx) chart.setDatasetVisibility(di, !anyVisible);
              });
              chart.update();
            },
            labels: {
              color: '#d8dee9',
              boxWidth: 12,
              padding: 10,
              font: { size: 11.5 },
              generateLabels: (chart: any) =>
                (chart.data?.datasets || [])
                  .map((ds: any, i: number) => ({ ds, i }))
                  .filter(({ ds }: any) => !ds.isBand)
                  .map(({ ds, i }: any) => ({
                    text: ds.label,
                    fillStyle: COLORS[ds.accountIdx] || ds.borderColor,
                    strokeStyle: COLORS[ds.accountIdx] || ds.borderColor,
                    fontColor: '#d8dee9',
                    lineWidth: 0,
                    hidden: !chart.isDatasetVisible(i),
                    datasetIndex: i
                  }))
            }
          },
          tooltip: {
            filter: (item: any) => !datasets[item.datasetIndex]?.isBand,
            callbacks: {
              labelColor: (ctx: any) => {
                const acctIdx = datasets[ctx.datasetIndex]?.accountIdx ?? ctx.datasetIndex;
                const c = COLORS[acctIdx] || ctx.dataset?.borderColor || '#3b82f6';
                return { borderColor: c, backgroundColor: c, borderRadius: 2 };
              },
              label: (ctx: any) => {
                const acctIdx = datasets[ctx.datasetIndex]?.accountIdx ?? 0;
                const yIdx = ctx.dataIndex ?? 0;
                const n = Number(ctx.parsed?.y ?? 0);
                const r = tooltipRanges[acctIdx];
                if (r) {
                  return ` ${ctx.dataset.label}: ${fmtVal(n)}  (P10–P90: ${fmtVal(r.p10[yIdx] ?? 0)} – ${fmtVal(r.p90[yIdx] ?? 0)})`;
                }
                return ' ' + ctx.dataset.label + ': ' + fmtVal(n);
              }
            }
          }
        },
        scales: {
          x: { ticks: { color: '#a3a09a', maxTicksLimit: 12 }, grid: { color: 'rgba(255,255,255,0.06)' }, border: { color: 'rgba(255,255,255,0.06)' } },
          y: { type: 'logarithmic', min: 10000, ticks: { color: '#a3a09a', autoSkip: true, maxTicksLimit: 8, callback: (v: any) => { const n = Number(v); if (![1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6, 2e6, 5e6, 1e7, 2e7, 5e7, 1e8].some(t => Math.abs(n - t) / t < 0.05)) return ''; return n >= 1e6 ? '$' + (n / 1e6).toFixed(n >= 1e7 ? 0 : 0) + 'M' : n >= 1e3 ? '$' + Math.round(n / 1e3) + 'k' : '$0'; } }, grid: { color: 'rgba(255,255,255,0.06)' }, border: { color: 'rgba(255,255,255,0.06)' } }
        }
      },
      plugins: [{
        id: 'burndownHoverBand',
        beforeDatasetsDraw: (chart: any) => {
          const active = chart.tooltip?.dataPoints?.length
            ? chart.tooltip.dataPoints[0]?.dataIndex
            : chart.getActiveElements?.()?.[0]?.index;
          if (active == null || active < 0) return;
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !agesArr.length) return;
          const cx = xScale.getPixelForValue(active);
          let step = agesArr.length > 1 ? Math.abs(xScale.getPixelForValue(1) - xScale.getPixelForValue(0)) : (area.right - area.left);
          if (!Number.isFinite(step) || step <= 0) step = 12;
          const left = Math.max(area.left, cx - step / 2);
          const right = Math.min(area.right, cx + step / 2);
          const c = chart.ctx;
          c.save();
          c.fillStyle = 'rgba(255, 255, 255, 0.10)';
          c.fillRect(left, area.top, Math.max(1, right - left), area.bottom - area.top);
          c.restore();
        }
      }]
    });
  }

  toggleChartSettings(): void {
    this.chartSettingsOpen = !this.chartSettingsOpen;
  }

  toggleDollarMode(): void {
    this.dollarMode = this.dollarMode === 'real' ? 'nominal' : 'real';
    this.sharedService.setDollarMode(this.dollarMode);
    this.saveRlSettings();
    this.renderBurndownChart();
    this.renderAnnualUseChart();
  }

  runNorthRunwayEngines(): void {
    if (!this.inputData) return;
    const tfsa = Number(this.inputData.tfsaAmount) || 0;
    const rrsp = Number(this.inputData.rrspAmount) || 0;
    const marg = Number(this.inputData.margAmountPrincipal) || 0;
    const margCg = Number(this.inputData.margAmountCapitalGain) || 0;
    const spend = Number(this.inputData.amountPerYear) || 0;
    const inc = Number(this.inputData.income) || 0;
    const prov = this.inputData.province || 'Ontario';
    const curAge = Number(this.currentAge) || 35;
    const lifeExp = Math.max(curAge + 1, Number(this.lifeExpectancy) || 80);

    this.maxSafeSpendResult = solveMaxSafeSpend({
      tfsaBalance: tfsa,
      rrspBalance: rrsp,
      margBalance: marg,
      currentAnnualSpend: spend,
      otherIncome: inc,
      province: prov,
      currentAge: curAge,
      lifeExpectancy: lifeExp,
      historicalWindow: this.historicalWindow,
      protectPrincipalP10: this.protectPrincipalP10,
      etfTicker: this.tfsaEtf
    });

    this.cppOasResult = optimizeCppOasTiming({
      tfsaBalance: tfsa,
      rrspBalance: rrsp,
      margBalance: marg,
      annualSpend: spend,
      otherIncome: inc,
      province: prov,
      currentAge: curAge,
      lifeExpectancy: lifeExp,
      historicalWindow: this.historicalWindow
    });
    if (!this.userOverrodeBenefits && this.cppOasResult?.best) {
      this.cppStartAge = this.cppOasResult.best.cppStartAge;
      this.oasStartAge = this.cppOasResult.best.oasStartAge;
    }
    const activeSafetyRules = this.protectPrincipalP10
      ? [
          {
            amount: Math.max(0, Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0),
            worstPct: Math.max(1, Math.min(50, Number(this.safetyFloorWorstPct) || 10))
          },
          ...this.extraSafetyRules
        ].filter(r => r.amount > 0)
      : [];
    const lifeEvents: LifeEvent[] = Array.isArray(this.inputData?.lifeEvents) ? this.inputData.lifeEvents : [];
    this.unifiedResult = optimizeUnifiedStrategy({
      tfsaBalance: tfsa,
      rrspBalance: rrsp,
      margPrincipal: Math.max(0, marg - margCg),
      margCapGain: margCg,
      annualSpend: spend,
      otherIncome: inc,
      province: prov,
      currentAge: curAge,
      lifeExpectancy: lifeExp,
      targetAmount: Math.max(0, Number(this.targetFutureAmount) || 0),
      targetYears: this.goalHorizonYears,
      maritalStatus: this.inputData?.maritalStatus === 'married' ? 'married' : 'single',
      historicalWindow: this.historicalWindow,
      cppStartAge: this.cppStartAge,
      oasStartAge: this.oasStartAge,
      charityRatioPct: Number(this.charityRatioPct) || 0,
      safetyRules: activeSafetyRules,
      lifeEvents,
      enableSpendingSmile: !!this.inputData?.enableSpendingSmile,
      enableDividendStability: this.inputData?.enableDividendStability !== false,
      enableBuybackYield: this.inputData?.enableBuybackYield !== false,
      forcedSpendingRule: this.spendingRuleOverride === 'auto' ? undefined : this.spendingRuleOverride,
      maxVolatilityPct: this.safetySliderActive ? this.safetyProfile.maxVolPct : undefined,
      maxDrawdownPct: this.safetySliderActive ? this.safetyProfile.maxDrawdownPct : undefined,
      numPaths: 42
    });
    if (this.assetLocationMode === 'vanguard_etf' && this.unifiedResult?.winner?.genome) {
      const wg = this.unifiedResult.winner.genome;
      this.tfsaEtf = wg.tfsaEtf;
      this.rrspEtf = wg.rrspEtf;
      this.margEtf = wg.margEtf;
    }

    this.coupleSplitResult = evaluateCoupleIncomeSplitting(
      inc,
      Math.max(spend - inc, rrsp * 0.06),
      inc * 0.25,
      Math.max(65, curAge),
      prov
    );

    const totNow = Math.max(1, tfsa + rrsp + marg);
    const floorAmtRl = this.protectPrincipalP10 ? (Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0;
    const hasFloorRl = this.protectPrincipalP10 && floorAmtRl > 0 ? 1.0 : 0.0;
    const cushionRl = hasFloorRl > 0 ? Math.max(-1, Math.min(1, (totNow - floorAmtRl) / (1.5 * floorAmtRl))) : 1.0;
    const jointPred = predictJointRlAction([
      tfsa / totNow,
      rrsp / totNow,
      marg / totNow,
      Math.max(0, Math.min(1, (curAge - 30) / 70)),
      Math.max(0, Math.min(1, (lifeExp - curAge) / 55)),
      Math.max(0, Math.min(1, (spend / totNow) / 0.12)),
      hasFloorRl,
      cushionRl,
      0.08 / 0.40,
      0.0,
      Math.max(0, Math.min(1, inc / Math.max(1, spend))),
      curAge >= 65 ? 1.0 : 0.0
    ]);
    const eqPct = Math.round(jointPred.equityWeight * 100);
    this.jointRlRec = { withdrawalOrder: jointPred.withdrawalOrder, equityPct: eqPct, bondPct: 100 - eqPct };

    this.sdpResult = solveBackwardInductionSdp({
      tfsaBalance: tfsa,
      rrspBalance: rrsp,
      margBalance: marg,
      margCapGain: margCg,
      annualSpend: spend,
      otherIncome: inc,
      province: prov,
      currentAge: curAge,
      lifeExpectancy: lifeExp,
      charityRatioPct: Number(this.charityRatioPct) || 0
    });
  }

  private recordCurrentRun(
    source: 'fresh' | 'refined' | 'self_rule' | 'snapshot' = 'fresh',
    durationMs: number = this.lastRunDurationMs,
    forceLog: boolean = false,
    customTag: string = ''
  ): void {
    if (!this.inputData || !this.result) return;
    const bp = this.goalResult?.bestPlan;
    const tfsaBal = Number(this.inputData.tfsaAmount) || 0;
    const rrspBal = Number(this.inputData.rrspAmount) || 0;
    const margBal = Number(this.inputData.margAmountPrincipal) || 0;
    const principal = tfsaBal + rrspBal + margBal;
    const cfg = this.getCurrentConfig();
    const scenarioName = this.scenarioService.getActiveScenario()?.name || 'Default';
    const strategyName =
      source === 'self_rule' || this.selfRuleActive
        ? `Self (${this.selfRuleMode === 'waterfall' ? this.selfRuleOrderKey.toUpperCase() : `${this.selfRuleTfsaPct}/${this.selfRuleRrspPct}/${this.selfRuleMargPct}%`})`
        : this.outputStrategyLabel;

    // Extract active quantiles for P50/P10/Max DD
    const cloud = this.result.densityCloud;
    const aq =
      source === 'self_rule' && this.selfRuleResult?.quantiles
        ? this.selfRuleResult.quantiles
        : cloud?.rlQuantiles || cloud?.mpcQuantiles || cloud?.detQuantiles;
    const p50Arr = aq?.p50 || [];
    const p10Arr = (aq as any)?.p10 || (aq as any)?.q10 || p50Arr;
    const p025Arr = (aq as any)?.p025 || (aq as any)?.q025 || p10Arr;
    const lifeHorizon = Math.max(1, Math.round((Number(this.lifeExpectancy) || 85) - (Number(this.currentAge) || 35)));
    const endIdx = Math.min(lifeHorizon, Math.max(0, p50Arr.length - 1));
    const p50End = p50Arr.length ? this.fmtDollars(p50Arr[endIdx] || 0, endIdx) : (bp?.p50BalanceAtN ?? 0);
    const p10End = p10Arr.length ? this.fmtDollars(p10Arr[endIdx] || 0, endIdx) : (bp?.p10BalanceAtN ?? 0);

    let minTailVal = principal;
    for (let i = 0; i <= endIdx && i < p025Arr.length; i++) {
      const v = this.fmtDollars(p025Arr[i] || 0, i);
      if (v < minTailVal) minTailVal = v;
    }
    const maxDdPct = principal > 0 ? Math.max(0, ((principal - minTailVal) / principal) * 100) : 0;

    const goingBrokePct =
      source === 'self_rule' && this.selfRuleResult
        ? (1 - this.selfRuleResult.stats.successRate) * 100
        : this.liveBrokePct !== null
        ? this.liveBrokePct
        : (1 - this.result.rlStats.successRate) * 100;

    const legacyP50 =
      source === 'self_rule' && this.selfRuleResult
        ? this.selfRuleResult.stats.p50End
        : this.liveLegacyVal !== null
        ? this.liveLegacyVal
        : this.legacyResult
        ? this.fmtDollars(this.legacyResult.bestPlan.p50CombinedLegacy, this.legacyResult.horizonYears)
        : p50End;

    const rawEvents: any[] = Array.isArray(this.inputData.lifeEvents)
      ? this.inputData.lifeEvents.filter((e: any) => e && e.enabled !== false)
      : [];
    const spendMode = localStorage.getItem('northrunway_spend_mode_v1') || 'dollar';
    const spendPct = Number(localStorage.getItem('northrunway_spend_pct_v1')) || undefined;
    const spendLimitsOn = localStorage.getItem('northrunway_spend_limits_enabled_v1') === '1';
    const spendMin = spendLimitsOn ? (Number(localStorage.getItem('northrunway_spend_min_v1')) || undefined) : undefined;
    const spendMax = spendLimitsOn ? (Number(localStorage.getItem('northrunway_spend_max_v1')) || undefined) : undefined;
    const spendDynamic = localStorage.getItem('northrunway_spend_dynamic_pct_v1') === '1';

    const inputs: SimulationInputLog = {
      scenarioName,
      strategy: strategyName,
      ageRange: `${this.currentAge}->${this.lifeExpectancy}`,
      balances: { total: Math.round(principal), tfsa: Math.round(tfsaBal), rrsp: Math.round(rrspBal), nonReg: Math.round(margBal) },
      income: Math.round(Number(this.inputData.income) || 0),
      spending: {
        annual: Math.round(Number(this.inputData.amountPerYear) || 0),
        mode: spendMode,
        pct: spendMode === 'pct' ? spendPct : undefined,
        min: spendMin,
        max: spendMax,
        dynamic: spendDynamic,
        rule: this.spendingRuleOverride
      },
      safetyFloor: {
        enabled: !!this.protectPrincipalP10,
        amount: Math.round(Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0),
        worstPct: Number(this.safetyFloorWorstPct) || 10,
        sliderVal: Number(this.safetySliderVal) || 50
      },
      features: {
        floorLock: !!this.inputData.floorLockGuardrail,
        spendingSmile: !!this.inputData.enableSpendingSmile,
        spendDividendsFirst: this.inputData.enableDividendStability !== false,
        factorBuybacks: this.inputData.enableBuybackYield !== false,
        tailRiskShield: !!this.inputData.enableTailRiskShield,
        backToWork: !!this.inputData.enableBackToWork,
        inflationAdjusted: this.dollarMode === 'real',
        incomeIndexed: !!this.inputData.indexIncomeToInflation,
        rrspMeltdownMode: String((cfg as any).rrspMeltdownMode || 'none')
      },
      eventsCount: rawEvents.length,
      eventNames: rawEvents.map((e: any) => e.name || 'Event').slice(0, 8),
      evalRuns: Number(cfg.evalRuns) || 60
    };

    const cashWedgeYrs = Number(this.unifiedResult?.winner?.genome?.cashWedgeYears ?? (this.inputData.enableTailRiskShield ? 1 : 0));
    const outputs: SimulationOutputLog = {
      goingBrokePct: Math.round(goingBrokePct * 10) / 10,
      legacyP50: Math.round(legacyP50),
      p10End: Math.round(p10End),
      p50End: Math.round(p50End),
      maxDdPct: Math.round(maxDdPct * 10) / 10,
      maxDdVal: Math.round(minTailVal),
      extraGainsVsStatic: Math.round(this.extraGainsVsStatic ?? 0),
      taxesSavedVsRandom: Math.round(this.taxesSavedVsRandom ?? 0),
      taxesSavedVsStatic: Math.round(this.taxesSavedVsStatic ?? 0),
      taxEffDeltaPct: Math.round((this.taxEfficiencyVsStaticPct ?? 0) * 100) / 100,
      avgLifespanYrs: Math.round((this.result.rlStats.avgLifespan || 0) * 10) / 10,
      tfsaEtf: bp?.tfsaEtf || this.tfsaEtf,
      rrspEtf: bp?.rrspEtf || this.rrspEtf,
      margEtf: bp?.margEtf || this.margEtf,
      cashWedgeYrs,
      durationMs: Math.max(0, Math.round(durationMs || 0)),
      source
    };

    const signature = JSON.stringify({
      s: scenarioName,
      st: strategyName,
      bal: inputs.balances,
      sp: inputs.spending,
      sf: inputs.safetyFloor,
      f: inputs.features,
      ev: inputs.eventsCount,
      mix: `${outputs.tfsaEtf}/${outputs.rrspEtf}/${outputs.margEtf}/${outputs.cashWedgeYrs}`,
      leg: Math.round(outputs.legacyP50 / 10000),
      brk: outputs.goingBrokePct,
      dd: outputs.maxDdPct,
      tax: Math.round(outputs.taxesSavedVsStatic / 5000)
    });

    this.savedRuns = this.runHistoryService.saveRun({
      scenarioName,
      strategy: strategyName,
      tag: customTag.trim() || undefined,
      signature,
      ageRange: inputs.ageRange,
      annualSpend: inputs.spending.annual,
      otherIncome: inputs.income,
      startingPrincipal: principal,
      targetAmount: this.goalResult?.targetAmount ?? 0,
      targetEndYear: Number(this.targetEndYear),
      tfsaEtf: outputs.tfsaEtf,
      rrspEtf: outputs.rrspEtf,
      margEtf: outputs.margEtf,
      goalHitPct: bp?.hitProbabilityPct ?? 0,
      p10Balance: outputs.p10End,
      p50Balance: outputs.p50End,
      passesPrincipalCheck: bp?.passesPrincipalCheck ?? true,
      avgLifespanYrs: outputs.avgLifespanYrs,
      successRatePct: Math.max(0, 100 - outputs.goingBrokePct),
      maxSafeSpendGuardrail: this.maxSafeSpendResult?.guardrailMaxSafeSpend ?? 0,
      optimalCppOas: this.cppOasResult
        ? `${this.cppOasResult.best.cppStartAge}/${this.cppOasResult.best.oasStartAge}`
        : '65/65',
      legacyTotalP50: outputs.legacyP50,
      charityRatioPct: Number(this.charityRatioPct) || 0,
      inputs,
      outputs,
      snapshotInputs: { ...this.inputData }
    }, forceLog);
    this.bestSavedRun = this.runHistoryService.getBestRun(this.savedRuns);
  }

  get outputStrategyLabel(): string {
    const cur = localStorage.getItem('northrunway_output_strategy_v1') || 'rl';
    const map: Record<string, string> = {
      rl: 'ML Unified (RL/PPO)',
      mpc: 'MPC Optimizer',
      det: 'Deterministic',
      deterministic: 'Deterministic',
      self: 'Self Rule'
    };
    return map[cur] || String(cur).toUpperCase();
  }

  get pinnedBaselineRun(): SavedOptimizationRun | null {
    if (!this.pinnedBaselineId) return null;
    return this.savedRuns.find(r => r.id === this.pinnedBaselineId) || null;
  }

  get filteredSavedRuns(): SavedOptimizationRun[] {
    const q = (this.logFilterText || '').trim().toLowerCase();
    if (!q) return this.savedRuns;
    return this.savedRuns.filter(r => {
      const hay = [
        r.tag,
        r.scenarioName,
        r.strategy,
        r.tfsaEtf,
        r.rrspEtf,
        r.margEtf,
        r.timestamp,
        ...(r.inputs?.eventNames || [])
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  snapshotCurrentRun(): void {
    this.recordCurrentRun('snapshot', this.lastRunDurationMs, true, this.logTagDraft);
    this.logTagDraft = '';
  }

  togglePinBaseline(id: string): void {
    this.pinnedBaselineId = this.pinnedBaselineId === id ? null : id;
    this.runHistoryService.setPinnedBaselineId(this.pinnedBaselineId);
  }

  toggleExpandLog(id: string): void {
    this.expandedLogId = this.expandedLogId === id ? null : id;
  }

  onLogTagChange(run: SavedOptimizationRun, val: string): void {
    this.savedRuns = this.runHistoryService.updateTag(run.id, val);
  }

  deleteSavedRun(id: string): void {
    this.savedRuns = this.runHistoryService.deleteRun(id);
    if (this.pinnedBaselineId === id) this.pinnedBaselineId = null;
    if (this.expandedLogId === id) this.expandedLogId = null;
    this.bestSavedRun = this.runHistoryService.getBestRun(this.savedRuns);
  }

  fmtDeltaDollars(cur: number | undefined, base: number | undefined): string {
    if (cur === undefined || base === undefined) return '';
    const diff = cur - base;
    if (Math.abs(diff) < 500) return '0';
    return this.fmtSignedShort(diff);
  }

  fmtDeltaPct(cur: number | undefined, base: number | undefined): string {
    if (cur === undefined || base === undefined) return '';
    const diff = Math.round((cur - base) * 10) / 10;
    if (Math.abs(diff) < 0.05) return '0%';
    return `${diff > 0 ? '+' : ''}${diff.toFixed(1)}%`;
  }

  fmtDeltaMs(cur: number | undefined, base: number | undefined): string {
    if (cur === undefined || base === undefined || cur <= 0 || base <= 0) return '';
    const diff = Math.round(cur - base);
    if (Math.abs(diff) < 5) return '0ms';
    return `${diff > 0 ? '+' : ''}${diff}ms`;
  }

  activeFeatureBadges(run: SavedOptimizationRun): string[] {
    const f = run.inputs?.features;
    if (!f) return [];
    const out: string[] = [];
    if (f.floorLock) out.push('Floor-Lock');
    if (f.spendingSmile) out.push('Smile');
    if (f.spendDividendsFirst) out.push('Div+DTC');
    if (f.factorBuybacks) out.push('Buybacks');
    if (f.tailRiskShield) out.push('Shield');
    if (f.backToWork) out.push('Back-to-Work');
    if (f.rrspMeltdownMode && f.rrspMeltdownMode !== 'none') out.push(`Melt:${f.rrspMeltdownMode}`);
    if (f.incomeIndexed) out.push('Inc+CPI');
    if (f.inflationAdjusted) out.push('Real$');
    return out;
  }

  restoreSavedRun(run: SavedOptimizationRun): void {
    if (!run.snapshotInputs) return;
    this.sharedDataService.updateInputData({ ...run.snapshotInputs });
  }

  exportRunHistory(): void {
    this.runHistoryService.exportJson(this.savedRuns);
  }

  exportRunHistoryCsv(): void {
    this.runHistoryService.exportCsv(this.savedRuns);
  }

  clearRunHistory(): void {
    this.runHistoryService.clearHistory();
    this.savedRuns = [];
    this.bestSavedRun = null;
    this.pinnedBaselineId = null;
    this.expandedLogId = null;
  }

  runLegacyOptimizer(): void {
    this.saveRlSettings();
    if (!this.inputData) return;
    this.legacyResult = this.rlOptimizerService.optimizeLegacyEstate(
      this.inputData,
      Number(this.charityRatioPct) || 0,
      Number(this.currentAge) || 35,
      Number(this.lifeExpectancy) || 85,
      Math.min(80, Math.max(50, Number(this.evalRuns) || 60)),
      this.historicalWindow,
      this.getCurrentBenefitsConfig()
    );
  }

  legacyGiveMode: 'pct' | 'heirs_fixed' | 'charity_fixed' = 'pct';
  legacyFixedAmount = 2000000;

  setLegacyGiveMode(mode: 'pct' | 'heirs_fixed' | 'charity_fixed'): void {
    this.legacyGiveMode = mode;
    try { localStorage.setItem('northrunway_legacy_mode_v1', mode); } catch {}
    if (mode !== 'pct') {
      this.applyLegacyFixedAmount();
    } else {
      this.runLegacyOptimizer();
    }
  }

  onLegacyFixedAmountChange(): void {
    const clean = Math.max(0, Math.round(Number(this.legacyFixedAmount) || 0));
    this.legacyFixedAmount = clean;
    try { localStorage.setItem('northrunway_legacy_fixed_amt_v1', String(clean)); } catch {}
    this.applyLegacyFixedAmount();
  }

  private applyLegacyFixedAmount(): void {
    const baseEstate = Math.max(
      1,
      Number(this.legacyResult?.bestPlan?.p50CombinedLegacy || this.legacyResult?.bestPlan?.p50GrossEstate || 0)
    );
    if (this.legacyGiveMode === 'heirs_fixed') {
      const heirsShare = Math.min(1, Math.max(0, this.legacyFixedAmount / baseEstate));
      this.charityRatioPct = Math.max(0, Math.min(100, Math.round((1 - heirsShare) * 100)));
    } else if (this.legacyGiveMode === 'charity_fixed') {
      const charityShare = Math.min(1, Math.max(0, this.legacyFixedAmount / baseEstate));
      this.charityRatioPct = Math.max(0, Math.min(100, Math.round(charityShare * 100)));
    }
    this.runLegacyOptimizer();
  }

  setCharityRatio(pct: number): void {
    this.legacyGiveMode = 'pct';
    try { localStorage.setItem('northrunway_legacy_mode_v1', 'pct'); } catch {}
    this.charityRatioPct = Math.max(0, Math.min(100, Math.round(pct)));
    this.runLegacyOptimizer();
  }

  setActiveSection(section: 'summary' | 'goal' | 'legacy' | 'details'): void {
    this.activeSection = section;
    setTimeout(() => {
      if (section === 'summary' || section === 'details') {
        this.renderBurndownChart();
        this.renderAnnualUseChart();
      }
      if (section === 'goal') {
        this.renderFrontierChart();
      }
      if (section === 'details') {
        this.renderAnnualUseChart();
        this.renderComparisonChart();
    if (this.outputTab === 'frontier') this.renderSafetyFrontierChart();
      }
    }, 0);
  }

  cachedActionPlanSteps: { phase: string; rule: string }[] = [];

  private buildActionPlanSteps(): { phase: string; rule: string }[] {
    const curAge = Number(this.currentAge) || 35;
    const lifeExp = Number(this.lifeExpectancy) || 80;
    const cppAge = this.cppOasResult?.best.cppStartAge ?? 65;
    const oasAge = this.cppOasResult?.best.oasStartAge ?? 65;
    const sdpOrder = this.sdpResult?.optimalYear0Action ?? 'BALANCED';
    const orderText =
      sdpOrder === 'RRSP_FIRST'
        ? 'Draw RRSP first to avoid future 53.5% death tax, then Non-Reg, keep TFSA compounding'
        : sdpOrder === 'MARG_FIRST'
        ? 'Draw Non-Reg cost basis first (low tax), then RRSP, keep TFSA compounding'
        : sdpOrder === 'TFSA_FIRST'
        ? 'Spend TFSA first to preserve Non-Reg (0% charity CG) & RRSP for legacy'
        : 'Blend withdrawals across TFSA / RRSP / Non-Reg to stay in lowest tax bracket';
    const steps: { phase: string; rule: string }[] = [
      { phase: `Age ${curAge}–${Math.min(lifeExp, Math.min(cppAge, oasAge) - 1)}`, rule: orderText }
    ];
    if (lifeExp >= cppAge) {
      steps.push({
        phase: `Age ${cppAge}${oasAge !== cppAge ? ` / ${oasAge}` : ''}`,
        rule: `Start CPP @ ${cppAge} & OAS @ ${oasAge} for max lifetime after-tax benefits`
      });
    }
    if (lifeExp >= 71) {
      steps.push({
        phase: `Age 71+`,
        rule: `Take CRA mandatory RRIF minimums (5.28%+) & stay below OAS clawback`
      });
    }
    steps.push({
      phase: `Crashes (-10%+)`,
      rule: `Draw safest account first & trim discretionary spend 10%`
    });
    return steps;
  }

  onLegacyPlanningChange(): void { this.annualGiftAmount = Math.max(0, Math.round(Number(this.annualGiftAmount) || 0)); this.estateFreezeAge = Math.max(Math.round(Number(this.currentAge) || 35), Math.min(Math.round(Number(this.lifeExpectancy) || 80), Math.round(Number(this.estateFreezeAge) || 55))); try { localStorage.setItem('northrunway_legacy_planning_v1', JSON.stringify({ enableAnnualGifting: this.enableAnnualGifting, annualGiftAmount: this.annualGiftAmount, enableEstateFreeze: this.enableEstateFreeze, estateFreezeAge: this.estateFreezeAge })); } catch {} }
  private _legacyImpactCache: { key: string; val: any } | null = null;
  applyOptimalFreezeAge(): void { const opt = this.legacyPlanningImpact.optimalFreezeAge; if (opt > 0) { this.estateFreezeAge = opt; this.onLegacyPlanningChange(); } }
  get legacyPlanningImpact(): { giftTotalContributed: number; giftCompoundedValue: number; giftTaxSaved: number; freezeYears: number; freezeTaxSaved: number; holdcoFees: number; netBenefit: number; adjustedHeirsTotal: number; adjustedTerminalTax: number; optimalFreezeAge: number; optimalFreezeNet: number; trustRolloutFees: number } {
    const cacheKey = `${this.legacyResult?.bestPlan?.p50HeirsReceived ?? 0}|${this.legacyResult?.bestPlan?.p50TerminalTax ?? 0}|${this.enableAnnualGifting}|${this.annualGiftAmount}|${this.enableEstateFreeze}|${this.estateFreezeAge}|${this.currentAge}|${this.lifeExpectancy}|${this.densityFocusModel}|${this.protectPrincipalP10}|${this.safetyFloorAmount}`;
    if (this._legacyImpactCache && this._legacyImpactCache.key === cacheKey) return this._legacyImpactCache.val;
    const zero = { giftTotalContributed: 0, giftCompoundedValue: 0, giftTaxSaved: 0, freezeYears: 0, freezeTaxSaved: 0, holdcoFees: 0, netBenefit: 0, adjustedHeirsTotal: this.legacyResult?.bestPlan.p50HeirsReceived ?? 0, adjustedTerminalTax: this.legacyResult?.bestPlan.p50TerminalTax ?? 0, optimalFreezeAge: Math.round(Number(this.estateFreezeAge) || 55), optimalFreezeNet: 0, trustRolloutFees: 0 };
    if (!this.legacyResult) return zero;
    const bp = this.legacyResult.bestPlan;
    const curAge = Math.round(Number(this.currentAge) || 35);
    const endAge = Math.round(Number(this.lifeExpectancy) || 80);
    const horizon = Math.max(1, this.legacyResult.horizonYears || (endAge - curAge));
    const rReal = 0.05;
    let giftTotalContributed = 0, giftCompoundedValue = 0, giftTaxSaved = 0;
    if (this.enableAnnualGifting && this.annualGiftAmount > 0) {
      giftTotalContributed = Math.round(this.annualGiftAmount * horizon);
      const rawFv = this.annualGiftAmount * ((Math.pow(1 + rReal, horizon) - 1) / rReal);
      giftCompoundedValue = Math.round(Math.min(rawFv, bp.p50HeirsReceived * 0.85));
      giftTaxSaved = Math.round(Math.min(bp.p50TerminalTax, giftCompoundedValue * 0.5 * 0.535 * 0.5));
    }
    const cloud: any = this.result?.densityCloud;
    const acctQ = this.densityFocusModel === 'mpc' ? cloud?.mpcAccountQuantiles : this.densityFocusModel === 'deterministic' ? cloud?.detAccountQuantiles : cloud?.rlAccountQuantiles;
    const margP50: number[] = acctQ?.marg?.p50 || [];
    const totalP50: number[] = (this.densityFocusModel === 'mpc' ? cloud?.mpcQuantiles?.p50 : this.densityFocusModel === 'deterministic' ? cloud?.detQuantiles?.p50 : cloud?.rlQuantiles?.p50) || [];
    const nonRegToHeirs = Math.max(0, bp.avgRouting?.nonRegToHeirsGross || 0);
    const maxTaxCap = Math.max(0, bp.p50TerminalTax - giftTaxSaved);
    const safeNeed = Math.max(1000000, this.protectPrincipalP10 ? (Number(this.safetyFloorAmount) || 0) : 0);
    const evalFreezeAt = (age: number) => {
      const yrs = Math.max(0, endAge - age);
      if (yrs <= 0) return { yrs: 0, taxSaved: 0, fees: 0, rollout: 0, net: 0 };
      const idx = Math.max(0, Math.min(margP50.length - 1, age - curAge));
      let postShare = Math.min(1, yrs / horizon);
      if (margP50.length > 2) {
        const endM = Math.max(1, Number(margP50[margP50.length - 1]) || 0);
        const curM = Math.max(0, Number(margP50[idx]) || 0);
        postShare = Math.max(0, Math.min(1, (endM - curM) / endM));
      }
      // Require personal safety cushion before freezing so retiree doesn't lock away needed capital
      const balAtA = totalP50.length > idx ? Number(totalP50[idx]) || 0 : Infinity;
      const safetyPenalty = balAtA < safeNeed ? (safeNeed - balAtA) * 0.25 : 0;
      const estNonRegCgTax = Math.min(maxTaxCap, nonRegToHeirs * 0.65 * 0.5 * 0.535);
      const taxSaved = Math.round(estNonRegCgTax * postShare);
      const fees = Math.round(8000 + yrs * 5000);
      const rollout = Math.floor(yrs / 21) * 12000;
      return { yrs, taxSaved, fees, rollout, net: Math.round(taxSaved - fees - rollout - safetyPenalty) };
    };
    let optimalFreezeAge = curAge, optimalFreezeNet = -Infinity;
    for (let a = curAge; a < endAge; a++) {
      const ev = evalFreezeAt(a);
      if (ev.net > optimalFreezeNet) { optimalFreezeNet = ev.net; optimalFreezeAge = a; }
    }
    if (!Number.isFinite(optimalFreezeNet)) optimalFreezeNet = 0;
    let freezeYears = 0, freezeTaxSaved = 0, holdcoFees = 0, trustRolloutFees = 0;
    if (this.enableEstateFreeze) {
      const sel = evalFreezeAt(Math.round(Number(this.estateFreezeAge) || optimalFreezeAge));
      freezeYears = sel.yrs; freezeTaxSaved = sel.taxSaved; holdcoFees = sel.fees; trustRolloutFees = sel.rollout;
    }
    const totalTaxSaved = giftTaxSaved + freezeTaxSaved;
    const netBenefit = totalTaxSaved - holdcoFees - trustRolloutFees;
    const out = { giftTotalContributed, giftCompoundedValue, giftTaxSaved, freezeYears, freezeTaxSaved, holdcoFees, netBenefit, adjustedHeirsTotal: Math.max(0, Math.round(bp.p50HeirsReceived + netBenefit)), adjustedTerminalTax: Math.max(0, Math.round(bp.p50TerminalTax - totalTaxSaved)), optimalFreezeAge, optimalFreezeNet, trustRolloutFees };
    this._legacyImpactCache = { key: cacheKey, val: out };
    return out;
  }
  get legacySplitPcts(): { heirs: number; charity: number; tax: number } {
    if (!this.legacyResult) return { heirs: 0, charity: 0, tax: 0 };
    const bp = this.legacyResult.bestPlan;
    const total = Math.max(1, bp.p50HeirsReceived + bp.p50CharityReceived + bp.p50TerminalTax);
    return {
      heirs: (bp.p50HeirsReceived / total) * 100,
      charity: (bp.p50CharityReceived / total) * 100,
      tax: (bp.p50TerminalTax / total) * 100
    };
  }

  onBenefitsChange(): void {
    this.userOverrodeBenefits = true;
    this.saveRlSettings();
    if (!this.isTraining) {
      this.trainAgent();
    }
  }

  onAssetLocationModeChange(): void {
    this.saveRlSettings();
    if (!this.isTraining) {
      this.trainAgent();
    }
  }

  private getCurrentConfig() {
    const curAge = Number(this.currentAge) || 35;
    const lifeExp = Math.max(curAge + 1, Number(this.lifeExpectancy) || 80);
    const maxHorizon = Math.max(1, Math.min(80, Math.round(lifeExp - curAge)));
    const common = {
      currentAge: curAge,
      canadianBenefits: this.getCurrentBenefitsConfig(),
      protectPrincipalP10: this.protectPrincipalP10,
      floorLockAmount: this.protectPrincipalP10 && this.inputData?.floorLockGuardrail
        ? (Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0)
        : 0,
      dynamicBudgetConfig: this.inputData?.dynamicBudgetConfig, incomeRecessionConfig: this.inputData?.incomeRecessionConfig, indexIncomeToInflation: !!this.inputData?.indexIncomeToInflation, dynamicAggroConfig: this.inputData?.dynamicAggroConfig, spendPctConfig: this.inputData?.spendMode === 'pct' && Number(this.inputData?.spendPctOfNetWorth) > 0
        ? {
            pct: Number(this.inputData.spendPctOfNetWorth),
            minAmount: Math.max(0, Number(this.inputData?.spendMinAmount) || 0),
            maxAmount: Math.max(0, Number(this.inputData?.spendMaxAmount) || 0),
            dynamicPct: Boolean(this.inputData?.spendDynamicPct)
          }
        : undefined,
      backToWorkConfig: this.inputData?.enableBackToWork
        ? {
            enabled: true,
            years: Math.max(1, Math.min(30, Number(this.inputData?.backToWorkYears) || 10)),
            annualIncome: Math.max(0, Number(String(this.inputData?.backToWorkIncome ?? 40000).replace(/[^0-9.-]/g, '')) || 0),
            triggerBalance: ((Number(String(this.inputData?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(this.inputData?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(this.inputData?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * (1 - Math.max(5, Math.min(80, Number(this.inputData?.backToWorkCrashPct) || 20)) / 100),
            recoverBalance: ((Number(String(this.inputData?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(this.inputData?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) + (Number(String(this.inputData?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0)) * ((this.inputData?.backToWorkEndMode === 'pct' ? Math.max(50, Math.min(200, Number(this.inputData?.backToWorkRecoverPct) || 100)) : 100) / 100),
            startAge: curAge,
            untilRecovery: true
          }
        : undefined,
      historicalWindow: this.historicalWindow,
      episodes: 0,
      evalRuns: Math.min(80, Math.max(40, Number(this.evalRuns) || 60)),
      targetYears: Math.min(maxHorizon, Number(this.targetYears) || maxHorizon),
      maxYears: maxHorizon
    };

    if (this.assetLocationMode === 'vanguard_etf') {
      const t = VANGUARD_ETFS[this.tfsaEtf];
      const r = VANGUARD_ETFS[this.rrspEtf];
      const m = VANGUARD_ETFS[this.margEtf];
      return {
        ...common,
        useHistoricalVanguard: true,
        tfsaEtf: this.tfsaEtf,
        rrspEtf: this.rrspEtf,
        margEtf: this.margEtf,
        meanReturn: (t.histMean + r.histMean + m.histMean) / 3.0,
        stdDev: Math.max(t.histStd, r.histStd, m.histStd),
        tfsaMean: t.histMean,
        tfsaStd: t.histStd,
        rrspMean: r.histMean,
        rrspStd: r.histStd,
        margMean: m.histMean,
        margStd: m.histStd
      };
    }

    const baseMean = Number(this.interestRatePct) / 100;
    const baseStd = Math.max(0.0, Number(this.volatilityPct) / 100);
    if (this.assetLocationMode === 'uniform') {
      return {
        ...common,
        useHistoricalVanguard: false,
        meanReturn: baseMean,
        stdDev: baseStd
      };
    }
    const tm = Number(this.tfsaMeanPct) / 100;
    const ts = Math.max(0.0, Number(this.tfsaStdPct) / 100);
    const rm = Number(this.rrspMeanPct) / 100;
    const rs = Math.max(0.0, Number(this.rrspStdPct) / 100);
    const mm = Number(this.margMeanPct) / 100;
    const ms = Math.max(0.0, Number(this.margStdPct) / 100);
    return {
      ...common,
      useHistoricalVanguard: false,
      meanReturn: (tm + rm + mm) / 3.0,
      stdDev: Math.max(ts, rs, ms),
      tfsaMean: tm,
      tfsaStd: ts,
      rrspMean: rm,
      rrspStd: rs,
      margMean: mm,
      margStd: ms
    };
  }

  async trainAgent(): Promise<void> {
    this.saveRlSettings();
    if (!this.inputData || this.isTraining) return;

    this.isTraining = true;
    this.progressPct = 0;
    this.currentEpisode = 0;
    this.latestAvgLifespan = 0;

    const preCacheKey = this.computeEvalCacheKey();
    const cached = this.loadCachedEval(preCacheKey);
    if (cached && cached.result?.densityCloud && cached.result?.pathComparison?.rlTrajectory?.steps?.[1]?.taxableIncome !== undefined && typeof cached.result?.randomStats?.avgNetLegacy === 'number' && cached.result?.densityCloud?.rlAccountQuantiles?.tfsa?.p50?.length) {
      this.tfsaEtf = cached.tfsaEtf || this.tfsaEtf;
      this.rrspEtf = cached.rrspEtf || this.rrspEtf;
      this.margEtf = cached.margEtf || this.margEtf;
      if (cached.unifiedResult) this.unifiedResult = cached.unifiedResult;
      if (cached.goalResult) this.goalResult = cached.goalResult;
      if (cached.legacyResult) this.legacyResult = cached.legacyResult;
      if (!this.goalResult || !this.legacyResult) {
        this.runTargetGoalOptimizer();
      }
      this.result = cached.result;
      this.pathComparison = cached.result.pathComparison;
      this.sharedService.setHasSurplus((cached.result.rlStats?.successRate ?? 0) >= 0.85);
      this.buildCombinedAnnualRows();
      this.progressPct = 100;
      this.isTraining = false;
      this.mcRefiningActive = false;
      setTimeout(() => this.renderCharts(), 15);
      return;
    }

    const runStartMs = performance.now();
    // Pick winning ETF mix FIRST so burndown simulation immediately uses the exact current winner
    this.runTargetGoalOptimizer();
    const cfg = this.getCurrentConfig();

    try {
      const evalResult = await this.rlOptimizerService.trainAndEvaluate(
        this.inputData,
        cfg,
        (prog: TrainingProgress) => {
          this.currentEpisode = prog.episode;
          this.evalRuns = prog.totalEpisodes;
          this.progressPct = Math.round((prog.episode / prog.totalEpisodes) * 100);
          this.latestAvgLifespan = prog.avgLifespan;
        },
        this.selectedPathScenario
      );

      let chosenEval = evalResult;
      const activeFloorAmt = Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0;
      const activeWorstPct = Math.max(1, Math.min(50, Number(this.safetyFloorWorstPct) || 10));
      if (this.protectPrincipalP10 && activeFloorAmt > 0 && this.assetLocationMode === 'vanguard_etf' && chosenEval.densityCloud) {
        const evalMinPlotted = (res: any): number => {
          const cloud = res?.densityCloud;
          if (!cloud) return 0;
          const lifeHorizon = Math.max(1, Math.round((Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35)));
          const viewMaxYear = Math.min(cloud.maxYear, lifeHorizon);
          const endIdx = (arr: number[] | undefined) => (arr && arr.length ? arr[Math.min(viewMaxYear, arr.length - 1)] : 0);
          const cands = [
            { life: res.mpcStats.avgLifespan, p50End: endIdx(cloud.mpcQuantiles.p50), p05End: endIdx(cloud.mpcQuantiles.p025 ?? cloud.mpcQuantiles.p10), q: cloud.mpcQuantiles },
            { life: res.rlStats.avgLifespan, p50End: endIdx(cloud.rlQuantiles.p50), p05End: endIdx(cloud.rlQuantiles.p025 ?? cloud.rlQuantiles.p10), q: cloud.rlQuantiles },
            { life: res.deterministicStats.avgLifespan, p50End: endIdx(cloud.detQuantiles.p50), p05End: endIdx(cloud.detQuantiles.p025 ?? cloud.detQuantiles.p10), q: cloud.detQuantiles }
          ];
          cands.sort((a, b) => {
            if (Math.abs(b.life - a.life) > 0.05) return b.life - a.life;
            if (Math.abs(b.p50End - a.p50End) > 1000) return b.p50End - a.p50End;
            return b.p05End - a.p05End;
          });
          const aq = cands[0].q;
          const realSlice = (arr: number[]) => arr.slice(0, viewMaxYear + 1).map((v, idx) => (idx > 0 ? toRealDollars(v, idx, 0.023) : v));
          const p50 = realSlice(aq.p50);
          const q10 = realSlice(aq.p10 ?? aq.p50);
          const q025 = realSlice(aq.p025 ?? aq.p10 ?? aq.p50);
          let minVal = Infinity;
          for (let i = 0; i < p50.length; i++) {
            let fv = p50[i];
            if (activeWorstPct <= 2.5) fv = q025[i];
            else if (activeWorstPct <= 10) fv = q025[i] + (q10[i] - q025[i]) * ((activeWorstPct - 2.5) / 7.5);
            else fv = q10[i] + (p50[i] - q10[i]) * Math.min(1, (activeWorstPct - 10) / 40);
            if (fv < minVal) minVal = fv;
          }
          return Number.isFinite(minVal) ? minVal : 0;
        };
        let bestMin = evalMinPlotted(chosenEval);
        if (!this.safetySliderActive && bestMin < activeFloorAmt - 1) {
          const initKey = `${this.tfsaEtf}_${this.rrspEtf}_${this.margEtf}`;
          const conservativeLadder: [VanguardTicker, VanguardTicker, VanguardTicker, string][] = [
            ['VGRO', 'VOO', 'HXS', '80/20 Tax-Alpha (VGRO / VOO-RRSP / HXS)'],
            ['VEQT', 'VBAL', 'HXS', 'Growth + Bond Core (VEQT / VBAL / HXS)'],
            ['VGRO', 'VGRO', 'VGRO', 'Balanced Growth 80/20 (VGRO Everywhere)'],
            ['VGRO', 'VBAL', 'VGRO', 'Growth-Tilted 75/25 (VGRO / VBAL / VGRO)'],
            ['VBAL', 'VBAL', 'VBAL', 'Classic 60/40 (VBAL Everywhere)'],
            ['VCNS', 'VCNS', 'VCNS', 'Defensive 40/60 (VCNS Everywhere)'],
            ['VEQT', 'VAB', 'VSC', 'Barbell Shield (VEQT / VAB / VSC)'],
            ['VSC', 'VSC', 'VSC', 'Short-Bond Shield (VSC Everywhere)'],
            ['VAB', 'VAB', 'VAB', 'Capital Preservation (VAB Bonds)'],
            ['CASH', 'CASH', 'CASH', 'Cash Principal Shield (CASH.TO Everywhere)']
          ];
          let bestChoice: { t: VanguardTicker; r: VanguardTicker; m: VanguardTicker; lbl: string; res: any; minVal: number } | null = null;
          for (const [t, r, m, lbl] of conservativeLadder) {
            if (`${t}_${r}_${m}` === initKey) continue;
            this.tfsaEtf = t; this.rrspEtf = r; this.margEtf = m;
            const fastCfg = { ...this.getCurrentConfig(), evalRuns: 24, rrspMeltdownMode: 'none' as const };
            const candRes = await this.rlOptimizerService.trainAndEvaluate(
              this.inputData,
              fastCfg,
              () => {},
              this.selectedPathScenario
            );
            const candMin = evalMinPlotted(candRes);
            if (!bestChoice || candMin > bestChoice.minVal) {
              bestChoice = { t, r, m, lbl, res: candRes, minVal: candMin };
            }
            if (candMin >= activeFloorAmt - 1) {
              bestChoice = { t, r, m, lbl, res: candRes, minVal: candMin };
              break;
            }
          }
          if (bestChoice && bestChoice.minVal > bestMin) {
            this.tfsaEtf = bestChoice.t;
            this.rrspEtf = bestChoice.r;
            this.margEtf = bestChoice.m;
            chosenEval = bestChoice.res;
            if (this.unifiedResult?.winner?.genome) {
              this.unifiedResult.winner.genome.tfsaEtf = bestChoice.t;
              this.unifiedResult.winner.genome.rrspEtf = bestChoice.r;
              this.unifiedResult.winner.genome.margEtf = bestChoice.m;
              this.unifiedResult.winner.genome.label = bestChoice.lbl;
              if (bestChoice.r !== 'VOO') {
                this.unifiedResult.winner.avgFwtSaved = 0;
              }
              if (Array.isArray(this.unifiedResult.winner.yearlyPlan)) {
                for (const yr of this.unifiedResult.winner.yearlyPlan) {
                  yr.tfsaEtf = bestChoice.t;
                  yr.rrspEtf = bestChoice.r;
                  yr.margEtf = bestChoice.m;
                }
              }
              if (Array.isArray(this.unifiedResult.winner.summaryBadges)) {
                this.unifiedResult.winner.summaryBadges = this.unifiedResult.winner.summaryBadges.filter((b: string) => {
                  if (bestChoice!.r !== 'VOO' && b.includes('VOO')) return false;
                  if (bestChoice!.m !== 'HXS' && b.includes('HXS')) return false;
                  return true;
                });
              }
            }
            this.saveRlSettings();
          } else {
            const [origT, origR, origM] = initKey.split('_') as [VanguardTicker, VanguardTicker, VanguardTicker];
            this.tfsaEtf = origT; this.rrspEtf = origR; this.margEtf = origM;
          }
        }
      }

      this.result = chosenEval;
      this.sharedService.setHasSurplus(chosenEval.rlStats.successRate >= 0.85);
      this.pathComparison = chosenEval.pathComparison;
      this.buildCombinedAnnualRows();
      this.lastRunDurationMs = Math.round(performance.now() - runStartMs);
      this.recordCurrentRun('fresh', this.lastRunDurationMs);
      this.saveCachedEval(preCacheKey, chosenEval);
    } catch (err) {
      console.error('RL evaluation failed:', err);
    } finally {
      this.progressPct = 100;
      this.isTraining = false;
      setTimeout(() => {
          this.renderCharts();
          setTimeout(() => this.runProgressiveMonteCarlo(++this.mcRefineSeq), 250);
      }, 20);
    }
  }

  private async runProgressiveMonteCarlo(seq: number): Promise<void> {
    if (!this.inputData || !this.result?.densityCloud) return;
    const tiers = [140, 240];
    const getBands = (res: any): number[][] => {
      const dc = res?.densityCloud?.mpcQuantiles || res?.densityCloud?.rlQuantiles || {};
      const p50: number[] = dc.p50 || [];
      const q90: number[] = dc.p90 || p50;
      const q10: number[] = dc.p10 || p50;
      const q975: number[] = dc.p975 || q90;
      const q025: number[] = dc.p025 || q10;
      return [p50, q90, q10, q975, q025];
    };
    // Measure visual delta across every year & every quantile band (not just endpoints)
    const computeMaxDelta = (prev: number[][], cur: number[][]): number => {
      let sumDelta = 0;
      let count = 0;
      for (let b = 0; b < Math.min(prev.length, cur.length); b++) {
        const a = prev[b];
        const c = cur[b];
        const n = Math.min(a.length, c.length);
        for (let i = 1; i < n; i++) {
          const denom = Math.max(50_000, Math.abs(a[i] || 0));
          sumDelta += Math.abs((c[i] || 0) - (a[i] || 0)) / denom;
          count++;
        }
      }
      return count > 0 ? sumDelta / count : 1;
    };
    // Measure curve squiggliness (normalized mean second derivative across bands)
    const computeRoughness = (bands: number[][]): number => {
      let total = 0;
      let count = 0;
      for (const arr of bands) {
        for (let i = 1; i < arr.length - 1; i++) {
          const y = Math.max(50_000, Math.abs(arr[i] || 0));
          const curv = Math.abs((arr[i - 1] || 0) - 2 * (arr[i] || 0) + (arr[i + 1] || 0)) / y;
          total += curv;
          count++;
        }
      }
      return count > 0 ? total / count : 0;
    };

    let prevBands = getBands(this.result);
    this.mcRefiningActive = true;
    let consecutiveStable = 0;
    for (const nPaths of tiers) {
      await new Promise(r => setTimeout(r, 120));
      if (seq !== this.mcRefineSeq || !this.inputData) {
        this.mcRefiningActive = false;
        return;
      }
      this.mcRefiningCount = nPaths;
      try {
        const cfg = this.getCurrentConfig();
        cfg.evalRuns = nPaths;
        const nextRes = await this.rlOptimizerService.trainAndEvaluate(this.inputData, cfg, undefined, this.selectedPathScenario);
        if (seq !== this.mcRefineSeq) {
          this.mcRefiningActive = false;
          return;
        }
        const curBands = getBands(nextRes);
        const meanDelta = computeMaxDelta(prevBands, curBands);
        const roughness = computeRoughness(curBands);
        this.result = nextRes;
        this.pathComparison = nextRes.pathComparison;
        prevBands = curBands;
        const converged = meanDelta < 0.015 && roughness < 0.04;
        const isLast = nPaths === tiers[tiers.length - 1];
        if (converged || isLast) {
          this.buildCombinedAnnualRows();
          this.renderBurndownChart();
          this.saveCachedEval(this.computeEvalCacheKey(), this.result);
          break;
        }
      } catch {
        break;
      }
    }
    if (seq === this.mcRefineSeq) {
      this.mcRefiningActive = false;
    }
  }

  onSelfRuleChange(): void {
    try {
      localStorage.setItem('northrunway_self_rule_v1', JSON.stringify({
        mode: this.selfRuleMode,
        orderKey: this.selfRuleOrderKey,
        tfsaPct: this.selfRuleTfsaPct,
        rrspPct: this.selfRuleRrspPct,
        margPct: this.selfRuleMargPct
      }));
    } catch {}
    if (this.selfRuleActive && this.inputData) {
      this.runSelfRuleMonteCarlo();
    }
  }

  async runSelfRuleMonteCarlo(): Promise<void> {
    if (!this.inputData || this.selfRuleRunning) return;
    this.selfRuleRunning = true;
    const selfStartMs = performance.now();
    try {
      const cfg = this.getCurrentConfig();
      const order = (this.selfRuleOrderKey || 'rrsp,marg,tfsa').split(',') as ('tfsa' | 'rrsp' | 'marg')[];
      this.selfRuleResult = await this.rlOptimizerService.evaluateSelfRule(this.inputData, cfg, {
        mode: this.selfRuleMode,
        order,
        tfsaPct: Number(this.selfRuleTfsaPct) || 0,
        rrspPct: Number(this.selfRuleRrspPct) || 0,
        margPct: Number(this.selfRuleMargPct) || 0,
        runs: 160
      });
      this.lastRunDurationMs = Math.round(performance.now() - selfStartMs);
      this.recordCurrentRun('self_rule', this.lastRunDurationMs);
      if (this.result) {
        this.renderBurndownChart();
        this.renderAccountBurndownChart();
        this.renderAnnualUseChart();
      }
    } catch (err) {
      console.error('Self rule MC failed:', err);
    } finally {
      this.selfRuleRunning = false;
    }
  }

  setDensityView(focusModel: 'rl' | 'mpc' | 'deterministic' | 'all' = this.densityFocusModel): void {
    this.burndownViewMode = 'density';
    this.densityFocusModel = focusModel;
    this.renderBurndownChart();
  }

  toggleDensityHorizon(): void {
    this.densityHorizonMode = this.densityHorizonMode === 'target' ? 'full' : 'target';
    this.renderBurndownChart();
  }

  toggleDensityScale(): void {
    this.densityYScale = this.densityYScale === 'linear' ? 'logarithmic' : 'linear';
    try { localStorage.setItem('northrunway_density_y_scale_v1', this.densityYScale); } catch {}
    this.saveRlSettings();
    this.renderBurndownChart();
  }

  get effectiveXAxisMaxAge(): number {
    const minA = (Number(this.currentAge) || 35) + 2;
    const maxA = Math.max(minA, Number(this.lifeExpectancy) || 80);
    const raw = this.xAxisMaxAge !== null ? this.xAxisMaxAge : maxA;
    return Math.max(minA, Math.min(maxA, Math.round(raw)));
  }

  onXAxisMaxAgeChange(val: number): void {
    const minA = (Number(this.currentAge) || 35) + 2;
    const maxA = Math.max(minA, Number(this.lifeExpectancy) || 80);
    const clamped = Math.max(minA, Math.min(maxA, Math.round(Number(val) || maxA)));
    this.xAxisMaxAge = clamped;
    try { localStorage.setItem(this.XAXIS_ZOOM_STORAGE_KEY, String(clamped)); } catch {}
    this.renderBurndownChart();
  }

  setOutputTab(tab: 'networth' | 'burndown' | 'allocation' | 'frontier' | 'log'): void {
    this.outputTab = tab;
    try { localStorage.setItem('northrunway_output_tab_v1', tab); } catch {}
    setTimeout(() => {
      if (tab === 'networth') {
        if (this.burndownChart) this.burndownChart.resize();
        else this.renderBurndownChart();
      } else if (tab === 'burndown') {
        requestAnimationFrame(() => {
          if (this.accountBurndownChart) {
            this.accountBurndownChart.resize();
            this.accountBurndownChart.update('none');
          } else {
            this.renderAccountBurndownChart();
          }
        });
      } else if (tab === 'frontier') {
        requestAnimationFrame(() => this.renderSafetyFrontierChart());
      } else {
        if (this.annualUseChart) this.annualUseChart.resize();
        else this.renderAnnualUseChart();
      }
    }, 20);
  }

  toggleHeatmap(): void {
    this.showHeatmap = !this.showHeatmap;
    try { localStorage.setItem('northrunway_show_heatmap_v1', this.showHeatmap ? '1' : '0'); } catch {}
    this.saveRlSettings();
    this.renderBurndownChart();
  }

  toggleLines(): void {
    this.showLines = !this.showLines;
    try { localStorage.setItem('northrunway_show_lines_v1', this.showLines ? '1' : '0'); } catch {}
    this.saveRlSettings();
    this.renderBurndownChart();
  }

  get activeTailOption() {
    return this.tailWorstOptions[this.tailWorstIdx] || this.tailWorstOptions[2];
  }

  onTailWorstChange(idx: number): void {
    this.tailWorstIdx = Math.max(0, Math.min(this.tailWorstOptions.length - 1, Math.round(Number(idx) || 0)));
    try { localStorage.setItem('northrunway_tail_worst_idx_v1', String(this.tailWorstIdx)); } catch {}
    this.saveRlSettings();
    this.renderBurndownChart();
  }

  toggleSpaghetti(): void {
    this.showSpaghettiPaths = !this.showSpaghettiPaths;
    this.saveRlSettings();
    this.renderBurndownChart();
  }

  onPathScenarioChange(scenario: PathScenarioType): void {
    this.burndownViewMode = 'single';
    this.selectedPathScenario = scenario;
    if (scenario === 'random') {
      this.randomSeed = Math.floor(1000 + Math.random() * 9000);
    }
    this.refreshPathComparisonOnly();
  }

  rerollRandomPath(): void {
    this.burndownViewMode = 'single';
    this.selectedPathScenario = 'random';
    this.randomSeed = Math.floor(1000 + Math.random() * 9000);
    this.refreshPathComparisonOnly();
  }

  onAnnualModelChange(model: 'rl' | 'mpc' | 'deterministic'): void {
    this.selectedAnnualModel = model;
    this.renderAnnualUseChart();
  }

  private refreshPathComparisonOnly(): void {
    if (!this.inputData) return;
    const cfg = this.getCurrentConfig();
    this.pathComparison = this.rlOptimizerService.buildPathComparison(
      this.inputData,
      cfg,
      this.selectedPathScenario,
      this.randomSeed
    );
    this.buildCombinedAnnualRows();
    setTimeout(() => {
      this.renderBurndownChart();
      this.renderAnnualUseChart();
    }, 20);
  }

  private buildCombinedAnnualRows(): void {
    if (!this.pathComparison) {
      this.annualTableRows = [];
      return;
    }
    const rlSteps = this.pathComparison.rlTrajectory.steps;
    const mpcSteps = this.pathComparison.mpcTrajectory.steps;
    const detSteps = this.pathComparison.detTrajectory.steps;
    const maxLen = Math.max(rlSteps.length, mpcSteps.length, detSteps.length);

    const rows: CombinedAnnualRow[] = [];
    for (let i = 1; i < maxLen; i++) {
      const rStep = rlSteps[i];
      const mStep = mpcSteps[i];
      const dStep = detSteps[i];
      const yr = rStep?.year ?? mStep?.year ?? dStep?.year ?? i;
      const mktRet =
        rStep?.marketReturnPct ??
        mStep?.marketReturnPct ??
        dStep?.marketReturnPct ??
        0;
      rows.push({
        year: yr,
        marketReturnPct: mktRet,
        rl: rStep,
        mpc: mStep,
        det: dStep
      });
    }
    this.annualTableRows = rows;
  }

  private renderCharts(): void {
    this.renderBurndownChart();
    this.renderAnnualUseChart();
    this.renderComparisonChart();
  }

  private renderBurndownChart(): void {
    if (!this.pathComparison) return;
    const prevDisplayedBands = this.currentDisplayedBands
      ? {
          p50: this.currentDisplayedBands.p50.slice(),
          q90: this.currentDisplayedBands.q90.slice(),
          q10: this.currentDisplayedBands.q10.slice(),
          q975: this.currentDisplayedBands.q975.slice(),
          q025: this.currentDisplayedBands.q025.slice()
        }
      : null;
    const ctx = document.getElementById('RlBurndownChart') as HTMLCanvasElement;
    if (!ctx) return;

    this.burndownChart?.destroy();

    if (this.burndownViewMode === 'density' && this.result?.densityCloud) {
      const cloud = this.result.densityCloud;
      // Focus X-axis on Target Horizon (+10 yrs) by default when portfolios last 80-100 yrs,
      // or show full horizon if user toggles 'Full Horizon'
      const lifeHorizon = Math.max(1, Math.round((Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35)));
      const zoomHorizon = Math.max(2, Math.round(this.effectiveXAxisMaxAge - (Number(this.currentAge) || 35)));
      const fullHorizonYear = Math.min(cloud.maxYear, lifeHorizon);
      const viewMaxYear = Math.min(fullHorizonYear, zoomHorizon);

      const sliceY = (arr: number[]) =>
        arr.slice(0, viewMaxYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.023) : v));
      const labels: string[] = [];
      for (let y = 0; y <= viewMaxYear; y++) labels.push(`Age ${this.currentAge + y}`);

      const datasets: any[] = [];

      // Auto-pick the true winning strategy across MPC, RL, and Static:
      // Rank by (1) avgLifespan, (2) median wealth at horizon, (3) Bottom 5% safety floor (no arbitrary MPC bias)
      const endIdx = (arr: number[] | undefined) => (arr && arr.length ? arr[Math.min(fullHorizonYear, arr.length - 1)] : 0);
      const modelCandidates: { key: 'mpc' | 'rl' | 'deterministic'; label: string; life: number; p50End: number; p05End: number; q: any }[] = [
        { key: 'mpc', label: 'Dynamic MPC', life: this.result.mpcStats.avgLifespan, p50End: endIdx(cloud.mpcQuantiles.p50), p05End: endIdx(cloud.mpcQuantiles.p025 ?? cloud.mpcQuantiles.p10), q: cloud.mpcQuantiles },
        { key: 'rl', label: 'Stochastic RL', life: this.result.rlStats.avgLifespan, p50End: endIdx(cloud.rlQuantiles.p50), p05End: endIdx(cloud.rlQuantiles.p025 ?? cloud.rlQuantiles.p10), q: cloud.rlQuantiles },
        { key: 'deterministic', label: 'Static / RRSP-First', life: this.result.deterministicStats.avgLifespan, p50End: endIdx(cloud.detQuantiles.p50), p05End: endIdx(cloud.detQuantiles.p025 ?? cloud.detQuantiles.p10), q: cloud.detQuantiles }
      ];
      modelCandidates.sort((a, b) => {
        if (Math.abs(b.life - a.life) > 0.05) return b.life - a.life;
        if (Math.abs(b.p50End - a.p50End) > 1000) return b.p50End - a.p50End;
        return b.p05End - a.p05End;
      });
      const forcedWinner = this.densityFocusModel !== 'all' ? modelCandidates.find(c => c.key === this.densityFocusModel) : undefined;
      const winner = forcedWinner || modelCandidates[0];
      const bestModelKey = winner.key;
      const useSelf = this.selfRuleActive && !!this.selfRuleResult;
      const bestModelLabel = useSelf ? 'Self Rule' : winner.label;
      const activeQ = useSelf ? this.selfRuleResult!.quantiles : winner.q;
      const bandRgb = '59, 130, 246';

      const makeGoalLine = (label: string, value: number, color: string) => ({
        label,
        data: labels.map(() => value),
        borderColor: color,
        backgroundColor: 'transparent',
        borderWidth: 1,
        borderDash: [3, 5],
        pointRadius: 0,
        pointHoverRadius: 0,
        fill: false,
        order: 20
      });

      const q025 = sliceY(activeQ.p025 ?? activeQ.p10);
      const q10 = sliceY(activeQ.p10 ?? q025);
      const q90 = sliceY(activeQ.p90);
      const q975 = sliceY(activeQ.p975 ?? activeQ.p90);
      const p50Line = sliceY(activeQ.p50);

      // Helper: find the exact age when the Median (P50) curve first crosses each goal
      const sliceFull = (arr: number[]) =>
        (arr || []).slice(0, fullHorizonYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.023) : v));
      const fullP50 = sliceFull(activeQ.p50);
      const fullQ90 = sliceFull(activeQ.p90);
      const fullQ10 = sliceFull(activeQ.p10 ?? activeQ.p50);
      const fullQ975 = sliceFull(activeQ.p975 ?? activeQ.p90);
      const fullQ025 = sliceFull(activeQ.p025 ?? activeQ.p10 ?? activeQ.p50);
      const findCrossAge = (goalVal: number): string => {
        const idx = fullP50.findIndex(v => v >= goalVal);
        if (idx === -1) return `>${this.lifeExpectancy}`;
        return `Age ${this.currentAge + idx}`;
      };
      const goalDefs = [
        ...(this.goalLines || []).filter(g => g.amount > 0).map(g => ({
          value: g.amount,
          title: `${((amt: number) => amt >= 1_000_000 ? `$${(amt / 1_000_000).toFixed(amt % 1_000_000 === 0 ? 0 : 1)}M` : `$${Math.round(amt / 1000)}k`)(g.amount)} @ ${findCrossAge(g.amount).replace('Age ', '')}`,
          color: g.color
        }))
      ];

      // Fit Y-axis cleanly to the P97.5 peak within the displayed window
      const initBal = p50Line[0] || 1000000;
      const peakP90 = Math.max(...q90, ...p50Line, initBal * 1.2, 10_500_000);
      const yMaxCap = Math.round(peakP90 * 1.12);
      const effectiveScale = this.densityYScale;

      const selTail = this.activeTailOption;
      const computeTailVal = (medV: number, p10V: number, p025V: number): number => {
        if (selTail.pct >= 10) {
          const frac = Math.min(1, (selTail.pct - 10) / 40);
          return p10V + (medV - p10V) * frac;
        }
        if (selTail.pct >= 2.5) {
          const frac = (selTail.pct - 2.5) / 7.5;
          return p025V + (p10V - p025V) * frac;
        }
        // Extrapolate lower log-normal tail below P2.5 (z=1.96) down to 1% (2.33) or 0.1% (3.09)
        const safeMed = Math.max(1, medV);
        const safe025 = Math.max(1, p025V);
        const sigLog = Math.max(0, Math.log(safeMed / safe025) / 1.96);
        return safeMed * Math.exp(-sigLog * selTail.z);
      };
      const activeTailLine = p50Line.map((m, i) => computeTailVal(m, q10[i] ?? m, q025[i] ?? q10[i] ?? m));
      const minActiveTail = Math.min(...activeTailLine.filter(v => Number.isFinite(v) && v > 0));
      const floorForScale = this.protectPrincipalP10 ? (Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0;
      // Include the full outer halo of the heatmap (up to max(selTail.z, 2.45) sigma below median) so the cloud is never clipped at the bottom
      const haloZ = Math.max(selTail.z, 2.45);
      const outerHaloBottom = Math.min(
        ...p50Line.map((m, i) => {
          const safeM = Math.max(1, Number(m) || 0);
          const safe025 = Math.max(1, Number(q025[i] ?? q10[i] ?? m) || 0);
          const sigLog = Math.max(0, Math.log(safeM / safe025) / 1.96);
          return safeM * Math.exp(-sigLog * haloZ);
        }).filter(v => Number.isFinite(v) && v > 0)
      );
      const usefulLows: number[] = [];
      if (Number.isFinite(minActiveTail) && minActiveTail > 0) usefulLows.push(minActiveTail);
      if (Number.isFinite(outerHaloBottom) && outerHaloBottom > 0) usefulLows.push(outerHaloBottom);
      if (floorForScale > 0) usefulLows.push(floorForScale);
      const lowestUseful = usefulLows.length ? Math.min(...usefulLows) : 0;
      const dynamicLogMin = lowestUseful > 0
        ? Math.max(50_000, Math.floor((lowestUseful * 0.88) / 50_000) * 50_000)
        : 100_000;
      const dynamicLinMin = lowestUseful >= 250_000
        ? Math.max(0, Math.floor((lowestUseful * 0.85) / 100_000) * 100_000)
        : 0;
      const clampBand = (arr: number[]) =>
        effectiveScale === 'logarithmic' ? arr.map(v => Math.max(dynamicLogMin, v)) : arr;

      const isHeat = this.showHeatmap;
      const showLn = this.showLines;
      const showP10Dots = showLn || !isHeat || selTail.pct <= 10;
      const showP025Dots = showLn || !isHeat || selTail.pct <= 2.5;
      // Independent Heatmap + Lines toggles (both may be ON simultaneously)
      datasets.push({
        label: `Best (${bestModelLabel}) — Median`,
        data: clampBand(p50Line),
        borderColor: !showLn ? (isHeat ? 'rgba(255, 255, 255, 0.72)' : 'transparent') : (isHeat ? 'rgba(255, 255, 255, 0.92)' : '#3b82f6'),
        backgroundColor: 'transparent',
        borderWidth: !showLn ? (isHeat ? 1.4 : 0) : (isHeat ? 2.2 : 3.2),
        tension: 0.35,
        pointRadius: 0,
        pointHoverRadius: 5,
        order: 1
      });
      datasets.push({
        label: 'Top 10% (P90)',
        data: clampBand(q90),
        borderColor: !showLn ? 'transparent' : (isHeat ? 'rgba(236, 239, 244, 0.65)' : 'rgba(96, 165, 250, 0.78)'),
        borderDash: [4, 3],
        borderWidth: !showLn ? 0 : (isHeat ? 1.5 : 2.0),
        pointRadius: 0,
        pointHoverRadius: showP10Dots ? 4 : 0,
        fill: false,
        tension: 0.35,
        order: 5
      });
      datasets.push({
        label: 'Bottom 10% (P10)',
        data: clampBand(q10),
        borderColor: !showLn ? 'transparent' : (isHeat ? 'rgba(236, 239, 244, 0.65)' : 'rgba(96, 165, 250, 0.78)'),
        backgroundColor: (!showLn || isHeat) ? 'transparent' : 'rgba(59, 130, 246, 0.14)',
        borderDash: [4, 3],
        borderWidth: !showLn ? 0 : (isHeat ? 1.5 : 2.0),
        pointRadius: 0,
        pointHoverRadius: showP10Dots ? 4 : 0,
        fill: (!showLn || isHeat) ? false : '-1',
        tension: 0.35,
        order: 6
      });
      datasets.push({
        label: 'Top 2.5% (P97.5)',
        data: clampBand(q975),
        borderColor: !showLn ? 'transparent' : (isHeat ? 'rgba(236, 239, 244, 0.38)' : `rgba(${bandRgb}, 0.36)`),
        borderDash: [6, 5],
        borderWidth: !showLn ? 0 : 1.0,
        pointRadius: 0,
        pointHoverRadius: showP025Dots ? 3 : 0,
        fill: false,
        tension: 0.35,
        order: 10
      });
      datasets.push({
        label: 'Bottom 2.5% (P2.5)',
        data: clampBand(q025),
        borderColor: !showLn ? 'transparent' : (isHeat ? 'rgba(236, 239, 244, 0.38)' : `rgba(${bandRgb}, 0.36)`),
        backgroundColor: (!showLn || isHeat) ? 'transparent' : `rgba(${bandRgb}, 0.08)`,
        borderDash: [6, 5],
        borderWidth: !showLn ? 0 : 1.0,
        pointRadius: 0,
        pointHoverRadius: showP025Dots ? 3 : 0,
        fill: (!showLn || isHeat) ? false : '-1',
        tension: 0.35,
        order: 11
      });

      if (isHeat && selTail.pct !== 2.5 && selTail.pct !== 10) {
        datasets.push({
          label: `Bottom ${selTail.label}`,
          data: clampBand(activeTailLine),
          borderColor: 'transparent',
          backgroundColor: 'transparent',
          pointBackgroundColor: '#fbbf24',
          pointBorderColor: '#141310',
          pointBorderWidth: 1.5,
          borderWidth: 0,
          pointRadius: 0,
          pointHoverRadius: 4.5,
          fill: false,
          tension: 0.35,
          order: 12
        });
      }

      // Goal reference lines (labeled inline left-aligned against Y axis; hidden from legend)
      for (const gl of (this.goalLines || [])) {
        if (gl.amount > 0) datasets.push(makeGoalLine(`__goal__${gl.id}`, gl.amount, gl.color));
      }
      const floorAmt = Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0;
      if (this.protectPrincipalP10 && floorAmt > 0) {
        datasets.push(makeGoalLine('__goal__floor', floorAmt, 'rgba(248, 113, 113, 0.85)'));
      }

      // 3. Subtle Background Spaghetti Trajectories (capped to 18 lines for readability)
      if (this.showSpaghettiPaths) {
        const addSpaghetti = (paths: number[][], rgba: string, prefix: string, limit: number) => {
          paths.slice(0, limit).forEach((p, idx) => {
            datasets.push({
              label: `${prefix} Path #${idx + 1}`,
              data: sliceY(p),
              borderColor: rgba,
              backgroundColor: 'transparent',
              borderWidth: 1.0,
              pointRadius: 0,
              tension: 0.2,
              fill: false,
              order: 20
            });
          });
        };

        if (this.densityFocusModel === 'all') {
          addSpaghetti(cloud.rlSamplePaths, 'rgba(96, 165, 250, 0.10)', 'RL', 8);
          addSpaghetti(cloud.mpcSamplePaths, 'rgba(52, 211, 153, 0.10)', 'MPC', 8);
          addSpaghetti(cloud.detSamplePaths, 'rgba(251, 191, 36, 0.10)', 'Det', 8);
        } else if (this.densityFocusModel === 'mpc') {
          addSpaghetti(cloud.mpcSamplePaths, 'rgba(52, 211, 153, 0.12)', 'MPC', 18);
        } else if (this.densityFocusModel === 'deterministic') {
          addSpaghetti(cloud.detSamplePaths, 'rgba(251, 191, 36, 0.12)', 'Det', 18);
        } else {
          addSpaghetti(cloud.rlSamplePaths, 'rgba(96, 165, 250, 0.12)', 'RL', 18);
        }
      }

      this.lastDensitySeries = { p50: p50Line, q90, q10, q975, q025 };
      this.syncLiveKpisFromBands({
        p50: (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.023) : v)),
        q90: (activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.023) : v)),
        q10: (activeQ.p10 || activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.023) : v)),
        q975: (activeQ.p975 || activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.023) : v)),
        q025: (activeQ.p025 || activeQ.p10 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.023) : v))
      });
      this.currentDisplayedBands = { p50: [...p50Line], q90: [...q90], q10: [...q10], q975: [...q975], q025: [...q025] };
      const plottedFloorAmt = Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0;
      const worstPct = Math.max(1, Math.min(50, Number(this.safetyFloorWorstPct) || 10));
      if (this.protectPrincipalP10 && plottedFloorAmt > 0 && fullP50.length > 0) {
        const floorCurve = fullP50.map((p50Val, i) => {
          const v025 = fullQ025[i] ?? p50Val;
          const v10 = fullQ10[i] ?? p50Val;
          if (worstPct <= 2.5) return v025;
          if (worstPct <= 10) {
            const t = (worstPct - 2.5) / 7.5;
            return v025 + (v10 - v025) * t;
          }
          const t = Math.min(1, (worstPct - 10) / 40);
          return v10 + (p50Val - v10) * t;
        });
        const minPlotted = Math.min(...floorCurve);
        this.plottedFloorPasses = minPlotted >= plottedFloorAmt - 1;
        this.plottedFloorRatioPct = Math.round((minPlotted / plottedFloorAmt) * 100);
        this.plottedFloorMin = minPlotted;
      } else {
        this.plottedFloorPasses = true;
        this.plottedFloorRatioPct = 100;
        this.plottedFloorMin = 0;
      }
      const defaultIdx = Math.min(Math.max(0, this.targetEndYear - this.currentCalendarYear), Math.max(0, p50Line.length - 1));
      this.updateHoveredYearReadout(defaultIdx);

      const activeGoalLines = (this.goalLines || []).filter(g => g.amount > 0);
            const showFloorLine = this.protectPrincipalP10 && floorAmt > 0;
      const fullLifeMed: number[] = (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.023) : v));
      let lowestDrawdownVal = Infinity;
      let lowestDrawdownIdx = 0;
      for (let i = 0; i < q025.length; i++) {
        const v = Number(q025[i]);
        if (Number.isFinite(v) && v < lowestDrawdownVal) {
          lowestDrawdownVal = v;
          lowestDrawdownIdx = i;
        }
      }
      const lowestDrawdownAge = this.currentAge + lowestDrawdownIdx;
      this.burndownChart = new Chart(ctx, {
        type: 'line',
        data: { labels, datasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: {
              enabled: false,
              external: (context: any) => {
                const tooltip = context?.tooltip;
                const pts = tooltip?.dataPoints;
                if (pts && pts.length) {
                  const yrIdx = pts[0].dataIndex ?? 0;
                  this.updateHoveredYearReadout(yrIdx);
                }
              }
            },
            title: {
              display: false,
              color: '#ffffff',
              text: `${bestModelLabel} - Median & 95% Band`,
              font: { size: 12 }
            }
          },
          scales: {
            x: {
              ticks: { color: '#a3a09a', maxTicksLimit: 10, autoSkip: true },
              afterBuildTicks(axis: any) {
                const lastIdx = labels.length - 1;
                if (lastIdx > 0 && Array.isArray(axis.ticks) && axis.ticks.length > 0) {
                  const lastTickVal = axis.ticks[axis.ticks.length - 1]?.value;
                  if (lastTickVal !== lastIdx) {
                    if (lastIdx - Number(lastTickVal) <= 1 && axis.ticks.length > 1) {
                      axis.ticks[axis.ticks.length - 1] = { value: lastIdx };
                    } else {
                      axis.ticks.push({ value: lastIdx });
                    }
                  }
                }
              },
              border: { color: 'rgba(255, 255, 255, 0.06)' },
              grid: { color: 'rgba(255, 255, 255, 0.06)' }
            },
            y: {
              type: effectiveScale,
              afterFit(axis: any) {
                axis.width = Math.max(axis.width, 122);
              },
              border: { color: 'rgba(255, 255, 255, 0.06)' },
              beginAtZero: effectiveScale === 'linear' && dynamicLinMin === 0,
              min: effectiveScale === 'logarithmic' ? dynamicLogMin : dynamicLinMin,
              max: effectiveScale === 'linear' ? yMaxCap : undefined,
              title: {
                display: false,
                text: (this.dollarMode === 'real' ? "Portfolio Balance (Today's $" : "Portfolio Balance (Future $") + (effectiveScale === 'logarithmic' ? ', Log Scale)' : ')'),
                color: '#bababa'
              },
              grid: {
                color: (gc: any) => {
                  const v = Number(gc?.tick?.value);
                  if (effectiveScale !== 'logarithmic') return 'rgba(255, 255, 255, 0.06)';
                  const clean = [1_000_000, 2_000_000, 5_000_000, 10_000_000, 20_000_000, 50_000_000, 100_000_000];
                  return clean.some(t => Math.abs(v - t) <= t * 0.02) ? 'rgba(255, 255, 255, 0.07)' : 'transparent';
                }
              },
              ticks: {
                color: (tc: any) => {
                  const sc = tc?.scale;
                  const v = Number(tc?.tick?.value);
                  if (!sc || !Number.isFinite(v)) return '#a3a09a';
                  const yTick = sc.getPixelForValue(v);
                  const refsPx: number[] = [];
                  for (const g of (this.goalLines || [])) {
                    if (g.amount > 0) refsPx.push(sc.getPixelForValue(g.amount));
                  }
                  if (showFloorLine && floorAmt > 0) refsPx.push(sc.getPixelForValue(floorAmt));
                  if (Number.isFinite(lowestDrawdownVal) && lowestDrawdownVal > 0) {
                    const clampedLow = effectiveScale === 'logarithmic' ? Math.max(dynamicLogMin, lowestDrawdownVal) : lowestDrawdownVal;
                    refsPx.push(sc.getPixelForValue(clampedLow));
                  }
                  return refsPx.some(ry => Number.isFinite(ry) && Math.abs(ry - yTick) < 22) ? 'transparent' : '#a3a09a';
                },
                autoSkip: true, maxTicksLimit: 10,
                callback: (val: any) => {
                  const n = Number(val);
                  const refVals = (this.goalLines || []).map(g => g.amount).filter(a => a > 0);
                  if (showFloorLine && floorAmt > 0) refVals.push(floorAmt);
                  if (Number.isFinite(lowestDrawdownVal) && lowestDrawdownVal > 0) refVals.push(lowestDrawdownVal);
                  if (refVals.some(rv => Math.abs(n - rv) <= rv * 0.03)) return '';
                  if (effectiveScale === 'logarithmic') {
                    if (n <= 0) return '';
                    const mag = Math.pow(10, Math.floor(Math.log10(n)));
                    const mant = n / mag;
                    if (![1, 2, 3, 5].some(k => Math.abs(mant - k) <= k * 0.02)) return '';
                  }
                  if (n >= 1_000_000) return '$' + (n / 1_000_000).toFixed(0) + 'M';
                  if (n >= 1_000) return '$' + Math.round(n / 1_000) + 'k';
                  if (n <= 0) return '$0';
                  return '$' + n;
                }
              }
            }
          }
        },
        plugins: [{
          id: 'densityHeatmapOverlay',
          beforeDatasetsDraw: (chart: any) => {
            if (!this.showHeatmap) return;
            const xScale = chart.scales?.x;
            const yScale = chart.scales?.y;
            const area = chart.chartArea;
            if (!xScale || !yScale || !area) return;
            const ds = chart.data?.datasets || [];
            if (ds.length < 5) return;
            const p50Arr: number[] = ds[0].data || [];
            const q90Arr: number[] = ds[1].data || [];
            const q10Arr: number[] = ds[2].data || [];
            const q975Arr: number[] = ds[3].data || [];
            const q025Arr: number[] = ds[4].data || [];
            const n = p50Arr.length;
            if (n < 2) return;

            const c = chart.ctx;
            const plotW = Math.max(2, Math.round(area.right - area.left));
            const plotH = Math.max(2, Math.round(area.bottom - area.top));
            // Render into a smooth half-res offscreen buffer and draw with bicubic/bilinear smoothing
            const bufW = Math.min(360, Math.max(120, Math.round(plotW * 0.5)));
            const bufH = Math.min(200, Math.max(90, Math.round(plotH * 0.5)));
            const off = document.createElement('canvas');
            off.width = bufW;
            off.height = bufH;
            const octx = off.getContext('2d');
            if (!octx) return;
            const img = octx.createImageData(bufW, bufH);
            const data = img.data;

            // Precompute pixel positions & asymmetric std devs at every integer age
            const yMedPts = new Float32Array(n);
            const sigUpPts = new Float32Array(n);
            const sigDnPts = new Float32Array(n);
            const yP01Pts = new Float32Array(n);
            for (let i = 0; i < n; i++) {
              const yM = yScale.getPixelForValue(Number(p50Arr[i]) || 0) - area.top;
              const y90 = yScale.getPixelForValue(Number(q90Arr[i]) || 0) - area.top;
              const y10 = yScale.getPixelForValue(Number(q10Arr[i]) || 0) - area.top;
              const y975 = yScale.getPixelForValue(Number(q975Arr[i]) || 0) - area.top;
              const y025 = yScale.getPixelForValue(Number(q025Arr[i]) || 0) - area.top;
              yMedPts[i] = yM;
              sigUpPts[i] = Math.max(4, Math.abs(yM - y90) / 1.28, Math.abs(yM - y975) / 1.96);
              sigDnPts[i] = Math.max(4, Math.abs(y10 - yM) / 1.28, Math.abs(y025 - yM) / 1.96);
              // Exact 0.1% lower-tail screen Y (z = 3.090 below median)
              yP01Pts[i] = Math.min(plotH - 1, Math.max(yM, yScale.getPixelForValue(effectiveScale === 'logarithmic' ? Math.max(dynamicLogMin, computeTailVal(Number(p50Arr[i]) || 0, Number(q10Arr[i]) || 0, Number(q025Arr[i]) || 0)) : computeTailVal(Number(p50Arr[i]) || 0, Number(q10Arr[i]) || 0, Number(q025Arr[i]) || 0)) - area.top));
            }

            // Smooth thermal color LUT (256 entries) including deep crimson/violet 0.1%–1% tail glow
            const stops: [number, number, number, number, number][] = [
              [0.00, 15,  23,  42,   0],
              [0.04, 127, 29,  79,  68],
              [0.16, 49,  46, 129, 118],
              [0.38, 37,  99, 235, 168],
              [0.62, 6,  182, 212, 206],
              [0.83, 245, 158, 11, 232],
              [1.00, 254, 240, 138, 248]
            ];
            const lutR = new Uint8Array(256);
            const lutG = new Uint8Array(256);
            const lutB = new Uint8Array(256);
            const lutA = new Uint8Array(256);
            for (let k = 0; k < 256; k++) {
              const v = k / 255;
              let si = 0;
              while (si < stops.length - 2 && v > stops[si + 1][0]) si++;
              const [t0, r0, g0, b0, a0] = stops[si];
              const [t1, r1, g1, b1, a1] = stops[si + 1];
              const f = t1 > t0 ? (v - t0) / (t1 - t0) : 0;
              lutR[k] = Math.round(r0 + (r1 - r0) * f);
              lutG[k] = Math.round(g0 + (g1 - g0) * f);
              lutB[k] = Math.round(b0 + (b1 - b0) * f);
              lutA[k] = Math.round(a0 + (a1 - a0) * f);
            }

            // Per-pixel continuous horizontal interpolation across ages (zero stair-stepping!)
            for (let bx = 0; bx < bufW; bx++) {
              const fracIdx = (bx / (bufW - 1)) * (n - 1);
              const i0 = Math.min(n - 2, Math.floor(fracIdx));
              const i1 = i0 + 1;
              const f = fracIdx - i0;
              // Smoothstep blend for silky transitions
              const sf = f * f * (3 - 2 * f);
              const yM = yMedPts[i0] + (yMedPts[i1] - yMedPts[i0]) * sf;
              const sUp = sigUpPts[i0] + (sigUpPts[i1] - sigUpPts[i0]) * sf;
              const yP01 = yP01Pts[i0] + (yP01Pts[i1] - yP01Pts[i0]) * sf; const sDn = Math.max(2, (yP01 - yM) / Math.max(0.5, selTail.z));

              for (let by = 0; by < bufH; by++) {
                const yPlot = ((by + 0.5) / bufH) * plotH;
                const dy = yPlot - yM;
                const sig = dy < 0 ? sUp : sDn;
                const z = dy / sig;
                const zMaxDn = selTail.z;
                const zMaxUp = Math.max(selTail.z, 1.96);
                if (z > zMaxDn || z < -zMaxUp) continue;
                const zNorm = z >= 0 ? (z / Math.max(0.5, zMaxDn)) : (-z / Math.max(0.5, zMaxUp));
                const rawG = Math.exp(-2.6 * zNorm * zNorm);
                const d = Math.pow(rawG, 0.80);
                const lutIdx = Math.min(255, Math.max(0, Math.round(d * 255)));
                const pIdx = (by * bufW + bx) * 4;
                data[pIdx] = lutR[lutIdx];
                data[pIdx + 1] = lutG[lutIdx];
                data[pIdx + 2] = lutB[lutIdx];
                data[pIdx + 3] = lutA[lutIdx];
              }
            }
            octx.putImageData(img, 0, 0);

            c.save();
            c.beginPath();
            c.rect(area.left, area.top, plotW, plotH);
            c.clip();
            c.imageSmoothingEnabled = true;
            c.imageSmoothingQuality = 'high';
            c.drawImage(off, area.left, area.top, plotW, plotH);

            // Compact percentile (%) legend in top-left corner
            const legW = 176;
            const legH = 8;
            const padX = 8;
            const padY = 6;
            const boxW = legW + padX * 2;
            const boxH = 30;
            const boxX = area.left + 8;
            const boxY = area.top + 6;
            const legX = boxX + padX;
            const legY = boxY + padY;
            const grad = c.createLinearGradient(legX, 0, legX + legW, 0);
            grad.addColorStop(0.00, 'rgba(127, 29, 79, 0.85)');
            grad.addColorStop(0.16, 'rgba(49, 46, 129, 0.88)');
            grad.addColorStop(0.38, 'rgba(37, 99, 235, 0.92)');
            grad.addColorStop(0.62, 'rgba(6, 182, 212, 0.95)');
            grad.addColorStop(0.83, 'rgba(245, 158, 11, 0.97)');
            grad.addColorStop(1.00, 'rgba(254, 240, 138, 1.00)');
            c.fillStyle = grad;
            c.fillRect(legX, legY, legW, legH);
            const pctTicks: { label: string; t: number; align: CanvasTextAlign }[] = (() => {
              if (selTail.pct <= 0.1) return [
                { label: '0.1%', t: 0.00, align: 'left' as CanvasTextAlign },
                { label: '1%',   t: 0.22, align: 'center' as CanvasTextAlign },
                { label: '2.5%', t: 0.40, align: 'center' as CanvasTextAlign },
                { label: '10%',  t: 0.64, align: 'center' as CanvasTextAlign },
                { label: '50%',  t: 1.00, align: 'right' as CanvasTextAlign }
              ];
              if (selTail.pct <= 1) return [
                { label: '1%',   t: 0.00, align: 'left' as CanvasTextAlign },
                { label: '2.5%', t: 0.25, align: 'center' as CanvasTextAlign },
                { label: '10%',  t: 0.56, align: 'center' as CanvasTextAlign },
                { label: '50%',  t: 1.00, align: 'right' as CanvasTextAlign }
              ];
              if (selTail.pct <= 2.5) return [
                { label: '2.5%', t: 0.00, align: 'left' as CanvasTextAlign },
                { label: '5%',   t: 0.25, align: 'center' as CanvasTextAlign },
                { label: '10%',  t: 0.52, align: 'center' as CanvasTextAlign },
                { label: '50%',  t: 1.00, align: 'right' as CanvasTextAlign }
              ];
              if (selTail.pct <= 5) return [
                { label: '5%',   t: 0.00, align: 'left' as CanvasTextAlign },
                { label: '10%',  t: 0.35, align: 'center' as CanvasTextAlign },
                { label: '25%',  t: 0.68, align: 'center' as CanvasTextAlign },
                { label: '50%',  t: 1.00, align: 'right' as CanvasTextAlign }
              ];
              if (selTail.pct <= 10) return [
                { label: '10%',  t: 0.00, align: 'left' as CanvasTextAlign },
                { label: '25%',  t: 0.50, align: 'center' as CanvasTextAlign },
                { label: '50%',  t: 1.00, align: 'right' as CanvasTextAlign }
              ];
              return [
                { label: '25%',  t: 0.00, align: 'left' as CanvasTextAlign },
                { label: '50%',  t: 1.00, align: 'right' as CanvasTextAlign }
              ];
            })();
            c.font = '600 9px "Roboto Mono", monospace';
            c.fillStyle = 'rgba(232, 230, 227, 0.88)';
            for (const tk of pctTicks) {
              const tx = legX + tk.t * legW;
              c.fillRect(Math.round(tx) - 0.5, legY + legH, 1, 2.5);
              c.textAlign = tk.align;
              c.fillText(tk.label, tx, legY + legH + 11);
            }
            c.restore();
          }
        }, {
          id: 'lifeEventMarkers',
          afterDatasetsDraw: (chart: any) => {
            const xScale = chart.scales?.x;
            const area = chart.chartArea;
            if (!xScale || !area) return;
            const rawEvs: any[] = Array.isArray(this.inputData?.lifeEvents) ? this.inputData.lifeEvents : [];
            const activeEvs = rawEvs
              .filter((e: any) => e && e.enabled !== false && Number(e.startAge) > 0 && Number(e.annualAmount ?? e.amount) !== 0)
              .sort((a: any, b: any) => Number(a.startAge) - Number(b.startAge));
            if (!activeEvs.length) return;
            const c = chart.ctx;
            const nPts = (chart.data?.labels || []).length;
            if (nPts < 2) return;
            const baseAge = Number(this.currentAge) || 35;
            c.save();
            c.font = '600 10px "Roboto Mono", monospace';
            const placedXs: { x: number; y: number }[] = [];
            for (const ev of activeEvs) {
              const sAge = Number(ev.startAge);
              const eAge = Number(ev.endAge) || sAge;
              const idx = Math.round(sAge - baseAge);
              if (idx < 0 || idx >= nPts) continue;
              const x = xScale.getPixelForValue(idx);
              if (x < area.left + 2 || x > area.right - 2) continue;
              const isOneTime = eAge <= sAge;
              const amt = Number(ev.annualAmount ?? ev.amount) || 0;
              const strokeCol = 'rgba(236, 239, 244, 0.55)';
              const textCol = '#eceff4';

              const label = String(ev.label || ev.name || 'Event').trim().slice(0, 22);
              const tw = c.measureText(label).width;
              let py = area.top + 8;
              for (const prev of placedXs) {
                if (Math.abs(x - prev.x) < tw + 14 && Math.abs(py - prev.y) < 14) {
                  py = prev.y + 14;
                }
              }
              placedXs.push({ x, y: py });

              // Vertical dashed line starts cleanly below the text label
              c.beginPath();
              c.strokeStyle = strokeCol;
              c.lineWidth = 1.2;
              c.setLineDash([4, 3]);
              c.moveTo(x, py + 9);
              c.lineTo(x, area.bottom);
              c.stroke();
              c.setLineDash([]);

              // Clean text only (no background pill, no border, no $ amount)
              const px = Math.max(area.left + tw / 2 + 2, Math.min(area.right - tw / 2 - 2, x));
              c.fillStyle = textCol;
              c.textAlign = 'center';
              c.textBaseline = 'middle';
              c.fillText(label, px, py);
            }
            c.restore();
          }
        }, {
          id: 'goalLineYAxisLabels',
          afterDatasetsDraw(chart: any) {
            const yScale = chart.scales?.y;
            const area = chart.chartArea;
            if (!yScale || !area) return;
            const c = chart.ctx;
            const dsList: any[] = chart.data?.datasets || [];
            const medDs = dsList.find((d: any) => typeof d?.label === 'string' && d.label.includes('Median'));
            const btmDs = dsList.find((d: any) => typeof d?.label === 'string' && d.label.includes('Bottom 2.5%'));
            const liveMed: number[] = Array.isArray(medDs?.data) ? medDs.data : p50Line;
            const liveBtm: number[] = Array.isArray(btmDs?.data) ? btmDs.data : q025;
            const startAge = Number(chart.data?.labels?.[0]?.replace(/[^0-9]/g, '')) || 34;
            const liveCrossAge = (goalVal: number): string => {
              const dynFull = Array.isArray((chart as any)._fullLifeMed) ? (chart as any)._fullLifeMed : null;
              const medSrc = dynFull && dynFull.length >= liveMed.length ? dynFull : liveMed;
              const idx = medSrc.findIndex((v: any) => Number(v) >= goalVal);
              return idx === -1 ? 'N/A' : `Age ${startAge + idx}`;
            };
            const q10Ds = dsList.find((d: any) => typeof d?.label === 'string' && d.label.includes('Bottom 10%'));
            const liveQ10: number[] = Array.isArray(q10Ds?.data) ? q10Ds.data : q10;
            let liveLowVal = Infinity;
            let liveLowIdx = 0;
            for (let i = 0; i < liveBtm.length; i++) {
              const v = computeTailVal(Number(liveMed[i]) || 0, Number(liveQ10[i]) || 0, Number(liveBtm[i]) || 0);
              if (Number.isFinite(v) && v > 0 && v < liveLowVal) {
                liveLowVal = v;
                liveLowIdx = i;
              }
            }
            const liveLowAge = startAge + liveLowIdx;
            const fmtGoalLbl = (amt: number) => amt >= 1_000_000 ? `$${(amt / 1_000_000).toFixed(amt % 1_000_000 === 0 ? 0 : 1)}M` : `$${Math.round(amt / 1000)}k`;
            const refs: { val: number; yText: string; color: string }[] = activeGoalLines
              .map((g: GoalLineItem) => ({ val: g.amount, yText: `${fmtGoalLbl(g.amount)} (${liveCrossAge(g.amount)})`, color: g.color }));
            if (showFloorLine && floorAmt > 0) {
              const fTxt = floorAmt >= 1_000_000
                ? `$${(floorAmt / 1_000_000).toFixed(floorAmt % 1_000_000 === 0 ? 0 : 1)}M`
                : `$${Math.round(floorAmt / 1000)}k`;
              refs.push({ val: floorAmt, yText: `${fTxt} (Floor)`, color: '#f87171' });
            }
            c.save();
            c.textBaseline = 'middle';
            c.textAlign = 'right';
            c.font = '600 11.5px "Helvetica Neue", Helvetica, Arial, sans-serif';
            for (const r of refs) {
              const yPx = yScale.getPixelForValue(r.val);
              if (!Number.isFinite(yPx) || yPx < area.top - 2 || yPx > area.bottom + 2) continue;
              const yDraw = Math.max(area.top + 7, Math.min(area.bottom - 7, yPx));
              c.fillStyle = r.color;
              c.fillText(r.yText, area.left - 8, yDraw);
            }
            if (Number.isFinite(liveLowVal) && liveLowVal > 0) {
              const clampedLow = effectiveScale === 'logarithmic' ? Math.max(dynamicLogMin, liveLowVal) : liveLowVal;
              const yLow = yScale.getPixelForValue(clampedLow);
              if (Number.isFinite(yLow) && yLow >= area.top - 2 && yLow <= area.bottom + 2) {
                const yLowDraw = Math.max(area.top + 7, Math.min(area.bottom - 7, yLow));
                c.save();
                c.strokeStyle = 'rgba(251, 191, 36, 0.72)';
                c.lineWidth = 1.25;
                c.setLineDash([4, 4]);
                c.beginPath();
                c.moveTo(area.left, yLow);
                c.lineTo(area.right, yLow);
                c.stroke();
                c.setLineDash([]);
                const lowTxt = `$${(liveLowVal / 1_000_000).toFixed(1)}M`;
                let yLowLabel = yLowDraw;
                for (const r of refs) {
                  const ry = yScale.getPixelForValue(r.val);
                  if (Number.isFinite(ry) && Math.abs(ry - yLowLabel) < 24) {
                    yLowLabel = yLowLabel <= ry ? ry - 24 : ry + 24;
                  }
                }
                yLowLabel = Math.max(area.top + 14, Math.min(area.bottom - 14, yLowLabel));
                c.font = '600 10.5px "Helvetica Neue", Helvetica, Arial, sans-serif';
                c.textAlign = 'right';
                c.fillStyle = '#fbbf24';
                const tailTxt = Number.isInteger(selTail.pct) ? `${selTail.pct}%` : `${selTail.pct.toFixed(1)}%`;
                c.fillText(`${lowTxt} (Worst ${tailTxt} DD)`, area.left - 8, yLowLabel);

                c.restore();
              }
            }
            // Show $0 anchor at bottom of Y-axis in Log Scale only when axis is not zoomed above $50k
            if (effectiveScale === 'logarithmic' && dynamicLogMin <= 50_000) {
              const yZero = area.bottom;
              const nearBottom = refs.some(r => Math.abs(yScale.getPixelForValue(r.val) - yZero) < 14);
              if (!nearBottom) {
                c.font = '600 11.5px "Helvetica Neue", Helvetica, Arial, sans-serif';
                c.textAlign = 'right';
                c.fillStyle = '#a3a09a';
                c.fillText('$0', area.left - 8, yZero);
              }
            }
            c.restore();
          }
        }]
      });
      if (prevDisplayedBands && prevDisplayedBands.p50.length === p50Line.length) {
        const changed = p50Line.some((v, i) => Math.abs(v - (prevDisplayedBands.p50[i] ?? v)) > 500)
          || q025.some((v, i) => Math.abs(v - (prevDisplayedBands.q025[i] ?? v)) > 500);
        if (changed) {
          this.currentDisplayedBands = prevDisplayedBands;
          this.morphBurndownBands({ p50: [...p50Line], q90: [...q90], q10: [...q10], q975: [...q975], q025: [...q025] }, 460);
        }
      }
      return;
    }

    const rlSteps = this.pathComparison.rlTrajectory.steps;
    const mpcSteps = this.pathComparison.mpcTrajectory.steps;
    const detSteps = this.pathComparison.detTrajectory.steps;
    const maxYear = Math.max(
      rlSteps[rlSteps.length - 1]?.year || 0,
      mpcSteps[mpcSteps.length - 1]?.year || 0,
      detSteps[detSteps.length - 1]?.year || 0
    );

    const labels: string[] = [];
    const rlData: number[] = [];
    const mpcData: number[] = [];
    const detData: number[] = [];

    for (let y = 0; y <= maxYear; y++) {
      labels.push(`Age ${this.currentAge + y}`);
      const rMatch = rlSteps.find(s => s.year === y);
      const mMatch = mpcSteps.find(s => s.year === y);
      const dMatch = detSteps.find(s => s.year === y);
      rlData.push(rMatch ? Math.round(rMatch.endTotal) : 0);
      mpcData.push(mMatch ? Math.round(mMatch.endTotal) : 0);
      detData.push(dMatch ? Math.round(dMatch.endTotal) : 0);
    }

    const singlePeak = Math.max(...rlData, ...mpcData, ...detData, 10_500_000);
    const singleUseLog = singlePeak > 10_000_000;
    const clampLog = (arr: number[]) => (singleUseLog ? arr.map(v => Math.max(500_000, v)) : arr);
    const goalLine = (label: string, val: number, color: string) => ({
      label,
      data: labels.map(() => val),
      borderColor: color,
      backgroundColor: 'transparent',
      borderWidth: 1.5,
      borderDash: [7, 5],
      pointRadius: 0,
      pointHoverRadius: 0,
      fill: false,
      order: 20
    });
    const cleanLogTicks = [500_000, 1_000_000, 2_000_000, 3_000_000, 5_000_000, 10_000_000, 20_000_000, 50_000_000, 100_000_000];
    const fmtCompact = (n: number) =>
      n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(2)}M` : n >= 1_000 ? `$${Math.round(n / 1_000)}k` : `$${n}`;

    this.burndownChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: `Stochastic RL (${this.pathComparison.rlTrajectory.lifespan.toFixed(1)} yrs)`,
            data: clampLog(rlData),
            borderColor: '#3b82f6',
            backgroundColor: 'rgba(59, 130, 246, 0.12)',
            borderWidth: 2.8,
            fill: true,
            tension: 0.3,
            pointRadius: 0,
            pointHoverRadius: 5,
            order: 1
          },
          {
            label: `Dynamic MPC (${this.pathComparison.mpcTrajectory.lifespan.toFixed(1)} yrs)`,
            data: clampLog(mpcData),
            borderColor: '#10b981',
            backgroundColor: 'transparent',
            borderWidth: 2.0,
            borderDash: [4, 3],
            fill: false,
            tension: 0.3,
            pointRadius: 0,
            pointHoverRadius: 4,
            order: 2
          },
          {
            label: `Static Deterministic (${this.pathComparison.detTrajectory.lifespan.toFixed(1)} yrs)`,
            data: clampLog(detData),
            borderColor: '#f59e0b',
            backgroundColor: 'transparent',
            borderWidth: 1.8,
            borderDash: [6, 4],
            fill: false,
            tension: 0.3,
            pointRadius: 0,
            pointHoverRadius: 4,
            order: 3
          },
          goalLine('Comfort ($3M)', 3_000_000, 'rgba(34, 211, 238, 0.75)'),
          goalLine('No-Worry ($5M)', 5_000_000, 'rgba(52, 211, 153, 0.80)'),
          goalLine('Generational ($10M)', 10_000_000, 'rgba(167, 139, 250, 0.85)')
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', labels: { color: '#e8e6e3', boxWidth: 14, padding: 12 } },
          title: {
            display: true,
            color: '#ffffff',
            text: `Portfolio Projection — ${this.pathComparison.pathLabel}${singleUseLog ? ' (Log Scale)' : ''}`
          },
          tooltip: {
            filter: (item: any) => !item.dataset.label.includes('($'),
            callbacks: {
              label: (item: any) => `${item.dataset.label}: ${fmtCompact(Number(item.raw))}`
            }
          }
        },
        scales: {
          x: {
            ticks: { color: '#a3a09a', maxTicksLimit: 12 },
            grid: { color: 'rgba(255, 255, 255, 0.05)' }
          },
          y: {
            type: singleUseLog ? 'logarithmic' : 'linear',
            beginAtZero: !singleUseLog,
            min: singleUseLog ? 1_000_000 : 0,
            title: {
              display: true,
              text: singleUseLog ? 'Balance ($, Log Scale)' : 'Balance ($)',
              color: '#bababa'
            },
            ticks: {
              color: '#a3a09a',
              autoSkip: true, maxTicksLimit: 10,
              callback: (val: any) => {
                const n = Number(val);
                if (singleUseLog && !cleanLogTicks.some(t => Math.abs(n - t) <= t * 0.02)) return '';
                if (n >= 1_000_000) return '$' + (n / 1_000_000).toFixed(0) + 'M';
                if (n >= 1_000) return '$' + Math.round(n / 1_000) + 'k';
                return '$' + n;
              }
            },
            grid: { color: 'rgba(255, 255, 255, 0.05)' }
          }
        }
      }
    });
  }

  private updateHoveredYearReadout(yrIdx: number): void {
    if (!this.lastDensitySeries) return;
    const { p50, q90, q10, q975, q025 } = this.lastDensitySeries;
    const idx = Math.max(0, Math.min(yrIdx, p50.length - 1));
    // Compute statistically consistent Extreme Tail P1 (1%) & P0.1 (0.1% Black Swan)
    // anchored to simulated P50 & P2.5 (z = -1.96 -> -2.326 for 1%, -3.090 for 0.1%)
    const calcExtremeTail = (med: number, p025: number, zTarget: number): number => {
      if (p025 <= 100) return 0;
      if (med <= p025) return p025;
      // Log-normal lower tail calibrated to P2.5; falls back smoothly near 0
      const ratio = Math.max(0.01, p025 / med);
      const sigmaLog = -Math.log(ratio) / 1.96;
      const val = med * Math.exp(-zTarget * sigmaLog);
      return val < 5000 ? 0 : Math.round(val);
    };
    const p1Val = calcExtremeTail(p50[idx], q025[idx], 2.326);
    const p01Val = calcExtremeTail(p50[idx], q025[idx], 3.090);
    this.computeDynamicBellCurve({ btm01: p01Val, btm1: p1Val, bottom5: q025[idx], bottom10: q10[idx], median: p50[idx], top10: q90[idx], top5: q975[idx] });

    const fmtVal = (raw: number) => {
      const n = Number(raw) || 0;
      if (n <= 1) return '$0 (Depleted)';
      return n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(2)}M` : `$${Math.round(n / 1_000)}k`;
    };
    const ageAt = this.currentAge + idx;
    const simYr = this.unifiedResult?.winner?.yearlyPlan?.[idx];
    const buildHoldingsBar = (tTk: string, rTk: string, mTk: string, wedgeVal: number) => {
      const stepRow = this.pathComparison?.rlTrajectory?.steps?.[idx] || this.pathComparison?.mpcTrajectory?.steps?.[idx];
      let tVal = stepRow ? Math.max(0, Number(stepRow.endTfsa) || 0) : Math.max(0, Number(String(this.inputData?.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0);
      let rVal = stepRow ? Math.max(0, Number(stepRow.endRrsp) || 0) : Math.max(0, Number(String(this.inputData?.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0);
      let mVal = stepRow ? Math.max(0, Number(stepRow.endMarg) || 0) : Math.max(0, Number(String(this.inputData?.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0);
      const cVal = Math.max(0, Math.min(mVal, wedgeVal));
      mVal = Math.max(0, mVal - cVal);
      const sum = Math.max(1, tVal + rVal + mVal + cVal);
      const raw = [
        { label: 'TFSA', ticker: tTk, rawPct: (tVal / sum) * 100, color: '#2563eb' },
        { label: 'RRSP', ticker: rTk, rawPct: (rVal / sum) * 100, color: '#a78bfa' },
        { label: 'Non-Reg', ticker: mTk, rawPct: (mVal / sum) * 100, color: '#059669' },
        { label: 'CASH', ticker: 'CASH', rawPct: (cVal / sum) * 100, color: '#d97706' }
      ].filter(x => x.rawPct >= 0.5);
      // Largest-remainder rounding so integer pct values always sum to exactly 100%
      const segs = raw.map(x => ({
        label: x.label,
        ticker: x.ticker,
        pct: Math.floor(x.rawPct),
        rem: x.rawPct - Math.floor(x.rawPct),
        color: x.color
      }));
      if (segs.length) {
        let diff = 100 - segs.reduce((a, b) => a + b.pct, 0);
        const order = segs.map((s, i) => ({ i, rem: s.rem })).sort((a, b) => b.rem - a.rem);
        for (let k = 0; k < order.length && diff > 0; k++, diff--) {
          segs[order[k].i].pct += 1;
        }
      }
      return segs.filter(x => x.pct > 0).map(({ rem, ...rest }) => rest);
    };
    if (simYr) {
      const wedgeDisp = this.dollarMode === 'real' && idx > 0 ? toRealDollars(simYr.cashWedgeTarget, idx, 0.023) : simYr.cashWedgeTarget; const wedgeStr = wedgeDisp > 5000 ? ` + ${Math.round(wedgeDisp / 1000)}k CASH` : '';
      this.hoveredYearReadout = {
        age: ageAt,
        median: fmtVal(p50[idx]),
        top10: fmtVal(q90[idx]),
        bottom10: fmtVal(q10[idx]),
        top5: fmtVal(q975[idx]),
        bottom5: fmtVal(q025[idx]),
        btm1: fmtVal(p1Val),
        btm01: fmtVal(p01Val),
        hold: (() => {
          const floorNow = this.protectPrincipalP10 ? (Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0;
          const baseHold = `TFSA ${simYr.tfsaEtf} / RRSP ${simYr.rrspEtf} / Non-Reg ${simYr.margEtf}${wedgeStr}`;
          const alreadyMaxGrowth = simYr.tfsaEtf === 'VFV' && simYr.rrspEtf === 'VOO';
          if (floorNow > 0 && !alreadyMaxGrowth && (q10[idx] ?? 0) >= floorNow * 2.5) {
            return `${baseHold} ? Surplus (${((q10[idx] ?? 0) / floorNow).toFixed(1)}x floor): 100% Eq OK`;
          }
          return baseHold;
        })(),
        draw: simYr.drawOrderNote,
        holdingsBar: buildHoldingsBar(simYr.tfsaEtf, simYr.rrspEtf, simYr.margEtf, simYr.cashWedgeTarget)
      };
      return;
    }
    const cppAge = this.cppOasResult?.best.cppStartAge ?? 65;
    const oasAge = this.cppOasResult?.best.oasStartAge ?? 65;
    const hold = `TFSA ${this.tfsaEtf} • RRSP ${this.rrspEtf} • Non-Reg ${this.margEtf}`;
    const order = this.sdpResult?.optimalYear0Action ?? 'BALANCED';
    let draw = order === 'RRSP_FIRST' ? 'RRSP first → Non-Reg' : order === 'MARG_FIRST' ? 'Non-Reg first → RRSP' : 'Balanced tax bracket';
    if (ageAt >= 71) draw = 'RRIF min (5.28%+) + OAS check';
    else if (ageAt >= Math.min(cppAge, oasAge)) draw += ` + CPP/OAS`;
    this.hoveredYearReadout = {
      age: ageAt,
      median: fmtVal(p50[idx]),
      top10: fmtVal(q90[idx]),
      bottom10: fmtVal(q10[idx]),
      top5: fmtVal(q975[idx]),
      bottom5: fmtVal(q025[idx]),
      btm1: fmtVal(p1Val),
      btm01: fmtVal(p01Val),
      hold,
      draw,
      holdingsBar: buildHoldingsBar(this.tfsaEtf, this.rrspEtf, this.margEtf, 0)
    };
  }

  private updateHoveredAnnualReadout(idx: number): void {
    if (!this.lastAnnualSeries) return;
    const s = this.lastAnnualSeries;
    if (!s.ages.length) return;
    const i = Math.max(0, Math.min(idx, s.ages.length - 1));
    const fmt = (raw: number) => {
      const n = Number(raw) || 0;
      if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
      if (n >= 1_000) return `$${Math.round(n / 1_000)}k`;
      return `$${Math.round(n)}`;
    };
    const incVal = s.income[i] || 0;
    const divVal = s.div[i] || 0;
    const rawTfsa = s.tfsa[i] || 0;
    const rawRrsp = s.rrsp[i] || 0;
    const rawMarg = s.marg[i] || 0;
    const total = incVal + divVal + rawTfsa + rawRrsp + rawMarg;
    const rawAfterTax = total - (s.taxes[i] || 0);
    // Respect user MAX spending limit in display: show capped spend as Total After Tax and note reinvested surplus
    const hasMaxCap = (this.inputData?.spendMode === 'pct' && this.inputData?.spendLimitsEnabled !== false && Number(this.inputData?.spendMaxAmount) > 0) || Boolean(this.inputData?.dynamicBudgetConfig?.fatSpend > 0);
    const maxCapVal = hasMaxCap
      ? (this.dollarMode === 'real' ? (Number(this.inputData?.dynamicBudgetConfig?.fatSpend) || Number(this.inputData.spendMaxAmount)) : (Number(this.inputData?.dynamicBudgetConfig?.fatSpend) || Number(this.inputData.spendMaxAmount)) * Math.pow(1.023, i + 1))
      : Infinity;
    const surplus = rawAfterTax > maxCapVal + 1 ? rawAfterTax - maxCapVal : 0;
    const afterTaxNum = surplus > 0 ? maxCapVal : rawAfterTax;
    const reinvested = surplus > 0 ? fmt(surplus) : '';
    const isRrifForced = s.ages[i] >= 71 && rawRrsp > 0;
    const afterTaxNote = surplus > 0 ? `Forced cashflow (${fmt(rawAfterTax)}) exceeded ${fmt(maxCapVal)} cap ? +${reinvested} auto-reinvested into Non-Reg` : '';
    const fmtSigned = (raw: number) => (raw < 0 ? '-' : '') + fmt(Math.abs(raw));
    const bd = s.rawBreakdown[i] || {
      incomeBase: 0, govBenefits: 0, rrspTaxable: 0, taxableCapGains: 0,
      grossedUpDiv: 0, taxableIncome: 0, incomeTax: 0, oasClawback: 0, totalTax: s.taxes[i] || 0
    };
    const effRate = bd.taxableIncome > 0 ? ((bd.totalTax / bd.taxableIncome) * 100).toFixed(1) + '%' : '0.0%';
    this.hoveredAnnualReadout = {
      age: s.ages[i],
      income: fmt(incVal),
      div: fmt(divVal),
      tfsa: fmt(s.tfsa[i]),
      rrsp: fmt(s.rrsp[i]),
      marg: fmt(s.marg[i]),
      taxes: fmt(s.taxes[i]),
      total: fmt(total),
      afterTax: fmtSigned(afterTaxNum),
      afterTaxNote,
      reinvested,
      isRrifForced,
      taxBreakdown: {
        incomeBase: fmt(bd.incomeBase),
        govBenefits: fmt(bd.govBenefits),
        rrspTaxable: fmt(bd.rrspTaxable),
        taxableCapGains: fmt(bd.taxableCapGains),
        grossedUpDiv: fmt(bd.grossedUpDiv),
        taxableIncome: fmt(bd.taxableIncome),
        incomeTax: fmt(bd.incomeTax),
        oasClawback: fmt(bd.oasClawback),
        oasClawbackNum: bd.oasClawback,
        totalTax: fmt(bd.totalTax),
        effectiveRate: effRate
      }
    };
    this.updateHoveredYearReadout(i);
  }

  private renderAnnualUseChart(): void {
    if (!this.pathComparison) return;
    const ctx = document.getElementById('RlAnnualUseChart') as HTMLCanvasElement;
    if (!ctx) return;

    this.annualUseChart?.destroy();
    if (this.inputData?.enableBackToWork && !this.burndownBackToWork && !this.noBtwResult) { void this.ensureNoBtwBurndown(); } const activePath: PathComparison = (this.inputData?.enableBackToWork && !this.burndownBackToWork && this.noBtwResult?.pathComparison) ? this.noBtwResult.pathComparison : this.pathComparison; const traj =
      this.selectedAnnualModel === 'rl'
        ? activePath.rlTrajectory
        : this.selectedAnnualModel === 'mpc'
        ? activePath.mpcTrajectory
        : activePath.detTrajectory;

    const steps = traj.steps.slice(1); // skip Year 0 initial state
    const deflate = (val: number, yr: number) => Math.round(this.dollarMode === 'real' && yr > 0 ? toRealDollars(val, yr, 0.023) : val);
    const ages = steps.map(s => this.currentAge + s.year);
    const labels = ages.map(a => `Age ${a}`);
    const rawIncome = steps.map(s => deflate((s.incomeBase || 0) + (s.govBenefits || 0), s.year));
    const rawDiv = steps.map(s => deflate(s.dividendsCash || 0, s.year));
    const rawTfsa = steps.map(s => deflate(s.wTfsa, s.year));
    const rawRrsp = steps.map(s => deflate(s.wRrsp, s.year));
    const rawMarg = steps.map(s => deflate(s.wMarg, s.year));
    const rawTax = steps.map(s => deflate(s.taxesPaid, s.year));
    const rawBreakdown = steps.map(s => ({
      incomeBase: deflate(s.incomeBase || 0, s.year),
      govBenefits: deflate(s.govBenefits || 0, s.year),
      rrspTaxable: deflate(s.rrspTaxable ?? s.wRrsp ?? 0, s.year),
      taxableCapGains: deflate(s.taxableCapGains || 0, s.year),
      grossedUpDiv: deflate(s.grossedUpDiv || 0, s.year),
      taxableIncome: deflate(s.taxableIncome || 0, s.year),
      incomeTax: deflate(s.incomeTax ?? s.taxesPaid ?? 0, s.year),
      oasClawback: deflate(s.oasClawback || 0, s.year),
      totalTax: deflate(s.taxesPaid || 0, s.year)
    }));
    // Regime-aware smoothing: eliminates 1-year TFSA/Non-Reg flip-flops while preserving the exact Age 71/72 RRIF step-up
    const smoothRegime = (arr: number[]): number[] => {
      const out = new Array<number>(arr.length);
      for (let i = 0; i < arr.length; i++) {
        const isRrif = ages[i] >= 71;
        const weights = isRrif ? [1, 2, 1] : [1, 2, 4, 2, 1];
        const half = Math.floor(weights.length / 2);
        let sum = 0;
        let wSum = 0;
        for (let k = -half; k <= half; k++) {
          const j = i + k;
          if (j < 0 || j >= arr.length) continue;
          if ((ages[j] >= 71) !== isRrif) continue; // never smear across the mandatory RRIF boundary
          const w = weights[k + half];
          sum += (arr[j] || 0) * w;
          wSum += w;
        }
        out[i] = wSum > 0 ? Math.round(sum / wSum) : Math.round(arr[i] || 0);
      }
      return out;
    };
    const incomeW = smoothRegime(rawIncome);
    const divW = smoothRegime(rawDiv);
    const tfsaW = smoothRegime(rawTfsa);
    const rrspW = smoothRegime(rawRrsp);
    const margW = smoothRegime(rawMarg);
    const taxPaid = smoothRegime(rawTax);

    this.lastAnnualSeries = { ages, income: incomeW, div: divW, tfsa: tfsaW, rrsp: rrspW, marg: margW, taxes: taxPaid, rawBreakdown };
    this.updateHoveredAnnualReadout(0);

    this.annualUseChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: 'TFSA',
            data: tfsaW,
            backgroundColor: '#3b82f6',
            stack: 'withdrawals'
          },
          {
            label: 'RRSP',
            data: rrspW,
            backgroundColor: '#8b5cf6',
            stack: 'withdrawals'
          },
          {
            label: 'Non-Reg',
            data: margW,
            backgroundColor: '#10b981',
            stack: 'withdrawals'
          },
          {
            label: 'Taxes',
            data: taxPaid,
            backgroundColor: '#ef4444',
            stack: 'taxes'
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 360, easing: 'easeOutQuart' },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', labels: { color: '#e8e6e3', boxWidth: 12, padding: 8, font: { size: 11 } } },
          tooltip: {
            enabled: false,
            external: (context: any) => {
              const pts = context?.tooltip?.dataPoints;
              if (pts && pts.length) {
                this.updateHoveredAnnualReadout(pts[0].dataIndex ?? 0);
              }
            }
          },
          title: {
            display: true,
            color: '#ffffff',
            text: `Annual Account Withdrawals & Taxes — ${traj.modelName}`,
            font: { size: 12 }
          }
        },
        scales: {
          x: {
            stacked: true,
            ticks: { color: '#a3a09a', maxTicksLimit: 12 },
            grid: { color: 'rgba(255, 255, 255, 0.06)' }
          },
          y: {
            stacked: true,
            beginAtZero: true,
            grace: '24%',
            title: { display: false, text: this.dollarMode === 'real' ? "Today's $" : 'Future $', color: '#bababa' },
            ticks: {
              color: '#a3a09a',
              callback: (val: any) => {
                const n = Number(val);
                if (n >= 1_000_000) return '$' + (n / 1_000_000).toFixed(0) + 'M';
                if (n >= 1_000) return '$' + Math.round(n / 1_000) + 'k';
                return '$' + n;
              }
            },
            grid: { color: 'rgba(255, 255, 255, 0.06)' }
          }
        }
      },
      plugins: [{
        id: 'annualMilestoneMarkers',
        beforeDatasetsDraw: (chart: any) => {
          const active = chart.tooltip?.dataPoints?.length
            ? chart.tooltip.dataPoints[0]?.dataIndex
            : chart.getActiveElements?.()?.[0]?.index;
          if (active == null || active < 0) return;
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const cx = xScale.getPixelForValue(active);
          let step = ages.length > 1 ? Math.abs(xScale.getPixelForValue(1) - xScale.getPixelForValue(0)) : (area.right - area.left);
          if (!Number.isFinite(step) || step <= 0) step = 12;
          const left = Math.max(area.left, cx - step / 2);
          const right = Math.min(area.right, cx + step / 2);
          const c = chart.ctx;
          c.save();
          c.fillStyle = 'rgba(255, 255, 255, 0.14)';
          c.fillRect(left, area.top, Math.max(1, right - left), area.bottom - area.top);
          c.strokeStyle = 'rgba(255, 255, 255, 0.25)';
          c.lineWidth = 1;
          c.strokeRect(left + 0.5, area.top + 0.5, Math.max(0, right - left - 1), area.bottom - area.top - 1);
          c.restore();
        },
        afterDatasetsDraw: (chart: any) => {
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const markers: { age: number; label: string }[] = [];
          if (this.enableCanadianBenefits) {
            const cppAge = Number(this.cppOasResult?.best?.cppStartAge ?? this.cppStartAge ?? 65);
            const oasAge = Number(this.cppOasResult?.best?.oasStartAge ?? this.oasStartAge ?? 65);
            if (cppAge === oasAge) markers.push({ age: cppAge, label: 'CPP + OAS' });
            else {
              markers.push({ age: cppAge, label: 'CPP' });
              markers.push({ age: oasAge, label: 'OAS' });
            }
          }
          markers.push({ age: 71, label: 'RRIF Min' });
          const rawEvs: any[] = Array.isArray(this.inputData?.lifeEvents) ? this.inputData.lifeEvents : [];
          for (const ev of rawEvs) {
            if (ev && ev.enabled !== false && Number(ev.startAge) > 0 && Number(ev.annualAmount ?? ev.amount) !== 0) {
              markers.push({ age: Number(ev.startAge), label: String(ev.label || ev.name || 'Event').trim().slice(0, 18) });
            }
          }
          // Group markers sharing the same age so stacked events display as "A / + / B" with one clean dashed line below
          const byAge = new Map<number, string[]>();
          for (const mk of markers) {
            const list = byAge.get(mk.age) || [];
            list.push(mk.label);
            byAge.set(mk.age, list);
          }
          const groups = Array.from(byAge.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([age, labels]) => ({ age, lines: labels.flatMap((lbl, i) => (i > 0 ? ['+', lbl] : [lbl])) }));
          const c = chart.ctx;
          c.save();
          c.font = '600 9.5px "Roboto Mono", monospace';
          const lineH = 11;
          const placed: { x: number; yTop: number; yBot: number; tw: number }[] = [];
          for (const grp of groups) {
            const idx = ages.indexOf(grp.age);
            if (idx < 0) continue;
            const x = xScale.getPixelForValue(idx);
            if (x < area.left + 2 || x > area.right - 2) continue;
            const tw = Math.max(...grp.lines.map(l => c.measureText(l).width));
            let yTop = area.top + 8;
            const totalH = (grp.lines.length - 1) * lineH;
            for (const prev of placed) {
              if (Math.abs(x - prev.x) < (tw + prev.tw) / 2 + 10 && yTop <= prev.yBot + 6 && (yTop + totalH) >= prev.yTop - 6) {
                yTop = prev.yBot + 14;
              }
            }
            const yBot = yTop + totalH;
            placed.push({ x, yTop, yBot, tw });
            c.beginPath();
            c.strokeStyle = 'rgba(236, 239, 244, 0.45)';
            c.lineWidth = 1.1;
            c.setLineDash([4, 3]);
            c.moveTo(x, yBot + 8);
            c.lineTo(x, area.bottom);
            c.stroke();
            c.setLineDash([]);
            const px = Math.max(area.left + tw / 2 + 2, Math.min(area.right - tw / 2 - 2, x));
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            grp.lines.forEach((line, li) => {
              c.fillStyle = line === '+' ? '#cbd5e1' : '#eceff4';
              c.fillText(line, px, yTop + li * lineH);
            });
          }
          c.restore();
        }
      }]
    });
  }

  private renderComparisonChart(): void {
    if (!this.result) return;
    const compCtx = document.getElementById('RlComparisonChart') as HTMLCanvasElement;
    if (!compCtx) return;

    this.comparisonChart?.destroy();
    const rl = this.result.rlStats;
    const mpc = this.result.mpcStats;
    const det = this.result.deterministicStats;
    const rnd = this.result.randomStats;

    this.comparisonChart = new Chart(compCtx, {
      type: 'bar',
      data: {
        labels: ['Worst 10% (P10)', 'Median (P50)', 'Average Lifespan', 'Best 10% (P90)'],
        datasets: [
          {
            label: 'Stochastic RL (GPU Policy)',
            data: [rl.p10, rl.p50, rl.avgLifespan, rl.p90].map(v => Number(v.toFixed(2))),
            backgroundColor: 'rgba(37, 99, 235, 0.88)',
            borderRadius: 4
          },
          {
            label: 'Dynamic MPC (Year-by-Year)',
            data: [mpc.p10, mpc.p50, mpc.avgLifespan, mpc.p90].map(v => Number(v.toFixed(2))),
            backgroundColor: 'rgba(16, 185, 129, 0.85)',
            borderRadius: 4
          },
          {
            label: 'Static Deterministic (Year-0)',
            data: [det.p10, det.p50, det.avgLifespan, det.p90].map(v => Number(v.toFixed(2))),
            backgroundColor: 'rgba(245, 158, 11, 0.85)',
            borderRadius: 4
          },
          {
            label: 'Random Baseline',
            data: [rnd.p10, rnd.p50, rnd.avgLifespan, rnd.p90].map(v => Number(v.toFixed(2))),
            backgroundColor: 'rgba(148, 163, 184, 0.70)',
            borderRadius: 4
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'top', labels: { color: '#e8e6e3' } },
          title: {
            display: true,
            color: '#ffffff',
            text: `Monte Carlo Percentile Comparison (${this.evalRuns} Shared Market Paths, σ = ${this.volatilityPct}%)`
          }
        },
        scales: {
          x: {
            ticks: { color: '#a3a09a' },
            grid: { color: 'rgba(255, 255, 255, 0.06)' }
          },
          y: {
            beginAtZero: true,
            grace: '24%',
            title: { display: true, text: 'Years Survived', color: '#bababa' },
            ticks: { color: '#a3a09a' },
            grid: { color: 'rgba(255, 255, 255, 0.06)' }
          }
        }
      }
    });
  }

  setFrontierXMetric(m: 'curves' | 'dd' | 'p10'): void {
    this.frontierXMetric = m;
    this.renderSafetyFrontierChart();
  }

  private _frontierSweepKey = '';
  private _frontierSweepPts: {
    eqPct: number;
    label: string;
    mix: string;
    p50: number;
    p10: number;
    p025: number;
    cvar10: number;
    maxDdPct: number;
    passesFloor: boolean;
  }[] = [];

  private computeFullFrontierSweep() {
    const inp = this.inputData || {};
    const tfsa0 = Math.max(0, Number(String(inp.tfsaAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0);
    const rrsp0 = Math.max(0, Number(String(inp.rrspAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0);
    const marg0 = Math.max(0, Number(String(inp.margAmountPrincipal ?? 0).replace(/[^0-9.-]/g, '')) || 0);
    const startBal = Math.max(10_000, tfsa0 + rrsp0 + marg0);
    const spend0 = Math.max(0, Number(String(inp.amountPerYear ?? 65000).replace(/[^0-9.-]/g, '')) || 65000);
    const inc0 = Math.max(0, Number(String(inp.income ?? 0).replace(/[^0-9.-]/g, '')) || 0);
    const floorAmt = this.protectPrincipalP10 ? (Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0;
    const yrs = Math.max(5, Math.min(45, (Number(this.lifeExpectancy) || 85) - (Number(this.currentAge) || 35)));
    const key = `${Math.round(startBal)}|${Math.round(spend0)}|${Math.round(inc0)}|${Math.round(floorAmt)}|${yrs}|${this.dollarMode}`;
    if (key === this._frontierSweepKey && this._frontierSweepPts.length) return this._frontierSweepPts;

    // 11-point full spectrum: 0% Equity (CASH/VAB) -> 100% Equity (VEQT/VOO/HXS)
    const eqSteps = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    const mixName = (e: number) =>
      e === 0 ? 'CASH / VAB (0/100)' :
      e <= 20 ? `VSC / VAB (${e}/${100 - e})` :
      e <= 40 ? `VCNS (${e}/${100 - e})` :
      e <= 60 ? `VBAL (${e}/${100 - e})` :
      e <= 80 ? `VGRO (${e}/${100 - e})` :
      e < 100 ? `VEQT+VAB (${e}/${100 - e})` :
      'VEQT / VOO / HXS (100/0)';

    // Deterministic seeded Box-Muller correlated equity/bond MC (80 paths x horizon)
    const nPaths = 80;
    let seed = 424242;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed + 0.5) / 4294967296; };
    const randN = () => {
      const u1 = Math.max(1e-7, rand());
      const u2 = rand();
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    };
    const eqShocks: number[][] = [];
    const bdShocks: number[][] = [];
    for (let p = 0; p < nPaths; p++) {
      const es = new Array<number>(yrs);
      const bs = new Array<number>(yrs);
      for (let y = 0; y < yrs; y++) {
        const z1 = randN();
        const z2 = randN();
        // Slight negative correlation (-0.15) between stocks & high-grade bonds, real returns net of ~2.5% CPI
        es[y] = 0.068 + 0.165 * z1;
        bs[y] = 0.018 + 0.055 * (-0.15 * z1 + 0.988 * z2);
      }
      eqShocks.push(es);
      bdShocks.push(bs);
    }

    const qAt = (arr: number[], q: number) => arr[Math.max(0, Math.min(arr.length - 1, Math.floor(q * (arr.length - 1))))] || 0;
    const inflMult = this.dollarMode === 'real' ? 1 : Math.pow(1.023, yrs);
    const pts = eqSteps.map(eqPct => {
      const wE = eqPct / 100;
      const wB = 1 - wE;
      const endVals: number[] = [];
      const minVals: number[] = [];
      const maxDds: number[] = [];
      const netDraw = Math.max(0, spend0 - inc0 * 0.78);
      for (let p = 0; p < nPaths; p++) {
        let bal = startBal;
        let peak = startBal;
        let minB = startBal;
        let maxDd = 0;
        for (let y = 0; y < yrs; y++) {
          const r = wE * eqShocks[p][y] + wB * bdShocks[p][y];
          bal = Math.max(0, bal * (1 + r) - netDraw);
          if (bal > peak) peak = bal;
          if (bal < minB) minB = bal;
          const dd = peak > 0 ? ((peak - bal) / peak) * 100 : 100;
          if (dd > maxDd) maxDd = dd;
        }
        endVals.push(bal * inflMult);
        minVals.push(minB);
        maxDds.push(maxDd);
      }
      endVals.sort((a, b) => a - b);
      minVals.sort((a, b) => a - b);
      maxDds.sort((a, b) => a - b);
      const p50 = Math.round(qAt(endVals, 0.50));
      const p10 = Math.round(qAt(endVals, 0.10));
      const p025 = Math.round(qAt(endVals, 0.025));
      const tailCut = Math.max(1, Math.floor(nPaths * 0.10));
      const cvar10 = Math.round(endVals.slice(0, tailCut).reduce((a, b) => a + b, 0) / tailCut);
      const maxDdPct = Number(qAt(maxDds, 0.90).toFixed(1));
      const worstMinP10 = qAt(minVals, 0.10);
      return {
        eqPct,
        label: `${eqPct}% Equity`,
        mix: mixName(eqPct),
        p50,
        p10,
        p025,
        cvar10,
        maxDdPct,
        passesFloor: floorAmt <= 0 || worstMinP10 >= floorAmt
      };
    });

    this._frontierSweepKey = key;
    this._frontierSweepPts = pts;
    return pts;
  }

  private _frontierSummaryKey = '';
  private _frontierSummaryVal: { role: string; color: string; label: string; p50: string; p10: string; dd: string }[] = [];
  get frontierSummaryCards(): { role: string; color: string; label: string; p50: string; p10: string; dd: string }[] {
    const pts = this.computeFullFrontierSweep();
    if (!pts.length) return [];
    const key = `${this._frontierSweepKey}|${pts.length}`;
    if (key === this._frontierSummaryKey && this._frontierSummaryVal.length) return this._frontierSummaryVal;
    const cons = pts[0];
    const agg = pts[pts.length - 1];
    const passing = pts.filter(p => p.passesFloor);
    const best = (passing.length ? passing[passing.length - 1] : [...pts].sort((a, b) => b.p10 - a.p10)[0]);
    const mk = (role: string, color: string, p: typeof cons) => ({
      role,
      color,
      label: p.mix,
      p50: this.fmtShort(p.p50),
      p10: this.fmtShort(p.p10),
      dd: `-${p.maxDdPct.toFixed(0)}%`
    });
    const out = [
      mk('Most Conservative (0% Eq)', '#34d399', cons),
      mk(`Optimal (${best.eqPct}% Eq)`, '#fbbf24', best),
      mk('Max Growth (100% Eq)', '#a78bfa', agg)
    ];
    this._frontierSummaryKey = key;
    this._frontierSummaryVal = out;
    return out;
  }

  renderSafetyFrontierChart(): void {
    const canvas = document.getElementById('RlSafetyFrontierChart') as HTMLCanvasElement | null;
    const pts = this.computeFullFrontierSweep();
    if (!canvas || !pts.length) return;
    if (this.safetyFrontierChart) { this.safetyFrontierChart.destroy(); this.safetyFrontierChart = null; }

    const metric = this.frontierXMetric;
    const passing = pts.filter(p => p.passesFloor);
    const bestPt = passing.length ? passing[passing.length - 1] : [...pts].sort((a, b) => b.p10 - a.p10)[0];
    const floorAmt = this.protectPrincipalP10 ? (Number(String(this.safetyFloorAmount ?? 0).replace(/[^0-9.-]/g, '')) || 0) : 0;
    const fmtM = (n: number) => Math.abs(n) >= 1e6 ? '$' + (n / 1e6).toFixed(1) + 'M' : Math.abs(n) >= 1e3 ? '$' + Math.round(n / 1e3) + 'k' : '$' + Math.round(n);
    const dollarLbl = this.dollarMode === 'real' ? "Today's $" : 'Future $';

    if (metric === 'curves') {
      // Full 0% -> 100% Equity Frontier Curves: Median (P50), Worst 10% (P10), Worst 2.5% (Crash)
      this.safetyFrontierChart = new Chart(canvas, {
        type: 'line',
        data: {
          labels: pts.map(p => `${p.eqPct}%`),
          datasets: [
            {
              label: 'Median (P50)',
              data: pts.map(p => Math.max(10_000, p.p50)),
              borderColor: '#38bdf8',
              backgroundColor: 'rgba(56, 189, 248, 0.10)',
              pointBackgroundColor: '#38bdf8',
              pointBorderColor: '#0f172a',
              pointRadius: 4,
              pointHoverRadius: 6,
              borderWidth: 2.5,
              tension: 0.32,
              fill: false
            },
            {
              label: 'Worst 10% (P10)',
              data: pts.map(p => Math.max(10_000, p.p10)),
              borderColor: '#fbbf24',
              backgroundColor: 'rgba(251, 191, 36, 0.10)',
              pointBackgroundColor: '#fbbf24',
              pointBorderColor: '#0f172a',
              pointRadius: 4,
              pointHoverRadius: 6,
              borderWidth: 2.2,
              borderDash: [5, 3],
              tension: 0.32,
              fill: false
            },
            {
              label: 'Worst 2.5% (Crash)',
              data: pts.map(p => Math.max(10_000, p.p025)),
              borderColor: '#f87171',
              backgroundColor: 'rgba(248, 113, 113, 0.08)',
              pointBackgroundColor: '#f87171',
              pointBorderColor: '#0f172a',
              pointRadius: 3.5,
              pointHoverRadius: 6,
              borderWidth: 2,
              borderDash: [2, 3],
              tension: 0.32,
              fill: 'origin'
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          animation: { duration: 320, easing: 'easeOutQuart' },
          plugins: {
            colors: { enabled: false },
            legend: { position: 'top', labels: { color: '#d8dee9', boxWidth: 12, padding: 10, font: { size: 11 } } },
            tooltip: {
              callbacks: {
                title: (items: any[]) => {
                  const idx = items?.[0]?.dataIndex ?? 0;
                  const pt = pts[idx];
                  return pt ? `${pt.eqPct}% Equity ? ${pt.mix}  (Max DD: -${pt.maxDdPct}%)` : '';
                },
                label: (ctx: any) => ` ${ctx.dataset.label}: ${fmtM(Number(ctx.parsed?.y ?? 0))}`
              }
            }
          },
          scales: {
            x: {
              title: { display: true, text: 'Equity Allocation (0% Conservative ? 100% Max Growth)', color: '#a3a09a', font: { size: 11 } },
              ticks: { color: '#a3a09a' },
              grid: { color: 'rgba(255,255,255,0.06)' },
              border: { color: 'rgba(255,255,255,0.06)' }
            },
            y: {
              type: 'logarithmic',
              title: { display: true, text: `Ending Wealth at Age ${this.lifeExpectancy} (${dollarLbl}, Log Scale)`, color: '#a3a09a', font: { size: 11 } },
              ticks: {
                color: '#a3a09a',
                callback: (v: any) => {
                  const n = Number(v);
                  if (n <= 0) return '';
                  const mag = Math.pow(10, Math.floor(Math.log10(n)));
                  const mant = n / mag;
                  if (![1, 2, 5].some(k => Math.abs(mant - k) <= k * 0.03)) return '';
                  return fmtM(n);
                }
              },
              grid: { color: 'rgba(255,255,255,0.06)' },
              border: { color: 'rgba(255,255,255,0.06)' }
            }
          }
        },
        plugins: [{
          id: 'frontierCurvesFloor',
          afterDatasetsDraw: (chart: any) => {
            if (floorAmt <= 0) return;
            const yScale = chart.scales?.y;
            const area = chart.chartArea;
            if (!yScale || !area) return;
            const yPx = yScale.getPixelForValue(floorAmt);
            if (yPx < area.top || yPx > area.bottom) return;
            const c = chart.ctx;
            c.save();
            c.strokeStyle = 'rgba(248, 113, 113, 0.75)';
            c.lineWidth = 1.4;
            c.setLineDash([5, 4]);
            c.beginPath();
            c.moveTo(area.left, yPx);
            c.lineTo(area.right, yPx);
            c.stroke();
            c.setLineDash([]);
            c.fillStyle = '#f87171';
            c.font = '600 10.5px "Roboto Mono", monospace';
            c.textAlign = 'right';
            c.fillText(`Floor ${fmtM(floorAmt)}`, area.left - 8, yPx + 3);
            c.restore();
          }
        }]
      });
      return;
    }

    // Classic Smooth Risk-vs-Return Efficient Frontier Curve (0% Eq -> 100% Eq)
    const isDd = metric === 'dd';
    const riskColor = (e: number) => e <= 20 ? '#34d399' : e <= 50 ? '#38bdf8' : e <= 80 ? '#a78bfa' : '#f59e0b';
    const curvePts = pts.map(p => ({ x: isDd ? p.maxDdPct : p.p10, y: p.p50, pt: p, color: riskColor(p.eqPct) }));
    this.safetyFrontierChart = new Chart(canvas, {
      type: 'scatter',
      data: {
        datasets: [
          {
            label: 'Efficient Frontier (0% ? 100% Equity)',
            type: 'line' as any,
            data: curvePts,
            borderColor: '#38bdf8',
            backgroundColor: 'rgba(56, 189, 248, 0.12)',
            pointBackgroundColor: curvePts.map(c => c.color),
            pointBorderColor: '#0f172a',
            pointBorderWidth: 1.5,
            pointRadius: curvePts.map(c => c.pt.eqPct === bestPt.eqPct ? 9 : 5.5),
            pointStyle: curvePts.map(c => c.pt.eqPct === bestPt.eqPct ? 'star' : 'circle'),
            pointHoverRadius: 8,
            borderWidth: 2.4,
            tension: 0.32,
            fill: false
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 320, easing: 'easeOutQuart' },
        plugins: {
          colors: { enabled: false },
          legend: { position: 'top', labels: { color: '#d8dee9', boxWidth: 12, padding: 10, font: { size: 11 } } },
          tooltip: {
            callbacks: {
              title: (items: any[]) => {
                const pt = items?.[0]?.raw?.pt;
                return pt ? `${pt.eqPct}% Equity ? ${pt.mix}` : '';
              },
              label: (ctx: any) => {
                const pt = ctx?.raw?.pt;
                if (!pt) return '';
                return [
                  `Median (P50): ${fmtM(pt.p50)}`,
                  `Worst 10% (P10): ${fmtM(pt.p10)}`,
                  `Worst 2.5% (Crash): ${fmtM(pt.p025)}`,
                  `Tail Avg (CVaR-10): ${fmtM(pt.cvar10)}`,
                  `Max Drawdown (P90): -${pt.maxDdPct}%`,
                  `Safety Floor: ${pt.passesFloor ? 'PASS' : 'BREACH'}`
                ];
              }
            }
          }
        },
        scales: {
          x: {
            min: isDd ? 0 : 0,
            title: {
              display: true,
              text: isDd
                ? 'Worst-10% Max Drawdown (% Peak-to-Trough) ? Left = Safer, Right = Riskier'
                : `Worst-10% Ending Balance (P10, ${dollarLbl}) ? Further Right = Higher Safety`,
              color: '#a3a09a',
              font: { size: 11 }
            },
            ticks: {
              color: '#a3a09a',
              callback: (v: any) => isDd ? `-${Number(v).toFixed(0)}%` : fmtM(Number(v))
            },
            grid: { color: 'rgba(255,255,255,0.06)' },
            border: { color: 'rgba(255,255,255,0.06)' }
          },
          y: {
            beginAtZero: true,
            title: { display: true, text: `Median Ending Balance (P50, ${dollarLbl})`, color: '#a3a09a', font: { size: 11 } },
            ticks: { color: '#a3a09a', callback: (v: any) => fmtM(Number(v)) },
            grid: { color: 'rgba(255,255,255,0.06)' },
            border: { color: 'rgba(255,255,255,0.06)' }
          }
        }
      }
    });
  }

  private renderFrontierChart(): void {
    const canvas = document.getElementById('RlFrontierChart') as HTMLCanvasElement | null;
    if (!canvas || !this.goalResult || !this.goalResult.frontierPoints?.length) return;
    if (this.frontierChart) {
      this.frontierChart.destroy();
    }

    const pts = this.goalResult.frontierPoints;
    const principal = this.goalResult.startingPrincipal;

    const toPt = (p: TargetGoalPlan) => ({
      x: Math.round(p.p10BalanceAtN),
      y: Number(p.hitProbabilityPct.toFixed(1)),
      plan: p
    });

    const paretoPts = pts
      .filter(p => p.isParetoOptimal)
      .sort((a, b) => a.p10BalanceAtN - b.p10BalanceAtN)
      .map(toPt);
    const safePts = pts.filter(p => !p.isParetoOptimal && p.passesPrincipalCheck).map(toPt);
    const unsafePts = pts.filter(p => !p.isParetoOptimal && !p.passesPrincipalCheck).map(toPt);

    const maxY = Math.min(100, Math.max(10, ...pts.map(p => p.hitProbabilityPct)) + 8);
    const principalLine = [
      { x: Math.round(principal), y: 0 },
      { x: Math.round(principal), y: maxY }
    ];

    const fmtM = (v: number) =>
      v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(2)}M` : `$${Math.round(v / 1000)}k`;

    this.frontierChart = new Chart(canvas, {
      type: 'scatter',
      data: {
        datasets: [
          {
            label: 'Pareto Efficient Frontier (Optimal Risk/Reward)',
            data: paretoPts,
            showLine: true,
            borderColor: '#10b981',
            backgroundColor: '#34d399',
            borderWidth: 2.5,
            pointRadius: 7,
            pointHoverRadius: 9,
            tension: 0.15
          },
          {
            label: 'Principal-Safe Mixes (P10 ≥ Principal)',
            data: safePts,
            backgroundColor: '#3b82f6',
            borderColor: '#93c5fd',
            borderWidth: 1.5,
            pointRadius: 5.5,
            pointHoverRadius: 8
          },
          {
            label: 'Below Principal in Worst 10%',
            data: unsafePts,
            backgroundColor: 'rgba(245, 158, 11, 0.85)',
            borderColor: '#fbbf24',
            borderWidth: 1.5,
            pointRadius: 5,
            pointHoverRadius: 7
          },
          {
            label: `Starting Principal (${fmtM(principal)})`,
            data: principalLine,
            showLine: true,
            borderColor: 'rgba(248, 113, 113, 0.85)',
            borderDash: [6, 5],
            borderWidth: 2,
            pointRadius: 0,
            fill: false
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'top', labels: { color: '#e8e6e3', boxWidth: 12 } },
          title: {
            display: true,
            color: '#ffffff',
            text: `Pareto Efficient Frontier: Worst-10% Floor (P10) vs. Goal Hit Probability (${this.goalResult.targetYears} Yrs)`
          },
          tooltip: {
            callbacks: {
              label: (ctx: any) => {
                const raw = ctx.raw;
                if (!raw || !raw.plan) {
                  return `Starting Principal Guardrail: ${fmtM(principal)}`;
                }
                const pl: TargetGoalPlan = raw.plan;
                const status = pl.passesPrincipalCheck ? 'PASS (≥ Principal)' : 'BELOW Principal';
                return [
                  `${pl.name}`,
                  `Hit Goal: ${pl.hitProbabilityPct.toFixed(1)}% • Median: ${fmtM(pl.p50BalanceAtN)}`,
                  `Worst-10% P10: ${fmtM(pl.p10BalanceAtN)} [${status}]`,
                  `CVaR-10% (Tail Avg): ${fmtM(pl.cvar10BalanceAtN)} • P90 Max DD: -${pl.maxDrawdownP90Pct.toFixed(1)}%`
                ];
              }
            }
          }
        },
        scales: {
          x: {
            title: { display: true, text: 'Year-N Worst-10% Portfolio Floor (P10 Balance $)', color: '#bababa' },
            ticks: {
              color: '#a3a09a',
              callback: (v: any) => fmtM(Number(v))
            },
            grid: { color: 'rgba(255, 255, 255, 0.06)' }
          },
          y: {
            beginAtZero: true,
            grace: '24%',
            max: 100,
            title: { display: true, text: 'Probability of Reaching Target (%)', color: '#bababa' },
            ticks: {
              color: '#a3a09a',
              callback: (v: any) => `${v}%`
            },
            grid: { color: 'rgba(255, 255, 255, 0.06)' }
          }
        }
      }
    });
  }
}
