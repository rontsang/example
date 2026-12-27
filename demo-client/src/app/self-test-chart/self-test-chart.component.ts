import {Component, Input} from '@angular/core';
import {Chart} from "chart.js";
import {AccountService} from "../services/AccountService";
import {SharedDataService} from "../services/SharedDataService";
import {WithdrawalStrategy} from "../optimal-strategy-widget/optimal-strategy-widget.component";
import {CurrencyPipe, DecimalPipe, NgForOf, CommonModule} from "@angular/common";
import {SharedService} from "../services/SharedService";
import {Subscription} from "rxjs";
import {Usertestinput} from "../userTestInput/usertestinput";
import {FormControl} from "@angular/forms";
import { getChartOptions } from '../chart/chart-options';
import { LocalOptimizerService } from '../services/local-optimizer.service';

@Component({
  selector: 'app-chart-self-test',
  standalone: true,
  imports: [
    CurrencyPipe,
    DecimalPipe,
    NgForOf,
    CommonModule,
    Usertestinput
  ],
  templateUrl: './self-test-chart.component.html',
  styleUrl: './self-test-chart.component.css'
})
export class SelfTestChartComponent {

  data: ChartData[] = [];
  stagesData: ChartData[][] = [];
  rawStagesData: any[][] = [];

  strategies: WithdrawalStrategy[] = [];
  summaries: Summary[] = [];
  tooHighIncome: boolean = false;
  warning: boolean = false; //duplicate
  totalTaxableIncome: number = 0;
  subscription?: Subscription;

  @Input() states: State[] = [];
  stage = 1;
  initialInputData: any = null;

  optimizedRawData: any[] = [];
  optimizedYears: number = 0;

  initState: State = {
    income: 0,
    interestRate: 0,
    margAmountCapitalGain: 0,
    margAmountPrincipal: 0,
    province: null,
    tfsaAmount: 0,
    rrspAmount: 0,
    startingYear: 0,
    endingYear: 0
  };

  constructor(
    private accountService: AccountService,
    private sharedDataService: SharedDataService,
    private sharedService: SharedService,
    private localOptimizerService: LocalOptimizerService
  ) {}

  handleDataFromChild(state: State) {
    console.log('Received data from child:', state);
    state.province = this.initState.province;
    state.interestRate = this.initState.interestRate;

    // Check how many active accounts remain in the state we just received
    let activeCount = 0;
    if (state.tfsaAmount !== undefined && state.tfsaAmount >= 100) activeCount++;
    if (state.rrspAmount !== undefined && state.rrspAmount >= 100) activeCount++;
    const margVal = (state.margAmountPrincipal || 0) + (state.margAmountCapitalGain || 0);
    if (margVal >= 100) activeCount++;

    if (activeCount === 1) {
      // System calculates Phase 3 automatically based on last remaining account
      state.tfsaPercent = (state.tfsaAmount !== undefined && state.tfsaAmount >= 100) ? 100 : 0;
      state.rrspPercent = (state.rrspAmount !== undefined && state.rrspAmount >= 100) ? 100 : 0;
      state.margPercent = (margVal >= 100) ? 100 : 0;

      // Push Phase 3 start state to states
      this.states.push(state);
      this.stage++;

      // Construct payload for the final phase
      const payload = {
        tfsaAmount: state.tfsaAmount || 0,
        rrspAmount: state.rrspAmount || 0,
        margAmountPrincipal: state.margAmountPrincipal || 0,
        margAmountCapitalGain: state.margAmountCapitalGain || 0,
        income: state.income || 0,
        interestRate: this.initialInputData ? this.initialInputData.interestRate : 0,
        province: state.province,
        startingYear: state.startingYear || 0,
        usePercentages: true,
        tfsaPercent: state.tfsaPercent,
        rrspPercent: state.rrspPercent,
        margPercent: state.margPercent,
        amountPerYear: this.initialInputData ? this.initialInputData.amountPerYear : 0,
        dividendYield: this.initialInputData ? this.initialInputData.dividendYield : 0,
        inflationRate: this.initialInputData ? this.initialInputData.inflationRate : 0
      };

      // Run simulation for phase 3:
      const payloadSim = {
        ...payload,
        interestRate: Number(payload.interestRate) / 100
      };
      const data = this.localOptimizerService.computeBurndownSimulation(payloadSim);
      if (data) {
        console.log("auto phase calculation returned data:", data);
        this.rawStagesData.push(data);
        this.stagesData.push(data);
        
        const allStages = this.getAllStagesData();
        this.data = this.transformDataForChart(allStages);
        
        this.tooHighIncome = false;
        if (this.chart == null) {
          this.createChart(this.data);
        } else {
          this.updateChart(data);
        }

        // Final state after phase 3
        const endState = data[data.length - 1];
        const finalEndingState: State = {
          tfsaAmount: 0,
          rrspAmount: 0,
          margAmountPrincipal: 0,
          margAmountCapitalGain: 0,
          income: endState.accountState.income,
          interestRate: endState.accountState.interestRate * 100,
          province: endState.accountState.province,
          startingYear: endState.year
        };
        endState.accountState.accounts.forEach((account: any) => {
          switch (account.accountName) {
            case "TFSA":
              finalEndingState.tfsaAmount = account.principalAmount;
              break;
            case "RRSP":
              finalEndingState.rrspAmount = account.principalAmount;
              break;
            case "MARG":
              finalEndingState.margAmountPrincipal = account.totalValue ?? (account.principalAmount + (account.capitalGainAmount ?? 0));
              finalEndingState.margAmountCapitalGain = account.capitalGainAmount ?? 0;
              break;
          }
        });
        
        // Push final state so the UI registers depletion and hides active input
        this.states.push(finalEndingState);
        this.stage++;
      }
    } else {
      // Normal flow: push state to states so the user can configure the next phase
      this.states.push(state);
      this.stage++;
    }
  }

