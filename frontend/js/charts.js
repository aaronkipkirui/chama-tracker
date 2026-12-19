let savingsChartInstance = null;

function formatKshAxis(value) {
  return `Ksh. ${Number(value).toLocaleString('en-KE')}`;
}

function renderSavingsChart({ canvas, chartsData, mode = 'weekly' }) {
  if (!canvas || typeof window.Chart === 'undefined' || !chartsData) {
    return;
  }

  const series = mode === 'monthly' ? chartsData.monthly : chartsData.weekly;
  const labels = series.map((item) => item.label);
  const actualValues = series.map((item) => item.actualCumulative);
  const expectedValues = series.map((item) => item.expectedCumulative);

  if (savingsChartInstance) {
    savingsChartInstance.destroy();
  }

  const isNarrowScreen = typeof window !== 'undefined' && window.innerWidth <= 600;
  const styles = getComputedStyle(document.documentElement);
  const mainColor = styles.getPropertyValue('--main-color').trim() || '#e53f28';
  const textColor = styles.getPropertyValue('--text-color').trim() || '#071344';
  const mutedColor = styles.getPropertyValue('--container-color').trim() || '#6c7283';
  const borderColor = styles.getPropertyValue('--border-color').trim() || '#d4d9dd';

  savingsChartInstance = new window.Chart(canvas.getContext('2d'), {
    type: mode === 'monthly' ? 'bar' : 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'Actual Saved (Ksh)',
          data: actualValues,
          borderColor: mainColor,
          backgroundColor:
            mode === 'monthly' ? mainColor : 'rgba(229, 63, 40, 0.08)',
          borderWidth: mode === 'monthly' ? 0 : 2.5,
          borderRadius: mode === 'monthly' ? 4 : 0,
          fill: mode === 'weekly',
          tension: 0.2,
          pointRadius: mode === 'weekly' ? 0 : 3,
          pointHoverRadius: 5,
          pointHoverBackgroundColor: mainColor,
          order: 1,
        },
        {
          type: 'line',
          label: 'Expected Linear Target (Ksh)',
          data: expectedValues,
          borderColor: textColor,
          backgroundColor: 'transparent',
          borderWidth: 1.5,
          borderDash: [5, 5],
          pointRadius: 0,
          pointHoverRadius: 4,
          tension: 0,
          order: 0,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: 'index',
        intersect: false,
      },
      plugins: {
        legend: {
          position: 'top',
          align: isNarrowScreen ? 'start' : 'end',
          labels: {
            color: textColor,
            boxWidth: 10,
            boxHeight: 10,
            usePointStyle: true,
            font: {
              family: '"Space Grotesk", sans-serif',
              size: isNarrowScreen ? 11 : 12,
              weight: '500',
            },
          },
        },
        tooltip: {
          backgroundColor: textColor,
          titleFont: { family: '"Space Grotesk", sans-serif', size: 12 },
          bodyFont: { family: '"Space Grotesk", sans-serif', size: 12 },
          padding: 10,
          callbacks: {
            title(items) {
              if (!items.length) return '';
              const idx = items[0].dataIndex;
              const point = series[idx];
              return point.saturdayDate
                ? `${point.label} · ${point.saturdayDate}`
                : point.label;
            },
            label(ctx) {
              return `${ctx.dataset.label}: ${formatKshAxis(ctx.parsed.y)}`;
            },
          },
        },
      },
      scales: {
        x: {
          grid: {
            display: false,
          },
          border: {
            color: borderColor,
          },
          ticks: {
            color: mutedColor,
            maxTicksLimit: isNarrowScreen ? 6 : mode === 'weekly' ? 13 : 12,
            font: {
              family: '"Space Grotesk", sans-serif',
              size: isNarrowScreen ? 10 : 11,
            },
          },
        },
        y: {
          beginAtZero: true,
          grid: {
            color: '#eef1f4',
          },
          border: {
            display: false,
          },
          ticks: {
            color: mutedColor,
            font: {
              family: '"Space Grotesk", sans-serif',
              size: 11,
            },
            callback(value) {
              return `Ksh. ${Number(value).toLocaleString('en-KE')}`;
            },
          },
        },
      },
    },
  });
}

window.ChamaCharts = {
  renderSavingsChart,
};
