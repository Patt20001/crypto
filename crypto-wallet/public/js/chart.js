/* ============================================================
   NovaWallet — Candlestick chart (Lightweight Charts v5)
   - Shows real exchange data only. If data can't be loaded the chart is cleared and says so;
     candles and prices are never generated locally.
   - Data comes from the server (/api/orders/candles), which handles exchange availability.
   - Every pair/interval change starts a new generation: older requests and timers are discarded,
     so a previous pair can never draw on the current chart.
   ============================================================ */

let candleChart = null;
let candleSeries = null;
let chartPair = 'BTC/USDT';
let chartInterval = '1m';
let chartGen = 0;
let chartPollTimer = null;
let lastBarTime = 0;
let chartHasData = false;
let chartResizeBound = false;
const CHART_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'];
const CHART_POLL_MS = 5000;

function setChartStatus(text, withRetry = false) {
  const el = document.getElementById('chart-status');
  if (!el) return;
  el.textContent = text;
  if (withRetry) {
    const b = document.createElement('button');
    b.className = 'secondary sm'; b.style.marginLeft = '10px'; b.textContent = 'Retry';
    b.addEventListener('click', () => window.retryTradeChart());
    el.appendChild(b);
  }
}

function stopChartStream() {
  chartGen++;                      // invalidates every in-flight request and timer
  clearTimeout(chartPollTimer);
  chartPollTimer = null;
}

/* ---------------- CHART INIT ---------------- */
function initCandleChart() {
  const container = document.getElementById('candle-chart');
  if (!container) return false;
  if (typeof LightweightCharts === 'undefined') {
    container.innerHTML = '<div class="empty" style="padding:20px;">Chart library not loaded</div>';
    return false;
  }
  if (candleChart) { candleChart.remove(); candleChart = null; candleSeries = null; }

  candleChart = LightweightCharts.createChart(container, {
    width: container.clientWidth,
    height: 380,
    layout: { background: { color: 'transparent' }, textColor: '#94a3b8' },
    grid: { vertLines: { color: 'rgba(148,163,184,0.08)' }, horzLines: { color: 'rgba(148,163,184,0.08)' } },
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    rightPriceScale: { borderColor: 'rgba(148,163,184,0.2)' },
    timeScale: { borderColor: 'rgba(148,163,184,0.2)', timeVisible: true, secondsVisible: false }
  });
  candleSeries = candleChart.addSeries(LightweightCharts.CandlestickSeries, {
    upColor: '#4ade80', downColor: '#ef4444', borderUpColor: '#4ade80', borderDownColor: '#ef4444',
    wickUpColor: '#4ade80', wickDownColor: '#ef4444'
  });
  if (!chartResizeBound) {
    chartResizeBound = true;
    window.addEventListener('resize', () => {
      const c = document.getElementById('candle-chart');
      if (candleChart && c && c.clientWidth) candleChart.applyOptions({ width: c.clientWidth });
    });
  }
  return true;
}

const candleUrl = (pair, limit) =>
  `/api/orders/candles/${encodeURIComponent(pair.replace('/', '-'))}?interval=${encodeURIComponent(chartInterval)}&limit=${limit}`;

/* ---------------- LOAD + LIVE UPDATES ---------------- */
async function loadChart(pair) {
  stopChartStream();
  const myGen = chartGen;
  chartPair = pair;
  chartHasData = false; lastBarTime = 0;

  const labelEl = document.getElementById('chart-pair-label');
  if (labelEl) labelEl.textContent = `· ${pair}`;
  if (candleSeries) candleSeries.setData([]);        // never leave the previous pair's candles on screen
  setChartStatus('Loading candles…');

  try {
    const data = await api(candleUrl(pair, 150));
    if (myGen !== chartGen) return;                  // user switched meanwhile
    applyFullData(data);
  } catch (e) {
    if (myGen !== chartGen) return;
    setChartStatus('Chart data unavailable', true);
  }
  scheduleChartPoll(myGen);
}

function applyFullData(data) {
  const candles = Array.isArray(data.candles) ? data.candles : [];
  if (!candles.length || !candleSeries) throw new Error('No candle data');
  candleSeries.setData(candles);
  candleChart.timeScale().fitContent();
  lastBarTime = candles[candles.length - 1].time;
  chartHasData = true;
  setChartStatus(data.stale ? 'Market data delayed · reconnecting' : 'Live market data');
}

function scheduleChartPoll(myGen) {
  chartPollTimer = setTimeout(async () => {
    if (myGen !== chartGen) return;
    try {
      const data = await api(candleUrl(chartPair, chartHasData ? 3 : 150));
      if (myGen !== chartGen) return;
      if (!chartHasData) applyFullData(data);
      else {
        for (const c of data.candles || []) {
          if (c.time >= lastBarTime) { candleSeries.update(c); lastBarTime = c.time; }   // series rejects older bars
        }
        setChartStatus(data.stale ? 'Market data delayed · reconnecting' : 'Live market data');
      }
    } catch (e) {
      if (myGen !== chartGen) return;
      setChartStatus(chartHasData ? 'Market data delayed · reconnecting' : 'Chart data unavailable', !chartHasData);
    }
    if (myGen === chartGen) scheduleChartPoll(myGen);
  }, CHART_POLL_MS);
}

/* ---------------- PUBLIC API (used by orders.js) ---------------- */
window.initTradeChart = async function (pair) {
  chartPair = pair;
  initCandleChart();
  await loadChart(pair);
};

window.setTradeChartInterval = async function (interval) {
  if (!CHART_INTERVALS.includes(interval)) return;
  chartInterval = interval;
  if (candleChart) await loadChart(chartPair);
};

window.switchTradePair = async function (pair) {
  if (!candleChart) return window.initTradeChart(pair);
  await loadChart(pair);
};

window.retryTradeChart = () => loadChart(chartPair);