  get customYears(): number {
    const flat = this.getAllStagesData();
    if (!flat || flat.length === 0) return 0;
    return flat[flat.length - 1].year;
  }

  formatYearDecToMonths(year: number): string {
    const isNegative = year < 0;
    const absYear = Math.abs(year);
    const years = Math.floor(absYear);
    const fractional = absYear - years;
    const months = Math.round(fractional * 12);
    
    let text = '';
    if (months === 0) {
      text = `${years} years`;
    } else if (months === 12) {
      text = `${years + 1} years`;
    } else {
      text = `${years} yr, ${months} mo`;
    }
    return isNegative ? `-${text}` : text;
  }

  isFullyDepleted(): boolean {
    const flat = this.getAllStagesData();
    if (!flat || flat.length === 0) return false;
    const lastEvent = flat[flat.length - 1];
    return lastEvent.accountState.accounts.every((acc: any) => acc.totalValue < 100);
  }

  getAllStagesData(): any[] {
    return this.stagesData.flat();
  }

  hasBalances(state: State): boolean {
    const tfsaVal = state.tfsaAmount || 0;
    const rrspVal = state.rrspAmount || 0;
    const margVal = (state.margAmountPrincipal || 0) + (state.margAmountCapitalGain || 0);
    return (tfsaVal + rrspVal + margVal) >= 100;
  }

  getPhaseDuration(index: number): string {
    const currentState = this.states[index];
    const nextState = this.states[index + 1];
    if (!currentState || !nextState) return '';
    const diff = nextState.startingYear! - currentState.startingYear!;
    return this.formatYearDecToMonths(diff);
  }

  ngOnInit(): void {
    this.sharedDataService.chartData$.subscribe((data) => {
      if (data && data.length > 0) {
        this.optimizedRawData = data;
        this.optimizedYears = data[data.length - 1].year;
        if (this.stagesData.length > 0 && this.chart) {
          const allStages = this.getAllStagesData();
          this.data = this.transformDataForChart(allStages);
          this.chart.data.datasets = this.mapDatasets(this.data);
          this.chart.update();
        }
      }
    });

    this.subscription = this.sharedDataService.currentInputData$.subscribe((data) => {
      console.log("GOT HERE 3: ", this.data);
      this.initialInputData = data;
      this.initState.tfsaAmount = data.tfsaAmount;
      this.initState.rrspAmount = data.rrspAmount;
      this.initState.income = data.income;
      this.initState.margAmountPrincipal = data.margAmountPrincipal;
      this.initState.margAmountCapitalGain = data.margAmountCapitalGain;
      this.initState.interestRate = data.interestRate;
      this.initState.province = data.province;
      console.log("User test data received 3: ", this.data);
      console.log("USER TEST FORM 3: ", this.initState);

      // Reset stages when initial inputs change
      this.states = [this.initState];
      this.stage = 1;
      this.stagesData = [];
      this.rawStagesData = [];
      this.data = [];
      if (this.chart) {
        this.chart.data.datasets = [];
        this.chart.update();
      }
      this.tooHighIncome = false;
    });

    this.subscription  = this.sharedDataService.currentInputData2$.subscribe((data) => {
      this.data = data; // Data received from sibling1
      console.log("User test data received 123: ", data);
    });

    this.sharedDataService.chartStage$.subscribe(data => {
    });

    this.sharedDataService.chartData2$.subscribe(data => {
      console.log("Received new data from the shared data service:", data);

      if (data == null) {
        this.sharedService.notifyUserUpdateNeeded(true);

        if (this.chart) {
          this.chart.data.datasets = [];
          this.chart.update();
        }
        this.tooHighIncome = true;
        return;
      }

      this.rawStagesData.push(data);
      this.stagesData.push(data);
      console.log("STAGES DATA: ", this.stagesData);
      
      const allStages = this.getAllStagesData();
      this.data = this.transformDataForChart(allStages);
      console.log("DATA: ", this.data);

      this.sharedService.notifyUserUpdateNeeded(false);
      this.tooHighIncome = false;

      if(this.chart == null){
        this.createChart(this.data);
      } else {
        this.updateChart(data);
      }
    });
  }

