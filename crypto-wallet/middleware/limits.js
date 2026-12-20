const Transaction = require('../models/Transaction');
const priceService = require('../utils/priceService');

/* Daily withdrawal limits, in USD (USDT). Withdrawals of every asset count, valued at current market prices. */
const LIMITS = {
  unverified: 100,
  pending:    500,
  verified:   Infinity
};

async function todaysWithdrawals(user) {
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  return Transaction.find({
    user: user._id, type: 'withdraw', status: { $in: ['pending', 'completed'] }, createdAt: { $gte: since }
  }).select('currency amount').lean();
}

/* Values amounts in USD. Throws PriceUnavailableError if a non-USDT asset can't be priced right now. */
async function usdPrices(currencies) {
  const need = [...new Set(currencies)].filter(c => c !== 'USDT');
  if (!need.length) return { USDT: 1 };
  return (await priceService.getPrices(need, { maxAgeMs: priceService.EXEC_MAX_AGE_MS })).prices;
}

/* How much the user has withdrawn today, in USD. `approximate` is true if some assets couldn't be priced. */
async function getDailyUsage(user) {
  const txs = await todaysWithdrawals(user);
  try {
    const prices = await usdPrices(txs.map(t => t.currency));
    return { used: txs.reduce((s, t) => s + t.amount * prices[t.currency], 0), approximate: false };
  } catch {
    return { used: txs.filter(t => t.currency === 'USDT').reduce((s, t) => s + t.amount, 0), approximate: true };
  }
}

async function checkWithdrawLimit(user, amount, currency = 'USDT') {
  const limit = LIMITS[user.kycStatus] ?? 100;
  if (limit === Infinity) return { ok: true, limit, used: 0, remaining: Infinity };

  const txs = await todaysWithdrawals(user);
  let prices;
  try { prices = await usdPrices([currency, ...txs.map(t => t.currency)]); }
  catch (e) { return { ok: false, unavailable: true, message: e.message }; }   // can't value the withdrawal right now: refuse

  const used = txs.reduce((s, t) => s + t.amount * prices[t.currency], 0);
  const amountUsd = amount * prices[currency];
  const remaining = Math.max(0, limit - used);

  if (amountUsd > remaining + 1e-9) {
    return {
      ok: false, limit, used, remaining,
      message: `Daily withdrawal limit for ${user.kycStatus} accounts is ${limit} USDT (all assets counted at current prices). You can withdraw up to ${remaining.toFixed(2)} USDT worth today.`
    };
  }
  return { ok: true, limit, used, remaining };
}

module.exports = { checkWithdrawLimit, getDailyUsage, LIMITS };
