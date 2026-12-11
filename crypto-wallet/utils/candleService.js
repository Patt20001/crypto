/* Candlestick data for the trade chart.
   - Real exchange data only. If every provider fails the caller gets CandlesUnavailableError;
     candles are never invented.
   - Providers that block this server's region are skipped for a while (see providerHealth).
   - Results are cached for a few seconds so many users share one upstream request. */
const health = require('./providerHealth');

const INTERVALS = {
  '1m':  { ms: 60_000,     kucoin: '1min',  okx: '1m',  bybit: '1',   binance: '1m' },
  '5m':  { ms: 300_000,    kucoin: '5min',  okx: '5m',  bybit: '5',   binance: '5m' },
  '15m': { ms: 900_000,    kucoin: '15min', okx: '15m', bybit: '15',  binance: '15m' },
  '1h':  { ms: 3_600_000,  kucoin: '1hour', okx: '1H',  bybit: '60',  binance: '1h' },
  '4h':  { ms: 14_400_000, kucoin: '4hour', okx: '4H',  bybit: '240', binance: '4h' },
  '1d':  { ms: 86_400_000, kucoin: '1day',  okx: '1D',  bybit: 'D',   binance: '1d' }
};

class CandlesUnavailableError extends Error {
  constructor(message = 'Chart data is temporarily unavailable. Please try again shortly.') {
    super(message); this.name = 'CandlesUnavailableError'; this.status = 503;
  }
}

async function getJson(url, ms = 5000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
const clean = list => list
  .filter(c => [c.time, c.open, c.high, c.low, c.close].every(Number.isFinite) && c.open > 0)
  .sort((a, b) => a.time - b.time)
  .filter((c, i, arr) => i === 0 || c.time !== arr[i - 1].time);

const binanceStyle = base => async (sym, iv, limit) => {
  const j = await getJson(`${base}/api/v3/klines?symbol=${sym}USDT&interval=${iv.binance}&limit=${limit}`);
  return j.map(k => ({ time: Math.floor(k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4] }));
};

const providers = [
  ['kucoin', async (sym, iv, limit) => {
    const end = Math.floor(Date.now() / 1000), start = end - Math.ceil(iv.ms / 1000) * limit;
    const j = await getJson(`https://api.kucoin.com/api/v1/market/candles?type=${iv.kucoin}&symbol=${sym}-USDT&startAt=${start}&endAt=${end}`);
    if (String(j.code) !== '200000') throw new Error(`KuCoin ${j.msg || j.code}`);
    return (j.data || []).map(k => ({ time: +k[0], open: +k[1], close: +k[2], high: +k[3], low: +k[4] }));   // [time, open, close, high, low, ...]
  }],
  ['okx', async (sym, iv, limit) => {
    const j = await getJson(`https://www.okx.com/api/v5/market/candles?instId=${sym}-USDT&bar=${iv.okx}&limit=${Math.min(limit, 300)}`);
    if (String(j.code) !== '0') throw new Error(`OKX ${j.msg || j.code}`);
    return (j.data || []).map(k => ({ time: Math.floor(+k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4] }));  // [ts, o, h, l, c, ...]
  }],
  ['binanceus', binanceStyle('https://api.binance.us')],
  ['binance', binanceStyle('https://api.binance.com')],
  ['bybit', async (sym, iv, limit) => {
    const j = await getJson(`https://api.bybit.com/v5/market/kline?category=spot&symbol=${sym}USDT&interval=${iv.bybit}&limit=${limit}`);
    if (j.retCode !== 0) throw new Error(`Bybit ${j.retMsg}`);
    return (j.result?.list || []).map(k => ({ time: Math.floor(+k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4] }));
  }]
];

const FRESH_MS = 3_000;          // reuse a result this recent
const STALE_OK_MS = 120_000;     // during an outage, serve the last real candles for up to this long
const cache = new Map();         // "BASE|interval" -> { at, candles, provider }
const inflight = new Map();

async function fetchFresh(base, interval, limit) {
  const iv = INTERVALS[interval];
  for (const [name, fn] of providers) {
    if (health.isBlocked(name)) continue;
    try {
      const candles = clean(await fn(base, iv, limit));
      if (!candles.length) throw new Error('no data');
      health.markOk(name);
      return { at: Date.now(), candles: candles.slice(-limit), provider: name };
    } catch (e) { health.markFailure(name, e); }
  }
  throw new CandlesUnavailableError();
}

/* Returns { candles, provider, stale }. `tail` limits how many of the newest candles are returned. */
async function getCandles(base, interval, { tail = 150 } = {}) {
  if (!INTERVALS[interval]) throw new Error('Unsupported chart interval');
  const key = `${base}|${interval}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < FRESH_MS) return { candles: hit.candles.slice(-tail), provider: hit.provider, stale: false };
  try {
    if (!inflight.has(key)) inflight.set(key, fetchFresh(base, interval, 150).finally(() => inflight.delete(key)));
    const fresh = await inflight.get(key);
    cache.set(key, fresh);
    return { candles: fresh.candles.slice(-tail), provider: fresh.provider, stale: false };
  } catch (e) {
    if (hit && Date.now() - hit.at < STALE_OK_MS) return { candles: hit.candles.slice(-tail), provider: hit.provider, stale: true };
    throw e;
  }
}

module.exports = { getCandles, CandlesUnavailableError, INTERVALS };
