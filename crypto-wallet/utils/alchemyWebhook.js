const ALCHEMY_AUTH_TOKEN = process.env.ALCHEMY_AUTH_TOKEN;
const ALCHEMY_WEBHOOK_URL = 'https://dashboard.alchemy.com/api/update-webhook-addresses';

/* Map network -> webhook_id from environment */
const WEBHOOK_IDS = {
  ERC20: process.env.ALCHEMY_WEBHOOK_ID_ERC20 || '',
  BEP20: process.env.ALCHEMY_WEBHOOK_ID_BEP20 || '',
  BTC:   process.env.ALCHEMY_WEBHOOK_ID_BTC || ''
};

/* EVM addresses are case-insensitive, so they are sent lower-cased; Bitcoin legacy (base58) addresses are case-sensitive and are sent as-is. */
const normalise = (network, address) => network === 'BTC' ? address : String(address).toLowerCase();

/**
 * Add addresses to a network's Alchemy webhook. Returns true when Alchemy accepted the request.
 * @param {string} network - 'ERC20' | 'BEP20' | 'BTC'
 * @param {string[]} addresses
 */
async function addAddressesToWebhook(network, addresses) {
  const webhookId = WEBHOOK_IDS[network];
  if (!webhookId || !ALCHEMY_AUTH_TOKEN) {
    console.warn(`Alchemy webhook credentials missing for ${network} (need ALCHEMY_AUTH_TOKEN and ALCHEMY_WEBHOOK_ID_${network}) — skipping`);
    return false;
  }
  if (!addresses.length) return true;

  try {
    const res = await fetch(ALCHEMY_WEBHOOK_URL, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Alchemy-Token': ALCHEMY_AUTH_TOKEN },
      body: JSON.stringify({ webhook_id: webhookId, addresses_to_add: addresses.map(a => normalise(network, a)), addresses_to_remove: [] }),
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
      console.error(`Alchemy webhook update failed (${network}):`, res.status, await res.text());
      return false;
    }
    console.log(`✅ Added ${addresses.length} address(es) to ${network} webhook`);
    return true;
  } catch (e) {
    console.error(`Alchemy webhook add error (${network}):`, e.message);
    return false;
  }
}

/* Registers EVERY user's deposit address with the webhooks again (safe to repeat). Use after a webhook was recreated
   or if an address failed to register when it was created. Returns { network: { addresses, ok } }. */
async function resyncAllAddresses() {
  const User = require('../models/User');
  const result = {};
  for (const network of Object.keys(WEBHOOK_IDS)) {
    const users = await User.find({ [`depositAddresses.${network}`]: { $nin: ['', null] } }).select(`depositAddresses.${network}`).lean();
    const addresses = users.map(u => u.depositAddresses[network]);
    let ok = true;
    for (let i = 0; i < addresses.length; i += 200) ok = (await addAddressesToWebhook(network, addresses.slice(i, i + 200))) && ok;
    result[network] = { addresses: addresses.length, ok: addresses.length ? ok : true };
  }
  return result;
}

module.exports = { addAddressesToWebhook, resyncAllAddresses };