  updateChart(data: any[]): void {
    if (this.chart) {
      const allStages = this.getAllStagesData();
      this.data = this.transformDataForChart(allStages);
      console.log("updating chart with new data", this.data);
      
      let customMaxYear = 0;
      allStages.forEach(item => {
        if (item.year > customMaxYear) {
          customMaxYear = item.year;
        }
      });
      this.chart.lifespan = customMaxYear;
      
      let maxYear = Math.ceil(Math.max(customMaxYear, this.optimizedYears) || 20);

      if (this.chart.options.plugins && this.chart.options.plugins.zoom) {
        this.chart.options.plugins.zoom.limits = {
          x: {
            min: 0,
            max: maxYear,
            minRange: 1
          }
        };
      }
      if (this.chart.options.scales && this.chart.options.scales['x']) {
        this.chart.options.scales['x'].min = 0;
        this.chart.options.scales['x'].max = maxYear;
      }

      this.chart.data.datasets = this.mapDatasets(this.data);

      this.chart.update();
      if (this.chart.resetZoom) {
        this.chart.resetZoom();
      }
    }
  }

  private transformDataForChart(rawData: any[]): any[] {
    const chartData: ChartData[] = [];
    const filteredData = rawData.filter((result, index) => {
      const isIntegerYear = Math.abs(result.year - Math.round(result.year)) < 1e-6;
      const isLastItem = index === rawData.length - 1;
      return isIntegerYear || isLastItem;
    });

    filteredData.forEach(result => {
      let totalValue = 0;
      result.accountState.accounts.forEach((account: any) => {
        let accountName = account.accountName;
        if (accountName === 'MARG') {
          accountName = 'NON-REG';
        }
        let accountData = chartData.find(d => d.name === accountName);
        if (!accountData) {
          accountData = { name: accountName, series: [] };
          chartData.push(accountData);
        }
        const roundedYear = Math.round(result.year * 100) / 100;
        accountData.series.push({ name: `${roundedYear}`, value: account.totalValue });
        totalValue += account.totalValue;
      });

      let totalData = chartData.find(d => d.name === 'TOTAL');
      if (!totalData) {
        totalData = { name: 'TOTAL', series: [] };
        chartData.push(totalData);
      }
      const roundedYear = Math.round(result.year * 100) / 100;
      totalData.series.push({ name: `${roundedYear}`, value: totalValue });
    });

    // Append optimized total line
    if (this.optimizedRawData && this.optimizedRawData.length > 0) {
      const filteredOpt = this.optimizedRawData.filter((result, index) => {
        const isIntegerYear = Math.abs(result.year - Math.round(result.year)) < 1e-6;
        const isLastItem = index === this.optimizedRawData.length - 1;
        return isIntegerYear || isLastItem;
      });

      let optTotalData = chartData.find(d => d.name === 'OPTIMIZED TOTAL');
      if (!optTotalData) {
        optTotalData = { name: 'OPTIMIZED TOTAL', series: [] };
        chartData.push(optTotalData);
      }
      
      filteredOpt.forEach(result => {
        let optTotalValue = 0;
        result.accountState.accounts.forEach((account: any) => {
          optTotalValue += account.totalValue;
        });
        const roundedYear = Math.round(result.year * 100) / 100;
        optTotalData!.series.push({ name: `${roundedYear}`, value: optTotalValue });
      });
    }

    return chartData;
  }

  public chart: any;

