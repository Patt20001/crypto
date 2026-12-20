const express = require('express');
const crypto = require('crypto');
const { handleTransfer, markRemoved } = require('../middleware/blockchainWatcher');
const { USDT, NATIVE } = require('../utils/networkConfig');
const { toDecimal } = require('../utils/amounts');
const router = express.Router();

/* One signing key per Alchemy webhook (Webhooks → your webhook → Signing key). */
const SIGNING_KEYS = {
  ERC20: process.env.ALCHEMY_SIGNING_KEY_ERC20,
  BEP20: process.env.ALCHEMY_SIGNING_KEY_BEP20,
  BTC:   process.env.ALCHEMY_SIGNING_KEY_BTC
};
const EVENT_NETWORK_PREFIX = { ERC20: 'ETH_', BEP20: 'BNB_', BTC: 'BITCOIN_' };

function signatureMatches(key, rawBody, signature) {
  const digest = crypto.createHmac('sha256', key).update(rawBody).digest('hex');
  const a = Buffer.from(String(signature)), b = Buffer.from(digest);
  return a.length === b.length && crypto.timingSafeEqual(a, b);       // timingSafeEqual throws on unequal lengths, so check first
}

/* The key that validates the signature tells us which webhook (network) really sent the request. */
function identifyNetwork(rawBody, signature) {
  for (const [network, key] of Object.entries(SIGNING_KEYS)) {
    if (key && signatureMatches(key, rawBody, signature)) return network;
  }
  return null;
}

/* Ethereum / BNB Chain: genuine USDT transfers and native ETH/BNB transfers that arrive at an address. */
function extractEvmDeposits(network, payload) {
  const out = [];
  for (const a of payload?.event?.activity || []) {
    if (!a || !a.toAddress || !a.hash) continue;
    const blockNumber = a.blockNum ? parseInt(a.blockNum, 16) || 0 : 0;
    if (a.category === 'token') {
      // Only the real USDT contract counts: any other token must never be credited as USDT.
      const contract = String(a.rawContract?.address || '').toLowerCase();
      if (contract !== USDT[network].contract) continue;
      const amount = a.rawContract?.rawValue != null ? toDecimal(a.rawContract.rawValue, USDT[network].decimals) : Number(a.value);
      out.push({ toAddress: a.toAddress, amount, currency: 'USDT', txHash: a.hash, blockNumber });
    } else if (a.category === 'external' || a.category === 'internal') {
      if (String(a.asset || '').toUpperCase() !== NATIVE[network]) continue;
      const amount = a.rawContract?.rawValue != null ? toDecimal(a.rawContract.rawValue, 18) : Number(a.value);
      out.push({ toAddress: a.toAddress, amount, currency: NATIVE[network], txHash: a.hash, blockNumber });
    }
  }
  return out;
}

/* Bitcoin: one entry per transaction and tracked address; only INCOMING confirmed entries are deposits. */
function extractBtcDeposits(payload) {
  const deposits = [], removed = [];
  for (const a of payload?.event?.activity || []) {
    if (!a || !a.txid) continue;
    if (a.removed === true || a.status === 'removed') { removed.push(a.txid); continue; }
    if (a.status !== 'confirmed' || a.direction !== 'incoming' || a.coinbase === true) continue;
    if (!/^\d+$/.test(String(a.netValue || ''))) continue;
    deposits.push({
      toAddress: a.address, amount: Number(a.netValue) / 1e8, currency: 'BTC', txHash: a.txid,
      blockNumber: Number(a.blockHeight) || 0, confirmations: Number(a.confirmations) || 1
    });
  }
  return { deposits, removed };
}

router.post('/alchemy', express.raw({ type: 'application/json', limit: '2mb' }), async (req, res) => {
  const signature = req.headers['x-alchemy-signature'];
  const rawBody = req.body;
  if (!signature || !Buffer.isBuffer(rawBody)) return res.status(401).send('Missing signature');

  const network = identifyNetwork(rawBody, signature);
  if (!network) {
    const configured = Object.entries(SIGNING_KEYS).filter(([, k]) => k).map(([n]) => n);
    console.warn(`[webhook] signature did not match any configured signing key (configured: ${configured.join(', ') || 'none'}). Check ALCHEMY_SIGNING_KEY_ERC20 / _BEP20 / _BTC.`);
    return res.status(401).send('Invalid signature');
  }

  let payload;
  try { payload = JSON.parse(rawBody.toString('utf8')); } catch { return res.status(400).send('Invalid JSON'); }

  // The webhook's own network must match the key that signed it (e.g. a BNB webhook signed with the Ethereum key is a setup mistake).
  const eventNetwork = String(payload?.event?.network || '').toUpperCase();
  if (eventNetwork && !eventNetwork.startsWith(EVENT_NETWORK_PREFIX[network])) {
    console.warn(`[webhook] ${network} signing key received a ${eventNetwork} event — check which signing key is set for which webhook`);
    return res.status(200).send('ignored');
  }
  if (payload.type !== 'ADDRESS_ACTIVITY') return res.status(200).send('OK');

  try {
    const tally = {};
    const count = r => { tally[r] = (tally[r] || 0) + 1; };
    if (network === 'BTC') {
      const { deposits, removed } = extractBtcDeposits(payload);
      for (const d of deposits) count(await handleTransfer({ network, ...d }));
      for (const txid of removed) count('removed:' + await markRemoved(network, txid));
    } else {
      for (const d of extractEvmDeposits(network, payload)) count(await handleTransfer({ network, ...d }));
    }
    console.log(`[webhook] ${network} event ${payload.id || ''}: ${JSON.stringify(tally)}`);
    return res.status(200).send('OK');
  } catch (e) {
    // Real processing failure (e.g. database unavailable): a non-2xx makes Alchemy retry the event later.
    console.error(`[webhook] ${network} processing failed — Alchemy will retry:`, e.message);
    return res.status(500).send('retry');
  }
});

module.exports = router;
module.exports.extractEvmDeposits = extractEvmDeposits;
module.exports.extractBtcDeposits = extractBtcDeposits;
module.exports.identifyNetwork = identifyNetwork;
