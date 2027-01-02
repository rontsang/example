import {Component, ElementRef, ViewChild, HostListener, OnInit, OnDestroy} from '@angular/core';
import { FormGroup, FormControl } from '@angular/forms';
import { DataService } from './../data.service';
import {HttpClient} from "@angular/common/http";
import {SharedDataService} from "../services/SharedDataService";
// import { CurrencyFormatDirective } from './currency-format.directive';
import {SharedService, GoalLineItem, DEFAULT_GOAL_LINES} from "../services/SharedService";
import { PipeHelperService } from '../services/PipeHelperService';
import { debounceTime } from 'rxjs/operators';
import { LocalOptimizerService } from '../services/local-optimizer.service';
import { FORM_CONFIG } from '../config/form-config';

@Component({
  selector: 'app-userinput',
  templateUrl: './userinput.component.html',
  styleUrls: ['./userinput.component.css']
})
export class UserInputComponent implements OnInit, OnDestroy {
  provinces = [
    'Ontario',
    'Quebec',
    'British Columbia',
    'Alberta',
    'Manitoba',
    'Saskatchewan',
    'Nova Scotia',
    'New Brunswick',
    'Newfoundland and Labrador',
    'Prince Edward Island',
    'Northwest Territories',
    'Yukon',
    'Nunavut'
  ];

  repeat = 0;
  updateNeeded = false;
  isSubmitted = false;
 
  inputValues = [
    { id: 1, value: 50 },
    // You can add more entries here as needed
  ];
 
  // @ViewChild('currencyFormatter') currencyFormatterDirective!: CurrencyFormatDirective;
 
