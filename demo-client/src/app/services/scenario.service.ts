import { Injectable } from '@angular/core';

export interface ScenarioRecord {
  id: string;
  name: string;
  updatedAt: number;
  snapshot: Record<string, string | null>;
}

interface ScenarioStore {
  activeId: string;
  scenarios: ScenarioRecord[];
}

const STORE_KEY = 'northrunway_scenarios_v1';

const SCENARIO_KEYS = [
  'userInputFormValues',
  'northrunway_income_streams_v1',
  'northrunway_income_notes_v1',
  'northrunway_income_inflation_v1',
  'northrunway_income_recession_v1',
  'northrunway_life_events_v1',
  'northrunway_goals_v1',
  'northrunway_output_strategy_v1',
  'northrunway_spend_mode_v1',
  'northrunway_spend_pct_v1',
  'northrunway_spend_min_v1',
  'northrunway_spend_max_v1',
  'northrunway_spend_limits_enabled_v1',
  'northrunway_spend_dynamic_pct_v1',
  'northrunway_spend_dynamic_aggro_v1',
  'northrunway_spending_rule_v1',
  'northrunway_safety_slider_v1',
  'northrunway_safety_slider_active_v1',
  'northrunway_xaxis_max_age_v1',
  'northrunway_show_heatmap_v1',
  'northrunway_show_lines_v1',
  'northrunway_chart_visual_mode_v1',
  'northrunway_eval_cache_v10',
  'nestegg_rl_settings_v1'
];

@Injectable({
  providedIn: 'root'
})
export class ScenarioService {
  private store: ScenarioStore;

  constructor() {
    this.store = this.loadOrInitStore();
  }

  private captureCurrentSnapshot(): Record<string, string | null> {
    const snap: Record<string, string | null> = {};
    for (const k of SCENARIO_KEYS) {
      try {
        snap[k] = localStorage.getItem(k);
      } catch {
        snap[k] = null;
      }
    }
    return snap;
  }

  private applySnapshot(snapshot: Record<string, string | null>): void {
    for (const k of SCENARIO_KEYS) {
      try {
        const val = snapshot[k];
        if (val === null || val === undefined) {
          localStorage.removeItem(k);
        } else {
          localStorage.setItem(k, val);
        }
      } catch {}
    }
    try {
      sessionStorage.removeItem('userInputFormValues');
    } catch {}
  }

  private loadOrInitStore(): ScenarioStore {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as ScenarioStore;
        if (parsed && Array.isArray(parsed.scenarios) && parsed.scenarios.length > 0) {
          const validActive = parsed.scenarios.some(s => s.id === parsed.activeId)
            ? parsed.activeId
            : parsed.scenarios[0].id;
          return { activeId: validActive, scenarios: parsed.scenarios };
        }
      }
    } catch {}

    const initial: ScenarioRecord = {
      id: `scn_${Date.now()}`,
      name: 'Default Setup',
      updatedAt: Date.now(),
      snapshot: this.captureCurrentSnapshot()
    };
    const store: ScenarioStore = { activeId: initial.id, scenarios: [initial] };
    this.persist(store);
    return store;
  }

  private persist(store: ScenarioStore = this.store): void {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(store));
    } catch {}
  }

  private saveActiveSnapshot(): void {
    const active = this.store.scenarios.find(s => s.id === this.store.activeId);
    if (active) {
      active.snapshot = this.captureCurrentSnapshot();
      active.updatedAt = Date.now();
    }
  }

  getScenarios(): ScenarioRecord[] {
    return this.store.scenarios;
  }

  getActiveId(): string {
    return this.store.activeId;
  }

  getActiveScenario(): ScenarioRecord {
    return this.store.scenarios.find(s => s.id === this.store.activeId) || this.store.scenarios[0];
  }

  switchTo(id: string): void {
    if (id === this.store.activeId) return;
    const target = this.store.scenarios.find(s => s.id === id);
    if (!target) return;
    this.saveActiveSnapshot();
    this.store.activeId = target.id;
    this.persist();
    this.applySnapshot(target.snapshot);
    window.location.reload();
  }

  createNew(name: string): void {
    const trimmed = name.trim() || `Setup ${this.store.scenarios.length + 1}`;
    this.saveActiveSnapshot();
    const blankSnap: Record<string, string | null> = {};
    for (const k of SCENARIO_KEYS) blankSnap[k] = null;
    const rec: ScenarioRecord = {
      id: `scn_${Date.now()}`,
      name: trimmed,
      updatedAt: Date.now(),
      snapshot: blankSnap
    };
    this.store.scenarios.push(rec);
    this.store.activeId = rec.id;
    this.persist();
    this.applySnapshot(blankSnap);
    window.location.reload();
  }

  duplicate(id: string, name?: string): void {
    this.saveActiveSnapshot();
    const src = this.store.scenarios.find(s => s.id === id) || this.getActiveScenario();
    const rec: ScenarioRecord = {
      id: `scn_${Date.now()}`,
      name: (name && name.trim()) || `${src.name} (Copy)`,
      updatedAt: Date.now(),
      snapshot: { ...src.snapshot }
    };
    this.store.scenarios.push(rec);
    this.store.activeId = rec.id;
    this.persist();
    this.applySnapshot(rec.snapshot);
    window.location.reload();
  }

  rename(id: string, newName: string): void {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const target = this.store.scenarios.find(s => s.id === id);
    if (!target) return;
    target.name = trimmed;
    target.updatedAt = Date.now();
    this.persist();
  }

  delete(id: string): void {
    if (this.store.scenarios.length <= 1) return;
    this.saveActiveSnapshot();
    const wasActive = id === this.store.activeId;
    this.store.scenarios = this.store.scenarios.filter(s => s.id !== id);
    if (wasActive) {
      const next = this.store.scenarios[0];
      this.store.activeId = next.id;
      this.persist();
      this.applySnapshot(next.snapshot);
      window.location.reload();
    } else {
      this.persist();
    }
  }
}
