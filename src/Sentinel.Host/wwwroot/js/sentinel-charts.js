// Untrusted labels (mail subjects) are passed as DATA only — ApexCharts renders them as SVG
// text nodes (textContent). This wrapper never assigns untrusted data via innerHTML, and never
// configures an HTML tooltip/dataLabels formatter, so there is no XSS sink.
window.sentinelCharts = (function () {
  function renderBar(canvasId, labels, values, title) {
    var el = document.getElementById(canvasId);
    if (!el || typeof ApexCharts === 'undefined') return;   // safe no-op if the script isn't loaded
    if (el._apexChart) { el._apexChart.destroy(); el._apexChart = null; }
    var options = {
      chart: { type: 'bar', height: Math.max(140, labels.length * 34 + 40),
               toolbar: { show: false }, animations: { enabled: false } },
      plotOptions: { bar: { horizontal: true, borderRadius: 3, barHeight: '70%' } },
      series: [{ name: title, data: values }],
      xaxis: { categories: labels },
      dataLabels: { enabled: true },
      colors: ['#4c78a8'],
      tooltip: { enabled: true }
    };
    var chart = new ApexCharts(el, options);
    chart.render();
    el._apexChart = chart;
  }
  function dispose(canvasId) {
    var el = document.getElementById(canvasId);
    if (el && el._apexChart) { el._apexChart.destroy(); el._apexChart = null; }
  }
  return { renderBar: renderBar, dispose: dispose };
})();
