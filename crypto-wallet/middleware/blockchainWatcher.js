/* On-chain deposit handling (Bitcoin, Ethereum/ERC20, BNB Chain/BEP20).

   Flow:
   1. Alchemy webhooks tell us a transfer to one of our deposit addresses was mined  -> handleTransfer() records a PENDING deposit.
   2. confirmPendingDeposits() runs on a timer and reads PENDING deposits from the DATABASE (not from memory), so a restart or
      redeploy never loses track of a deposit. When a deposit has enough confirmations it is credited exactly once.            */

const mongoose = require('mongoose');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const { notify } = require('./notify');
const health = require('../utils/providerHealth');
const { NETWORK_IDS, EVM_NETWORKS, currencyRule, requiredConfirmations } = require('../utils/networkConfig');

const alchemyKey = process.env.ALCHEMY_API_KEY;
const RPC_URLS = {
  ERC20: process.env.ERC20_RPC_URL || (alchemyKey ? `https://eth-mainnet.g.alchemy.com/v2/${alchemyKey}` : 'https://ethereum-rpc.publicnode.com'),
  BEP20: process.env.BEP20_RPC_URL || (alchemyKey ? `https://bnb-mainnet.g.alchemy.com/v2/${alchemyKey}` : 'https://bsc-rpc.publicnode.com')
};
const BTC_RPC_URL = process.env.BTC_RPC_URL || '';   // optional: an Alchemy (or any) Bitcoin JSON-RPC endpoint

const round = n => Number(Number(n).toFixed(12));

/* Errors are reported at most once every 5 minutes per key, so a persistent problem is visible but doesn't flood the logs. */
const lastLogged = Object.create(null);
function logError(key, msg) {
  if (Date.now() - (lastLogged[key] || 0) < 5 * 60_000) return;
  lastLogged[key] = Date.now();
  console.error(`[deposits] ${key}: ${msg}`);
}

/* ---------------- chain access ---------------- */
async function rpc(url, method, params = []) {
  const r = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(8000)
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || 'RPC error');
  return j.result;
}

async function getTipHeight(network) {
  if (EVM_NETWORKS.includes(network)) return parseInt(await rpc(RPC_URLS[network], 'eth_blockNumber'), 16);
  if (network === 'BTC') {
    const sources = [
      ...(BTC_RPC_URL ? [['btc-rpc', async () => Number(await rpc(BTC_RPC_URL, 'getblockcount'))]] : []),
      ['mempool', async () => Number(await (await fetch('https://mempool.space/api/blocks/tip/height', { signal: AbortSignal.timeout(6000) })).text())],
      ['blockstream', async () => Number(await (await fetch('https://blockstream.info/api/blocks/tip/height', { signal: AbortSignal.timeout(6000) })).text())]
    ];
    for (const [name, fn] of sources) {
      if (health.isBlocked(name)) continue;
      try { const h = await fn(); if (Number.isInteger(h) && h > 0) { health.markOk(name); return h; } throw new Error('bad height'); }
      catch (e) { health.markFailure(name, e); }
    }
    throw new Error('no Bitcoin block height source reachable');
  }
  throw new Error(`Unsupported network ${network}`);
}

/* ---------------- recording deposits ---------------- */
async function findUserByAddress(network, address) {
  const field = `depositAddresses.${network}`;
  if (EVM_NETWORKS.includes(network)) {
    // Stored addresses are checksummed (mixed case) while webhooks send lower case: compare case-insensitively.
    if (!/^0x[a-fA-F0-9]{40}$/.test(address)) return null;
    return User.findOne({ [field]: new RegExp(`^${address}$`, 'i') });
  }
  return User.findOne({ [field]: { $in: [address, address.toLowerCase()] } });
}

/* Records an on-chain deposit as PENDING. Returns 'created' | 'duplicate' | 'unknown-address' | 'below-minimum' | 'invalid'. */
async function handleTransfer({ network, toAddress, amount, txHash, currency, blockNumber = 0, confirmations = 0 }) {
  amount = Number(amount);
  if (!NETWORK_IDS.includes(network) || !toAddress || !txHash || !(amount > 0)) return 'invalid';
  const rule = currencyRule(network, currency);
  if (!rule) return 'invalid';

  const user = await findUserByAddress(network, String(toAddress));
  if (!user) return 'unknown-address';
  if (await Transaction.exists({ network, txHash })) return 'duplicate';

  const base = {
    user: user._id, type: 'deposit', currency, amount: round(amount), network, txHash,
    address: user.depositAddresses[network], blockNumber, confirmations,
    requiredConfirmations: requiredConfirmations(network)
  };

  try {
    if (amount < rule.minDeposit) {
      await Transaction.create({ ...base, status: 'rejected', note: `Deposit below the minimum of ${rule.minDeposit} ${currency}. Contact support if you need help.` });
      await notify(user._id, 'deposit', 'Deposit below minimum',
        `${amount} ${currency} was received but is below the ${rule.minDeposit} ${currency} minimum, so it was not credited. Contact support for help.`).catch(() => {});
      return 'below-minimum';
    }
    await Transaction.create({ ...base, status: 'pending', note: `On-chain ${currency} deposit via ${network}` });
  } catch (e) {
    if (e.code === 11000) return 'duplicate';      // same transaction reported twice (webhook retry)
    throw e;
  }

  console.log(`💰 ${amount} ${currency} → ${user.username} (${network}) tx ${txHash.slice(0, 12)}…`);
  await notify(user._id, 'deposit', 'Deposit detected',
    `${amount} ${currency} received — awaiting ${requiredConfirmations(network)} confirmations`).catch(() => {});
  return 'created';
}