  createChart(chartData: any[]): void {
    let customMaxYear = 0;
    chartData.forEach(dataset => {
      if (dataset.name !== 'OPTIMIZED TOTAL') {
        dataset.series.forEach((s: any) => {
          const y = Number(s.name);
          if (y > customMaxYear) {
            customMaxYear = y;
          }
        });
      }
    });
    let maxYear = Math.ceil(Math.max(customMaxYear, this.optimizedYears) || 20);

    const options = getChartOptions((year) => {
      const flatData = this.rawStagesData.flat();
      if (!flatData || flatData.length === 0) return null;
      const item = flatData.find(d => Math.round(d.year * 100) === Math.round(year * 100))
                || flatData.find(d => Math.abs(d.year - year) < 0.05);
      if (!item) return null;

      const income = item.accountState.income || 0;
      const totalWithdrawn = item.preTaxAmounts ? item.preTaxAmounts.reduce((sum: number, val: number) => sum + val, 0) : 0;
      const taxableWithdrawals = item.taxableAmount ? item.taxableAmount.reduce((sum: number, val: number) => sum + val, 0) : 0;
      const totalTaxable = income + taxableWithdrawals;
      const provinceName = item.accountState.province || "Ontario";
      const taxesOwed = this.localOptimizerService.calculateTaxesOwed(totalTaxable, provinceName);
      const totalAfterTax = totalWithdrawn + income - taxesOwed;

      return {
        effectiveIncome: totalWithdrawn + income,
        taxesOwed: taxesOwed,
        totalWithdrawn: totalWithdrawn,
        totalAfterTax: totalAfterTax
      };
    });
    if (options.plugins && options.plugins.zoom) {
      options.plugins.zoom.limits = {
        x: {
          min: 0,
          max: maxYear,
          minRange: 1
        }
      };
    }
    if (options.scales && options.scales['x']) {
      options.scales['x'].min = 0;
      options.scales['x'].max = maxYear;
    }

    this.chart = new Chart("SelfTestChart", {
      type: 'line',
      data: {
        datasets: this.mapDatasets(chartData)
      },
      options: options,
    });
    this.chart.lifespan = customMaxYear;
  }

  private greyOutChart() {
    if (this.chart) {
      this.chart.data.datasets = [];
      this.chart.update();
    }
  }

  private mapDatasets(chartData: ChartData[]) {
    const mapped = chartData.map((dataset: ChartData) => {
      const name = (dataset.name || '').trim().toUpperCase();
      let color = '#ffffff';
      let isTotal = false;
      let isOptTotal = false;

      if (name === 'TFSA') {
        color = '#ff6384';
      } else if (name === 'RRSP') {
        color = '#36a2eb';
      } else if (name === 'NON-REG' || name === 'MARG') {
        color = '#ffce56';
      } else if (name === 'TOTAL') {
        color = '#2ecc71';
        isTotal = true;
      } else if (name === 'OPTIMIZED TOTAL') {
        color = '#e67e22';
        isOptTotal = true;
      }

      const ds = {
        label: dataset.name,
        data: dataset.series.map((seriesItem: SeriesItem) => ({
          x: Number(seriesItem.name),
          y: seriesItem.value
        })),
        fill: false,
        borderColor: color,
        backgroundColor: color,
        pointBackgroundColor: color,
        pointHoverBackgroundColor: color,
        pointBorderColor: color,
        pointHoverBorderColor: color,
        borderWidth: isTotal || isOptTotal ? 3 : 2,
        borderDash: isOptTotal ? [6, 4] : [],
        pointRadius: 0,
        pointHoverRadius: isTotal || isOptTotal ? 9 : 6,
        pointBorderWidth: 0,
        pointHoverBorderWidth: 0
      };

      return ds;
    });

    return mapped;
  }

  private restoreChart() {
    if (this.chart) {
      this.chart.data.datasets = this.mapDatasets(this.data);
      this.chart.update();
    }
  }
}

interface Account {
  accountName: string;
  totalValue: number;
}

interface AccountState {
  accountsList: string[];
  income: number;
  accounts: Account[];
  province?: string;
}

interface RawDataItem {
  year: number;
  accountState: AccountState;
  taxAmounts: number[];
  preTaxAmounts: number[];
  taxableAmount: number[];
}

interface ChartData {
  name: string;
  series: { name: string; value: number }[];
}

interface SeriesItem {
  name: string;
  value: number;
}

interface WithdrawalDetail {
  amount: number;
  accountName: string;
  taxableAmount: number;
}

interface Summary {
  startYear: number;
  endYear: number;
  income: number;
  withdrawals: WithdrawalDetail[];
  accNames: string[];
}

interface State {
  tfsaAmount?: number;
  rrspAmount?: number;
  income?: number;
  margAmountPrincipal?: number;
  margAmountCapitalGain?: number;
  interestRate?: number;
  province?: string | null;
  startingYear?: number;
  endingYear?: number;
  tfsaPercent?: number;
  rrspPercent?: number;
  margPercent?: number;
}
