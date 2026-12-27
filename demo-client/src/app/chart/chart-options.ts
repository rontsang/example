import { Chart, ChartOptions } from 'chart.js';
import zoomPlugin from 'chartjs-plugin-zoom';

const legendMarginPlugin = {
  id: 'legendMargin',
  beforeUpdate(chart: any) {
    const legend = chart.legend;
    if (legend) {
      if (!legend._fitOverridden) {
        legend._fitOverridden = true;
        const originalFit = legend.fit;
        legend.fit = function(this: any) {
          originalFit.bind(this)();
          this.height += 25; // Reclaim 25px of vertical spacing below the legend items
        };
      }
    }
  },
  afterDraw(chart: any) {
    const legend = chart.legend;
    if (legend && chart.scales && chart.scales.x) {
      if (chart.lifespan !== undefined) {
        const lifespan = chart.lifespan;
        if (lifespan > 0) {
          const ctx = chart.ctx;
          ctx.save();
          ctx.font = '13px sans-serif';
          ctx.fillStyle = '#ffffff'; // Matches legend text color
          ctx.textBaseline = 'middle';
          
          let lifespanText = '';
          if (lifespan >= 100) {
            lifespanText = '100+ years';
          } else {
            const years = Math.floor(lifespan);
            const fractional = lifespan - years;
            const months = Math.round(fractional * 12);
            if (months === 0) {
              lifespanText = `${years} years`;
            } else if (months === 12) {
              lifespanText = `${years + 1} years`;
            } else {
              lifespanText = `${years} yr, ${months} mo`;
            }
          }
          const text = `Portfolio lasts: ${lifespanText}`;
          
          let x = chart.width - 20;
          let y = legend.top + (legend.height - 25) / 2;
          
          if (chart.width < 480) {
            ctx.textAlign = 'center';
            x = chart.width / 2;
            y = legend.bottom - 10;
          } else {
            ctx.textAlign = 'right';
          }
          
          ctx.fillText(text, x, y);
          ctx.restore();
        }
      }
    }
  }
};


const hoverLinePlugin = {
  id: 'hoverLine',
  beforeDraw(chart: any) {
    const activeElements = chart.getActiveElements();
    if (activeElements && activeElements.length) {
      const activePoint = activeElements[0];
      const datasetIndex = activePoint.datasetIndex;
      const index = activePoint.index;
      const dataset = chart.data.datasets[datasetIndex];
      const dataPoint: any = dataset.data[index];
      if (dataPoint) {
        const xVal = dataPoint.x !== undefined ? dataPoint.x : dataPoint;
        const hoveredX = Number(xVal);
        const scale = chart.scales.x;
        if (scale && scale._labelItems) {
          for (const item of scale._labelItems) {
            const tickVal = item.value;
            if (tickVal !== undefined && Math.abs(tickVal - hoveredX) < 1.5) {
              item.label = ''; // Hide the overlapped label
            }
          }
        }
      }
    }
  },
  afterDraw(chart: any) {
    if (chart?.canvas?.id !== 'MyChart') return;
    const activeElements = chart.getActiveElements();
    if (activeElements && activeElements.length) {
      const activePoint = activeElements[0];
      const ctx = chart.ctx;
      let x = activePoint.element?.x;
      if (x === undefined) {
        const meta = chart.getDatasetMeta(activePoint.datasetIndex);
        if (meta && meta.data && meta.data[activePoint.index]) {
          x = meta.data[activePoint.index].x;
        } else if (chart.scales && chart.scales.x) {
          const dataset = chart.data.datasets[activePoint.datasetIndex];
          const dataPoint: any = dataset?.data[activePoint.index];
          const xVal = dataPoint?.x !== undefined ? dataPoint.x : dataPoint;
          x = chart.scales.x.getPixelForValue(Number(xVal));
        }
      }
      if (x === undefined) return;
      const topY = chart.scales.y.top;
      const bottomY = chart.scales.y.bottom;

      ctx.save();
      // Draw vertical line
      ctx.beginPath();
      ctx.moveTo(x, topY);
      ctx.lineTo(x, bottomY);
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.stroke();

      // Draw hovered year on X-axis
      const datasetIndex = activePoint.datasetIndex;
      const index = activePoint.index;
      const dataset = chart.data.datasets[datasetIndex];
      const dataPoint: any = dataset.data[index];
      if (dataPoint) {
        const xVal = dataPoint.x !== undefined ? dataPoint.x : dataPoint;
        const yearText = Math.round(Number(xVal)).toString();

        const scale = chart.scales.x;
        let textY = bottomY + 4;
        let fontStr = '12px sans-serif';
        let fontColor = '#ffffff';

        if (scale) {
          const tickLength = scale.options.grid?.tickLength ?? 5;
          const padding = scale.options.ticks?.padding ?? 3;
          textY = bottomY + tickLength + padding;

          const tickFont = scale.options.ticks?.font;
          if (tickFont) {
            const size = tickFont.size || 12;
            const family = tickFont.family || 'sans-serif';
            const weight = tickFont.weight || 'normal';
            const style = tickFont.style || 'normal';
            fontStr = `${style} ${weight} ${size}px ${family}`;
          }
          if (scale.options.ticks?.color) {
            fontColor = scale.options.ticks.color as string;
          }
        }

        ctx.font = fontStr;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = fontColor;
        ctx.fillText(yearText, x, textY);
      }
      ctx.restore();
    }
  }
};

