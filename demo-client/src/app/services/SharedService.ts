import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

export interface GoalLineItem {
  id: string;
  amount: number;
  color: string;
}

export const DEFAULT_GOAL_LINES: GoalLineItem[] = [
  { id: 'g_3m', amount: 3_000_000, color: '#22d3ee' },
  { id: 'g_5m', amount: 5_000_000, color: '#34d399' },
  { id: 'g_10m', amount: 10_000_000, color: '#a78bfa' }
];

@Injectable({
  providedIn: 'root'
})
export class SharedService {
  private chartUpdateNeededSource = new BehaviorSubject<boolean>(false);
  chartUpdateNeeded$ = this.chartUpdateNeededSource.asObservable();

  private currentViewSource = new BehaviorSubject<string>(this.getInitialView());
  currentView$ = this.currentViewSource.asObservable();

  private hasSurplusSource = new BehaviorSubject<boolean>(false);
  private dollarModeSource = new BehaviorSubject<'real' | 'nominal'>(this.getInitialDollarMode());
  dollarMode$ = this.dollarModeSource.asObservable();
  private safetySliderSource = new BehaviorSubject<number>(this.getInitialSafetySlider());
  safetySlider$ = this.safetySliderSource.asObservable();
  private goalLinesSource = new BehaviorSubject<GoalLineItem[]>(this.getInitialGoalLines());
  goalLines$ = this.goalLinesSource.asObservable();
  private outputStrategySource = new BehaviorSubject<'rl' | 'mpc' | 'deterministic' | 'all' | 'self'>(this.getInitialOutputStrategy());
  outputStrategy$ = this.outputStrategySource.asObservable();
  hasSurplus$ = this.hasSurplusSource.asObservable();

  setHasSurplus(value: boolean) {
    if (this.hasSurplusSource.value !== value) {
      this.hasSurplusSource.next(value);
    }
  }

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('popstate', () => {
        const view = this.getInitialView();
        if (this.currentViewSource.value !== view) {
          this.currentViewSource.next(view);
        }
      });
    }
  }

  private getInitialView(): string {
    if (typeof window !== 'undefined' && window.location) {
      const path = window.location.pathname;
      if (path === '/monte-carlo') return 'monte-carlo';
      if (path === '/volatility-sim') return 'volatility-sim';
      if (path === '/rl-optimizer') return 'rl-optimizer';
      if (path === '/model-comparisons') return 'model-comparisons';
      if (path === '/table') return 'table';
      if (path === '/test') return 'test';
      if (path === '/graph') return 'graph';
    }
    return 'rl-optimizer';
  }

  setCurrentView(view: string) {
    this.currentViewSource.next(view);
    if (typeof window !== 'undefined' && window.location && window.history) {
      const path = '/' + view;
      if (window.location.pathname !== path) {
        window.history.pushState({}, '', path);
      }
    }
  }

  private chartUsedNewData = new BehaviorSubject<boolean>(false);
  userInputChanged$ = this.chartUsedNewData.asObservable();

  private userUpdateNeededSource = new BehaviorSubject<boolean>(false);
  inputUpdateNeeded$ = this.userUpdateNeededSource.asObservable();

  private calculateTriggeredSource = new BehaviorSubject<boolean>(false);
  calculateTriggered$ = this.calculateTriggeredSource.asObservable();

  private inputsCollapsedSource = new BehaviorSubject<boolean>(false);
  inputsCollapsed$ = this.inputsCollapsedSource.asObservable();

  notifyChartIsObsolete(isNeeded: boolean) {
    this.chartUpdateNeededSource.next(isNeeded);
  }

  notifyUserUpdateNeeded(isNeeded: boolean) {
    this.userUpdateNeededSource.next(isNeeded);
  }

  notifyUserUpdateNeeded2(isNeeded: boolean) {
    this.userUpdateNeededSource.next(isNeeded);
  }

  notifyChartUsedNewData(isNeeded: boolean) {
    this.chartUsedNewData.next(isNeeded);
  }

  notifyCalculateTriggered() {
    this.calculateTriggeredSource.next(true);
  }

  private getInitialDollarMode(): 'real' | 'nominal' {
    try {
      const raw = localStorage.getItem('nestegg_rl_settings_v1');
      if (raw) {
        const s = JSON.parse(raw);
        if (s?.dollarMode === 'nominal' || s?.dollarMode === 'real') return s.dollarMode;
      }
    } catch {}
    return 'real';
  }

  private getInitialSafetySlider(): number {
    try {
      const saved = localStorage.getItem('northrunway_safety_slider_v1');
      if (saved !== null && !isNaN(Number(saved))) {
        return Math.max(0, Math.min(100, Math.round(Number(saved))));
      }
    } catch {}
    return 50;
  }

  private getInitialGoalLines(): GoalLineItem[] {
    try {
      const raw = localStorage.getItem('northrunway_goals_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((g: any, i: number) => ({
            id: String(g?.id || `g_${i}`),
            amount: Math.max(0, Number(String(g?.amount ?? 0).replace(/[^0-9.-]/g, '')) || 0),
            color: String(g?.color || DEFAULT_GOAL_LINES[i % DEFAULT_GOAL_LINES.length].color)
          }));
        }
      }
    } catch {}
    return DEFAULT_GOAL_LINES.map(g => ({ ...g }));
  }

  private getInitialOutputStrategy(): 'rl' | 'mpc' | 'deterministic' | 'all' | 'self' {
    try {
      const saved = localStorage.getItem('northrunway_output_strategy_v1');
      if (saved === 'rl' || saved === 'mpc' || saved === 'deterministic' || saved === 'all' || saved === 'self') return saved;
    } catch {}
    return 'rl';
  }

  setOutputStrategy(mode: 'rl' | 'mpc' | 'deterministic' | 'all' | 'self') {
    try { localStorage.setItem('northrunway_output_strategy_v1', mode); } catch {}
    if (this.outputStrategySource.value !== mode) {
      this.outputStrategySource.next(mode);
    }
  }

  setGoalLines(goals: GoalLineItem[]) {
    const clean = goals.map((g, i) => ({
      id: String(g.id || `g_${i}`),
      amount: Math.max(0, Number(String(g.amount ?? 0).replace(/[^0-9.-]/g, '')) || 0),
      color: String(g.color || DEFAULT_GOAL_LINES[i % DEFAULT_GOAL_LINES.length].color)
    }));
    try { localStorage.setItem('northrunway_goals_v1', JSON.stringify(clean)); } catch {}
    this.goalLinesSource.next(clean);
  }

  setSafetySlider(val: number) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(val) || 0)));
    if (this.safetySliderSource.value !== clamped) {
      this.safetySliderSource.next(clamped);
    }
  }

  setDollarMode(mode: 'real' | 'nominal') {
    if (this.dollarModeSource.value !== mode) {
      this.dollarModeSource.next(mode);
    }
  }

  setInputsCollapsed(collapsed: boolean) {
    this.inputsCollapsedSource.next(collapsed);
  }
}
