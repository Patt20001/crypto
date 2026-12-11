/* Remembers which market-data providers are currently unusable from this server, so we stop
   hammering (and log-spamming) providers that block our hosting region. */
const state = Object.create(null);   // name -> { until, reason }

function classify(err) {
  const msg = String(err && err.message || err);
  const status = Number((/HTTP (\d{3})/.exec(msg) || [])[1]);
  if (status === 451 || status === 403 || status === 401) return { ms: 30 * 60_000, reason: `blocked (HTTP ${status})` };  // region/IP blocked
  if (status === 429) return { ms: 60_000, reason: 'rate limited' };
  if (/ENOTFOUND|ECONNREFUSED|certificate/i.test(msg)) return { ms: 10 * 60_000, reason: 'unreachable' };
  return { ms: 15_000, reason: msg.slice(0, 80) };
}

const isBlocked = name => !!state[name] && state[name].until > Date.now();
function markFailure(name, err) {
  const { ms, reason } = classify(err);
  const wasBlocked = isBlocked(name);
  state[name] = { until: Date.now() + ms, reason };
  if (!wasBlocked && ms >= 60_000) console.warn(`[market-data] ${name} disabled for ${Math.round(ms / 60000)} min: ${reason}`);
}
const markOk = name => { delete state[name]; };
const snapshot = () => Object.fromEntries(Object.entries(state).filter(([, v]) => v.until > Date.now()).map(([k, v]) => [k, v.reason]));

module.exports = { isBlocked, markFailure, markOk, snapshot };
