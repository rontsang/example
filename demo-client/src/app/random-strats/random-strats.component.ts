import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subscription } from 'rxjs';
import { Chart, registerables } from 'chart.js';
import { SharedDataService } from '../services/SharedDataService';
import { LocalOptimizerService } from '../services/local-optimizer.service';

Chart.register(...registerables);

@Component({
  selector: 'app-random-strats',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './random-strats.component.html',
  styleUrl: './random-strats.component.css'
})
export class RandomStratsComponent implements OnInit, OnDestroy {
  private subscription?: Subscription;
  inputData: any = null;
  chart: any = null;

  // Stats variables
  optimizedLifespan: number = 0;
  worstLifespan: number = 0;
  bestLifespan: number = 0;
  averageLifespan: number = 0;
  optimizerWinRate: number = 0;
  isCalculating: boolean = false;
  tooHighIncome: boolean = false;

  constructor(
    private sharedDataService: SharedDataService,
    private localOptimizerService: LocalOptimizerService
  ) {}

  ngOnInit(): void {
    this.subscription = this.sharedDataService.currentInputData$.subscribe(input => {
      if (input) {
        this.inputData = input;
        this.runSimulation();
      }
    });
  }

  ngOnDestroy(): void {
    if (this.subscription) {
      this.subscription.unsubscribe();
    }
    if (this.chart) {
      this.chart.destroy();
    }
  }

  runSimulation(): void {
    if (!this.inputData) return;

    this.isCalculating = true;

    // Run calculations inside a setTimeout to let the UI display a spinner if needed
    setTimeout(() => {
      // 1. Calculate the optimized strategy first
      const payload = {
        ...this.inputData,
        interestRate: Number(this.inputData.interestRate) / 100
      };
      
      const optEvents = this.localOptimizerService.computeBurndownMinimization(payload);
      if (!optEvents || optEvents.length === 0) {
        this.isCalculating = false;
        return;
      }

      const optSeries = optEvents.map(e => ({
        x: e.year,
        y: e.accountState.accounts.reduce((sum: number, acc: any) => sum + acc.totalValue, 0)
      }));

      const optLifespan = optEvents[optEvents.length - 1].year;
      this.optimizedLifespan = optLifespan;

      // 2. Generate 1000 random strategies
      const randomRuns: any[][] = [];
      const lifespans: number[] = [];

      for (let i = 0; i < 1000; i++) {
        const randomEvents = this.localOptimizerService.runRandomSimulation(payload);
        if (randomEvents && randomEvents.length > 0) {
          const series = randomEvents.map(e => ({
            x: e.year,
            y: e.accountState.accounts.reduce((sum: number, acc: any) => sum + acc.totalValue, 0)
          }));
          randomRuns.push(series);
          lifespans.push(randomEvents[randomEvents.length - 1].year);
        }
      }

      if (lifespans.length === 0) {
        this.isCalculating = false;
        return;
      }
      
      this.tooHighIncome = false;
      if (lifespans.length >= 50) {
        const first50 = lifespans.slice(0, 50);
        if (first50.every(l => l === first50[0])) {
          this.tooHighIncome = true;
        }
      }

      // 3. Compute stats
      this.worstLifespan = Math.min(...lifespans);
      this.bestLifespan = Math.max(...lifespans);
      const totalLifespan = lifespans.reduce((a, b) => a + b, 0);
      this.averageLifespan = totalLifespan / lifespans.length;

      // 4. Render Chart
      this.renderChart(optLifespan, lifespans);
      this.isCalculating = false;
    }, 50);
  }

