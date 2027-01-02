import { Injectable } from '@angular/core';

export interface SimulationInputLog {
  scenarioName: string;
  strategy: string;
  ageRange: string;
  balances: {
    total: number;
    tfsa: number;
    rrsp: number;
    nonReg: number;
  };
  income: number;
  spending: {
    annual: number;
    mode: string;
    pct?: number;
    min?: number;
    max?: number;
    dynamic?: boolean;
    rule: string;
  };
  safetyFloor: {
    enabled: boolean;
    amount: number;
    worstPct: number;
    sliderVal: number;
  };
  features: {
    floorLock: boolean;
    spendingSmile: boolean;
    spendDividendsFirst: boolean;
    factorBuybacks: boolean;
    tailRiskShield: boolean;
    backToWork: boolean;
    inflationAdjusted: boolean;
    incomeIndexed?: boolean;
    rrspMeltdownMode: string;
  };
  eventsCount: number;
  eventNames: string[];
  evalRuns: number;
}

export interface SimulationOutputLog {
  goingBrokePct: number;
  legacyP50: number;
  p10End: number;
  p50End: number;
  maxDdPct: number;
  maxDdVal: number;
  extraGainsVsStatic: number;
  taxesSavedVsRandom: number;
  taxesSavedVsStatic: number;
  taxEffDeltaPct: number;
  avgLifespanYrs: number;
  tfsaEtf: string;
  rrspEtf: string;
  margEtf: string;
  cashWedgeYrs: number;
  durationMs: number;
  source: 'fresh' | 'refined' | 'self_rule' | 'snapshot';
}

export interface SavedOptimizationRun {
  id: string;
  timestamp: string;
  isoTimestamp?: string;
  scenarioName?: string;
  strategy?: string;
  tag?: string;
  signature?: string;
  ageRange: string;
  annualSpend: number;
  otherIncome: number;
  startingPrincipal: number;
  targetAmount: number;
  targetEndYear: number;
  tfsaEtf: string;
  rrspEtf: string;
  margEtf: string;
  goalHitPct: number;
  p10Balance: number;
  p50Balance: number;
  passesPrincipalCheck: boolean;
  avgLifespanYrs: number;
  successRatePct: number;
  maxSafeSpendGuardrail: number;
  optimalCppOas: string;
  legacyTotalP50: number;
  charityRatioPct: number;
  inputs?: SimulationInputLog;
  outputs?: SimulationOutputLog;
  // Saved raw inputs so user can restore any historical run in 1 click
  snapshotInputs: any;
}

@Injectable({
  providedIn: 'root'
})
export class RunHistoryService {
  private readonly STORAGE_KEY = 'northrunway_run_history_v1';
  private readonly PINNED_KEY = 'northrunway_run_history_pinned_v1';
  private readonly MAX_RUNS = 150;

  getRuns(): SavedOptimizationRun[] {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private persistRuns(runs: SavedOptimizationRun[]): void {
    try {
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(runs));
    } catch (e) {
      console.error('Failed to persist run history:', e);
    }
  }

