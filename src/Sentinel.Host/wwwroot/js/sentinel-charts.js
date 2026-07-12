// Untrusted labels (mail sender addresses/domains, subjects) are passed as DATA only. ApexCharts
// renders AXIS labels as SVG text nodes (textContent) — safe. But its TOOLTIP title is written via
// innerHTML with a passthrough formatter, which is an XSS sink for attacker-controlled labels
// (empirically confirmed: an `<img src=x onerror=...>` sender label executes on hover). We therefore
// DISABLE the tooltip (tooltip.enabled=false) — removing the only innerHTML sink. Values stay
// visible via on-bar dataLabels. Do NOT re-enable the tooltip without HTML-escaping the label sink.
window.sentinelCharts = (function () {
  function renderBar(canvasId, labels, values, title) {
    var el = document.getElementById(canvasId);
    if (!el || typeof ApexCharts === 'undefined') return;   // safe no-op if the script isn't loaded
    if (el._apexChart) { el._apexChart.destroy(); el._apexChart = null; }
    // Match the bar color to the dashboard's picked accent (falls back to teal if unset).
    var accent = (getComputedStyle(document.documentElement).getPropertyValue('--accent') || '').trim() || '#0d9488';
    var options = {
      chart: { type: 'bar', height: Math.max(140, labels.length * 34 + 40),
               toolbar: { show: false }, animations: { enabled: false } },
      plotOptions: { bar: { horizontal: true, borderRadius: 3, barHeight: '70%' } },
      series: [{ name: title, data: values }],
      xaxis: { categories: labels },
      dataLabels: { enabled: true },
      colors: [accent],
      tooltip: { enabled: false }   // 보안: ApexCharts 툴팁 타이틀은 innerHTML sink(신뢰 불가 라벨 XSS) → 비활성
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
