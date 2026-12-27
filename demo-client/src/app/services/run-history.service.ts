import { Injectable } from '@angular/core';

export interface SavedOptimizationRun {
  id: string;
  timestamp: string;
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
  // Saved raw inputs so user can restore any historical run in 1 click
  snapshotInputs: any;
}

@Injectable({
  providedIn: 'root'
})
export class RunHistoryService {
  private readonly STORAGE_KEY = 'northrunway_run_history_v1';
  private readonly MAX_RUNS = 100;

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

  saveRun(entry: Omit<SavedOptimizationRun, 'id' | 'timestamp'>): SavedOptimizationRun[] {
    const existing = this.getRuns();
    // Deduplicate identical back-to-back runs so reloads don't spam the log
    const last = existing[0];
    if (
      last &&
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

    const run: SavedOptimizationRun = {
      ...entry,
      id: `run_${Date.now()}`,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    const updated = [run, ...existing].slice(0, this.MAX_RUNS);
    try {
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(updated));
    } catch (e) {
      console.error('Failed to persist run history:', e);
    }
    return updated;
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
    } catch {}
  }

  exportJson(runs: SavedOptimizationRun[]): void {
    const blob = new Blob([JSON.stringify(runs, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `northrunway-runs-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }
}