  saveRun(
    entry: Omit<SavedOptimizationRun, 'id' | 'timestamp' | 'isoTimestamp'>,
    forceLog: boolean = false
  ): SavedOptimizationRun[] {
    const existing = this.getRuns();
    const last = existing[0];

    if (!forceLog && last) {
      if (entry.signature && last.signature && last.signature === entry.signature) {
        return existing;
      }
      if (
        !entry.signature &&
        last.annualSpend === entry.annualSpend &&
        last.startingPrincipal === entry.startingPrincipal &&
        last.tfsaEtf === entry.tfsaEtf &&
        last.rrspEtf === entry.rrspEtf &&
        last.margEtf === entry.margEtf &&
        last.targetAmount === entry.targetAmount &&
        last.targetEndYear === entry.targetEndYear &&
        last.charityRatioPct === entry.charityRatioPct &&
        last.ageRange === entry.ageRange
      ) {
        return existing;
      }
    }

    const now = new Date();
    const run: SavedOptimizationRun = {
      ...entry,
      id: `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      isoTimestamp: now.toISOString()
    };

    const updated = [run, ...existing].slice(0, this.MAX_RUNS);
    this.persistRuns(updated);
    return updated;
  }

  updateTag(id: string, tag: string): SavedOptimizationRun[] {
    const updated = this.getRuns().map(r => (r.id === id ? { ...r, tag: tag.trim() } : r));
    this.persistRuns(updated);
    return updated;
  }

  deleteRun(id: string): SavedOptimizationRun[] {
    const updated = this.getRuns().filter(r => r.id !== id);
    this.persistRuns(updated);
    if (this.getPinnedBaselineId() === id) {
      this.setPinnedBaselineId(null);
    }
    return updated;
  }

  getPinnedBaselineId(): string | null {
    try {
      return localStorage.getItem(this.PINNED_KEY) || null;
    } catch {
      return null;
    }
  }

  setPinnedBaselineId(id: string | null): void {
    try {
      if (id) localStorage.setItem(this.PINNED_KEY, id);
      else localStorage.removeItem(this.PINNED_KEY);
    } catch {}
  }

  getBestRun(runs: SavedOptimizationRun[]): SavedOptimizationRun | null {
    if (!runs.length) return null;
    return [...runs].sort((a, b) => {
      if (a.passesPrincipalCheck !== b.passesPrincipalCheck) {
        return a.passesPrincipalCheck ? -1 : 1;
      }
      if (Math.abs(b.goalHitPct - a.goalHitPct) > 0.5) {
        return b.goalHitPct - a.goalHitPct;
      }
      return b.legacyTotalP50 - a.legacyTotalP50;
    })[0];
  }

  clearHistory(): void {
    try {
      localStorage.removeItem(this.STORAGE_KEY);
      localStorage.removeItem(this.PINNED_KEY);
    } catch {}
  }

  exportJson(runs: SavedOptimizationRun[]): void {
    const blob = new Blob([JSON.stringify(runs, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `northrunway-sim-log-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  exportCsv(runs: SavedOptimizationRun[]): void {
    const headers = [
      'Timestamp',
      'Tag',
      'Scenario',
      'Strategy',
      'Source',
      'AgeRange',
      'Principal',
      'AnnualSpend',
      'Income',
      'FloorAmt',
      'FloorWorstPct',
      'Features',
      'Mix',
      'CashWedgeYrs',
      'GoingBrokePct',
      'LegacyP50',
      'P10End',
      'MaxDdPct',
      'ExtraGains',
      'TaxesSavedRandom',
      'TaxesSavedNaive',
      'TaxEffDeltaPct',
      'DurationMs'
    ];
    const esc = (v: any) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = runs.map(r => {
      const inp = r.inputs;
      const out = r.outputs;
      const featFlags = inp?.features
        ? Object.entries(inp.features)
            .filter(([, val]) => val === true || (typeof val === 'string' && val !== 'none'))
            .map(([k, val]) => (typeof val === 'string' ? `${k}:${val}` : k))
            .join(';')
        : '';
      return [
        r.isoTimestamp || r.timestamp,
        r.tag || '',
        r.scenarioName || inp?.scenarioName || '',
        r.strategy || inp?.strategy || '',
        out?.source || 'fresh',
        r.ageRange,
        Math.round(r.startingPrincipal || 0),
        Math.round(r.annualSpend || 0),
        Math.round(r.otherIncome || 0),
        Math.round(inp?.safetyFloor?.enabled ? inp.safetyFloor.amount : 0),
        inp?.safetyFloor?.worstPct ?? '',
        featFlags,
        `${r.tfsaEtf}/${r.rrspEtf}/${r.margEtf}`,
        out?.cashWedgeYrs ?? '',
        (out?.goingBrokePct ?? Math.max(0, 100 - (r.successRatePct ?? 100))).toFixed(1),
        Math.round(out?.legacyP50 ?? r.legacyTotalP50 ?? 0),
        Math.round(out?.p10End ?? r.p10Balance ?? 0),
        (out?.maxDdPct ?? 0).toFixed(1),
        Math.round(out?.extraGainsVsStatic ?? 0),
        Math.round(out?.taxesSavedVsRandom ?? 0),
        Math.round(out?.taxesSavedVsStatic ?? 0),
        (out?.taxEffDeltaPct ?? 0).toFixed(2),
        Math.round(out?.durationMs ?? 0)
      ].map(esc).join(',');
    });
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `northrunway-sim-log-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }
}