/* A Bitcoin block containing a deposit was removed by a chain reorganisation. */
async function markRemoved(network, txHash) {
  const tx = await Transaction.findOne({ network, txHash, type: 'deposit' });
  if (!tx) return 'unknown';
  if (tx.status === 'pending') {
    await Transaction.updateOne({ _id: tx._id, status: 'pending' }, { $set: { status: 'rejected', note: 'Removed by a blockchain reorganisation', updatedAt: new Date() } });
    return 'rejected';
  }
  console.error(`[deposits] ALERT: ${network} deposit ${txHash} was already credited but its block was reorganised away — review manually`);
  return 'needs-review';
}

/* ---------------- confirmations + crediting ---------------- */
async function creditDeposit(txId, confirmations) {
  const session = await mongoose.startSession();
  let credited = null;
  try {
    await session.withTransaction(async () => {
      credited = null;
      // Only the process that moves pending -> completed may credit the wallet (prevents double credit).
      const claimed = await Transaction.findOneAndUpdate(
        { _id: txId, status: 'pending' },
        { $set: { confirmations, status: 'completed', updatedAt: new Date() } },
        { new: true, session }
      );
      if (!claimed) return;
      const user = await User.findById(claimed.user).session(session);
      if (!user) throw new Error('Deposit owner not found');
      user.set(`balances.${claimed.currency}`, round(Number(user.balances?.[claimed.currency] || 0) + claimed.amount));
      await user.save({ session });
      credited = { id: user._id, username: user.username, amount: claimed.amount, currency: claimed.currency };
    });
  } finally { await session.endSession(); }
  if (credited) {
    await notify(credited.id, 'deposit', 'Deposit confirmed', `${credited.amount} ${credited.currency} credited to your wallet`).catch(() => {});
    console.log(`✅ Credited ${credited.amount} ${credited.currency} to ${credited.username}`);
  }
  return !!credited;
}

let sweeping = false;
async function confirmPendingDeposits() {
  if (sweeping) return { checked: 0, credited: 0 };
  sweeping = true;
  let checked = 0, credited = 0;
  try {
    const pending = await Transaction.find({ type: 'deposit', status: 'pending', network: { $in: NETWORK_IDS }, txHash: { $gt: '' } })
      .sort({ createdAt: 1 }).limit(500);
    if (!pending.length) return { checked, credited };

    const tips = {};
    for (const net of new Set(pending.map(t => t.network))) {
      try { tips[net] = await getTipHeight(net); } catch (e) { logError(`${net} tip`, e.message); }
    }

    for (const tx of pending) {
      const tip = tips[tx.network];
      if (!tip) continue;
      checked++;
      try {
        let blockNumber = tx.blockNumber;
        if (!blockNumber && EVM_NETWORKS.includes(tx.network)) {          // older records: look the block up
          const receipt = await rpc(RPC_URLS[tx.network], 'eth_getTransactionReceipt', [tx.txHash]);
          if (!receipt || !receipt.blockNumber) continue;                  // not mined yet
          if (receipt.status === '0x0') {
            await Transaction.updateOne({ _id: tx._id, status: 'pending' }, { $set: { status: 'rejected', note: 'Transaction failed on-chain', updatedAt: new Date() } });
            continue;
          }
          blockNumber = parseInt(receipt.blockNumber, 16);
          await Transaction.updateOne({ _id: tx._id }, { $set: { blockNumber } });
        }
        if (!blockNumber) continue;

        const confirmations = Math.max(0, tip - blockNumber + 1);
        const required = tx.requiredConfirmations || requiredConfirmations(tx.network);
        if (confirmations >= required) { if (await creditDeposit(tx._id, confirmations)) credited++; }
        else if (confirmations !== tx.confirmations) {
          await Transaction.updateOne({ _id: tx._id, status: 'pending' }, { $set: { confirmations, updatedAt: new Date() } });
        }
      } catch (e) { logError(`${tx.network} confirm`, e.message); }
    }
  } catch (e) {
    logError('sweep', e.message);
  } finally { sweeping = false; }
  return { checked, credited };
}

/* ---------------- start / stop ---------------- */
let timer = null;
function start() {
  if (timer) return;
  console.log('🔍 Deposit watcher started (webhooks detect deposits; confirmations are tracked from the database every 30s)');
  confirmPendingDeposits().catch(() => {});
  timer = setInterval(() => confirmPendingDeposits().catch(() => {}), 30_000);
}
function stop() { if (timer) { clearInterval(timer); timer = null; } }

module.exports = { start, stop, handleTransfer, markRemoved, confirmPendingDeposits, getTipHeight, findUserByAddress, rpc, RPC_URLS };