const phaseSectionsPlugin = {
  id: 'phaseSections',
  afterDraw(chart: any) {
    if (!chart.phaseSummaries || chart.phaseSummaries.length === 0) return;
    const ctx = chart.ctx;
    const xAxis = chart.scales.x;
    const yAxis = chart.scales.y;
    if (!xAxis || !yAxis) return;

    ctx.save();

    const colors = [
      { bg: 'rgba(255, 255, 255, 0.02)', border: 'rgba(255, 255, 255, 0.12)', text: '#d1d1d1' },
      { bg: 'rgba(255, 255, 255, 0.045)', border: 'rgba(255, 255, 255, 0.2)', text: '#ffffff' }
    ];

    const headerHeight = 28;

    chart.phaseSummaries.forEach((phase: any, index: number) => {
      const startX = xAxis.getPixelForValue(phase.startYear);
      const isLastPhase = index === chart.phaseSummaries.length - 1;
      let endX = xAxis.getPixelForValue(phase.endYear);
      if (isLastPhase) {
        endX = xAxis.right;
      }
      const color = colors[index % colors.length];
      const topY = yAxis.top - headerHeight;

      // Draw a vertical line at the end of the phase (unless it's the very end of the chart)
      if (!isLastPhase) {
        ctx.beginPath();
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = color.border;
        ctx.lineWidth = 1.5;
        ctx.moveTo(endX, topY);
        ctx.lineTo(endX, yAxis.bottom);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Draw a vertical line at the start of the phase if it's the first one
      if (index === 0) {
        ctx.beginPath();
        ctx.strokeStyle = color.border;
        ctx.lineWidth = 1.5;
        ctx.moveTo(startX, topY);
        ctx.lineTo(startX, yAxis.bottom);
        ctx.stroke();
      }

      // Shading for the phase column
      ctx.fillStyle = color.bg;
      ctx.fillRect(startX, topY, endX - startX, yAxis.bottom - topY);

      // Draw top header band border above yAxis.top
      ctx.beginPath();
      ctx.strokeStyle = color.border;
      ctx.lineWidth = 1;
      ctx.moveTo(startX, yAxis.top);
      ctx.lineTo(endX, yAxis.top);
      ctx.stroke();

      // Draw labels inside the top header band
      const midX = (startX + endX) / 2;
      const width = endX - startX;

      if (width > 50) {
        ctx.font = 'bold 10px sans-serif';
        ctx.fillStyle = color.text;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(`PHASE ${index + 1}`, midX, topY + 4);

        // Get accounts being depleted/withdrawn
        const activeAccs = phase.withdrawals
          .filter((w: any) => w.amount > 0.01)
          .map((w: any) => {
            let name = w.accountName;
            if (name === 'MARG') name = 'Non-Reg';
            return name;
          });
        const activeAccsStr = activeAccs.length > 0 ? activeAccs.join('/') : 'No W/d';

        ctx.font = 'normal 9px sans-serif';
        ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
        ctx.fillText(activeAccsStr, midX, topY + 16);
      }
    });

    ctx.restore();
  }
};

Chart.register(zoomPlugin, legendMarginPlugin, hoverLinePlugin, phaseSectionsPlugin);

// If you need to customize options based on parameters
export function getChartOptions(
  getExtraData?: (year: number) => {
    effectiveIncome: number;
    taxesOwed: number;
    totalWithdrawn: number;
    totalAfterTax: number;
  } | null,
  onHoverYear?: (year: number) => void
): ChartOptions<'line'> {
  return {
    events: ['mousemove', 'click', 'touchstart', 'touchmove'],
    clip: false,
    layout: {
      padding: {
        left: 10,
        right: 15,
        top: 35,
        bottom: 0
      }
    },
    elements: {
      point: {
        radius: 0,
        borderWidth: 0,
        hoverRadius: 6,
        hoverBorderWidth: 0
      }
    },
    responsive: true,
    // borderColor: 'black',
    animation: {
      duration: 0, // general animation time
    },
    transitions: {
      active: {
        animation: {
          duration: 0
        }
      }
    },
    plugins: {
      zoom: {
        limits: {
          x: {
            min: 0,
            max: 50,
            minRange: 1
          }
        },
        zoom: {
          wheel: {
            enabled: true,
          },
          pinch: {
            enabled: true
          },
          mode: 'x',
        },
        pan: {
          enabled: true,
          mode: 'x',
        }
      },
      tooltip: {
        enabled: false // Disable default tooltip popover as requested
      },
      legend: {
        labels: {
          color: 'white',
          usePointStyle: true,
          // borderRadius: 0,
          boxWidth: 7,
          boxHeight: 7,
          font: {
            family: 'sans-serif',
            size: 13
          },
          padding: 20
        }
      },
    },
    onHover: (event, activeElements, chart) => {
      if (onHoverYear && activeElements && activeElements.length > 0) {
        const activeElement = activeElements[0];
        const dataset = chart.data.datasets[activeElement.datasetIndex];
        const dataPoint: any = dataset.data[activeElement.index];
        if (dataPoint) {
          const xVal = dataPoint.x !== undefined ? dataPoint.x : dataPoint;
          onHoverYear(Number(xVal));
        }
      }
    },
    interaction: {
      mode: 'index',
      intersect: false
    },
    hover: {
      mode: 'index',
      intersect: false
    },
    maintainAspectRatio: false,
    scales: {
      x: {
        border: {
          display: true,
          color: 'white'
        },
        type: 'linear', // Specify the scale type as linear
        position: 'bottom', // Position can be 'left', 'right', 'top', 'bottom'
        grid: {
          display: true,
          color: 'rgba(255, 255, 255, 0.05)',
        },
        ticks: {
          color: 'white',
          includeBounds: false,
          callback: function(this: any, value, index, values) {
            const numVal = Number(value);
            if (Math.round(numVal) !== numVal) {
              return null;
            }
            
            // If overlapping with hovered year, do not display the tick
            const chart = this.chart;
            const activeElements = chart.getActiveElements();
            if (activeElements && activeElements.length > 0) {
              const activePoint = activeElements[0];
              const dataset = chart.data.datasets[activePoint.datasetIndex];
              const dataPoint: any = dataset.data[activePoint.index];
              if (dataPoint) {
                const hoveredX = Number(dataPoint.x !== undefined ? dataPoint.x : dataPoint);
                if (Math.abs(numVal - hoveredX) < 1.5) {
                  return null;
                }
              }
            }

            if (index === values.length - 1) {
              return null;
            } else {
              return numVal;
            }
          }
        },
        title: {
          display: true,
          text: 'Year',
          color: 'white' // Title text color
        }
      },
      y: {
        // afterBuildTicks: function(scale) {
        //   if (scale.ticks.length > 0) {
        //     scale.ticks = scale.ticks.filter((tick, index) => index < scale.ticks.length - 1); // Remove the last tick
        //   }
        // },
        border: {
          display: true,
          color: 'white'
        },
        grid: {
          display: true,
          color: 'rgba(255, 255, 255, 0.05)',
        },
        ticks: {
          color: 'white', // Ticks text color
          callback: function(value, index, values) {
            const numVal = Number(value);
            if (numVal >= 1000000) {
              return (numVal / 1000000).toLocaleString('en-US', { maximumFractionDigits: 1 }) + 'M';
            } else {
              return (numVal / 1000).toLocaleString('en-US', { maximumFractionDigits: 0 }) + 'k';
            }
          }
        },
        title: {
          display: true,
          text: 'Balance (Start of Year)',
          color: 'white' // Title text color
        }
      }
    }
  };
};
