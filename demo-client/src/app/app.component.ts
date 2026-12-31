import { Component, OnInit, HostListener } from '@angular/core';
import { HelloService } from './services/HelloService';
import { DataService } from './data.service';
import { LineChartComponent } from './line-chart/line-chart.component';
import { ChartComponent} from "./chart/chart.component";
import {Subscription} from "rxjs";
import { SharedService } from './services/SharedService';
import { ScenarioService, ScenarioRecord } from './services/scenario.service';

@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss'],
})

export class AppComponent implements OnInit {

  content?: string;
  errorMessage?: string;
  sub?: Subscription;
  currentValue = 50;


  activeMobileView: 'input' | 'output' = 'input';
  currentView: string = 'rl-optimizer';
  themeMenuOpen = false;
  settingsMenuOpen = false;
  scenarioMenuOpen = false;
  private scenarioHoverTimer: any = null;
  scenarios: ScenarioRecord[] = [];
  activeScenarioId = '';
  editingScenarioId: string | null = null;
  editingScenarioName = '';
  newScenarioName = '';
  adjustForInflation = true;
  outputStrategy: 'rl' | 'mpc' | 'deterministic' | 'all' | 'self' = 'rl';
  activeThemeId = 'nord';
  readonly themes: { id: string; name: string; bg: string; card: string; accent: string; light?: boolean }[] = [
    { id: 'default', name: 'Default Charcoal', bg: '#161512', card: '#1e1c18', accent: '#3b82f6' },
    { id: 'midnight', name: 'Midnight Bloomberg', bg: '#0b1120', card: '#131c31', accent: '#38bdf8' },
    { id: 'nord', name: 'Nordic Frost', bg: '#212630', card: '#2c3240', accent: '#88c0d0' },
    { id: 'forest', name: 'Forest Wealth', bg: '#0f1a14', card: '#16261d', accent: '#34d399' },
    { id: 'espresso', name: 'Espresso Gold', bg: '#17120e', card: '#231b15', accent: '#eab308' },
    { id: 'tokyo', name: 'Tokyo Night', bg: '#131524', card: '#1b1e33', accent: '#7aa2f7' },
    { id: 'mono', name: 'OLED Monochrome', bg: '#09090b', card: '#141417', accent: '#e4e4e7' },
    { id: 'crimson', name: 'Crimson Quant', bg: '#181012', card: '#24171a', accent: '#f43f5e' },
    { id: 'amethyst', name: 'Royal Amethyst', bg: '#14101f', card: '#1e182e', accent: '#a78bfa' },
    { id: 'paper', name: 'Paper Light (WSJ)', bg: '#f5f2eb', card: '#ffffff', accent: '#1d4ed8', light: true },
    { id: 'swiss', name: 'Swiss Clean Light', bg: '#f1f5f9', card: '#ffffff', accent: '#0d9488', light: true }
  ];

  private lastPixelRatio = window.devicePixelRatio;

  @HostListener('window:resize', ['$event'])
  onWindowResize() {
    if (window.devicePixelRatio !== this.lastPixelRatio) {
      this.lastPixelRatio = window.devicePixelRatio;
      window.location.reload();
    }
  }

  constructor(
    private helloService: HelloService,
    private sharedService: SharedService,
    public scenarioService: ScenarioService
  ) {
    this.refreshScenarios();
  }

  switchToInputView() {
    this.activeMobileView = 'input';
  }

  openModelComparisons() {
    this.sharedService.setCurrentView('model-comparisons');
    this.activeMobileView = 'output';
    this.settingsMenuOpen = false;
  }

  openSelfTest() {
    this.sharedService.setCurrentView('test');
    this.activeMobileView = 'output';
  }

  openOptimizerHome() {
    this.sharedService.setCurrentView('rl-optimizer');
  }

  get activeThemeObj() {
    return this.themes.find(x => x.id === this.activeThemeId) || this.themes[0];
  }

  onOutputStrategyChange(mode: 'rl' | 'mpc' | 'deterministic' | 'all' | 'self'): void {
    this.outputStrategy = mode;
    this.sharedService.setOutputStrategy(mode);
    if (mode === 'self') {
      this.sharedService.setCurrentView('test');
    } else if (this.currentView === 'test') {
      this.sharedService.setCurrentView('rl-optimizer');
    }
  }

  toggleInflationAdjust(): void {
    const next = this.adjustForInflation ? 'nominal' : 'real';
    this.adjustForInflation = next === 'real';
    this.sharedService.setDollarMode(next);
  }

