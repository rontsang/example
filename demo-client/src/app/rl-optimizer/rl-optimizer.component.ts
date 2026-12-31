import { Component, Input, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { Chart, registerables } from 'chart.js';
import { SharedDataService } from '../services/SharedDataService';
import { SharedService, GoalLineItem, DEFAULT_GOAL_LINES } from '../services/SharedService';
import { predictJointRlAction } from '../services/pretrained-joint-rl-weights';
import { RunHistoryService, SavedOptimizationRun } from '../services/run-history.service';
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
  DEFAULT_CANADIAN_BENEFITS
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
  legacyResult: LegacyEstateResult | null = null;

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
  outputTab: 'networth' | 'burndown' | 'allocation' = 'networth';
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
  hoveredAnnualReadout: { age: number; tfsa: string; rrsp: string; marg: string; taxes: string; total: string; afterTax: string } | null = null;
  private lastAnnualSeries: { ages: number[]; tfsa: number[]; rrsp: number[]; marg: number[]; taxes: number[] } | null = null;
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
  densityHorizonMode: 'target' | 'full' = 'target';
  densityYScale: 'linear' | 'logarithmic' = 'linear';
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
  private readonly EVAL_CACHE_KEY = 'northrunway_eval_cache_v1';

  private computeEvalCacheKey(): string {
    try {
      const payload = JSON.stringify({
        in: this.inputData,
        mode: this.assetLocationMode,
        rule: this.spendingRuleOverride,
        sVal: this.safetySliderVal,
        sAct: this.safetySliderActive,
        scen: this.selectedPathScenario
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
    private runHistoryService: RunHistoryService
  ) {
    this.savedRuns = this.runHistoryService.getRuns();
    this.bestSavedRun = this.runHistoryService.getBestRun(this.savedRuns);
  }

  private loadSavedRlSettings(): void {
    try {
      const savedZoom = localStorage.getItem(this.XAXIS_ZOOM_STORAGE_KEY);
      if (savedZoom !== null && !isNaN(Number(savedZoom)) && Number(savedZoom) > 0) {
        this.xAxisMaxAge = Math.round(Number(savedZoom));
      }
      const savedOutTab = localStorage.getItem('northrunway_output_tab_v1');
      if (savedOutTab === 'networth' || savedOutTab === 'burndown' || savedOutTab === 'allocation') this.outputTab = savedOutTab;
      const savedHeat = localStorage.getItem('northrunway_show_heatmap_v1');
      const savedLines = localStorage.getItem('northrunway_show_lines_v1');
      if (savedHeat === '0' || savedHeat === '1') this.showHeatmap = savedHeat === '1';
      if (savedLines === '0' || savedLines === '1') this.showLines = savedLines === '1';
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
      if (typeof s.showHeatmap === 'boolean') this.showHeatmap = s.showHeatmap;
      if (typeof s.showLines === 'boolean') this.showLines = s.showLines;
      if (s.dollarMode === 'real' || s.dollarMode === 'nominal') this.dollarMode = s.dollarMode;
      if (typeof s.safetySliderVal === 'number') this.safetySliderVal = Math.max(0, Math.min(100, s.safetySliderVal));
      if (typeof s.safetySliderActive === 'boolean') this.safetySliderActive = s.safetySliderActive;
      if (typeof s.tailWorstIdx === 'number') this.tailWorstIdx = Math.max(0, Math.min(this.tailWorstOptions.length - 1, Math.round(s.tailWorstIdx)));
      if (s.densityFocusModel) this.densityFocusModel = s.densityFocusModel;
      if (s.densityHorizonMode) this.densityHorizonMode = s.densityHorizonMode;
      if (s.densityYScale) this.densityYScale = s.densityYScale;
    } catch (e) {
      console.error('Failed to load RL settings from localStorage:', e);
    }
  }

  saveRlSettings(): void {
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
      if (mode !== 'self' && this.densityFocusModel !== mode) {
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

  get taxesSavedVsRandom(): number | null {
    if (!this.result?.randomStats || !this.result?.rlStats) return null;
    const randTax = Number(this.result.randomStats.avgLifetimeTaxes) || 0;
    const optTax = Number(this.result.rlStats.avgLifetimeTaxes) || 0;
    const diff = randTax - optTax;
    if (this.dollarMode === 'real') {
      const midYrs = Math.max(1, ((Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35)) * 0.6);
      return Math.round(diff / Math.pow(1.025, midYrs));
    }
    return Math.round(diff);
  }

  get taxesSavedVsStatic(): number | null {
    if (!this.result?.deterministicStats || !this.result?.rlStats) return null;
    const detTax = Number(this.result.deterministicStats.avgLifetimeTaxes) || 0;
    const optTax = Number(this.result.rlStats.avgLifetimeTaxes) || 0;
    const diff = detTax - optTax;
    if (this.dollarMode === 'real') {
      const midYrs = Math.max(1, ((Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35)) * 0.6);
      return Math.round(diff / Math.pow(1.025, midYrs));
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
      enableRrifMinimums: this.enableCanadianBenefits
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
    // ALWAYS use full end-of-life horizon (lifeExpectancy) for Legacy KPI — never zoomed MAX AGE!
    const eolIdx = Math.max(1, (Number(this.lifeExpectancy) || 80) - (Number(this.currentAge) || 35));
    if (bands.p50.length > eolIdx) {
      this.liveLegacyVal = bands.p50[eolIdx];
    }
  }

  private morphBurndownBands(target: FluidPreviewBands, durationMs: number): void {
    if (!this.burndownChart) return;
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
    const clampArr = (arr: number[]) => (isLog ? arr.map(v => Math.max(500_000, v)) : arr);
    const lerpArr = (a: number[], b: number[], t: number) => {
      const res = new Array<number>(n);
      for (let i = 0; i < n; i++) res[i] = Math.round(a[i] + (b[i] - a[i]) * t);
      return res;
    };

    const step = (now: number) => {
      if (!this.burndownChart) return;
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
        arr.slice(0, viewMaxYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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

  renderAccountBurndownChart(): void {
    const canvas = document.getElementById('RlAccountBurndownChart') as HTMLCanvasElement | null;
    const steps = (this.densityFocusModel === 'mpc'
      ? this.pathComparison?.mpcTrajectory?.steps
      : this.densityFocusModel === 'deterministic'
        ? this.pathComparison?.detTrajectory?.steps
        : this.pathComparison?.rlTrajectory?.steps) || this.pathComparison?.rlTrajectory?.steps || [];
    if (!canvas || !steps.length) return;
    if (this.accountBurndownChart) { this.accountBurndownChart.destroy(); this.accountBurndownChart = null; }
    const labels = steps.map((r: any, i: number) => `Age ${Number(r.age ?? (this.currentAge + i))}`);
    const isReal = this.dollarMode === 'real';
    const deflate = (v: number, idx: number) => Math.round(isReal && idx > 0 ? toRealDollars(v, idx, 0.025) : v);
    const tfsa = steps.map((r: any, i: number) => deflate(Number(r.endTfsa ?? 0), i));
    const rrsp = steps.map((r: any, i: number) => deflate(Number(r.endRrsp ?? 0), i));
    const marg = steps.map((r: any, i: number) => deflate(Number(r.endMarg ?? 0), i));
    this.accountBurndownChart = new Chart(canvas, {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: 'TFSA', data: tfsa, borderColor: '#3b82f6', backgroundColor: '#3b82f6', fill: false, tension: 0.22, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2.2 },
          { label: 'RRSP', data: rrsp, borderColor: '#8b5cf6', backgroundColor: '#8b5cf6', fill: false, tension: 0.22, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2.2 },
          { label: 'Non-Reg', data: marg, borderColor: '#10b981', backgroundColor: '#10b981', fill: false, tension: 0.22, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2.2 }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          title: {
            display: true,
            color: '#ffffff',
            text: 'Account Balances Over Time (Drain vs Growth)',
            font: { size: 12 }
          },
          legend: { position: 'top', labels: { color: '#d8dee9', boxWidth: 12, padding: 10, font: { size: 11.5 } } },
          tooltip: {
            callbacks: {
              label: (ctx: any) => {
                const n = Number(ctx.parsed?.y ?? 0);
                const val = n >= 1e6 ? '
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

  private recordCurrentRun(): void {
    if (!this.inputData || !this.result || !this.goalResult) return;
    const bp = this.goalResult.bestPlan;
    const principal =
      (Number(this.inputData.tfsaAmount) || 0) +
      (Number(this.inputData.rrspAmount) || 0) +
      (Number(this.inputData.margAmountPrincipal) || 0);
    this.savedRuns = this.runHistoryService.saveRun({
      ageRange: `${this.currentAge}→${this.lifeExpectancy}`,
      annualSpend: Number(this.inputData.amountPerYear) || 0,
      otherIncome: Number(this.inputData.income) || 0,
      startingPrincipal: principal,
      targetAmount: this.goalResult.targetAmount,
      targetEndYear: Number(this.targetEndYear),
      tfsaEtf: bp.tfsaEtf || this.tfsaEtf,
      rrspEtf: bp.rrspEtf || this.rrspEtf,
      margEtf: bp.margEtf || this.margEtf,
      goalHitPct: bp.hitProbabilityPct,
      p10Balance: bp.p10BalanceAtN,
      p50Balance: bp.p50BalanceAtN,
      passesPrincipalCheck: bp.passesPrincipalCheck,
      avgLifespanYrs: this.result.rlStats.avgLifespan,
      successRatePct: this.result.rlStats.successRate * 100,
      maxSafeSpendGuardrail: this.maxSafeSpendResult?.guardrailMaxSafeSpend ?? 0,
      optimalCppOas: this.cppOasResult
        ? `${this.cppOasResult.best.cppStartAge}/${this.cppOasResult.best.oasStartAge}`
        : '65/65',
      legacyTotalP50: this.legacyResult?.bestPlan.p50CombinedLegacy ?? 0,
      charityRatioPct: Number(this.charityRatioPct) || 0,
      snapshotInputs: { ...this.inputData }
    });
    this.bestSavedRun = this.runHistoryService.getBestRun(this.savedRuns);
  }

  restoreSavedRun(run: SavedOptimizationRun): void {
    if (!run.snapshotInputs) return;
    this.sharedDataService.updateInputData({ ...run.snapshotInputs });
  }

  exportRunHistory(): void {
    this.runHistoryService.exportJson(this.savedRuns);
  }

  clearRunHistory(): void {
    this.runHistoryService.clearHistory();
    this.savedRuns = [];
    this.bestSavedRun = null;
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

  setCharityRatio(pct: number): void {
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
      spendPctConfig: this.inputData?.spendMode === 'pct' && Number(this.inputData?.spendPctOfNetWorth) > 0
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
            startAge: curAge,
            untilRecovery: Boolean(this.inputData?.backToWorkUntilRecovery)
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
    if (cached && cached.result?.densityCloud) {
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

    // Pick winning ETF mix FIRST so burndown simulation immediately uses the exact current winner
    this.runTargetGoalOptimizer();
    const cfg = this.getCurrentConfig();

    try {
      const evalResult = await this.rlOptimizerService.trainAndEvaluate(
        this.inputData,
        cfg,
        (prog: TrainingProgress) => {
          this.currentEpisode = prog.episode;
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
          const realSlice = (arr: number[]) => arr.slice(0, viewMaxYear + 1).map((v, idx) => (idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
            const candRes = await this.rlOptimizerService.trainAndEvaluate(
              this.inputData,
              this.getCurrentConfig(),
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
      this.recordCurrentRun();
      this.saveCachedEval(preCacheKey, chosenEval);
    } catch (err) {
      console.error('RL evaluation failed:', err);
    } finally {
      this.progressPct = 100;
      this.isTraining = false;
      setTimeout(() => {
        this.renderCharts();
        this.runProgressiveMonteCarlo(++this.mcRefineSeq);
      }, 20);
    }
  }

  private async runProgressiveMonteCarlo(seq: number): Promise<void> {
    if (!this.inputData || !this.result?.densityCloud) return;
    const tiers = [160, 320, 500];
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

  setOutputTab(tab: 'networth' | 'burndown' | 'allocation'): void {
    this.outputTab = tab;
    try { localStorage.setItem('northrunway_output_tab_v1', tab); } catch {}
    setTimeout(() => {
      if (tab === 'networth') {
        if (this.burndownChart) this.burndownChart.resize();
        else this.renderBurndownChart();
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
        arr.slice(0, viewMaxYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
      const bestModelLabel = winner.label;
      const activeQ = winner.q;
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
        (arr || []).slice(0, fullHorizonYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
      const dynamicLogMin = Number.isFinite(minActiveTail) && minActiveTail < (floorForScale > 0 ? floorForScale : 500_000)
        ? Math.max(50_000, Math.floor((minActiveTail * 0.78) / 50_000) * 50_000)
        : Math.max(100_000, Math.min(500_000, floorForScale > 0 ? Math.floor((floorForScale * 0.75) / 50_000) * 50_000 : 500_000));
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
        p50: (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q90: (activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q10: (activeQ.p10 || activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q975: (activeQ.p975 || activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q025: (activeQ.p025 || activeQ.p10 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v))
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
      const fullLifeMed: number[] = (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
              beginAtZero: effectiveScale === 'linear',
              min: effectiveScale === 'logarithmic' ? dynamicLogMin : 0,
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
                  return refsPx.some(ry => Number.isFinite(ry) && Math.abs(ry - yTick) < 15) ? 'transparent' : '#a3a09a';
                },
                autoSkip: true, maxTicksLimit: 10,
                callback: (val: any) => {
                  const n = Number(val);
                  const refVals = (this.goalLines || []).map(g => g.amount).filter(a => a > 0);
                  if (showFloorLine && floorAmt > 0) refVals.push(floorAmt);
                  if (Number.isFinite(lowestDrawdownVal) && lowestDrawdownVal > 0) refVals.push(lowestDrawdownVal);
                  if (refVals.some(rv => Math.abs(n - rv) <= rv * 0.03)) return '';
                  if (effectiveScale === 'logarithmic') {
                    const cleanTicks = [500_000, 1_000_000, 2_000_000, 3_000_000, 5_000_000, 10_000_000, 20_000_000, 50_000_000, 100_000_000];
                    if (!cleanTicks.some(t => Math.abs(n - t) <= t * 0.02)) return '';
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
              yP01Pts[i] = Math.min(plotH - 1, yM + sigDnPts[i] * selTail.z);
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
              const sDn = sigDnPts[i0] + (sigDnPts[i1] - sigDnPts[i0]) * sf;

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
            const groupedEvs = new Map<number, string[]>();
            for (const ev of activeEvs) {
              const sAge = Math.round(Number(ev.startAge));
              const lbl = String(ev.label || ev.name || 'Event').trim().slice(0, 22);
              if (!Number.isFinite(sAge) || !lbl) continue;
              const list = groupedEvs.get(sAge) || [];
              if (!list.includes(lbl)) list.push(lbl);
              groupedEvs.set(sAge, list);
            }
            const mergedEvs = Array.from(groupedEvs.entries())
              .sort((a, b) => a[0] - b[0])
              .map(([startAge, labels]) => ({ startAge, label: labels.join(' + ') }));
            const placedXs: { x: number; y: number }[] = [];
            for (const ev of mergedEvs) {
              const sAge = Number(ev.startAge);
              const idx = Math.round(sAge - baseAge);
              if (idx < 0 || idx >= nPts) continue;
              const x = xScale.getPixelForValue(idx);
              if (x < area.left + 2 || x > area.right - 2) continue;
              const strokeCol = 'rgba(236, 239, 244, 0.55)';
              const textCol = '#eceff4';

              const label = ev.label;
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
              const medSrc = fullLifeMed.length >= liveMed.length ? fullLifeMed : liveMed;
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
                  if (Number.isFinite(ry) && Math.abs(ry - yLowLabel) < 13) {
                    yLowLabel = yLowLabel <= ry ? ry - 13 : ry + 13;
                  }
                }
                yLowLabel = Math.max(area.top + 7, Math.min(area.bottom - 7, yLowLabel));
                c.font = '600 11.5px "Helvetica Neue", Helvetica, Arial, sans-serif';
                c.textAlign = 'right';
                c.fillStyle = '#fbbf24';
                const startRef = Number(fullLifeMed?.[0]) || 0;
                const ddPct = startRef > 0 ? Math.round(((liveLowVal - startRef) / startRef) * 100) : 0;
                const ddLabel = ddPct < 0 ? `${lowTxt} (${ddPct}% DD)` : `${lowTxt} (Max DD)`;
                c.fillText(ddLabel, area.left - 8, yLowLabel);
                c.restore();
              }
            }
            // Always show $0 anchor at bottom of Y-axis when in Log Scale (log cannot plot 0 natively)
            if (effectiveScale === 'logarithmic') {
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
      const segs = [
        { label: 'TFSA', ticker: tTk, pct: Math.round((tVal / sum) * 100), color: '#2563eb' },
        { label: 'RRSP', ticker: rTk, pct: Math.round((rVal / sum) * 100), color: '#a78bfa' },
        { label: 'Non-Reg', ticker: mTk, pct: Math.round((mVal / sum) * 100), color: '#059669' },
        { label: 'CASH', ticker: 'CASH', pct: Math.round((cVal / sum) * 100), color: '#d97706' }
      ].filter(x => x.pct > 0);
      return segs;
    };
    if (simYr) {
      const wedgeDisp = this.dollarMode === 'real' && idx > 0 ? toRealDollars(simYr.cashWedgeTarget, idx, 0.025) : simYr.cashWedgeTarget; const wedgeStr = wedgeDisp > 5000 ? ` + ${Math.round(wedgeDisp / 1000)}k CASH` : '';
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
        holdingsBar: buildHoldingsBar(simYr.tfsaEtf, simYr.rrspEtf, simYr.margEtf, wedgeDisp)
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
    const total = (s.tfsa[i] || 0) + (s.rrsp[i] || 0) + (s.marg[i] || 0);
    const afterTax = total - (s.taxes[i] || 0);
    const fmtSigned = (raw: number) => (raw < 0 ? '-' : '') + fmt(Math.abs(raw));
    const prevAge = this.hoveredAnnualReadout?.age;
    this.hoveredAnnualReadout = {
      age: s.ages[i],
      tfsa: fmt(s.tfsa[i]),
      rrsp: fmt(s.rrsp[i]),
      marg: fmt(s.marg[i]),
      taxes: fmt(s.taxes[i]),
      total: fmt(total),
      afterTax: fmtSigned(afterTax)
    };
    if (this.annualUseChart && prevAge !== s.ages[i]) {
      this.annualUseChart.draw();
    }
    this.updateHoveredYearReadout(i);
  }

  private renderAnnualUseChart(): void {
    if (!this.pathComparison) return;
    const ctx = document.getElementById('RlAnnualUseChart') as HTMLCanvasElement;
    if (!ctx) return;

    this.annualUseChart?.destroy();
    const traj =
      this.selectedAnnualModel === 'rl'
        ? this.pathComparison.rlTrajectory
        : this.selectedAnnualModel === 'mpc'
        ? this.pathComparison.mpcTrajectory
        : this.pathComparison.detTrajectory;

    const steps = traj.steps.slice(1); // skip Year 0 initial state
    const deflate = (val: number, yr: number) => Math.round(this.dollarMode === 'real' && yr > 0 ? toRealDollars(val, yr, 0.025) : val);
    const ages = steps.map(s => this.currentAge + s.year);
    const labels = ages.map(a => `Age ${a}`);
    const rawTfsa = steps.map(s => deflate(s.wTfsa, s.year));
    const rawRrsp = steps.map(s => deflate(s.wRrsp, s.year));
    const rawMarg = steps.map(s => deflate(s.wMarg, s.year));
    const rawTax = steps.map(s => deflate(s.taxesPaid, s.year));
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
    const tfsaW = smoothRegime(rawTfsa);
    const rrspW = smoothRegime(rawRrsp);
    const margW = smoothRegime(rawMarg);
    const taxPaid = smoothRegime(rawTax);

    this.lastAnnualSeries = { ages, tfsa: tfsaW, rrsp: rrspW, marg: margW, taxes: taxPaid };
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
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'RRSP',
            data: rrspW,
            backgroundColor: '#8b5cf6',
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'Non-Reg',
            data: margW,
            backgroundColor: '#10b981',
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'Taxes',
            data: taxPaid,
            backgroundColor: '#ef4444',
            stack: 'taxes',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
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
        id: 'activeAgeHighlight',
        beforeDatasetsDraw: (chart: any) => {
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const activeAge = this.hoveredAnnualReadout?.age ?? ages[0];
          const idx = ages.indexOf(activeAge);
          if (idx < 0) return;
          const x = xScale.getPixelForValue(idx);
          const stepW = ages.length > 1
            ? (idx < ages.length - 1 ? xScale.getPixelForValue(idx + 1) - x : x - xScale.getPixelForValue(idx - 1))
            : Math.min(48, area.right - area.left);
          const halfW = Math.max(4, stepW / 2);
          const left = Math.max(area.left, x - halfW);
          const right = Math.min(area.right, x + halfW);
          const c = chart.ctx;
          c.save();
          c.fillStyle = 'rgba(236, 239, 244, 0.11)';
          c.fillRect(left, area.top, right - left, area.bottom - area.top);
          c.restore();
        }
      }, {
        id: 'annualMilestoneMarkers',
        afterDatasetsDraw: (chart: any) => {
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const groupedByAge = new Map<number, string[]>();
          const pushMarker = (age: number, label: string) => {
            const a = Math.round(age);
            if (!Number.isFinite(a) || a <= 0 || !label) return;
            const list = groupedByAge.get(a) || [];
            if (!list.includes(label)) list.push(label);
            groupedByAge.set(a, list);
          };
          if (this.enableCanadianBenefits) {
            const cppAge = Number(this.cppOasResult?.best?.cppStartAge ?? this.cppStartAge ?? 65);
            const oasAge = Number(this.cppOasResult?.best?.oasStartAge ?? this.oasStartAge ?? 65);
            pushMarker(cppAge, 'CPP');
            pushMarker(oasAge, 'OAS');
          }
          pushMarker(71, 'RRIF');
          const rawEvs: any[] = Array.isArray(this.inputData?.lifeEvents) ? this.inputData.lifeEvents : [];
          for (const ev of rawEvs) {
            if (ev && ev.enabled !== false && Number(ev.startAge) > 0 && Number(ev.annualAmount ?? ev.amount) !== 0) {
              pushMarker(Number(ev.startAge), String(ev.label || ev.name || 'Event').trim().slice(0, 18));
            }
          }
          const markers: { age: number; label: string }[] = Array.from(groupedByAge.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([age, labels]) => ({ age, label: labels.join(' + ') }));
          const c = chart.ctx;
          c.save();
          c.font = '600 9.5px "Roboto Mono", monospace';
          const placed: { x: number; y: number; tw: number }[] = [];
          for (const mk of markers) {
            const idx = ages.indexOf(mk.age);
            if (idx < 0) continue;
            const x = xScale.getPixelForValue(idx);
            if (x < area.left + 2 || x > area.right - 2) continue;
            const tw = c.measureText(mk.label).width;
            let py = area.top + 8;
            for (const prev of placed) {
              if (Math.abs(x - prev.x) < (tw + prev.tw) / 2 + 10 && Math.abs(py - prev.y) < 13) {
                py = prev.y + 13;
              }
            }
            placed.push({ x, y: py, tw });
            c.beginPath();
            c.strokeStyle = 'rgba(236, 239, 244, 0.45)';
            c.lineWidth = 1.1;
            c.setLineDash([4, 3]);
            c.moveTo(x, py + 8);
            c.lineTo(x, area.bottom);
            c.stroke();
            c.setLineDash([]);
            const px = Math.max(area.left + tw / 2 + 2, Math.min(area.right - tw / 2 - 2, x));
            c.fillStyle = '#eceff4';
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText(mk.label, px, py);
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
            title: { display: true, text: 'Years Survived', color: '#bababa' },
            ticks: { color: '#a3a09a' },
            grid: { color: 'rgba(255, 255, 255, 0.06)' }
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
 + (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? '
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

  private recordCurrentRun(): void {
    if (!this.inputData || !this.result || !this.goalResult) return;
    const bp = this.goalResult.bestPlan;
    const principal =
      (Number(this.inputData.tfsaAmount) || 0) +
      (Number(this.inputData.rrspAmount) || 0) +
      (Number(this.inputData.margAmountPrincipal) || 0);
    this.savedRuns = this.runHistoryService.saveRun({
      ageRange: `${this.currentAge}→${this.lifeExpectancy}`,
      annualSpend: Number(this.inputData.amountPerYear) || 0,
      otherIncome: Number(this.inputData.income) || 0,
      startingPrincipal: principal,
      targetAmount: this.goalResult.targetAmount,
      targetEndYear: Number(this.targetEndYear),
      tfsaEtf: bp.tfsaEtf || this.tfsaEtf,
      rrspEtf: bp.rrspEtf || this.rrspEtf,
      margEtf: bp.margEtf || this.margEtf,
      goalHitPct: bp.hitProbabilityPct,
      p10Balance: bp.p10BalanceAtN,
      p50Balance: bp.p50BalanceAtN,
      passesPrincipalCheck: bp.passesPrincipalCheck,
      avgLifespanYrs: this.result.rlStats.avgLifespan,
      successRatePct: this.result.rlStats.successRate * 100,
      maxSafeSpendGuardrail: this.maxSafeSpendResult?.guardrailMaxSafeSpend ?? 0,
      optimalCppOas: this.cppOasResult
        ? `${this.cppOasResult.best.cppStartAge}/${this.cppOasResult.best.oasStartAge}`
        : '65/65',
      legacyTotalP50: this.legacyResult?.bestPlan.p50CombinedLegacy ?? 0,
      charityRatioPct: Number(this.charityRatioPct) || 0,
      snapshotInputs: { ...this.inputData }
    });
    this.bestSavedRun = this.runHistoryService.getBestRun(this.savedRuns);
  }

  restoreSavedRun(run: SavedOptimizationRun): void {
    if (!run.snapshotInputs) return;
    this.sharedDataService.updateInputData({ ...run.snapshotInputs });
  }

  exportRunHistory(): void {
    this.runHistoryService.exportJson(this.savedRuns);
  }

  clearRunHistory(): void {
    this.runHistoryService.clearHistory();
    this.savedRuns = [];
    this.bestSavedRun = null;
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

  setCharityRatio(pct: number): void {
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
      spendPctConfig: this.inputData?.spendMode === 'pct' && Number(this.inputData?.spendPctOfNetWorth) > 0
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
            startAge: curAge,
            untilRecovery: Boolean(this.inputData?.backToWorkUntilRecovery)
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
    if (cached && cached.result?.densityCloud) {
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

    // Pick winning ETF mix FIRST so burndown simulation immediately uses the exact current winner
    this.runTargetGoalOptimizer();
    const cfg = this.getCurrentConfig();

    try {
      const evalResult = await this.rlOptimizerService.trainAndEvaluate(
        this.inputData,
        cfg,
        (prog: TrainingProgress) => {
          this.currentEpisode = prog.episode;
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
          const realSlice = (arr: number[]) => arr.slice(0, viewMaxYear + 1).map((v, idx) => (idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
            const candRes = await this.rlOptimizerService.trainAndEvaluate(
              this.inputData,
              this.getCurrentConfig(),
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
      this.recordCurrentRun();
      this.saveCachedEval(preCacheKey, chosenEval);
    } catch (err) {
      console.error('RL evaluation failed:', err);
    } finally {
      this.progressPct = 100;
      this.isTraining = false;
      setTimeout(() => {
        this.renderCharts();
        this.runProgressiveMonteCarlo(++this.mcRefineSeq);
      }, 20);
    }
  }

  private async runProgressiveMonteCarlo(seq: number): Promise<void> {
    if (!this.inputData || !this.result?.densityCloud) return;
    const tiers = [160, 320, 500];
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

  setOutputTab(tab: 'networth' | 'burndown' | 'allocation'): void {
    this.outputTab = tab;
    try { localStorage.setItem('northrunway_output_tab_v1', tab); } catch {}
    setTimeout(() => {
      if (tab === 'networth') {
        if (this.burndownChart) this.burndownChart.resize();
        else this.renderBurndownChart();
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
        arr.slice(0, viewMaxYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
      const bestModelLabel = winner.label;
      const activeQ = winner.q;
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
        (arr || []).slice(0, fullHorizonYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
      const dynamicLogMin = Number.isFinite(minActiveTail) && minActiveTail < (floorForScale > 0 ? floorForScale : 500_000)
        ? Math.max(50_000, Math.floor((minActiveTail * 0.78) / 50_000) * 50_000)
        : Math.max(100_000, Math.min(500_000, floorForScale > 0 ? Math.floor((floorForScale * 0.75) / 50_000) * 50_000 : 500_000));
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
        p50: (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q90: (activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q10: (activeQ.p10 || activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q975: (activeQ.p975 || activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q025: (activeQ.p025 || activeQ.p10 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v))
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
      const fullLifeMed: number[] = (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
              beginAtZero: effectiveScale === 'linear',
              min: effectiveScale === 'logarithmic' ? dynamicLogMin : 0,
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
                  return refsPx.some(ry => Number.isFinite(ry) && Math.abs(ry - yTick) < 15) ? 'transparent' : '#a3a09a';
                },
                autoSkip: true, maxTicksLimit: 10,
                callback: (val: any) => {
                  const n = Number(val);
                  const refVals = (this.goalLines || []).map(g => g.amount).filter(a => a > 0);
                  if (showFloorLine && floorAmt > 0) refVals.push(floorAmt);
                  if (Number.isFinite(lowestDrawdownVal) && lowestDrawdownVal > 0) refVals.push(lowestDrawdownVal);
                  if (refVals.some(rv => Math.abs(n - rv) <= rv * 0.03)) return '';
                  if (effectiveScale === 'logarithmic') {
                    const cleanTicks = [500_000, 1_000_000, 2_000_000, 3_000_000, 5_000_000, 10_000_000, 20_000_000, 50_000_000, 100_000_000];
                    if (!cleanTicks.some(t => Math.abs(n - t) <= t * 0.02)) return '';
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
              yP01Pts[i] = Math.min(plotH - 1, yM + sigDnPts[i] * selTail.z);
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
              const sDn = sigDnPts[i0] + (sigDnPts[i1] - sigDnPts[i0]) * sf;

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
            const groupedEvs = new Map<number, string[]>();
            for (const ev of activeEvs) {
              const sAge = Math.round(Number(ev.startAge));
              const lbl = String(ev.label || ev.name || 'Event').trim().slice(0, 22);
              if (!Number.isFinite(sAge) || !lbl) continue;
              const list = groupedEvs.get(sAge) || [];
              if (!list.includes(lbl)) list.push(lbl);
              groupedEvs.set(sAge, list);
            }
            const mergedEvs = Array.from(groupedEvs.entries())
              .sort((a, b) => a[0] - b[0])
              .map(([startAge, labels]) => ({ startAge, label: labels.join(' + ') }));
            const placedXs: { x: number; y: number }[] = [];
            for (const ev of mergedEvs) {
              const sAge = Number(ev.startAge);
              const idx = Math.round(sAge - baseAge);
              if (idx < 0 || idx >= nPts) continue;
              const x = xScale.getPixelForValue(idx);
              if (x < area.left + 2 || x > area.right - 2) continue;
              const strokeCol = 'rgba(236, 239, 244, 0.55)';
              const textCol = '#eceff4';

              const label = ev.label;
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
              const medSrc = fullLifeMed.length >= liveMed.length ? fullLifeMed : liveMed;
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
                  if (Number.isFinite(ry) && Math.abs(ry - yLowLabel) < 13) {
                    yLowLabel = yLowLabel <= ry ? ry - 13 : ry + 13;
                  }
                }
                yLowLabel = Math.max(area.top + 7, Math.min(area.bottom - 7, yLowLabel));
                c.font = '600 11.5px "Helvetica Neue", Helvetica, Arial, sans-serif';
                c.textAlign = 'right';
                c.fillStyle = '#fbbf24';
                const startRef = Number(fullLifeMed?.[0]) || 0;
                const ddPct = startRef > 0 ? Math.round(((liveLowVal - startRef) / startRef) * 100) : 0;
                const ddLabel = ddPct < 0 ? `${lowTxt} (${ddPct}% DD)` : `${lowTxt} (Max DD)`;
                c.fillText(ddLabel, area.left - 8, yLowLabel);
                c.restore();
              }
            }
            // Always show $0 anchor at bottom of Y-axis when in Log Scale (log cannot plot 0 natively)
            if (effectiveScale === 'logarithmic') {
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
      const segs = [
        { label: 'TFSA', ticker: tTk, pct: Math.round((tVal / sum) * 100), color: '#2563eb' },
        { label: 'RRSP', ticker: rTk, pct: Math.round((rVal / sum) * 100), color: '#a78bfa' },
        { label: 'Non-Reg', ticker: mTk, pct: Math.round((mVal / sum) * 100), color: '#059669' },
        { label: 'CASH', ticker: 'CASH', pct: Math.round((cVal / sum) * 100), color: '#d97706' }
      ].filter(x => x.pct > 0);
      return segs;
    };
    if (simYr) {
      const wedgeDisp = this.dollarMode === 'real' && idx > 0 ? toRealDollars(simYr.cashWedgeTarget, idx, 0.025) : simYr.cashWedgeTarget; const wedgeStr = wedgeDisp > 5000 ? ` + ${Math.round(wedgeDisp / 1000)}k CASH` : '';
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
        holdingsBar: buildHoldingsBar(simYr.tfsaEtf, simYr.rrspEtf, simYr.margEtf, wedgeDisp)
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
    const total = (s.tfsa[i] || 0) + (s.rrsp[i] || 0) + (s.marg[i] || 0);
    const afterTax = total - (s.taxes[i] || 0);
    const fmtSigned = (raw: number) => (raw < 0 ? '-' : '') + fmt(Math.abs(raw));
    const prevAge = this.hoveredAnnualReadout?.age;
    this.hoveredAnnualReadout = {
      age: s.ages[i],
      tfsa: fmt(s.tfsa[i]),
      rrsp: fmt(s.rrsp[i]),
      marg: fmt(s.marg[i]),
      taxes: fmt(s.taxes[i]),
      total: fmt(total),
      afterTax: fmtSigned(afterTax)
    };
    if (this.annualUseChart && prevAge !== s.ages[i]) {
      this.annualUseChart.draw();
    }
    this.updateHoveredYearReadout(i);
  }

  private renderAnnualUseChart(): void {
    if (!this.pathComparison) return;
    const ctx = document.getElementById('RlAnnualUseChart') as HTMLCanvasElement;
    if (!ctx) return;

    this.annualUseChart?.destroy();
    const traj =
      this.selectedAnnualModel === 'rl'
        ? this.pathComparison.rlTrajectory
        : this.selectedAnnualModel === 'mpc'
        ? this.pathComparison.mpcTrajectory
        : this.pathComparison.detTrajectory;

    const steps = traj.steps.slice(1); // skip Year 0 initial state
    const deflate = (val: number, yr: number) => Math.round(this.dollarMode === 'real' && yr > 0 ? toRealDollars(val, yr, 0.025) : val);
    const ages = steps.map(s => this.currentAge + s.year);
    const labels = ages.map(a => `Age ${a}`);
    const rawTfsa = steps.map(s => deflate(s.wTfsa, s.year));
    const rawRrsp = steps.map(s => deflate(s.wRrsp, s.year));
    const rawMarg = steps.map(s => deflate(s.wMarg, s.year));
    const rawTax = steps.map(s => deflate(s.taxesPaid, s.year));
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
    const tfsaW = smoothRegime(rawTfsa);
    const rrspW = smoothRegime(rawRrsp);
    const margW = smoothRegime(rawMarg);
    const taxPaid = smoothRegime(rawTax);

    this.lastAnnualSeries = { ages, tfsa: tfsaW, rrsp: rrspW, marg: margW, taxes: taxPaid };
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
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'RRSP',
            data: rrspW,
            backgroundColor: '#8b5cf6',
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'Non-Reg',
            data: margW,
            backgroundColor: '#10b981',
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'Taxes',
            data: taxPaid,
            backgroundColor: '#ef4444',
            stack: 'taxes',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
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
        id: 'activeAgeHighlight',
        beforeDatasetsDraw: (chart: any) => {
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const activeAge = this.hoveredAnnualReadout?.age ?? ages[0];
          const idx = ages.indexOf(activeAge);
          if (idx < 0) return;
          const x = xScale.getPixelForValue(idx);
          const stepW = ages.length > 1
            ? (idx < ages.length - 1 ? xScale.getPixelForValue(idx + 1) - x : x - xScale.getPixelForValue(idx - 1))
            : Math.min(48, area.right - area.left);
          const halfW = Math.max(4, stepW / 2);
          const left = Math.max(area.left, x - halfW);
          const right = Math.min(area.right, x + halfW);
          const c = chart.ctx;
          c.save();
          c.fillStyle = 'rgba(236, 239, 244, 0.11)';
          c.fillRect(left, area.top, right - left, area.bottom - area.top);
          c.restore();
        }
      }, {
        id: 'annualMilestoneMarkers',
        afterDatasetsDraw: (chart: any) => {
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const groupedByAge = new Map<number, string[]>();
          const pushMarker = (age: number, label: string) => {
            const a = Math.round(age);
            if (!Number.isFinite(a) || a <= 0 || !label) return;
            const list = groupedByAge.get(a) || [];
            if (!list.includes(label)) list.push(label);
            groupedByAge.set(a, list);
          };
          if (this.enableCanadianBenefits) {
            const cppAge = Number(this.cppOasResult?.best?.cppStartAge ?? this.cppStartAge ?? 65);
            const oasAge = Number(this.cppOasResult?.best?.oasStartAge ?? this.oasStartAge ?? 65);
            pushMarker(cppAge, 'CPP');
            pushMarker(oasAge, 'OAS');
          }
          pushMarker(71, 'RRIF');
          const rawEvs: any[] = Array.isArray(this.inputData?.lifeEvents) ? this.inputData.lifeEvents : [];
          for (const ev of rawEvs) {
            if (ev && ev.enabled !== false && Number(ev.startAge) > 0 && Number(ev.annualAmount ?? ev.amount) !== 0) {
              pushMarker(Number(ev.startAge), String(ev.label || ev.name || 'Event').trim().slice(0, 18));
            }
          }
          const markers: { age: number; label: string }[] = Array.from(groupedByAge.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([age, labels]) => ({ age, label: labels.join(' + ') }));
          const c = chart.ctx;
          c.save();
          c.font = '600 9.5px "Roboto Mono", monospace';
          const placed: { x: number; y: number; tw: number }[] = [];
          for (const mk of markers) {
            const idx = ages.indexOf(mk.age);
            if (idx < 0) continue;
            const x = xScale.getPixelForValue(idx);
            if (x < area.left + 2 || x > area.right - 2) continue;
            const tw = c.measureText(mk.label).width;
            let py = area.top + 8;
            for (const prev of placed) {
              if (Math.abs(x - prev.x) < (tw + prev.tw) / 2 + 10 && Math.abs(py - prev.y) < 13) {
                py = prev.y + 13;
              }
            }
            placed.push({ x, y: py, tw });
            c.beginPath();
            c.strokeStyle = 'rgba(236, 239, 244, 0.45)';
            c.lineWidth = 1.1;
            c.setLineDash([4, 3]);
            c.moveTo(x, py + 8);
            c.lineTo(x, area.bottom);
            c.stroke();
            c.setLineDash([]);
            const px = Math.max(area.left + tw / 2 + 2, Math.min(area.right - tw / 2 - 2, x));
            c.fillStyle = '#eceff4';
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText(mk.label, px, py);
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
            title: { display: true, text: 'Years Survived', color: '#bababa' },
            ticks: { color: '#a3a09a' },
            grid: { color: 'rgba(255, 255, 255, 0.06)' }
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
 + Math.round(n / 1e3) + 'k' : '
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

  private recordCurrentRun(): void {
    if (!this.inputData || !this.result || !this.goalResult) return;
    const bp = this.goalResult.bestPlan;
    const principal =
      (Number(this.inputData.tfsaAmount) || 0) +
      (Number(this.inputData.rrspAmount) || 0) +
      (Number(this.inputData.margAmountPrincipal) || 0);
    this.savedRuns = this.runHistoryService.saveRun({
      ageRange: `${this.currentAge}→${this.lifeExpectancy}`,
      annualSpend: Number(this.inputData.amountPerYear) || 0,
      otherIncome: Number(this.inputData.income) || 0,
      startingPrincipal: principal,
      targetAmount: this.goalResult.targetAmount,
      targetEndYear: Number(this.targetEndYear),
      tfsaEtf: bp.tfsaEtf || this.tfsaEtf,
      rrspEtf: bp.rrspEtf || this.rrspEtf,
      margEtf: bp.margEtf || this.margEtf,
      goalHitPct: bp.hitProbabilityPct,
      p10Balance: bp.p10BalanceAtN,
      p50Balance: bp.p50BalanceAtN,
      passesPrincipalCheck: bp.passesPrincipalCheck,
      avgLifespanYrs: this.result.rlStats.avgLifespan,
      successRatePct: this.result.rlStats.successRate * 100,
      maxSafeSpendGuardrail: this.maxSafeSpendResult?.guardrailMaxSafeSpend ?? 0,
      optimalCppOas: this.cppOasResult
        ? `${this.cppOasResult.best.cppStartAge}/${this.cppOasResult.best.oasStartAge}`
        : '65/65',
      legacyTotalP50: this.legacyResult?.bestPlan.p50CombinedLegacy ?? 0,
      charityRatioPct: Number(this.charityRatioPct) || 0,
      snapshotInputs: { ...this.inputData }
    });
    this.bestSavedRun = this.runHistoryService.getBestRun(this.savedRuns);
  }

  restoreSavedRun(run: SavedOptimizationRun): void {
    if (!run.snapshotInputs) return;
    this.sharedDataService.updateInputData({ ...run.snapshotInputs });
  }

  exportRunHistory(): void {
    this.runHistoryService.exportJson(this.savedRuns);
  }

  clearRunHistory(): void {
    this.runHistoryService.clearHistory();
    this.savedRuns = [];
    this.bestSavedRun = null;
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

  setCharityRatio(pct: number): void {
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
      spendPctConfig: this.inputData?.spendMode === 'pct' && Number(this.inputData?.spendPctOfNetWorth) > 0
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
            startAge: curAge,
            untilRecovery: Boolean(this.inputData?.backToWorkUntilRecovery)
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
    if (cached && cached.result?.densityCloud) {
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

    // Pick winning ETF mix FIRST so burndown simulation immediately uses the exact current winner
    this.runTargetGoalOptimizer();
    const cfg = this.getCurrentConfig();

    try {
      const evalResult = await this.rlOptimizerService.trainAndEvaluate(
        this.inputData,
        cfg,
        (prog: TrainingProgress) => {
          this.currentEpisode = prog.episode;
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
          const realSlice = (arr: number[]) => arr.slice(0, viewMaxYear + 1).map((v, idx) => (idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
            const candRes = await this.rlOptimizerService.trainAndEvaluate(
              this.inputData,
              this.getCurrentConfig(),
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
      this.recordCurrentRun();
      this.saveCachedEval(preCacheKey, chosenEval);
    } catch (err) {
      console.error('RL evaluation failed:', err);
    } finally {
      this.progressPct = 100;
      this.isTraining = false;
      setTimeout(() => {
        this.renderCharts();
        this.runProgressiveMonteCarlo(++this.mcRefineSeq);
      }, 20);
    }
  }

  private async runProgressiveMonteCarlo(seq: number): Promise<void> {
    if (!this.inputData || !this.result?.densityCloud) return;
    const tiers = [160, 320, 500];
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

  setOutputTab(tab: 'networth' | 'burndown' | 'allocation'): void {
    this.outputTab = tab;
    try { localStorage.setItem('northrunway_output_tab_v1', tab); } catch {}
    setTimeout(() => {
      if (tab === 'networth') {
        if (this.burndownChart) this.burndownChart.resize();
        else this.renderBurndownChart();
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
        arr.slice(0, viewMaxYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
      const bestModelLabel = winner.label;
      const activeQ = winner.q;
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
        (arr || []).slice(0, fullHorizonYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
      const dynamicLogMin = Number.isFinite(minActiveTail) && minActiveTail < (floorForScale > 0 ? floorForScale : 500_000)
        ? Math.max(50_000, Math.floor((minActiveTail * 0.78) / 50_000) * 50_000)
        : Math.max(100_000, Math.min(500_000, floorForScale > 0 ? Math.floor((floorForScale * 0.75) / 50_000) * 50_000 : 500_000));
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
        p50: (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q90: (activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q10: (activeQ.p10 || activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q975: (activeQ.p975 || activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q025: (activeQ.p025 || activeQ.p10 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v))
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
      const fullLifeMed: number[] = (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
              beginAtZero: effectiveScale === 'linear',
              min: effectiveScale === 'logarithmic' ? dynamicLogMin : 0,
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
                  return refsPx.some(ry => Number.isFinite(ry) && Math.abs(ry - yTick) < 15) ? 'transparent' : '#a3a09a';
                },
                autoSkip: true, maxTicksLimit: 10,
                callback: (val: any) => {
                  const n = Number(val);
                  const refVals = (this.goalLines || []).map(g => g.amount).filter(a => a > 0);
                  if (showFloorLine && floorAmt > 0) refVals.push(floorAmt);
                  if (Number.isFinite(lowestDrawdownVal) && lowestDrawdownVal > 0) refVals.push(lowestDrawdownVal);
                  if (refVals.some(rv => Math.abs(n - rv) <= rv * 0.03)) return '';
                  if (effectiveScale === 'logarithmic') {
                    const cleanTicks = [500_000, 1_000_000, 2_000_000, 3_000_000, 5_000_000, 10_000_000, 20_000_000, 50_000_000, 100_000_000];
                    if (!cleanTicks.some(t => Math.abs(n - t) <= t * 0.02)) return '';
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
              yP01Pts[i] = Math.min(plotH - 1, yM + sigDnPts[i] * selTail.z);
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
              const sDn = sigDnPts[i0] + (sigDnPts[i1] - sigDnPts[i0]) * sf;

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
            const groupedEvs = new Map<number, string[]>();
            for (const ev of activeEvs) {
              const sAge = Math.round(Number(ev.startAge));
              const lbl = String(ev.label || ev.name || 'Event').trim().slice(0, 22);
              if (!Number.isFinite(sAge) || !lbl) continue;
              const list = groupedEvs.get(sAge) || [];
              if (!list.includes(lbl)) list.push(lbl);
              groupedEvs.set(sAge, list);
            }
            const mergedEvs = Array.from(groupedEvs.entries())
              .sort((a, b) => a[0] - b[0])
              .map(([startAge, labels]) => ({ startAge, label: labels.join(' + ') }));
            const placedXs: { x: number; y: number }[] = [];
            for (const ev of mergedEvs) {
              const sAge = Number(ev.startAge);
              const idx = Math.round(sAge - baseAge);
              if (idx < 0 || idx >= nPts) continue;
              const x = xScale.getPixelForValue(idx);
              if (x < area.left + 2 || x > area.right - 2) continue;
              const strokeCol = 'rgba(236, 239, 244, 0.55)';
              const textCol = '#eceff4';

              const label = ev.label;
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
              const medSrc = fullLifeMed.length >= liveMed.length ? fullLifeMed : liveMed;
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
                  if (Number.isFinite(ry) && Math.abs(ry - yLowLabel) < 13) {
                    yLowLabel = yLowLabel <= ry ? ry - 13 : ry + 13;
                  }
                }
                yLowLabel = Math.max(area.top + 7, Math.min(area.bottom - 7, yLowLabel));
                c.font = '600 11.5px "Helvetica Neue", Helvetica, Arial, sans-serif';
                c.textAlign = 'right';
                c.fillStyle = '#fbbf24';
                const startRef = Number(fullLifeMed?.[0]) || 0;
                const ddPct = startRef > 0 ? Math.round(((liveLowVal - startRef) / startRef) * 100) : 0;
                const ddLabel = ddPct < 0 ? `${lowTxt} (${ddPct}% DD)` : `${lowTxt} (Max DD)`;
                c.fillText(ddLabel, area.left - 8, yLowLabel);
                c.restore();
              }
            }
            // Always show $0 anchor at bottom of Y-axis when in Log Scale (log cannot plot 0 natively)
            if (effectiveScale === 'logarithmic') {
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
      const segs = [
        { label: 'TFSA', ticker: tTk, pct: Math.round((tVal / sum) * 100), color: '#2563eb' },
        { label: 'RRSP', ticker: rTk, pct: Math.round((rVal / sum) * 100), color: '#a78bfa' },
        { label: 'Non-Reg', ticker: mTk, pct: Math.round((mVal / sum) * 100), color: '#059669' },
        { label: 'CASH', ticker: 'CASH', pct: Math.round((cVal / sum) * 100), color: '#d97706' }
      ].filter(x => x.pct > 0);
      return segs;
    };
    if (simYr) {
      const wedgeDisp = this.dollarMode === 'real' && idx > 0 ? toRealDollars(simYr.cashWedgeTarget, idx, 0.025) : simYr.cashWedgeTarget; const wedgeStr = wedgeDisp > 5000 ? ` + ${Math.round(wedgeDisp / 1000)}k CASH` : '';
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
        holdingsBar: buildHoldingsBar(simYr.tfsaEtf, simYr.rrspEtf, simYr.margEtf, wedgeDisp)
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
    const total = (s.tfsa[i] || 0) + (s.rrsp[i] || 0) + (s.marg[i] || 0);
    const afterTax = total - (s.taxes[i] || 0);
    const fmtSigned = (raw: number) => (raw < 0 ? '-' : '') + fmt(Math.abs(raw));
    const prevAge = this.hoveredAnnualReadout?.age;
    this.hoveredAnnualReadout = {
      age: s.ages[i],
      tfsa: fmt(s.tfsa[i]),
      rrsp: fmt(s.rrsp[i]),
      marg: fmt(s.marg[i]),
      taxes: fmt(s.taxes[i]),
      total: fmt(total),
      afterTax: fmtSigned(afterTax)
    };
    if (this.annualUseChart && prevAge !== s.ages[i]) {
      this.annualUseChart.draw();
    }
    this.updateHoveredYearReadout(i);
  }

  private renderAnnualUseChart(): void {
    if (!this.pathComparison) return;
    const ctx = document.getElementById('RlAnnualUseChart') as HTMLCanvasElement;
    if (!ctx) return;

    this.annualUseChart?.destroy();
    const traj =
      this.selectedAnnualModel === 'rl'
        ? this.pathComparison.rlTrajectory
        : this.selectedAnnualModel === 'mpc'
        ? this.pathComparison.mpcTrajectory
        : this.pathComparison.detTrajectory;

    const steps = traj.steps.slice(1); // skip Year 0 initial state
    const deflate = (val: number, yr: number) => Math.round(this.dollarMode === 'real' && yr > 0 ? toRealDollars(val, yr, 0.025) : val);
    const ages = steps.map(s => this.currentAge + s.year);
    const labels = ages.map(a => `Age ${a}`);
    const rawTfsa = steps.map(s => deflate(s.wTfsa, s.year));
    const rawRrsp = steps.map(s => deflate(s.wRrsp, s.year));
    const rawMarg = steps.map(s => deflate(s.wMarg, s.year));
    const rawTax = steps.map(s => deflate(s.taxesPaid, s.year));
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
    const tfsaW = smoothRegime(rawTfsa);
    const rrspW = smoothRegime(rawRrsp);
    const margW = smoothRegime(rawMarg);
    const taxPaid = smoothRegime(rawTax);

    this.lastAnnualSeries = { ages, tfsa: tfsaW, rrsp: rrspW, marg: margW, taxes: taxPaid };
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
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'RRSP',
            data: rrspW,
            backgroundColor: '#8b5cf6',
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'Non-Reg',
            data: margW,
            backgroundColor: '#10b981',
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'Taxes',
            data: taxPaid,
            backgroundColor: '#ef4444',
            stack: 'taxes',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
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
        id: 'activeAgeHighlight',
        beforeDatasetsDraw: (chart: any) => {
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const activeAge = this.hoveredAnnualReadout?.age ?? ages[0];
          const idx = ages.indexOf(activeAge);
          if (idx < 0) return;
          const x = xScale.getPixelForValue(idx);
          const stepW = ages.length > 1
            ? (idx < ages.length - 1 ? xScale.getPixelForValue(idx + 1) - x : x - xScale.getPixelForValue(idx - 1))
            : Math.min(48, area.right - area.left);
          const halfW = Math.max(4, stepW / 2);
          const left = Math.max(area.left, x - halfW);
          const right = Math.min(area.right, x + halfW);
          const c = chart.ctx;
          c.save();
          c.fillStyle = 'rgba(236, 239, 244, 0.11)';
          c.fillRect(left, area.top, right - left, area.bottom - area.top);
          c.restore();
        }
      }, {
        id: 'annualMilestoneMarkers',
        afterDatasetsDraw: (chart: any) => {
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const groupedByAge = new Map<number, string[]>();
          const pushMarker = (age: number, label: string) => {
            const a = Math.round(age);
            if (!Number.isFinite(a) || a <= 0 || !label) return;
            const list = groupedByAge.get(a) || [];
            if (!list.includes(label)) list.push(label);
            groupedByAge.set(a, list);
          };
          if (this.enableCanadianBenefits) {
            const cppAge = Number(this.cppOasResult?.best?.cppStartAge ?? this.cppStartAge ?? 65);
            const oasAge = Number(this.cppOasResult?.best?.oasStartAge ?? this.oasStartAge ?? 65);
            pushMarker(cppAge, 'CPP');
            pushMarker(oasAge, 'OAS');
          }
          pushMarker(71, 'RRIF');
          const rawEvs: any[] = Array.isArray(this.inputData?.lifeEvents) ? this.inputData.lifeEvents : [];
          for (const ev of rawEvs) {
            if (ev && ev.enabled !== false && Number(ev.startAge) > 0 && Number(ev.annualAmount ?? ev.amount) !== 0) {
              pushMarker(Number(ev.startAge), String(ev.label || ev.name || 'Event').trim().slice(0, 18));
            }
          }
          const markers: { age: number; label: string }[] = Array.from(groupedByAge.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([age, labels]) => ({ age, label: labels.join(' + ') }));
          const c = chart.ctx;
          c.save();
          c.font = '600 9.5px "Roboto Mono", monospace';
          const placed: { x: number; y: number; tw: number }[] = [];
          for (const mk of markers) {
            const idx = ages.indexOf(mk.age);
            if (idx < 0) continue;
            const x = xScale.getPixelForValue(idx);
            if (x < area.left + 2 || x > area.right - 2) continue;
            const tw = c.measureText(mk.label).width;
            let py = area.top + 8;
            for (const prev of placed) {
              if (Math.abs(x - prev.x) < (tw + prev.tw) / 2 + 10 && Math.abs(py - prev.y) < 13) {
                py = prev.y + 13;
              }
            }
            placed.push({ x, y: py, tw });
            c.beginPath();
            c.strokeStyle = 'rgba(236, 239, 244, 0.45)';
            c.lineWidth = 1.1;
            c.setLineDash([4, 3]);
            c.moveTo(x, py + 8);
            c.lineTo(x, area.bottom);
            c.stroke();
            c.setLineDash([]);
            const px = Math.max(area.left + tw / 2 + 2, Math.min(area.right - tw / 2 - 2, x));
            c.fillStyle = '#eceff4';
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText(mk.label, px, py);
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
            title: { display: true, text: 'Years Survived', color: '#bababa' },
            ticks: { color: '#a3a09a' },
            grid: { color: 'rgba(255, 255, 255, 0.06)' }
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
 + Math.round(n);
                return ' ' + ctx.dataset.label + ': ' + val;
              }
            }
          }
        },
        scales: {
          x: { ticks: { color: '#a3a09a', maxTicksLimit: 12 }, grid: { color: 'rgba(255,255,255,0.06)' }, border: { color: 'rgba(255,255,255,0.06)' } },
          y: { stacked: false, beginAtZero: true, ticks: { color: '#a3a09a', callback: (v: any) => { const n = Number(v); return n >= 1e6 ? '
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

  private recordCurrentRun(): void {
    if (!this.inputData || !this.result || !this.goalResult) return;
    const bp = this.goalResult.bestPlan;
    const principal =
      (Number(this.inputData.tfsaAmount) || 0) +
      (Number(this.inputData.rrspAmount) || 0) +
      (Number(this.inputData.margAmountPrincipal) || 0);
    this.savedRuns = this.runHistoryService.saveRun({
      ageRange: `${this.currentAge}→${this.lifeExpectancy}`,
      annualSpend: Number(this.inputData.amountPerYear) || 0,
      otherIncome: Number(this.inputData.income) || 0,
      startingPrincipal: principal,
      targetAmount: this.goalResult.targetAmount,
      targetEndYear: Number(this.targetEndYear),
      tfsaEtf: bp.tfsaEtf || this.tfsaEtf,
      rrspEtf: bp.rrspEtf || this.rrspEtf,
      margEtf: bp.margEtf || this.margEtf,
      goalHitPct: bp.hitProbabilityPct,
      p10Balance: bp.p10BalanceAtN,
      p50Balance: bp.p50BalanceAtN,
      passesPrincipalCheck: bp.passesPrincipalCheck,
      avgLifespanYrs: this.result.rlStats.avgLifespan,
      successRatePct: this.result.rlStats.successRate * 100,
      maxSafeSpendGuardrail: this.maxSafeSpendResult?.guardrailMaxSafeSpend ?? 0,
      optimalCppOas: this.cppOasResult
        ? `${this.cppOasResult.best.cppStartAge}/${this.cppOasResult.best.oasStartAge}`
        : '65/65',
      legacyTotalP50: this.legacyResult?.bestPlan.p50CombinedLegacy ?? 0,
      charityRatioPct: Number(this.charityRatioPct) || 0,
      snapshotInputs: { ...this.inputData }
    });
    this.bestSavedRun = this.runHistoryService.getBestRun(this.savedRuns);
  }

  restoreSavedRun(run: SavedOptimizationRun): void {
    if (!run.snapshotInputs) return;
    this.sharedDataService.updateInputData({ ...run.snapshotInputs });
  }

  exportRunHistory(): void {
    this.runHistoryService.exportJson(this.savedRuns);
  }

  clearRunHistory(): void {
    this.runHistoryService.clearHistory();
    this.savedRuns = [];
    this.bestSavedRun = null;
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

  setCharityRatio(pct: number): void {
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
      spendPctConfig: this.inputData?.spendMode === 'pct' && Number(this.inputData?.spendPctOfNetWorth) > 0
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
            startAge: curAge,
            untilRecovery: Boolean(this.inputData?.backToWorkUntilRecovery)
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
    if (cached && cached.result?.densityCloud) {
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

    // Pick winning ETF mix FIRST so burndown simulation immediately uses the exact current winner
    this.runTargetGoalOptimizer();
    const cfg = this.getCurrentConfig();

    try {
      const evalResult = await this.rlOptimizerService.trainAndEvaluate(
        this.inputData,
        cfg,
        (prog: TrainingProgress) => {
          this.currentEpisode = prog.episode;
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
          const realSlice = (arr: number[]) => arr.slice(0, viewMaxYear + 1).map((v, idx) => (idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
            const candRes = await this.rlOptimizerService.trainAndEvaluate(
              this.inputData,
              this.getCurrentConfig(),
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
      this.recordCurrentRun();
      this.saveCachedEval(preCacheKey, chosenEval);
    } catch (err) {
      console.error('RL evaluation failed:', err);
    } finally {
      this.progressPct = 100;
      this.isTraining = false;
      setTimeout(() => {
        this.renderCharts();
        this.runProgressiveMonteCarlo(++this.mcRefineSeq);
      }, 20);
    }
  }

  private async runProgressiveMonteCarlo(seq: number): Promise<void> {
    if (!this.inputData || !this.result?.densityCloud) return;
    const tiers = [160, 320, 500];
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

  setOutputTab(tab: 'networth' | 'burndown' | 'allocation'): void {
    this.outputTab = tab;
    try { localStorage.setItem('northrunway_output_tab_v1', tab); } catch {}
    setTimeout(() => {
      if (tab === 'networth') {
        if (this.burndownChart) this.burndownChart.resize();
        else this.renderBurndownChart();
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
        arr.slice(0, viewMaxYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
      const bestModelLabel = winner.label;
      const activeQ = winner.q;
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
        (arr || []).slice(0, fullHorizonYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
      const dynamicLogMin = Number.isFinite(minActiveTail) && minActiveTail < (floorForScale > 0 ? floorForScale : 500_000)
        ? Math.max(50_000, Math.floor((minActiveTail * 0.78) / 50_000) * 50_000)
        : Math.max(100_000, Math.min(500_000, floorForScale > 0 ? Math.floor((floorForScale * 0.75) / 50_000) * 50_000 : 500_000));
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
        p50: (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q90: (activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q10: (activeQ.p10 || activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q975: (activeQ.p975 || activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q025: (activeQ.p025 || activeQ.p10 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v))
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
      const fullLifeMed: number[] = (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
              beginAtZero: effectiveScale === 'linear',
              min: effectiveScale === 'logarithmic' ? dynamicLogMin : 0,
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
                  return refsPx.some(ry => Number.isFinite(ry) && Math.abs(ry - yTick) < 15) ? 'transparent' : '#a3a09a';
                },
                autoSkip: true, maxTicksLimit: 10,
                callback: (val: any) => {
                  const n = Number(val);
                  const refVals = (this.goalLines || []).map(g => g.amount).filter(a => a > 0);
                  if (showFloorLine && floorAmt > 0) refVals.push(floorAmt);
                  if (Number.isFinite(lowestDrawdownVal) && lowestDrawdownVal > 0) refVals.push(lowestDrawdownVal);
                  if (refVals.some(rv => Math.abs(n - rv) <= rv * 0.03)) return '';
                  if (effectiveScale === 'logarithmic') {
                    const cleanTicks = [500_000, 1_000_000, 2_000_000, 3_000_000, 5_000_000, 10_000_000, 20_000_000, 50_000_000, 100_000_000];
                    if (!cleanTicks.some(t => Math.abs(n - t) <= t * 0.02)) return '';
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
              yP01Pts[i] = Math.min(plotH - 1, yM + sigDnPts[i] * selTail.z);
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
              const sDn = sigDnPts[i0] + (sigDnPts[i1] - sigDnPts[i0]) * sf;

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
            const groupedEvs = new Map<number, string[]>();
            for (const ev of activeEvs) {
              const sAge = Math.round(Number(ev.startAge));
              const lbl = String(ev.label || ev.name || 'Event').trim().slice(0, 22);
              if (!Number.isFinite(sAge) || !lbl) continue;
              const list = groupedEvs.get(sAge) || [];
              if (!list.includes(lbl)) list.push(lbl);
              groupedEvs.set(sAge, list);
            }
            const mergedEvs = Array.from(groupedEvs.entries())
              .sort((a, b) => a[0] - b[0])
              .map(([startAge, labels]) => ({ startAge, label: labels.join(' + ') }));
            const placedXs: { x: number; y: number }[] = [];
            for (const ev of mergedEvs) {
              const sAge = Number(ev.startAge);
              const idx = Math.round(sAge - baseAge);
              if (idx < 0 || idx >= nPts) continue;
              const x = xScale.getPixelForValue(idx);
              if (x < area.left + 2 || x > area.right - 2) continue;
              const strokeCol = 'rgba(236, 239, 244, 0.55)';
              const textCol = '#eceff4';

              const label = ev.label;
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
              const medSrc = fullLifeMed.length >= liveMed.length ? fullLifeMed : liveMed;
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
                  if (Number.isFinite(ry) && Math.abs(ry - yLowLabel) < 13) {
                    yLowLabel = yLowLabel <= ry ? ry - 13 : ry + 13;
                  }
                }
                yLowLabel = Math.max(area.top + 7, Math.min(area.bottom - 7, yLowLabel));
                c.font = '600 11.5px "Helvetica Neue", Helvetica, Arial, sans-serif';
                c.textAlign = 'right';
                c.fillStyle = '#fbbf24';
                const startRef = Number(fullLifeMed?.[0]) || 0;
                const ddPct = startRef > 0 ? Math.round(((liveLowVal - startRef) / startRef) * 100) : 0;
                const ddLabel = ddPct < 0 ? `${lowTxt} (${ddPct}% DD)` : `${lowTxt} (Max DD)`;
                c.fillText(ddLabel, area.left - 8, yLowLabel);
                c.restore();
              }
            }
            // Always show $0 anchor at bottom of Y-axis when in Log Scale (log cannot plot 0 natively)
            if (effectiveScale === 'logarithmic') {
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
      const segs = [
        { label: 'TFSA', ticker: tTk, pct: Math.round((tVal / sum) * 100), color: '#2563eb' },
        { label: 'RRSP', ticker: rTk, pct: Math.round((rVal / sum) * 100), color: '#a78bfa' },
        { label: 'Non-Reg', ticker: mTk, pct: Math.round((mVal / sum) * 100), color: '#059669' },
        { label: 'CASH', ticker: 'CASH', pct: Math.round((cVal / sum) * 100), color: '#d97706' }
      ].filter(x => x.pct > 0);
      return segs;
    };
    if (simYr) {
      const wedgeDisp = this.dollarMode === 'real' && idx > 0 ? toRealDollars(simYr.cashWedgeTarget, idx, 0.025) : simYr.cashWedgeTarget; const wedgeStr = wedgeDisp > 5000 ? ` + ${Math.round(wedgeDisp / 1000)}k CASH` : '';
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
        holdingsBar: buildHoldingsBar(simYr.tfsaEtf, simYr.rrspEtf, simYr.margEtf, wedgeDisp)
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
    const total = (s.tfsa[i] || 0) + (s.rrsp[i] || 0) + (s.marg[i] || 0);
    const afterTax = total - (s.taxes[i] || 0);
    const fmtSigned = (raw: number) => (raw < 0 ? '-' : '') + fmt(Math.abs(raw));
    const prevAge = this.hoveredAnnualReadout?.age;
    this.hoveredAnnualReadout = {
      age: s.ages[i],
      tfsa: fmt(s.tfsa[i]),
      rrsp: fmt(s.rrsp[i]),
      marg: fmt(s.marg[i]),
      taxes: fmt(s.taxes[i]),
      total: fmt(total),
      afterTax: fmtSigned(afterTax)
    };
    if (this.annualUseChart && prevAge !== s.ages[i]) {
      this.annualUseChart.draw();
    }
    this.updateHoveredYearReadout(i);
  }

  private renderAnnualUseChart(): void {
    if (!this.pathComparison) return;
    const ctx = document.getElementById('RlAnnualUseChart') as HTMLCanvasElement;
    if (!ctx) return;

    this.annualUseChart?.destroy();
    const traj =
      this.selectedAnnualModel === 'rl'
        ? this.pathComparison.rlTrajectory
        : this.selectedAnnualModel === 'mpc'
        ? this.pathComparison.mpcTrajectory
        : this.pathComparison.detTrajectory;

    const steps = traj.steps.slice(1); // skip Year 0 initial state
    const deflate = (val: number, yr: number) => Math.round(this.dollarMode === 'real' && yr > 0 ? toRealDollars(val, yr, 0.025) : val);
    const ages = steps.map(s => this.currentAge + s.year);
    const labels = ages.map(a => `Age ${a}`);
    const rawTfsa = steps.map(s => deflate(s.wTfsa, s.year));
    const rawRrsp = steps.map(s => deflate(s.wRrsp, s.year));
    const rawMarg = steps.map(s => deflate(s.wMarg, s.year));
    const rawTax = steps.map(s => deflate(s.taxesPaid, s.year));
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
    const tfsaW = smoothRegime(rawTfsa);
    const rrspW = smoothRegime(rawRrsp);
    const margW = smoothRegime(rawMarg);
    const taxPaid = smoothRegime(rawTax);

    this.lastAnnualSeries = { ages, tfsa: tfsaW, rrsp: rrspW, marg: margW, taxes: taxPaid };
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
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'RRSP',
            data: rrspW,
            backgroundColor: '#8b5cf6',
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'Non-Reg',
            data: margW,
            backgroundColor: '#10b981',
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'Taxes',
            data: taxPaid,
            backgroundColor: '#ef4444',
            stack: 'taxes',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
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
        id: 'activeAgeHighlight',
        beforeDatasetsDraw: (chart: any) => {
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const activeAge = this.hoveredAnnualReadout?.age ?? ages[0];
          const idx = ages.indexOf(activeAge);
          if (idx < 0) return;
          const x = xScale.getPixelForValue(idx);
          const stepW = ages.length > 1
            ? (idx < ages.length - 1 ? xScale.getPixelForValue(idx + 1) - x : x - xScale.getPixelForValue(idx - 1))
            : Math.min(48, area.right - area.left);
          const halfW = Math.max(4, stepW / 2);
          const left = Math.max(area.left, x - halfW);
          const right = Math.min(area.right, x + halfW);
          const c = chart.ctx;
          c.save();
          c.fillStyle = 'rgba(236, 239, 244, 0.11)';
          c.fillRect(left, area.top, right - left, area.bottom - area.top);
          c.restore();
        }
      }, {
        id: 'annualMilestoneMarkers',
        afterDatasetsDraw: (chart: any) => {
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const groupedByAge = new Map<number, string[]>();
          const pushMarker = (age: number, label: string) => {
            const a = Math.round(age);
            if (!Number.isFinite(a) || a <= 0 || !label) return;
            const list = groupedByAge.get(a) || [];
            if (!list.includes(label)) list.push(label);
            groupedByAge.set(a, list);
          };
          if (this.enableCanadianBenefits) {
            const cppAge = Number(this.cppOasResult?.best?.cppStartAge ?? this.cppStartAge ?? 65);
            const oasAge = Number(this.cppOasResult?.best?.oasStartAge ?? this.oasStartAge ?? 65);
            pushMarker(cppAge, 'CPP');
            pushMarker(oasAge, 'OAS');
          }
          pushMarker(71, 'RRIF');
          const rawEvs: any[] = Array.isArray(this.inputData?.lifeEvents) ? this.inputData.lifeEvents : [];
          for (const ev of rawEvs) {
            if (ev && ev.enabled !== false && Number(ev.startAge) > 0 && Number(ev.annualAmount ?? ev.amount) !== 0) {
              pushMarker(Number(ev.startAge), String(ev.label || ev.name || 'Event').trim().slice(0, 18));
            }
          }
          const markers: { age: number; label: string }[] = Array.from(groupedByAge.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([age, labels]) => ({ age, label: labels.join(' + ') }));
          const c = chart.ctx;
          c.save();
          c.font = '600 9.5px "Roboto Mono", monospace';
          const placed: { x: number; y: number; tw: number }[] = [];
          for (const mk of markers) {
            const idx = ages.indexOf(mk.age);
            if (idx < 0) continue;
            const x = xScale.getPixelForValue(idx);
            if (x < area.left + 2 || x > area.right - 2) continue;
            const tw = c.measureText(mk.label).width;
            let py = area.top + 8;
            for (const prev of placed) {
              if (Math.abs(x - prev.x) < (tw + prev.tw) / 2 + 10 && Math.abs(py - prev.y) < 13) {
                py = prev.y + 13;
              }
            }
            placed.push({ x, y: py, tw });
            c.beginPath();
            c.strokeStyle = 'rgba(236, 239, 244, 0.45)';
            c.lineWidth = 1.1;
            c.setLineDash([4, 3]);
            c.moveTo(x, py + 8);
            c.lineTo(x, area.bottom);
            c.stroke();
            c.setLineDash([]);
            const px = Math.max(area.left + tw / 2 + 2, Math.min(area.right - tw / 2 - 2, x));
            c.fillStyle = '#eceff4';
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText(mk.label, px, py);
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
            title: { display: true, text: 'Years Survived', color: '#bababa' },
            ticks: { color: '#a3a09a' },
            grid: { color: 'rgba(255, 255, 255, 0.06)' }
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
 + (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? '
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

  private recordCurrentRun(): void {
    if (!this.inputData || !this.result || !this.goalResult) return;
    const bp = this.goalResult.bestPlan;
    const principal =
      (Number(this.inputData.tfsaAmount) || 0) +
      (Number(this.inputData.rrspAmount) || 0) +
      (Number(this.inputData.margAmountPrincipal) || 0);
    this.savedRuns = this.runHistoryService.saveRun({
      ageRange: `${this.currentAge}→${this.lifeExpectancy}`,
      annualSpend: Number(this.inputData.amountPerYear) || 0,
      otherIncome: Number(this.inputData.income) || 0,
      startingPrincipal: principal,
      targetAmount: this.goalResult.targetAmount,
      targetEndYear: Number(this.targetEndYear),
      tfsaEtf: bp.tfsaEtf || this.tfsaEtf,
      rrspEtf: bp.rrspEtf || this.rrspEtf,
      margEtf: bp.margEtf || this.margEtf,
      goalHitPct: bp.hitProbabilityPct,
      p10Balance: bp.p10BalanceAtN,
      p50Balance: bp.p50BalanceAtN,
      passesPrincipalCheck: bp.passesPrincipalCheck,
      avgLifespanYrs: this.result.rlStats.avgLifespan,
      successRatePct: this.result.rlStats.successRate * 100,
      maxSafeSpendGuardrail: this.maxSafeSpendResult?.guardrailMaxSafeSpend ?? 0,
      optimalCppOas: this.cppOasResult
        ? `${this.cppOasResult.best.cppStartAge}/${this.cppOasResult.best.oasStartAge}`
        : '65/65',
      legacyTotalP50: this.legacyResult?.bestPlan.p50CombinedLegacy ?? 0,
      charityRatioPct: Number(this.charityRatioPct) || 0,
      snapshotInputs: { ...this.inputData }
    });
    this.bestSavedRun = this.runHistoryService.getBestRun(this.savedRuns);
  }

  restoreSavedRun(run: SavedOptimizationRun): void {
    if (!run.snapshotInputs) return;
    this.sharedDataService.updateInputData({ ...run.snapshotInputs });
  }

  exportRunHistory(): void {
    this.runHistoryService.exportJson(this.savedRuns);
  }

  clearRunHistory(): void {
    this.runHistoryService.clearHistory();
    this.savedRuns = [];
    this.bestSavedRun = null;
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

  setCharityRatio(pct: number): void {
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
      spendPctConfig: this.inputData?.spendMode === 'pct' && Number(this.inputData?.spendPctOfNetWorth) > 0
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
            startAge: curAge,
            untilRecovery: Boolean(this.inputData?.backToWorkUntilRecovery)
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
    if (cached && cached.result?.densityCloud) {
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

    // Pick winning ETF mix FIRST so burndown simulation immediately uses the exact current winner
    this.runTargetGoalOptimizer();
    const cfg = this.getCurrentConfig();

    try {
      const evalResult = await this.rlOptimizerService.trainAndEvaluate(
        this.inputData,
        cfg,
        (prog: TrainingProgress) => {
          this.currentEpisode = prog.episode;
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
          const realSlice = (arr: number[]) => arr.slice(0, viewMaxYear + 1).map((v, idx) => (idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
            const candRes = await this.rlOptimizerService.trainAndEvaluate(
              this.inputData,
              this.getCurrentConfig(),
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
      this.recordCurrentRun();
      this.saveCachedEval(preCacheKey, chosenEval);
    } catch (err) {
      console.error('RL evaluation failed:', err);
    } finally {
      this.progressPct = 100;
      this.isTraining = false;
      setTimeout(() => {
        this.renderCharts();
        this.runProgressiveMonteCarlo(++this.mcRefineSeq);
      }, 20);
    }
  }

  private async runProgressiveMonteCarlo(seq: number): Promise<void> {
    if (!this.inputData || !this.result?.densityCloud) return;
    const tiers = [160, 320, 500];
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

  setOutputTab(tab: 'networth' | 'burndown' | 'allocation'): void {
    this.outputTab = tab;
    try { localStorage.setItem('northrunway_output_tab_v1', tab); } catch {}
    setTimeout(() => {
      if (tab === 'networth') {
        if (this.burndownChart) this.burndownChart.resize();
        else this.renderBurndownChart();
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
        arr.slice(0, viewMaxYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
      const bestModelLabel = winner.label;
      const activeQ = winner.q;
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
        (arr || []).slice(0, fullHorizonYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
      const dynamicLogMin = Number.isFinite(minActiveTail) && minActiveTail < (floorForScale > 0 ? floorForScale : 500_000)
        ? Math.max(50_000, Math.floor((minActiveTail * 0.78) / 50_000) * 50_000)
        : Math.max(100_000, Math.min(500_000, floorForScale > 0 ? Math.floor((floorForScale * 0.75) / 50_000) * 50_000 : 500_000));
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
        p50: (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q90: (activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q10: (activeQ.p10 || activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q975: (activeQ.p975 || activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q025: (activeQ.p025 || activeQ.p10 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v))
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
      const fullLifeMed: number[] = (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
              beginAtZero: effectiveScale === 'linear',
              min: effectiveScale === 'logarithmic' ? dynamicLogMin : 0,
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
                  return refsPx.some(ry => Number.isFinite(ry) && Math.abs(ry - yTick) < 15) ? 'transparent' : '#a3a09a';
                },
                autoSkip: true, maxTicksLimit: 10,
                callback: (val: any) => {
                  const n = Number(val);
                  const refVals = (this.goalLines || []).map(g => g.amount).filter(a => a > 0);
                  if (showFloorLine && floorAmt > 0) refVals.push(floorAmt);
                  if (Number.isFinite(lowestDrawdownVal) && lowestDrawdownVal > 0) refVals.push(lowestDrawdownVal);
                  if (refVals.some(rv => Math.abs(n - rv) <= rv * 0.03)) return '';
                  if (effectiveScale === 'logarithmic') {
                    const cleanTicks = [500_000, 1_000_000, 2_000_000, 3_000_000, 5_000_000, 10_000_000, 20_000_000, 50_000_000, 100_000_000];
                    if (!cleanTicks.some(t => Math.abs(n - t) <= t * 0.02)) return '';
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
              yP01Pts[i] = Math.min(plotH - 1, yM + sigDnPts[i] * selTail.z);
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
              const sDn = sigDnPts[i0] + (sigDnPts[i1] - sigDnPts[i0]) * sf;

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
            const groupedEvs = new Map<number, string[]>();
            for (const ev of activeEvs) {
              const sAge = Math.round(Number(ev.startAge));
              const lbl = String(ev.label || ev.name || 'Event').trim().slice(0, 22);
              if (!Number.isFinite(sAge) || !lbl) continue;
              const list = groupedEvs.get(sAge) || [];
              if (!list.includes(lbl)) list.push(lbl);
              groupedEvs.set(sAge, list);
            }
            const mergedEvs = Array.from(groupedEvs.entries())
              .sort((a, b) => a[0] - b[0])
              .map(([startAge, labels]) => ({ startAge, label: labels.join(' + ') }));
            const placedXs: { x: number; y: number }[] = [];
            for (const ev of mergedEvs) {
              const sAge = Number(ev.startAge);
              const idx = Math.round(sAge - baseAge);
              if (idx < 0 || idx >= nPts) continue;
              const x = xScale.getPixelForValue(idx);
              if (x < area.left + 2 || x > area.right - 2) continue;
              const strokeCol = 'rgba(236, 239, 244, 0.55)';
              const textCol = '#eceff4';

              const label = ev.label;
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
              const medSrc = fullLifeMed.length >= liveMed.length ? fullLifeMed : liveMed;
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
                  if (Number.isFinite(ry) && Math.abs(ry - yLowLabel) < 13) {
                    yLowLabel = yLowLabel <= ry ? ry - 13 : ry + 13;
                  }
                }
                yLowLabel = Math.max(area.top + 7, Math.min(area.bottom - 7, yLowLabel));
                c.font = '600 11.5px "Helvetica Neue", Helvetica, Arial, sans-serif';
                c.textAlign = 'right';
                c.fillStyle = '#fbbf24';
                const startRef = Number(fullLifeMed?.[0]) || 0;
                const ddPct = startRef > 0 ? Math.round(((liveLowVal - startRef) / startRef) * 100) : 0;
                const ddLabel = ddPct < 0 ? `${lowTxt} (${ddPct}% DD)` : `${lowTxt} (Max DD)`;
                c.fillText(ddLabel, area.left - 8, yLowLabel);
                c.restore();
              }
            }
            // Always show $0 anchor at bottom of Y-axis when in Log Scale (log cannot plot 0 natively)
            if (effectiveScale === 'logarithmic') {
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
      const segs = [
        { label: 'TFSA', ticker: tTk, pct: Math.round((tVal / sum) * 100), color: '#2563eb' },
        { label: 'RRSP', ticker: rTk, pct: Math.round((rVal / sum) * 100), color: '#a78bfa' },
        { label: 'Non-Reg', ticker: mTk, pct: Math.round((mVal / sum) * 100), color: '#059669' },
        { label: 'CASH', ticker: 'CASH', pct: Math.round((cVal / sum) * 100), color: '#d97706' }
      ].filter(x => x.pct > 0);
      return segs;
    };
    if (simYr) {
      const wedgeDisp = this.dollarMode === 'real' && idx > 0 ? toRealDollars(simYr.cashWedgeTarget, idx, 0.025) : simYr.cashWedgeTarget; const wedgeStr = wedgeDisp > 5000 ? ` + ${Math.round(wedgeDisp / 1000)}k CASH` : '';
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
        holdingsBar: buildHoldingsBar(simYr.tfsaEtf, simYr.rrspEtf, simYr.margEtf, wedgeDisp)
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
    const total = (s.tfsa[i] || 0) + (s.rrsp[i] || 0) + (s.marg[i] || 0);
    const afterTax = total - (s.taxes[i] || 0);
    const fmtSigned = (raw: number) => (raw < 0 ? '-' : '') + fmt(Math.abs(raw));
    const prevAge = this.hoveredAnnualReadout?.age;
    this.hoveredAnnualReadout = {
      age: s.ages[i],
      tfsa: fmt(s.tfsa[i]),
      rrsp: fmt(s.rrsp[i]),
      marg: fmt(s.marg[i]),
      taxes: fmt(s.taxes[i]),
      total: fmt(total),
      afterTax: fmtSigned(afterTax)
    };
    if (this.annualUseChart && prevAge !== s.ages[i]) {
      this.annualUseChart.draw();
    }
    this.updateHoveredYearReadout(i);
  }

  private renderAnnualUseChart(): void {
    if (!this.pathComparison) return;
    const ctx = document.getElementById('RlAnnualUseChart') as HTMLCanvasElement;
    if (!ctx) return;

    this.annualUseChart?.destroy();
    const traj =
      this.selectedAnnualModel === 'rl'
        ? this.pathComparison.rlTrajectory
        : this.selectedAnnualModel === 'mpc'
        ? this.pathComparison.mpcTrajectory
        : this.pathComparison.detTrajectory;

    const steps = traj.steps.slice(1); // skip Year 0 initial state
    const deflate = (val: number, yr: number) => Math.round(this.dollarMode === 'real' && yr > 0 ? toRealDollars(val, yr, 0.025) : val);
    const ages = steps.map(s => this.currentAge + s.year);
    const labels = ages.map(a => `Age ${a}`);
    const rawTfsa = steps.map(s => deflate(s.wTfsa, s.year));
    const rawRrsp = steps.map(s => deflate(s.wRrsp, s.year));
    const rawMarg = steps.map(s => deflate(s.wMarg, s.year));
    const rawTax = steps.map(s => deflate(s.taxesPaid, s.year));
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
    const tfsaW = smoothRegime(rawTfsa);
    const rrspW = smoothRegime(rawRrsp);
    const margW = smoothRegime(rawMarg);
    const taxPaid = smoothRegime(rawTax);

    this.lastAnnualSeries = { ages, tfsa: tfsaW, rrsp: rrspW, marg: margW, taxes: taxPaid };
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
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'RRSP',
            data: rrspW,
            backgroundColor: '#8b5cf6',
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'Non-Reg',
            data: margW,
            backgroundColor: '#10b981',
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'Taxes',
            data: taxPaid,
            backgroundColor: '#ef4444',
            stack: 'taxes',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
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
        id: 'activeAgeHighlight',
        beforeDatasetsDraw: (chart: any) => {
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const activeAge = this.hoveredAnnualReadout?.age ?? ages[0];
          const idx = ages.indexOf(activeAge);
          if (idx < 0) return;
          const x = xScale.getPixelForValue(idx);
          const stepW = ages.length > 1
            ? (idx < ages.length - 1 ? xScale.getPixelForValue(idx + 1) - x : x - xScale.getPixelForValue(idx - 1))
            : Math.min(48, area.right - area.left);
          const halfW = Math.max(4, stepW / 2);
          const left = Math.max(area.left, x - halfW);
          const right = Math.min(area.right, x + halfW);
          const c = chart.ctx;
          c.save();
          c.fillStyle = 'rgba(236, 239, 244, 0.11)';
          c.fillRect(left, area.top, right - left, area.bottom - area.top);
          c.restore();
        }
      }, {
        id: 'annualMilestoneMarkers',
        afterDatasetsDraw: (chart: any) => {
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const groupedByAge = new Map<number, string[]>();
          const pushMarker = (age: number, label: string) => {
            const a = Math.round(age);
            if (!Number.isFinite(a) || a <= 0 || !label) return;
            const list = groupedByAge.get(a) || [];
            if (!list.includes(label)) list.push(label);
            groupedByAge.set(a, list);
          };
          if (this.enableCanadianBenefits) {
            const cppAge = Number(this.cppOasResult?.best?.cppStartAge ?? this.cppStartAge ?? 65);
            const oasAge = Number(this.cppOasResult?.best?.oasStartAge ?? this.oasStartAge ?? 65);
            pushMarker(cppAge, 'CPP');
            pushMarker(oasAge, 'OAS');
          }
          pushMarker(71, 'RRIF');
          const rawEvs: any[] = Array.isArray(this.inputData?.lifeEvents) ? this.inputData.lifeEvents : [];
          for (const ev of rawEvs) {
            if (ev && ev.enabled !== false && Number(ev.startAge) > 0 && Number(ev.annualAmount ?? ev.amount) !== 0) {
              pushMarker(Number(ev.startAge), String(ev.label || ev.name || 'Event').trim().slice(0, 18));
            }
          }
          const markers: { age: number; label: string }[] = Array.from(groupedByAge.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([age, labels]) => ({ age, label: labels.join(' + ') }));
          const c = chart.ctx;
          c.save();
          c.font = '600 9.5px "Roboto Mono", monospace';
          const placed: { x: number; y: number; tw: number }[] = [];
          for (const mk of markers) {
            const idx = ages.indexOf(mk.age);
            if (idx < 0) continue;
            const x = xScale.getPixelForValue(idx);
            if (x < area.left + 2 || x > area.right - 2) continue;
            const tw = c.measureText(mk.label).width;
            let py = area.top + 8;
            for (const prev of placed) {
              if (Math.abs(x - prev.x) < (tw + prev.tw) / 2 + 10 && Math.abs(py - prev.y) < 13) {
                py = prev.y + 13;
              }
            }
            placed.push({ x, y: py, tw });
            c.beginPath();
            c.strokeStyle = 'rgba(236, 239, 244, 0.45)';
            c.lineWidth = 1.1;
            c.setLineDash([4, 3]);
            c.moveTo(x, py + 8);
            c.lineTo(x, area.bottom);
            c.stroke();
            c.setLineDash([]);
            const px = Math.max(area.left + tw / 2 + 2, Math.min(area.right - tw / 2 - 2, x));
            c.fillStyle = '#eceff4';
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText(mk.label, px, py);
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
            title: { display: true, text: 'Years Survived', color: '#bababa' },
            ticks: { color: '#a3a09a' },
            grid: { color: 'rgba(255, 255, 255, 0.06)' }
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
 + Math.round(n / 1e3) + 'k' : '$0'; } }, grid: { color: 'rgba(255,255,255,0.06)' }, border: { color: 'rgba(255,255,255,0.06)' } }
        }
      }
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

  private recordCurrentRun(): void {
    if (!this.inputData || !this.result || !this.goalResult) return;
    const bp = this.goalResult.bestPlan;
    const principal =
      (Number(this.inputData.tfsaAmount) || 0) +
      (Number(this.inputData.rrspAmount) || 0) +
      (Number(this.inputData.margAmountPrincipal) || 0);
    this.savedRuns = this.runHistoryService.saveRun({
      ageRange: `${this.currentAge}→${this.lifeExpectancy}`,
      annualSpend: Number(this.inputData.amountPerYear) || 0,
      otherIncome: Number(this.inputData.income) || 0,
      startingPrincipal: principal,
      targetAmount: this.goalResult.targetAmount,
      targetEndYear: Number(this.targetEndYear),
      tfsaEtf: bp.tfsaEtf || this.tfsaEtf,
      rrspEtf: bp.rrspEtf || this.rrspEtf,
      margEtf: bp.margEtf || this.margEtf,
      goalHitPct: bp.hitProbabilityPct,
      p10Balance: bp.p10BalanceAtN,
      p50Balance: bp.p50BalanceAtN,
      passesPrincipalCheck: bp.passesPrincipalCheck,
      avgLifespanYrs: this.result.rlStats.avgLifespan,
      successRatePct: this.result.rlStats.successRate * 100,
      maxSafeSpendGuardrail: this.maxSafeSpendResult?.guardrailMaxSafeSpend ?? 0,
      optimalCppOas: this.cppOasResult
        ? `${this.cppOasResult.best.cppStartAge}/${this.cppOasResult.best.oasStartAge}`
        : '65/65',
      legacyTotalP50: this.legacyResult?.bestPlan.p50CombinedLegacy ?? 0,
      charityRatioPct: Number(this.charityRatioPct) || 0,
      snapshotInputs: { ...this.inputData }
    });
    this.bestSavedRun = this.runHistoryService.getBestRun(this.savedRuns);
  }

  restoreSavedRun(run: SavedOptimizationRun): void {
    if (!run.snapshotInputs) return;
    this.sharedDataService.updateInputData({ ...run.snapshotInputs });
  }

  exportRunHistory(): void {
    this.runHistoryService.exportJson(this.savedRuns);
  }

  clearRunHistory(): void {
    this.runHistoryService.clearHistory();
    this.savedRuns = [];
    this.bestSavedRun = null;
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

  setCharityRatio(pct: number): void {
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
      spendPctConfig: this.inputData?.spendMode === 'pct' && Number(this.inputData?.spendPctOfNetWorth) > 0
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
            startAge: curAge,
            untilRecovery: Boolean(this.inputData?.backToWorkUntilRecovery)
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
    if (cached && cached.result?.densityCloud) {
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

    // Pick winning ETF mix FIRST so burndown simulation immediately uses the exact current winner
    this.runTargetGoalOptimizer();
    const cfg = this.getCurrentConfig();

    try {
      const evalResult = await this.rlOptimizerService.trainAndEvaluate(
        this.inputData,
        cfg,
        (prog: TrainingProgress) => {
          this.currentEpisode = prog.episode;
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
          const realSlice = (arr: number[]) => arr.slice(0, viewMaxYear + 1).map((v, idx) => (idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
            const candRes = await this.rlOptimizerService.trainAndEvaluate(
              this.inputData,
              this.getCurrentConfig(),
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
      this.recordCurrentRun();
      this.saveCachedEval(preCacheKey, chosenEval);
    } catch (err) {
      console.error('RL evaluation failed:', err);
    } finally {
      this.progressPct = 100;
      this.isTraining = false;
      setTimeout(() => {
        this.renderCharts();
        this.runProgressiveMonteCarlo(++this.mcRefineSeq);
      }, 20);
    }
  }

  private async runProgressiveMonteCarlo(seq: number): Promise<void> {
    if (!this.inputData || !this.result?.densityCloud) return;
    const tiers = [160, 320, 500];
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

  setOutputTab(tab: 'networth' | 'burndown' | 'allocation'): void {
    this.outputTab = tab;
    try { localStorage.setItem('northrunway_output_tab_v1', tab); } catch {}
    setTimeout(() => {
      if (tab === 'networth') {
        if (this.burndownChart) this.burndownChart.resize();
        else this.renderBurndownChart();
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
        arr.slice(0, viewMaxYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
      const bestModelLabel = winner.label;
      const activeQ = winner.q;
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
        (arr || []).slice(0, fullHorizonYear + 1).map((v, idx) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
      const dynamicLogMin = Number.isFinite(minActiveTail) && minActiveTail < (floorForScale > 0 ? floorForScale : 500_000)
        ? Math.max(50_000, Math.floor((minActiveTail * 0.78) / 50_000) * 50_000)
        : Math.max(100_000, Math.min(500_000, floorForScale > 0 ? Math.floor((floorForScale * 0.75) / 50_000) * 50_000 : 500_000));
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
        p50: (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q90: (activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q10: (activeQ.p10 || activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q975: (activeQ.p975 || activeQ.p90 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v)),
        q025: (activeQ.p025 || activeQ.p10 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v))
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
      const fullLifeMed: number[] = (activeQ.p50 || []).slice(0, lifeHorizon + 1).map((v: number, idx: number) => (this.dollarMode === 'real' && idx > 0 ? toRealDollars(v, idx, 0.025) : v));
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
              beginAtZero: effectiveScale === 'linear',
              min: effectiveScale === 'logarithmic' ? dynamicLogMin : 0,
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
                  return refsPx.some(ry => Number.isFinite(ry) && Math.abs(ry - yTick) < 15) ? 'transparent' : '#a3a09a';
                },
                autoSkip: true, maxTicksLimit: 10,
                callback: (val: any) => {
                  const n = Number(val);
                  const refVals = (this.goalLines || []).map(g => g.amount).filter(a => a > 0);
                  if (showFloorLine && floorAmt > 0) refVals.push(floorAmt);
                  if (Number.isFinite(lowestDrawdownVal) && lowestDrawdownVal > 0) refVals.push(lowestDrawdownVal);
                  if (refVals.some(rv => Math.abs(n - rv) <= rv * 0.03)) return '';
                  if (effectiveScale === 'logarithmic') {
                    const cleanTicks = [500_000, 1_000_000, 2_000_000, 3_000_000, 5_000_000, 10_000_000, 20_000_000, 50_000_000, 100_000_000];
                    if (!cleanTicks.some(t => Math.abs(n - t) <= t * 0.02)) return '';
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
              yP01Pts[i] = Math.min(plotH - 1, yM + sigDnPts[i] * selTail.z);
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
              const sDn = sigDnPts[i0] + (sigDnPts[i1] - sigDnPts[i0]) * sf;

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
            const groupedEvs = new Map<number, string[]>();
            for (const ev of activeEvs) {
              const sAge = Math.round(Number(ev.startAge));
              const lbl = String(ev.label || ev.name || 'Event').trim().slice(0, 22);
              if (!Number.isFinite(sAge) || !lbl) continue;
              const list = groupedEvs.get(sAge) || [];
              if (!list.includes(lbl)) list.push(lbl);
              groupedEvs.set(sAge, list);
            }
            const mergedEvs = Array.from(groupedEvs.entries())
              .sort((a, b) => a[0] - b[0])
              .map(([startAge, labels]) => ({ startAge, label: labels.join(' + ') }));
            const placedXs: { x: number; y: number }[] = [];
            for (const ev of mergedEvs) {
              const sAge = Number(ev.startAge);
              const idx = Math.round(sAge - baseAge);
              if (idx < 0 || idx >= nPts) continue;
              const x = xScale.getPixelForValue(idx);
              if (x < area.left + 2 || x > area.right - 2) continue;
              const strokeCol = 'rgba(236, 239, 244, 0.55)';
              const textCol = '#eceff4';

              const label = ev.label;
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
              const medSrc = fullLifeMed.length >= liveMed.length ? fullLifeMed : liveMed;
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
                  if (Number.isFinite(ry) && Math.abs(ry - yLowLabel) < 13) {
                    yLowLabel = yLowLabel <= ry ? ry - 13 : ry + 13;
                  }
                }
                yLowLabel = Math.max(area.top + 7, Math.min(area.bottom - 7, yLowLabel));
                c.font = '600 11.5px "Helvetica Neue", Helvetica, Arial, sans-serif';
                c.textAlign = 'right';
                c.fillStyle = '#fbbf24';
                const startRef = Number(fullLifeMed?.[0]) || 0;
                const ddPct = startRef > 0 ? Math.round(((liveLowVal - startRef) / startRef) * 100) : 0;
                const ddLabel = ddPct < 0 ? `${lowTxt} (${ddPct}% DD)` : `${lowTxt} (Max DD)`;
                c.fillText(ddLabel, area.left - 8, yLowLabel);
                c.restore();
              }
            }
            // Always show $0 anchor at bottom of Y-axis when in Log Scale (log cannot plot 0 natively)
            if (effectiveScale === 'logarithmic') {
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
      const segs = [
        { label: 'TFSA', ticker: tTk, pct: Math.round((tVal / sum) * 100), color: '#2563eb' },
        { label: 'RRSP', ticker: rTk, pct: Math.round((rVal / sum) * 100), color: '#a78bfa' },
        { label: 'Non-Reg', ticker: mTk, pct: Math.round((mVal / sum) * 100), color: '#059669' },
        { label: 'CASH', ticker: 'CASH', pct: Math.round((cVal / sum) * 100), color: '#d97706' }
      ].filter(x => x.pct > 0);
      return segs;
    };
    if (simYr) {
      const wedgeDisp = this.dollarMode === 'real' && idx > 0 ? toRealDollars(simYr.cashWedgeTarget, idx, 0.025) : simYr.cashWedgeTarget; const wedgeStr = wedgeDisp > 5000 ? ` + ${Math.round(wedgeDisp / 1000)}k CASH` : '';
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
        holdingsBar: buildHoldingsBar(simYr.tfsaEtf, simYr.rrspEtf, simYr.margEtf, wedgeDisp)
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
    const total = (s.tfsa[i] || 0) + (s.rrsp[i] || 0) + (s.marg[i] || 0);
    const afterTax = total - (s.taxes[i] || 0);
    const fmtSigned = (raw: number) => (raw < 0 ? '-' : '') + fmt(Math.abs(raw));
    const prevAge = this.hoveredAnnualReadout?.age;
    this.hoveredAnnualReadout = {
      age: s.ages[i],
      tfsa: fmt(s.tfsa[i]),
      rrsp: fmt(s.rrsp[i]),
      marg: fmt(s.marg[i]),
      taxes: fmt(s.taxes[i]),
      total: fmt(total),
      afterTax: fmtSigned(afterTax)
    };
    if (this.annualUseChart && prevAge !== s.ages[i]) {
      this.annualUseChart.draw();
    }
    this.updateHoveredYearReadout(i);
  }

  private renderAnnualUseChart(): void {
    if (!this.pathComparison) return;
    const ctx = document.getElementById('RlAnnualUseChart') as HTMLCanvasElement;
    if (!ctx) return;

    this.annualUseChart?.destroy();
    const traj =
      this.selectedAnnualModel === 'rl'
        ? this.pathComparison.rlTrajectory
        : this.selectedAnnualModel === 'mpc'
        ? this.pathComparison.mpcTrajectory
        : this.pathComparison.detTrajectory;

    const steps = traj.steps.slice(1); // skip Year 0 initial state
    const deflate = (val: number, yr: number) => Math.round(this.dollarMode === 'real' && yr > 0 ? toRealDollars(val, yr, 0.025) : val);
    const ages = steps.map(s => this.currentAge + s.year);
    const labels = ages.map(a => `Age ${a}`);
    const rawTfsa = steps.map(s => deflate(s.wTfsa, s.year));
    const rawRrsp = steps.map(s => deflate(s.wRrsp, s.year));
    const rawMarg = steps.map(s => deflate(s.wMarg, s.year));
    const rawTax = steps.map(s => deflate(s.taxesPaid, s.year));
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
    const tfsaW = smoothRegime(rawTfsa);
    const rrspW = smoothRegime(rawRrsp);
    const margW = smoothRegime(rawMarg);
    const taxPaid = smoothRegime(rawTax);

    this.lastAnnualSeries = { ages, tfsa: tfsaW, rrsp: rrspW, marg: margW, taxes: taxPaid };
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
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'RRSP',
            data: rrspW,
            backgroundColor: '#8b5cf6',
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'Non-Reg',
            data: margW,
            backgroundColor: '#10b981',
            stack: 'withdrawals',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          },
          {
            label: 'Taxes',
            data: taxPaid,
            backgroundColor: '#ef4444',
            stack: 'taxes',
            grouped: true,
            categoryPercentage: 0.78,
            barPercentage: 0.72
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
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
        id: 'activeAgeHighlight',
        beforeDatasetsDraw: (chart: any) => {
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const activeAge = this.hoveredAnnualReadout?.age ?? ages[0];
          const idx = ages.indexOf(activeAge);
          if (idx < 0) return;
          const x = xScale.getPixelForValue(idx);
          const stepW = ages.length > 1
            ? (idx < ages.length - 1 ? xScale.getPixelForValue(idx + 1) - x : x - xScale.getPixelForValue(idx - 1))
            : Math.min(48, area.right - area.left);
          const halfW = Math.max(4, stepW / 2);
          const left = Math.max(area.left, x - halfW);
          const right = Math.min(area.right, x + halfW);
          const c = chart.ctx;
          c.save();
          c.fillStyle = 'rgba(236, 239, 244, 0.11)';
          c.fillRect(left, area.top, right - left, area.bottom - area.top);
          c.restore();
        }
      }, {
        id: 'annualMilestoneMarkers',
        afterDatasetsDraw: (chart: any) => {
          const xScale = chart.scales?.x;
          const area = chart.chartArea;
          if (!xScale || !area || !ages.length) return;
          const groupedByAge = new Map<number, string[]>();
          const pushMarker = (age: number, label: string) => {
            const a = Math.round(age);
            if (!Number.isFinite(a) || a <= 0 || !label) return;
            const list = groupedByAge.get(a) || [];
            if (!list.includes(label)) list.push(label);
            groupedByAge.set(a, list);
          };
          if (this.enableCanadianBenefits) {
            const cppAge = Number(this.cppOasResult?.best?.cppStartAge ?? this.cppStartAge ?? 65);
            const oasAge = Number(this.cppOasResult?.best?.oasStartAge ?? this.oasStartAge ?? 65);
            pushMarker(cppAge, 'CPP');
            pushMarker(oasAge, 'OAS');
          }
          pushMarker(71, 'RRIF');
          const rawEvs: any[] = Array.isArray(this.inputData?.lifeEvents) ? this.inputData.lifeEvents : [];
          for (const ev of rawEvs) {
            if (ev && ev.enabled !== false && Number(ev.startAge) > 0 && Number(ev.annualAmount ?? ev.amount) !== 0) {
              pushMarker(Number(ev.startAge), String(ev.label || ev.name || 'Event').trim().slice(0, 18));
            }
          }
          const markers: { age: number; label: string }[] = Array.from(groupedByAge.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([age, labels]) => ({ age, label: labels.join(' + ') }));
          const c = chart.ctx;
          c.save();
          c.font = '600 9.5px "Roboto Mono", monospace';
          const placed: { x: number; y: number; tw: number }[] = [];
          for (const mk of markers) {
            const idx = ages.indexOf(mk.age);
            if (idx < 0) continue;
            const x = xScale.getPixelForValue(idx);
            if (x < area.left + 2 || x > area.right - 2) continue;
            const tw = c.measureText(mk.label).width;
            let py = area.top + 8;
            for (const prev of placed) {
              if (Math.abs(x - prev.x) < (tw + prev.tw) / 2 + 10 && Math.abs(py - prev.y) < 13) {
                py = prev.y + 13;
              }
            }
            placed.push({ x, y: py, tw });
            c.beginPath();
            c.strokeStyle = 'rgba(236, 239, 244, 0.45)';
            c.lineWidth = 1.1;
            c.setLineDash([4, 3]);
            c.moveTo(x, py + 8);
            c.lineTo(x, area.bottom);
            c.stroke();
            c.setLineDash([]);
            const px = Math.max(area.left + tw / 2 + 2, Math.min(area.right - tw / 2 - 2, x));
            c.fillStyle = '#eceff4';
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText(mk.label, px, py);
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
            title: { display: true, text: 'Years Survived', color: '#bababa' },
            ticks: { color: '#a3a09a' },
            grid: { color: 'rgba(255, 255, 255, 0.06)' }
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