  userForm = new FormGroup({
    tfsaAmount: new FormControl(FORM_CONFIG.defaults.tfsaAmount),
    rrspAmount: new FormControl(FORM_CONFIG.defaults.rrspAmount),
    income: new FormControl(FORM_CONFIG.defaults.income),
    margAmountPrincipal: new FormControl(FORM_CONFIG.defaults.margAmountPrincipal),
    margAmountCapitalGain: new FormControl(FORM_CONFIG.defaults.margAmountCapitalGain),
    dividendYield: new FormControl(FORM_CONFIG.defaults.dividendYield),
    interestRate: new FormControl(FORM_CONFIG.defaults.interestRate),
    inflationRate: new FormControl(FORM_CONFIG.defaults.inflationRate),
    amountPerYear: new FormControl(FORM_CONFIG.defaults.amountPerYear),
    variance: new FormControl(FORM_CONFIG.defaults.variance || 10),
    province: new FormControl(FORM_CONFIG.defaults.province),
    currentAge: new FormControl(FORM_CONFIG.defaults.currentAge),
    lifeExpectancy: new FormControl(FORM_CONFIG.defaults.lifeExpectancy),
    targetFutureAmount: new FormControl(FORM_CONFIG.defaults.targetFutureAmount),
    targetEndYear: new FormControl(FORM_CONFIG.defaults.targetEndYear),
    charityRatioPct: new FormControl(FORM_CONFIG.defaults.charityRatioPct),
    protectPrincipalP10: new FormControl(FORM_CONFIG.defaults.protectPrincipalP10),
    safetyFloorAmount: new FormControl(FORM_CONFIG.defaults.safetyFloorAmount),
    safetyFloorWorstPct: new FormControl(FORM_CONFIG.defaults.safetyFloorWorstPct),
    floorLockGuardrail: new FormControl(FORM_CONFIG.defaults.floorLockGuardrail),
    enableBackToWork: new FormControl(FORM_CONFIG.defaults.enableBackToWork),
    backToWorkYears: new FormControl(FORM_CONFIG.defaults.backToWorkYears),
    backToWorkCrashPct: new FormControl(FORM_CONFIG.defaults.backToWorkCrashPct),
    backToWorkIncome: new FormControl(FORM_CONFIG.defaults.backToWorkIncome),
    backToWorkUntilRecovery: new FormControl(FORM_CONFIG.defaults.backToWorkUntilRecovery),
    backToWorkEndMode: new FormControl(FORM_CONFIG.defaults.backToWorkEndMode),
    backToWorkRecoverPct: new FormControl(FORM_CONFIG.defaults.backToWorkRecoverPct),
    maritalStatus: new FormControl(FORM_CONFIG.defaults.maritalStatus),
    safetyMode: new FormControl(FORM_CONFIG.defaults.safetyMode),
    enableSpendingSmile: new FormControl(FORM_CONFIG.defaults.enableSpendingSmile),
    enableDividendStability: new FormControl(FORM_CONFIG.defaults.enableDividendStability),
    enableBuybackYield: new FormControl(FORM_CONFIG.defaults.enableBuybackYield),
    enableTailRiskShield: new FormControl(FORM_CONFIG.defaults.enableTailRiskShield)
  });
  currentValue = 0;
  isDeterministicView = false;
  showLegacyControls = false;
  extraSafetyRules: { amount: number; worstPct: number }[] = [];
  lifeEvents: { id: string; label: string; startAge: number; endAge: number; annualAmount: number; enabled?: boolean }[] = [];
  spendMode: 'amount' | 'pct' | 'budget' = 'amount';
  spendPctOfNetWorth: number = 4.0;
  spendMinAmount: number = 50000;
  spendMaxAmount: number = 250000;
  spendLimitsEnabled: boolean = true;
  spendDynamicPct: boolean = false;
  spendDynamicAggro: number = 25;
  budgetDrawerOpen: boolean = false;
  budgetDynamicEnabled: boolean = false;
  budgetLeanNwM: number = 1.5;
  budgetNormalNwM: number = 2.0;
  budgetFatNwM: number = 5.0;
  get budgetTrackMaxM(): number { return Math.max(10, Math.ceil(this.budgetFatNwM / 2) * 2 + 2); }
  budgetDotPct(val: number): number { return Math.max(2, Math.min(98, (val / Math.max(1, this.budgetTrackMaxM)) * 100)); }
  startDragBudgetDot(which: 'lean' | 'normal' | 'fat', ev: PointerEvent, trackEl: HTMLElement): void {
    ev.preventDefault();
    const rect = trackEl.getBoundingClientRect();
    const maxM = this.budgetTrackMaxM;
    const onMove = (me: PointerEvent) => {
      const frac = Math.max(0, Math.min(1, (me.clientX - rect.left) / Math.max(1, rect.width)));
      const v = Math.max(0.1, Math.round(frac * maxM * 10) / 10);
      if (which === 'lean') this.budgetLeanNwM = Math.min(v, this.budgetNormalNwM);
      else if (which === 'normal') this.budgetNormalNwM = Math.max(this.budgetLeanNwM, Math.min(v, this.budgetFatNwM));
      else this.budgetFatNwM = Math.max(this.budgetNormalNwM, v);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      this.onBudgetDynamicChange();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }
  onBudgetDynamicChange(): void {
    this.budgetLeanNwM = Math.max(0.1, Number(this.budgetLeanNwM) || 1.5);
    this.budgetNormalNwM = Math.max(this.budgetLeanNwM, Number(this.budgetNormalNwM) || this.budgetLeanNwM);
    this.budgetFatNwM = Math.max(this.budgetNormalNwM, Number(this.budgetFatNwM) || this.budgetNormalNwM);
    try { localStorage.setItem('northrunway_budget_dynamic_v1', JSON.stringify({ enabled: this.budgetDynamicEnabled, leanNwM: this.budgetLeanNwM, normalNwM: this.budgetNormalNwM, fatNwM: this.budgetFatNwM })); } catch {}
    this.emitCombinedInputData();
  }
  budgetViewMode: 'monthly' | 'annual' = 'monthly';
  budgetCategoryModes: Record<string, 'monthly' | 'annual'> = { travel: 'annual', insurance: 'annual' };
  getCatMode(key: string): 'monthly' | 'annual' { return this.budgetCategoryModes[key] || this.budgetViewMode; }
  toggleCatMode(key: string): void { this.budgetCategoryModes[key] = this.getCatMode(key) === 'monthly' ? 'annual' : 'monthly'; try { localStorage.setItem('northrunway_budget_cat_modes_v1', JSON.stringify(this.budgetCategoryModes)); } catch {} }
  setBudgetViewMode(mode: 'monthly' | 'annual'): void { this.budgetViewMode = mode; this.budgetCategories.forEach(c => this.budgetCategoryModes[c.key] = mode); try { localStorage.setItem('northrunway_budget_mode_v1', mode); localStorage.setItem('northrunway_budget_cat_modes_v1', JSON.stringify(this.budgetCategoryModes)); } catch {} }
  getBudgetDisplayVal(tier: 'lean' | 'normal' | 'fat', key: string): number { const mo = Math.max(0, Number(this.spendingBudgets[tier]?.[key]) || 0); return this.getCatMode(key) === 'annual' ? Math.round(mo * 12) : Math.round(mo); }
  setBudgetDisplayVal(tier: 'lean' | 'normal' | 'fat', key: string, raw: any): void { const n = Math.max(0, Number(raw) || 0); this.spendingBudgets[tier][key] = this.getCatMode(key) === 'annual' ? n / 12 : n; this.onBudgetItemChange(); }
  activeBudgetTier: 'lean' | 'normal' | 'fat' = 'normal';
  budgetCategories: { key: string; label: string; placeholder: string; custom?: boolean }[] = [
    { key: 'mortgage', label: 'Mortgage / Rent', placeholder: 'e.g. Housing, prop tax' },
    { key: 'food', label: 'Groceries / Food', placeholder: 'e.g. Costco, household' },
    { key: 'dining', label: 'Dining Out', placeholder: 'e.g. Restaurants, coffee' },
    { key: 'car', label: 'Car / Transit', placeholder: 'e.g. Payment, maint.' },
    { key: 'gas', label: 'Gas / EV', placeholder: 'e.g. Fuel, charging' },
    { key: 'insurance', label: 'Insurance', placeholder: 'e.g. Auto, home, health' },
    { key: 'utilities', label: 'Utilities / Net', placeholder: 'e.g. Hydro, phone, fiber' },
    { key: 'travel', label: 'Travel & Fun', placeholder: 'e.g. Flights, hobbies' },
    { key: 'misc', label: 'Misc / Buffer', placeholder: 'e.g. Gifts, repairs' }
  ];
  spendingBudgets: Record<'lean' | 'normal' | 'fat', Record<string, number>> = {
    lean:   { mortgage: 1800, food: 600, dining: 150, car: 250, gas: 120, insurance: 280, utilities: 250, travel: 200, misc: 200 },
    normal: { mortgage: 2500, food: 850, dining: 400, car: 450, gas: 200, insurance: 350, utilities: 320, travel: 600, misc: 350 },
    fat:    { mortgage: 3500, food: 1200, dining: 800, car: 850, gas: 300, insurance: 480, utilities: 420, travel: 1500, misc: 750 }
  };
  toggleBudgetDrawer(): void { this.budgetDrawerOpen = !this.budgetDrawerOpen; try { localStorage.setItem('northrunway_budget_open_v1', this.budgetDrawerOpen ? '1' : '0'); } catch {} }
  setBudgetTier(tier: 'lean' | 'normal' | 'fat'): void { this.activeBudgetTier = tier; try { localStorage.setItem('northrunway_budget_tier_v1', tier); } catch {} }
  onBudgetItemChange(): void { try { localStorage.setItem('northrunway_spending_budgets_v1', JSON.stringify(this.spendingBudgets)); localStorage.setItem('northrunway_budget_categories_v1', JSON.stringify(this.budgetCategories)); } catch {} }
  addBudgetCategory(): void {
    const key = 'custom_' + Date.now();
    this.budgetCategories.push({ key, label: 'New Item', placeholder: 'Custom expense', custom: true });
    this.spendingBudgets.lean[key] = 0; this.spendingBudgets.normal[key] = 0; this.spendingBudgets.fat[key] = 0;
    this.onBudgetItemChange();
  }
  removeBudgetCategory(key: string): void {
    this.budgetCategories = this.budgetCategories.filter(c => c.key !== key);
    delete this.spendingBudgets.lean[key]; delete this.spendingBudgets.normal[key]; delete this.spendingBudgets.fat[key];
    delete this.budgetCategoryModes[key];
    this.onBudgetItemChange();
    try { localStorage.setItem('northrunway_budget_cat_modes_v1', JSON.stringify(this.budgetCategoryModes)); } catch {}
  }
  budgetMonthlyTotal(tier: 'lean' | 'normal' | 'fat'): number { return Math.round(Object.values(this.spendingBudgets[tier] || {}).reduce((a, b) => a + Math.max(0, Number(b) || 0), 0)); }
  budgetAnnualTotal(tier: 'lean' | 'normal' | 'fat'): number { return this.budgetMonthlyTotal(tier) * 12; }
  applyBudgetTierToSpend(tier: 'lean' | 'normal' | 'fat'): void {
    const annual = this.budgetAnnualTotal(tier);
    this.userForm.get('amountPerYear')?.setValue(annual);
    this.setBudgetTier(tier);
    this.emitCombinedInputData();
    this.sendForm();
    this.budgetDrawerOpen = false; try { localStorage.setItem('northrunway_budget_open_v1', '0'); } catch {}
  }
  syncBudgetsToMinMax(): void {
    this.spendMinAmount = this.budgetAnnualTotal('lean');
    this.spendMaxAmount = Math.max(this.spendMinAmount, this.budgetAnnualTotal('fat'));
    this.spendLimitsEnabled = true;
    this.budgetDrawerOpen = false; try { localStorage.setItem('northrunway_budget_open_v1', '0'); } catch {}
    try { localStorage.setItem('northrunway_spend_min_v1', String(this.spendMinAmount)); localStorage.setItem('northrunway_spend_max_v1', String(this.spendMaxAmount)); localStorage.setItem('northrunway_spend_limits_enabled_v1', '1'); } catch {}
    this.emitCombinedInputData();
  }
  get spendDynamicLowPct(): string { return (Math.max(0, Number(this.spendPctOfNetWorth) || 0) * (1 - this.spendDynamicAggro / 100)).toFixed(1); }
  get spendDynamicHighPct(): string { return (Math.max(0, Number(this.spendPctOfNetWorth) || 0) * (1 + this.spendDynamicAggro / 100)).toFixed(1); }
  onSpendLimitsEnabledChange(): void {
    try { localStorage.setItem('northrunway_spend_limits_enabled_v1', this.spendLimitsEnabled ? '1' : '0'); } catch {}
    this.emitCombinedInputData();
  }
  onSpendDynamicAggroChange(): void {
    this.spendDynamicAggro = Math.max(5, Math.min(50, Math.round(Number(this.spendDynamicAggro) || 25)));
    try { localStorage.setItem('northrunway_spend_dynamic_aggro_v1', String(this.spendDynamicAggro)); } catch {}
    this.emitCombinedInputData();
  }
  onSpendDynamicPctChange(): void {
    try { localStorage.setItem('northrunway_spend_dynamic_pct_v1', this.spendDynamicPct ? '1' : '0'); } catch {}
    this.emitCombinedInputData();
  }
  spendingRuleOverride: 'auto' | 'guyton_klinger' | 'crash_trim_10' | 'rigid' = 'auto';
  incomeNotes: string = '';
  showIncomeNotes: boolean = false;
  incomeStreams: { label: string; amount: number }[] = [];
  indexIncomeToInflation: boolean = true;
  onIncomeInflationChange(): void {
    try { localStorage.setItem('northrunway_income_inflation_v1', this.indexIncomeToInflation ? '1' : '0'); } catch {}
    this.emitCombinedInputData();
  }
  incomeRecessionTied: boolean = false;
  incomeRecessionCutPct: number = 30;
  onIncomeRecessionChange(): void {
    this.incomeRecessionCutPct = Math.max(0, Math.min(100, Math.round(Number(this.incomeRecessionCutPct) || 0)));
    try { localStorage.setItem('northrunway_income_recession_v1', JSON.stringify({ tied: this.incomeRecessionTied, cutPct: this.incomeRecessionCutPct })); } catch {}
    this.emitCombinedInputData();
  }
  collapsedCards: Record<string, boolean> = {};
  safetySliderVal = 50;
  goalLines: GoalLineItem[] = DEFAULT_GOAL_LINES.map(g => ({ ...g }));
  private readonly goalPalette = ['#22d3ee', '#34d399', '#a78bfa', '#f472b6', '#fb923c', '#60a5fa', '#2dd4bf'];

  addGoalLine(): void {
    const maxAmt = this.goalLines.reduce((m, g) => Math.max(m, Number(g.amount) || 0), 0);
    const nextAmt = maxAmt > 0 ? Math.round((maxAmt + 5_000_000) / 1_000_000) * 1_000_000 : 1_000_000;
    const color = this.goalPalette[this.goalLines.length % this.goalPalette.length];
    this.goalLines.push({ id: `g_${Date.now()}`, amount: nextAmt, color });
    this.onGoalLinesChange();
  }

  removeGoalLine(idx: number): void {
    if (this.goalLines.length <= 1) return;
    this.goalLines.splice(idx, 1);
    this.onGoalLinesChange();
  }

  onGoalLinesChange(): void {
    const firstAmt = Math.max(0, Number(String(this.goalLines[0]?.amount ?? 0).replace(/[^0-9.-]/g, '')) || 0);
    if (firstAmt > 0 && Number(this.userForm.get('targetFutureAmount')?.value) !== firstAmt) {
      this.userForm.patchValue({ targetFutureAmount: firstAmt }, { emitEvent: true });
    }
    this.sharedService.setGoalLines(this.goalLines);
  }
  get safetyProfileLabel(): string {
    const v = this.safetySliderVal;
    if (v <= 10) return 'Max Growth';
    if (v <= 30) return 'Growth';
    if (v <= 60) return 'Balanced';
    if (v <= 85) return 'Protective';
    return 'Conservative';
  }
  onSidebarSafetySlider(rawVal: string | number): void {
    const v = Math.max(0, Math.min(100, Math.round(Number(rawVal) || 0)));
    this.safetySliderVal = v;
    try {
      localStorage.setItem('northrunway_safety_slider_v1', String(v));
      localStorage.setItem('northrunway_safety_slider_active_v1', '1');
    } catch {}
    this.sharedService.setSafetySlider(v);
  }
  dynamicAggroEnabled = false;
  dynAggroLowNwM = 1.2;
  dynAggroMidNwM = 2.0;
  dynAggroHighNwM = 4.0;
  dynAggroLowEq = 40;
  dynAggroMidEq = 75;
  dynAggroHighEq = 100;
  onDynamicAggroChange(): void {
    this.dynAggroLowNwM = Math.max(0.1, Number(this.dynAggroLowNwM) || 0.1);
    this.dynAggroMidNwM = Math.max(this.dynAggroLowNwM, Number(this.dynAggroMidNwM) || this.dynAggroLowNwM);
    this.dynAggroHighNwM = Math.max(this.dynAggroMidNwM, Number(this.dynAggroHighNwM) || this.dynAggroMidNwM);
    this.dynAggroLowEq = Math.max(0, Math.min(100, Math.round(Number(this.dynAggroLowEq) || 0)));
    this.dynAggroMidEq = Math.max(0, Math.min(100, Math.round(Number(this.dynAggroMidEq) || 0)));
    this.dynAggroHighEq = Math.max(0, Math.min(100, Math.round(Number(this.dynAggroHighEq) || 0)));
    try {
      localStorage.setItem('northrunway_dyn_aggro_v1', JSON.stringify({
        enabled: this.dynamicAggroEnabled,
        lowNwM: this.dynAggroLowNwM, midNwM: this.dynAggroMidNwM, highNwM: this.dynAggroHighNwM,
        lowEq: this.dynAggroLowEq, midEq: this.dynAggroMidEq, highEq: this.dynAggroHighEq
      }));
    } catch {}
    this.emitCombinedInputData();
  }
  get dynAggroMaxNwM(): number {
    return Math.max(5, Math.ceil(this.dynAggroHighNwM * 1.25));
  }
  get dynAggroCurvePath(): string {
    const maxNw = this.dynAggroMaxNwM;
    const smooth = (t: number) => t * t * (3 - 2 * t);
    const evalEq = (nw: number): number => {
      if (nw <= this.dynAggroLowNwM) return this.dynAggroLowEq;
      if (nw <= this.dynAggroMidNwM) {
        const t = this.dynAggroMidNwM > this.dynAggroLowNwM ? (nw - this.dynAggroLowNwM) / (this.dynAggroMidNwM - this.dynAggroLowNwM) : 1;
        return this.dynAggroLowEq + (this.dynAggroMidEq - this.dynAggroLowEq) * smooth(t);
      }
      if (nw < this.dynAggroHighNwM) {
        const t = this.dynAggroHighNwM > this.dynAggroMidNwM ? (nw - this.dynAggroMidNwM) / (this.dynAggroHighNwM - this.dynAggroMidNwM) : 1;
        return this.dynAggroMidEq + (this.dynAggroHighEq - this.dynAggroMidEq) * smooth(t);
      }
      return this.dynAggroHighEq;
    };
    const pts: string[] = [];
    for (let i = 0; i <= 40; i++) {
      const nw = (i / 40) * maxNw;
      const x = (i / 40) * 200;
      const y = 36 - (evalEq(nw) / 100) * 30;
      pts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return pts.join(' ');
  }
  private isOptimizerView = true;

  get incomeStreamsTotal(): number {
    return this.incomeStreams.reduce((sum, s) => sum + Math.max(0, Number(s.amount) || 0), 0);
  }

  addIncomeStream(): void {
    this.incomeStreams = [...this.incomeStreams, { label: '', amount: 0 }];
    this.onIncomeStreamsChange();
  }

  removeIncomeStream(idx: number): void {
    this.incomeStreams = this.incomeStreams.filter((_, i) => i !== idx);
    if (!this.incomeStreams.length) {
      this.incomeStreams = [{ label: 'Base Income', amount: 0 }];
    }
    this.onIncomeStreamsChange();
  }

  onIncomeStreamsChange(): void {
    try {
      localStorage.setItem('northrunway_income_streams_v1', JSON.stringify(this.incomeStreams));
    } catch {}
    const total = Math.round(this.incomeStreamsTotal);
    this.userForm.patchValue({ income: total });
  }

  toggleCard(key: string): void {
    this.collapsedCards[key] = !this.collapsedCards[key];
    try {
      localStorage.setItem('northrunway_collapsed_cards_v1', JSON.stringify(this.collapsedCards));
    } catch {}
  }

  onIncomeNotesChange(): void {
    try {
      localStorage.setItem('northrunway_income_notes_v1', this.incomeNotes);
    } catch {}
  }

  toggleIncomeNotes(): void {
    this.showIncomeNotes = !this.showIncomeNotes;
  }
  private hasSurplus = false;

  get startingNetWorth(): number {
    const t = Number(String(this.userForm.get('tfsaAmount')?.value ?? 0).replace(/[^0-9.-]/g, '')) || 0;
    const r = Number(String(this.userForm.get('rrspAmount')?.value ?? 0).replace(/[^0-9.-]/g, '')) || 0;
    const m = Number(String(this.userForm.get('margAmountPrincipal')?.value ?? 0).replace(/[^0-9.-]/g, '')) || 0;
    return Math.max(0, t + r + m);
  }

  get spendingHeaderTotal(): number {
    if (this.spendMode === 'budget' && this.budgetDynamicEnabled) {
      const nw = this.startingNetWorth;
      const leanNw = this.budgetLeanNwM * 1_000_000;
      const normNw = Math.max(leanNw, this.budgetNormalNwM * 1_000_000);
      const fatNw = Math.max(normNw, this.budgetFatNwM * 1_000_000);
      const l = this.budgetAnnualTotal('lean'), n = this.budgetAnnualTotal('normal'), f = this.budgetAnnualTotal('fat');
      if (nw <= leanNw) return l;
      if (nw <= normNw) return Math.round(l + (n - l) * (normNw > leanNw ? (nw - leanNw) / (normNw - leanNw) : 1));
      if (nw < fatNw) return Math.round(n + (f - n) * (fatNw > normNw ? (nw - normNw) / (fatNw - normNw) : 1));
      return f;
    }
    return Math.max(0, Number(String(this.userForm.get('amountPerYear')?.value ?? 0).replace(/[^0-9.-]/g, '')) || 0);
  }

  setSpendMode(mode: 'amount' | 'pct' | 'budget'): void {
    if (this.spendMode === mode) return;
    this.spendMode = mode;
    const nw = this.startingNetWorth;
    if (mode === 'pct' && nw > 0) {
      const curSpend = Number(String(this.userForm.get('amountPerYear')?.value ?? 0).replace(/[^0-9.-]/g, '')) || 0;
      this.spendPctOfNetWorth = Number(((curSpend / nw) * 100).toFixed(2));
    }
    try {
      localStorage.setItem('northrunway_spend_mode_v1', mode);
      localStorage.setItem('northrunway_spend_pct_v1', String(this.spendPctOfNetWorth));
    } catch {}
    this.emitCombinedInputData();
  }

  setSpendingRule(rule: 'auto' | 'guyton_klinger' | 'crash_trim_10' | 'rigid'): void {
    this.spendingRuleOverride = rule;
    try { localStorage.setItem('northrunway_spending_rule_v1', rule); } catch {}
    this.emitCombinedInputData();
  }

  onSpendPctChange(): void {
    const pct = Math.max(0, Math.min(25, Number(this.spendPctOfNetWorth) || 0));
    this.spendPctOfNetWorth = pct;
    const raw = Math.round(this.startingNetWorth * (pct / 100));
    const minA = Math.max(0, Number(this.spendMinAmount) || 0);
    const maxA = Number(this.spendMaxAmount) > 0 ? Number(this.spendMaxAmount) : Infinity;
    const computed = Math.round(Math.min(maxA, Math.max(minA, raw)));
    this.userForm.patchValue({ amountPerYear: computed }, { emitEvent: true });
    try {
      localStorage.setItem('northrunway_spend_pct_v1', String(pct));
    } catch {}
    this.emitCombinedInputData();
  }

  onSpendBoundsChange(): void {
    const minA = Math.max(0, Number(this.spendMinAmount) || 0);
    const maxRaw = Math.max(0, Number(this.spendMaxAmount) || 0);
    this.spendMinAmount = minA;
    this.spendMaxAmount = maxRaw > 0 && maxRaw < minA ? minA : maxRaw;
    try {
      localStorage.setItem('northrunway_spend_min_v1', String(this.spendMinAmount));
      localStorage.setItem('northrunway_spend_max_v1', String(this.spendMaxAmount));
    } catch {}
    this.onSpendPctChange();
  }

  addSafetyRule(): void {
    this.extraSafetyRules.push({ amount: 1500000, worstPct: 5 });
    this.emitCombinedInputData();
  }

  removeSafetyRule(idx: number): void {
    this.extraSafetyRules.splice(idx, 1);
    this.onSafetyRulesChange();
  }

  onSafetyRulesChange(): void {
    this.emitCombinedInputData();
  }

  addLifeEvent(): void {
    const curAge = Number(this.userForm.get('currentAge')?.value) || 35;
    this.lifeEvents.push({
      id: `ev_${Date.now()}`,
      label: 'Mortgage Paid',
      startAge: curAge + 10,
      endAge: 80,
      annualAmount: 24000,
      enabled: true
    });
    this.onLifeEventsChange();
  }

  removeLifeEvent(idx: number): void {
    this.lifeEvents.splice(idx, 1);
    this.onLifeEventsChange();
  }

  onLifeEventsChange(): void {
    try {
      localStorage.setItem('northrunway_life_events_v1', JSON.stringify(this.lifeEvents));
    } catch {}
    this.emitCombinedInputData();
  }

  private emitCombinedInputData(): void {
    this.sharedDataService.updateInputData({
      ...this.userForm.value,
      spendMode: this.spendMode,
      spendPctOfNetWorth: this.spendPctOfNetWorth,
      spendMinAmount: this.spendMinAmount,
      spendMaxAmount: this.spendMaxAmount,
      spendLimitsEnabled: this.spendLimitsEnabled,
      spendDynamicPct: this.spendDynamicPct,
      spendDynamicAggro: this.spendDynamicAggro,
      dynamicBudgetConfig: this.spendMode === 'budget' && this.budgetDynamicEnabled ? { leanSpend: this.budgetAnnualTotal('lean'), normalSpend: this.budgetAnnualTotal('normal'), fatSpend: this.budgetAnnualTotal('fat'), leanNw: this.budgetLeanNwM * 1_000_000, normalNw: this.budgetNormalNwM * 1_000_000, fatNw: this.budgetFatNwM * 1_000_000 } : undefined,
      indexIncomeToInflation: this.indexIncomeToInflation,
      incomeRecessionConfig: this.incomeRecessionTied ? { enabled: true, cutPct: this.incomeRecessionCutPct } : undefined,
      dynamicAggroConfig: this.dynamicAggroEnabled ? { enabled: true, lowNw: this.dynAggroLowNwM * 1_000_000, midNw: this.dynAggroMidNwM * 1_000_000, highNw: this.dynAggroHighNwM * 1_000_000, lowEq: this.dynAggroLowEq, midEq: this.dynAggroMidEq, highEq: this.dynAggroHighEq } : undefined,
      spendingRuleOverride: this.spendingRuleOverride,
      extraSafetyRules: this.extraSafetyRules.map(r => ({
        amount: Number(r.amount) || 0,
        worstPct: Number(r.worstPct) || 10
      })),
      lifeEvents: this.lifeEvents.map(ev => {
        const s = Math.max(18, Math.min(110, Number(ev.startAge) || 35));
        const e = Math.max(s, Math.min(110, Number(ev.endAge) || s));
        return {
          ...ev,
          startAge: s,
          endAge: e,
          annualAmount: Number(ev.annualAmount) || 0,
          enabled: ev.enabled !== false
        };
      })
    });
  }

  // Custom asset mix properties
  isAssetMixExpanded = false;
  mixTotal = 100;
  mix = {
    hisa: 10,
    bonds: 50,
    usEquity: 25,
    intlEquity: 15,
    speculative: 0
  };
  isCalculatingMix = false;
 
  constructor(
    private elementRef: ElementRef,
    private dataService: DataService,
    private http: HttpClient,
    private sharedDataService: SharedDataService,
    private sharedService: SharedService,
    private pipeHelper: PipeHelperService,
    private localOptimizer: LocalOptimizerService
  ) {
    // Grey out chart on user input change and trigger auto-optimization
    this.userForm.valueChanges.pipe(
      debounceTime(300)
    ).subscribe((val) => {
      if (this.spendMode === 'pct' && this.startingNetWorth > 0) {
        const expectedSpend = Math.round(this.startingNetWorth * (this.spendPctOfNetWorth / 100));
        const curSpend = Number(String(val.amountPerYear ?? 0).replace(/[^0-9.-]/g, '')) || 0;
        if (Math.abs(expectedSpend - curSpend) > 50) {
          this.userForm.patchValue({ amountPerYear: expectedSpend }, { emitEvent: false });
          val.amountPerYear = expectedSpend;
        }
      }
      if (!this.isCalculatingMix && val.variance !== undefined) {
        this.updateMixFromVariance(Number(val.variance));
      }
      try {
        localStorage.setItem('userInputFormValues', JSON.stringify(val));
        sessionStorage.setItem('userInputFormValues', JSON.stringify(val));
      } catch (e) {
        console.error("Failed to save form values to storage:", e);
      }
      this.sharedService.notifyChartIsObsolete(true);
      this.emitCombinedInputData();
      this.sendForm();
    });}

  ngOnInit(): void {
    this.sharedService.goalLines$.subscribe(list => {
      this.goalLines = list.map(g => ({ ...g }));
    });
    this.sharedService.safetySlider$.subscribe(v => {
      this.safetySliderVal = v;
    });
    this.sharedService.currentView$.subscribe(view => {
      this.isDeterministicView = view === 'graph' || view === 'table';
      this.isOptimizerView = view === 'graph' || view === 'table' || view === 'rl-optimizer';
      this.showLegacyControls = this.isOptimizerView && this.hasSurplus;
    });
    this.sharedService.hasSurplus$.subscribe(surplus => {
      this.hasSurplus = surplus;
      this.showLegacyControls = this.isOptimizerView && this.hasSurplus;
    });
    const savedValuesStr = localStorage.getItem('userInputFormValues') || sessionStorage.getItem('userInputFormValues');
    if (savedValuesStr) {
      try {
        const savedValues = JSON.parse(savedValuesStr);
        // Migrate old defaults (1,250,000 / 0), temporary (500k / 500k) or previous (1M / 500k) to final defaults (800k / 400k)
        const isOldDefault1 = (savedValues.margAmountPrincipal === 1250000 && (savedValues.margAmountCapitalGain === 0 || savedValues.margAmountCapitalGain === undefined));
        const isOldDefault2 = (savedValues.margAmountPrincipal === 500000 && savedValues.margAmountCapitalGain === 500000);
        const isOldDefault3 = (savedValues.margAmountPrincipal === 1000000 && savedValues.margAmountCapitalGain === 500000);
        let migrated = false;
        if (isOldDefault1 || isOldDefault2 || isOldDefault3) {
          savedValues.margAmountPrincipal = FORM_CONFIG.defaults.margAmountPrincipal;
          savedValues.margAmountCapitalGain = FORM_CONFIG.defaults.margAmountCapitalGain;
          migrated = true;
        }

        // Migrate old default inputs (0/5k income, 1% inflation, 60k/80k spend, 0% dividend) to new default values (25k income, 85k spend)
        const isOldIncome = (savedValues.income === 0 || savedValues.income === 5000 || savedValues.income === undefined);
        const isOldInflation = (savedValues.inflationRate === 1.0 || savedValues.inflationRate === undefined);
        const isOldSpend = (savedValues.amountPerYear === 60000 || savedValues.amountPerYear === 80000 || savedValues.amountPerYear === undefined);
        const isOldDividend = (savedValues.dividendYield === 0.0 || savedValues.dividendYield === undefined);
        if (isOldIncome || isOldInflation || isOldSpend || isOldDividend) {
          if (isOldIncome) savedValues.income = FORM_CONFIG.defaults.income;
          if (isOldInflation) savedValues.inflationRate = FORM_CONFIG.defaults.inflationRate;
          if (isOldSpend) savedValues.amountPerYear = FORM_CONFIG.defaults.amountPerYear;
          if (isOldDividend) savedValues.dividendYield = FORM_CONFIG.defaults.dividendYield;
          migrated = true;
        }

        // One-time migration: align old placeholder 3%/2%/1% assumptions with 1985–2024 Vanguard defaults (9.2% / 2.5% / 3.1%)
        const alignedKey = 'assumptionsAlignedVanguardV1';
        if (!localStorage.getItem(alignedKey)) {
          if (savedValues.interestRate === 3.0 || savedValues.interestRate === 3 || savedValues.interestRate === undefined) {
            savedValues.interestRate = FORM_CONFIG.defaults.interestRate;
            migrated = true;
          }
          if (savedValues.inflationRate === 2.0 || savedValues.inflationRate === 2 || savedValues.inflationRate === undefined) {
            savedValues.inflationRate = FORM_CONFIG.defaults.inflationRate;
            migrated = true;
          }
          if (savedValues.dividendYield === 1.0 || savedValues.dividendYield === 1 || savedValues.dividendYield === undefined) {
            savedValues.dividendYield = FORM_CONFIG.defaults.dividendYield;
            migrated = true;
          }
          try { localStorage.setItem(alignedKey, 'true'); } catch (se) {}
        }

        if (migrated) {
          try {
            localStorage.setItem('userInputFormValues', JSON.stringify(savedValues));
            sessionStorage.setItem('userInputFormValues', JSON.stringify(savedValues));
          } catch (se) {}
        }
        this.userForm.patchValue(savedValues, { emitEvent: false });
      } catch (e) {
        console.error("Failed to load form values from sessionStorage:", e);
      }
    }

    // Load custom asset mix from sessionStorage
    const savedMixStr = sessionStorage.getItem('userInputAssetMix');
    if (savedMixStr) {
      try {
        this.mix = JSON.parse(savedMixStr);
      } catch (e) {}
    }
    const savedMixExpandedStr = sessionStorage.getItem('userInputAssetMixExpanded');
    if (savedMixExpandedStr) {
      this.isAssetMixExpanded = savedMixExpandedStr === 'true';
    }

    // Subscribe to shared inputs to handle updates from bar-chart (slider/input badge)
    this.sharedDataService.currentInputData$.subscribe(data => {
      if (data) {
        const currentVals = this.userForm.value;
        const patchObj: any = {};
        let updated = false;

        if (data.variance !== undefined && Number(data.variance) !== Number(currentVals.variance)) {
          patchObj.variance = Number(data.variance);
          updated = true;
        }
        if (data.interestRate !== undefined && Number(data.interestRate) !== Number(currentVals.interestRate)) {
          patchObj.interestRate = Number(data.interestRate);
          updated = true;
        }
        if (data.dividendYield !== undefined && Number(data.dividendYield) !== Number(currentVals.dividendYield)) {
          patchObj.dividendYield = Number(data.dividendYield);
          updated = true;
        }

        if (updated) {
          this.userForm.patchValue(patchObj, { emitEvent: false });
          if (!this.isCalculatingMix) {
            this.updateMixFromVariance(Number(data.variance));
          }
          try {
            sessionStorage.setItem('userInputFormValues', JSON.stringify(this.userForm.value));
          } catch (e) {}
        }
      }
    });

    try {
      const savedStreams = localStorage.getItem('northrunway_income_streams_v1');
      if (savedStreams) {
        const parsed = JSON.parse(savedStreams);
        if (Array.isArray(parsed) && parsed.length) {
          this.incomeStreams = parsed.map((x: any) => ({
            label: String(x?.label ?? ''),
            amount: Number(x?.amount) || 0
          }));
          this.userForm.patchValue({ income: Math.round(this.incomeStreamsTotal) });
        }
      }
      if (!this.incomeStreams.length) {
        const curInc = Number(String(this.userForm.get('income')?.value ?? 0).replace(/[^0-9.-]/g, '')) || 0;
        this.incomeStreams = [{ label: 'Base Income', amount: curInc }];
      }
    } catch {}
    try {
      const savedNotes = localStorage.getItem('northrunway_income_notes_v1');
      if (savedNotes !== null) {
        this.incomeNotes = savedNotes;
        if (savedNotes.trim().length > 0) this.showIncomeNotes = true;
      }
    } catch {}
    try {
      const savedMode = localStorage.getItem('northrunway_spend_mode_v1');
      if (savedMode === 'amount' || savedMode === 'pct' || savedMode === 'budget') this.spendMode = savedMode;
      const savedLim = localStorage.getItem('northrunway_spend_limits_enabled_v1');
      if (savedLim === '1' || savedLim === '0') this.spendLimitsEnabled = savedLim === '1';
      const savedAgg = Number(localStorage.getItem('northrunway_spend_dynamic_aggro_v1'));
      if (savedAgg >= 5 && savedAgg <= 50) this.spendDynamicAggro = Math.round(savedAgg);
      const savedDyn = localStorage.getItem('northrunway_spend_dynamic_pct_v1');
      if (savedDyn === '1' || savedDyn === '0') this.spendDynamicPct = savedDyn === '1';
      const savedPct = Number(localStorage.getItem('northrunway_spend_pct_v1'));
      if (savedPct > 0 && savedPct <= 25) this.spendPctOfNetWorth = savedPct;
      const savedMinRaw = localStorage.getItem('northrunway_spend_min_v1');
      if (savedMinRaw !== null && Number.isFinite(Number(savedMinRaw)) && Number(savedMinRaw) >= 0) {
        this.spendMinAmount = Math.round(Number(savedMinRaw));
      }
      const savedMaxRaw = localStorage.getItem('northrunway_spend_max_v1');
      try {
        if (localStorage.getItem('northrunway_budget_open_v1') === '1') this.budgetDrawerOpen = true;
        const bt = localStorage.getItem('northrunway_budget_tier_v1');
        const bm = localStorage.getItem('northrunway_budget_mode_v1');
        if (bm === 'monthly' || bm === 'annual') this.budgetViewMode = bm;
        const rawCm = localStorage.getItem('northrunway_budget_cat_modes_v1'); if (rawCm) { const pcm = JSON.parse(rawCm); if (pcm && typeof pcm === 'object') this.budgetCategoryModes = pcm; }
        if (bt === 'lean' || bt === 'normal' || bt === 'fat') this.activeBudgetTier = bt;
        const rawB = localStorage.getItem('northrunway_spending_budgets_v1');
        if (rawB) { const pb = JSON.parse(rawB); if (pb?.lean && pb?.normal && pb?.fat) this.spendingBudgets = pb; }
        const rawCats = localStorage.getItem('northrunway_budget_categories_v1');
        if (rawCats) { const pc = JSON.parse(rawCats); if (Array.isArray(pc) && pc.length) this.budgetCategories = pc; }
        const rawBd = localStorage.getItem('northrunway_budget_dynamic_v1');
        if (rawBd) { const bd = JSON.parse(rawBd); if (typeof bd.enabled === 'boolean') this.budgetDynamicEnabled = bd.enabled; if (Number(bd.leanNwM) > 0) this.budgetLeanNwM = Number(bd.leanNwM); if (Number(bd.normalNwM) > 0) this.budgetNormalNwM = Number(bd.normalNwM); if (Number(bd.fatNwM) > 0) this.budgetFatNwM = Number(bd.fatNwM); }
        const rawIncInf = localStorage.getItem('northrunway_income_inflation_v1');
        if (rawIncInf === '0' || rawIncInf === '1') this.indexIncomeToInflation = rawIncInf === '1';
        const rawIr = localStorage.getItem('northrunway_income_recession_v1');
        if (rawIr) { const ir = JSON.parse(rawIr); if (typeof ir.tied === 'boolean') this.incomeRecessionTied = ir.tied; if (Number.isFinite(Number(ir.cutPct))) this.incomeRecessionCutPct = Math.max(0, Math.min(100, Math.round(Number(ir.cutPct)))); }
        const rawDa = localStorage.getItem('northrunway_dyn_aggro_v1');
        if (rawDa) { const da = JSON.parse(rawDa); if (typeof da.enabled === 'boolean') this.dynamicAggroEnabled = da.enabled; if (Number(da.lowNwM) > 0) this.dynAggroLowNwM = Number(da.lowNwM); if (Number(da.midNwM) > 0) this.dynAggroMidNwM = Number(da.midNwM); if (Number(da.highNwM) > 0) this.dynAggroHighNwM = Number(da.highNwM); if (Number.isFinite(Number(da.lowEq))) this.dynAggroLowEq = Math.max(0, Math.min(100, Math.round(Number(da.lowEq)))); if (Number.isFinite(Number(da.midEq))) this.dynAggroMidEq = Math.max(0, Math.min(100, Math.round(Number(da.midEq)))); if (Number.isFinite(Number(da.highEq))) this.dynAggroHighEq = Math.max(0, Math.min(100, Math.round(Number(da.highEq)))); }
      } catch {}
      if (savedMaxRaw !== null && Number.isFinite(Number(savedMaxRaw)) && Number(savedMaxRaw) >= 0) {
        this.spendMaxAmount = Math.round(Number(savedMaxRaw));
      }
    } catch {}
    try {
      const savedCollapsed = localStorage.getItem('northrunway_collapsed_cards_v1');
      if (savedCollapsed) {
        const parsed = JSON.parse(savedCollapsed);
        if (parsed && typeof parsed === 'object') this.collapsedCards = parsed;
      }
    } catch {}
    try {
      const savedEvents = localStorage.getItem('northrunway_life_events_v1');
      if (savedEvents) {
        const parsed = JSON.parse(savedEvents);
        if (Array.isArray(parsed)) this.lifeEvents = parsed.map(ev => ({ ...ev, enabled: ev.enabled !== false }));
      }
    } catch {}

    this.emitCombinedInputData();
 
    this.sharedService.inputUpdateNeeded$.subscribe(updateNeeded => {
      this.updateNeeded = updateNeeded;
      if (updateNeeded) {
        this.sharedService.notifyChartUsedNewData(true);
      }
    });
 
    // Run initial optimization on page load
    this.sendForm();
  }
 
  ngOnDestroy(): void {
  }
 
  getFormattedValue(value: number): string {
    return this.pipeHelper.formatCurrency(value);
  }

  onSubmit(){
    this.updateNeeded = false;
    this.sharedService.notifyChartUsedNewData(false);
    this.sendForm();
    this.sharedService.notifyCalculateTriggered();
  }

  sendForm() {
    this.isSubmitted = true;
    this.sharedService.notifyChartIsObsolete(false);

    const payload = {
      ...this.userForm.value,
      interestRate: Number(this.userForm.get('interestRate')?.value) / 100
    };

    /* Commented out HTTP request to backend to offload calculations to local frontend optimizer
    this.dataService.sendData(payload).subscribe(
      response => {
        console.log('Success!', response);
      },
      error => console.error('Error!', error)
    );

    this.http.post<any[]>('http://localhost:8081/submit-form', payload).subscribe(data => {
      this.sharedDataService.updateChartData(data);
    });
    */

    // Compute locally using the ported optimizer service
    const localData = this.localOptimizer.computeBurndownMinimization(payload);
    this.sharedDataService.updateChartData(localData);
  }

  toggleAssetMix() {
    this.isAssetMixExpanded = !this.isAssetMixExpanded;
    sessionStorage.setItem('userInputAssetMixExpanded', String(this.isAssetMixExpanded));
  }

  calculateVarianceFromMix() {
    this.isCalculatingMix = true;
    const hisaVal = Number(this.mix.hisa || 0);
    const bondsVal = Number(this.mix.bonds || 0);
    const usVal = Number(this.mix.usEquity || 0);
    const intlVal = Number(this.mix.intlEquity || 0);
    const specVal = Number(this.mix.speculative || 0);

    const total = hisaVal + bondsVal + usVal + intlVal + specVal;
    this.mixTotal = total;

    if (total > 0) {
      // Volatilities: HISA: 0%, Bonds: 5%, US: 15%, Intl: 18%, Spec: 25%
      const weightedSD = (hisaVal * 0 + bondsVal * 5 + usVal * 15 + intlVal * 18 + specVal * 25) / total;
      const weightedReturn = (hisaVal * 3.0 + bondsVal * 4.5 + usVal * 8.5 + intlVal * 7.5 + specVal * 10.0) / total;
      const weightedDividend = (hisaVal * 0.0 + bondsVal * 3.5 + usVal * 1.5 + intlVal * 2.5 + specVal * 0.0) / total;

      this.userForm.patchValue({
        variance: Math.round(weightedSD * 10) / 10,
        interestRate: Number(weightedReturn.toFixed(2)),
        dividendYield: Number(weightedDividend.toFixed(2))
      }, { emitEvent: false });
    } else {
      this.userForm.patchValue({
        variance: 0,
        interestRate: 3.0,
        dividendYield: 0.0
      }, { emitEvent: false });
    }

    try {
      sessionStorage.setItem('userInputAssetMix', JSON.stringify(this.mix));
      sessionStorage.setItem('userInputFormValues', JSON.stringify(this.userForm.value));
    } catch (e) {}

    this.sharedDataService.updateInputData(this.userForm.value);
    this.sendForm();
    this.isCalculatingMix = false;
  }

  normalizeMix() {
    const hisaVal = Number(this.mix.hisa || 0);
    const bondsVal = Number(this.mix.bonds || 0);
    const usVal = Number(this.mix.usEquity || 0);
    const intlVal = Number(this.mix.intlEquity || 0);
    const specVal = Number(this.mix.speculative || 0);

    const total = hisaVal + bondsVal + usVal + intlVal + specVal;
    if (total === 0) {
      this.mix = { hisa: 20, bonds: 20, usEquity: 20, intlEquity: 20, speculative: 20 };
    } else {
      const factor = 100 / total;
      this.mix.hisa = Math.round(hisaVal * factor);
      this.mix.bonds = Math.round(bondsVal * factor);
      this.mix.usEquity = Math.round(usVal * factor);
      this.mix.intlEquity = Math.round(intlVal * factor);
      this.mix.speculative = Math.round(specVal * factor);
    }
    this.calculateVarianceFromMix();
  }

  resetMix() {
    this.mix = { hisa: 0, bonds: 0, usEquity: 0, intlEquity: 0, speculative: 0 };
    this.mixTotal = 0;
    this.calculateVarianceFromMix();
  }

  updateMixFromVariance(v: number) {
    if (v === 0) {
      this.mix = { hisa: 100, bonds: 0, usEquity: 0, intlEquity: 0, speculative: 0 };
    } else if (v === 5) {
      this.mix = { hisa: 0, bonds: 100, usEquity: 0, intlEquity: 0, speculative: 0 };
    } else if (v === 10) {
      this.mix = { hisa: 10, bonds: 40, usEquity: 30, intlEquity: 20, speculative: 0 };
    } else if (v === 16) {
      this.mix = { hisa: 0, bonds: 10, usEquity: 60, intlEquity: 10, speculative: 20 };
    } else if (v === 25) {
      this.mix = { hisa: 0, bonds: 0, usEquity: 0, intlEquity: 0, speculative: 100 };
    } else {
      return;
    }
    this.mixTotal = 100;
    try {
      sessionStorage.setItem('userInputAssetMix', JSON.stringify(this.mix));
    } catch (e) {}
  }

  adjustValue(fieldName: string, delta: number) {
    const control = this.userForm.get(fieldName);
    if (control) {
      let currentVal = Number(control.value || 0);
      let newVal = Math.round((currentVal + delta) * 10) / 10;
      if (newVal < 0) newVal = 0;
      if (newVal > 25) newVal = 25; // standard sanity bounds
      control.setValue(newVal);
    }
  }
}