  private renderChart(optLifespan: number, lifespans: number[]): void {
    if (this.chart) {
      this.chart.destroy();
    }

    // Round everything to the nearest month to ensure histogram bins align perfectly with the formatted text
    const roundToMonth = (val: number) => Math.round(val * 12) / 12;
    lifespans = lifespans.map(roundToMonth);
    optLifespan = roundToMonth(optLifespan);

    const rawMin = Math.min(...lifespans, optLifespan);
    const rawMax = Math.max(...lifespans, optLifespan);

    const range = rawMax - rawMin;
    const niceBinSizes = [1/12, 2/12, 3/12, 6/12, 1, 2, 3, 5, 10, 20, 25, 50, 100];
    let binSize = 1/12;
    for (const size of niceBinSizes) {
      if (range === 0 || range / size <= 25) {
        binSize = size;
        break;
      }
    }
    
    // Remove dead space on right and left side: Start bins exactly at the lowest boundary
    const minYear = Math.floor((rawMin + 1e-9) / binSize) * binSize;
    const maxYear = Math.ceil((rawMax - 1e-9) / binSize) * binSize;

    const bins: number[] = [];
    const counts: number[] = [];
    // We use a small epsilon to avoid floating point precision issues in the loop
    for (let v = minYear; v <= maxYear + (binSize / 2); v += binSize) {
      bins.push(v);
      counts.push(0);
    }

    lifespans.forEach(l => {
      let binIdx = Math.floor((l - minYear) / binSize + 1e-9);
      if (binIdx >= counts.length) binIdx = counts.length - 1;
      if (binIdx < 0) binIdx = 0;
      counts[binIdx]++;
    });

    const labels = bins.map(b => this.formatYearDecToMonths(b));

    let optBinIdx = Math.floor((optLifespan - minYear) / binSize + 1e-9);
    if (optBinIdx >= counts.length) optBinIdx = counts.length - 1;
    if (optBinIdx < 0) optBinIdx = 0;

    const maxCount = Math.max(...counts);
    // Calculate a nice round max value for the Y axis
    let yMax = maxCount;
    if (maxCount < 10) yMax = 10;
    else if (maxCount < 50) yMax = Math.ceil(maxCount / 10) * 10;
    else if (maxCount < 100) yMax = Math.ceil(maxCount / 20) * 20;
    else yMax = Math.ceil(maxCount / 50) * 50;
    
    // If the max count perfectly hits yMax, add a buffer so there's headroom
    if (yMax - maxCount < yMax * 0.05) yMax += (yMax >= 50 ? 50 : 10);

    const chartData = counts.map(c => c === 0 ? null : c);
    const optCounts = new Array(bins.length).fill(null);

    const datasets: any[] = [
      {
        label: 'Random Strategies',
        data: chartData,
        backgroundColor: 'rgba(54, 162, 235, 0.5)',
        borderColor: 'rgba(54, 162, 235, 1)',
        borderWidth: 1,
        barPercentage: 1.0,
        categoryPercentage: 1.0
      },
      {
        label: 'Optimized Strategy',
        data: optCounts,
        backgroundColor: '#2ecc71',
        borderColor: '#2ecc71',
        borderWidth: 0,
      }
    ];

    const optLinePlugin = {
      id: 'optLinePlugin',
      afterDatasetsDraw: (chart: any) => {
        const ctx = chart.ctx;
        const meta = chart.getDatasetMeta(0);
        let bar = meta.data[optBinIdx];
        if (bar) {
          const rightEdge = bar.x + bar.width / 2;
          const yAxis = chart.scales.y;
          const yTop = yAxis.getPixelForValue(yMax);
          const yBottom = yAxis.bottom;
          
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(rightEdge, yBottom);
          ctx.lineTo(rightEdge, yTop);
          ctx.lineWidth = 3;
          ctx.strokeStyle = '#2ecc71';
          ctx.stroke();
          ctx.restore();
        }
      }
    };

    this.chart = new Chart('RandomStratsChart', {
      type: 'bar',
      data: {
        labels: labels,
        datasets: datasets
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: {
          intersect: false,
          mode: 'index'
        },
        scales: {
          x: {
            grid: {
              color: 'rgba(255, 255, 255, 0.05)'
            },
            ticks: {
              color: '#a0aec0',
              font: {
                family: 'Roboto Mono, monospace',
                size: 10
              },
              autoSkip: false,
              maxRotation: 45,
              minRotation: 45
            }
          },
          y: {
            beginAtZero: true,
            max: yMax,
            grid: {
              color: 'rgba(255, 255, 255, 0.05)'
            },
            title: {
              display: true,
              text: 'Frequency',
              color: '#a0aec0'
            },
            ticks: {
              color: '#a0aec0',
              font: {
                family: 'Roboto Mono, monospace'
              }
            }
          }
        },
        plugins: {
          legend: {
            labels: {
              color: '#e2e8f0',
              font: {
                family: 'Inter, sans-serif',
                size: 13
              }
            }
          },
          tooltip: {
            enabled: true,
            filter: function(tooltipItem: any) {
              return tooltipItem.datasetIndex === 0;
            },
            callbacks: {
              title: function(context: any) {
                return `Year ${context[0].label}`;
              },
              label: function(context: any) {
                return `${context.parsed.y} simulations`;
              },
              afterBody: function(context: any) {
                const idx = context[0]?.dataIndex ?? -1;
                if (idx > optBinIdx) {
                  return [
                    '',
                    'Why is this bar past the green Optimized line?',
                    '• Grid resolution: the optimizer searches a discrete shrinking',
                    '  grid, while 1,000 random draws sample continuous ratios.',
                    '• Tax solver tolerance: reverse-tax inversion stops within ±$50/yr,',
                    '  which can shift depletion by ~1–4 weeks over 40+ years.',
                    '• Bin rounding: values a few days apart can fall in adjacent bins.'
                  ];
                }
                return [];
              }
            }
          }
        }
      },
      plugins: [optLinePlugin]
    });
  }

  formatYearDecToMonths(yearDec: number): string {
    if (yearDec >= 100.0) {
      return '100+ Years';
    }
    const years = Math.floor(yearDec);
    const months = Math.round((yearDec - years) * 12);
    if (months === 0) {
      return `${years} Years`;
    }
    if (months === 12) {
      return `${years + 1} Years`;
    }
    return `${years} Yrs, ${months} Mos`;
  }
}