  get activeScenarioName(): string {
    return this.scenarios.find(s => s.id === this.activeScenarioId)?.name || 'Default Setup';
  }

  refreshScenarios(): void {
    this.scenarios = this.scenarioService.getScenarios();
    this.activeScenarioId = this.scenarioService.getActiveId();
  }

  openScenarioMenuOnHover(): void {
    if (this.scenarioHoverTimer) { clearTimeout(this.scenarioHoverTimer); this.scenarioHoverTimer = null; }
    this.scenarioMenuOpen = true;
    this.settingsMenuOpen = false;
  }

  scheduleCloseScenarioMenu(): void {
    if (this.editingScenarioId) return;
    if (this.scenarioHoverTimer) clearTimeout(this.scenarioHoverTimer);
    this.scenarioHoverTimer = setTimeout(() => {
      if (!this.editingScenarioId) this.scenarioMenuOpen = false;
      this.scenarioHoverTimer = null;
    }, 180);
  }

  toggleScenarioMenu(event?: Event): void {
    if (event) event.stopPropagation();
    this.scenarioMenuOpen = !this.scenarioMenuOpen;
    if (this.scenarioMenuOpen) this.settingsMenuOpen = false;
  }

  selectScenario(id: string): void {
    if (this.editingScenarioId === id) return;
    this.scenarioMenuOpen = false;
    this.scenarioService.switchTo(id);
  }

  createNewScenario(): void {
    const name = this.newScenarioName.trim() || `Setup ${this.scenarios.length + 1}`;
    this.newScenarioName = '';
    this.scenarioMenuOpen = false;
    this.scenarioService.createNew(name);
  }

  duplicateScenario(id: string, event?: Event): void {
    if (event) event.stopPropagation();
    this.scenarioMenuOpen = false;
    this.scenarioService.duplicate(id);
  }

  startRenameScenario(scn: ScenarioRecord, event?: Event): void {
    if (event) event.stopPropagation();
    this.editingScenarioId = scn.id;
    this.editingScenarioName = scn.name;
  }

  commitRenameScenario(id: string, event?: Event): void {
    if (event) event.stopPropagation();
    this.scenarioService.rename(id, this.editingScenarioName);
    this.editingScenarioId = null;
    this.refreshScenarios();
  }

  deleteScenario(id: string, event?: Event): void {
    if (event) event.stopPropagation();
    this.scenarioService.delete(id);
    this.refreshScenarios();
  }

  @HostListener('document:click')
  onDocumentClick(): void {
    this.scenarioMenuOpen = false;
  }

  toggleSettingsMenu(): void {
    this.settingsMenuOpen = !this.settingsMenuOpen;
  }

  toggleThemeMenu(): void {
    this.themeMenuOpen = !this.themeMenuOpen;
  }

  setTheme(id: string): void {
    this.activeThemeId = id;
    if (id === 'default') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', id);
    }
    try { localStorage.setItem('northrunway_theme_v1', id); } catch {}
    this.themeMenuOpen = false;
  }

  cycleTheme(delta: number): void {
    const idx = this.themes.findIndex(x => x.id === this.activeThemeId);
    const next = (idx + delta + this.themes.length) % this.themes.length;
    this.setTheme(this.themes[next].id);
  }


  ngOnInit(): void {
    try {
      const savedTheme = localStorage.getItem('northrunway_theme_v1');
      if (savedTheme && this.themes.some(x => x.id === savedTheme)) {
        this.setTheme(savedTheme);
      } else {
        this.setTheme('nord');
      }
    } catch {
      this.setTheme('nord');
    }
    this.sub = this.helloService.getServerMessage().subscribe({
      next: data => {
        this.content = data;
        console.log(data);
      },
      error: err => {
        this.errorMessage = err;
        if (err.error) {
          try {
            const res = JSON.parse(err.error);
            this.content = res.message;
          } catch {
            this.content = `Error with status: ${err.status} - ${err.statusText}`;
          }
        } else {
          this.content = `Error with status: ${err.status}`;
        }
      }
    });

    this.sharedService.outputStrategy$.subscribe(s => {
      this.outputStrategy = s;
    });
    this.sharedService.dollarMode$.subscribe(m => {
      this.adjustForInflation = m === 'real';
    });

    this.sharedService.currentView$.subscribe(v => {
      this.currentView = v;
    });

    this.sharedService.calculateTriggered$.subscribe(triggered => {
      if (triggered) {
        this.activeMobileView = 'output';
      }
    });
  }



  ngOnDestroy(): void {
    if (this.sub instanceof Subscription) {
      this.sub.unsubscribe();
    }
  }
}
