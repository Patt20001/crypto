/* Admin tool: credit a deposit that was missed (webhook down/paused, address not registered, server restart...).
   The transaction is looked up ON-CHAIN, so only genuine transfers to a user's deposit address can be recorded. */
const { handleTransfer, rpc, RPC_URLS } = require('../middleware/blockchainWatcher');
const { USDT, NATIVE, EVM_NETWORKS } = require('./networkConfig');
const { toDecimal } = require('./amounts');

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function recoverEvm(network, txHash) {
  const receipt = await rpc(RPC_URLS[network], 'eth_getTransactionReceipt', [txHash]);
  if (!receipt) throw new Error('Transaction not found on this network (or not mined yet)');
  if (receipt.status === '0x0') throw new Error('That transaction failed on-chain');
  const blockNumber = parseInt(receipt.blockNumber, 16);
  const found = [];

  for (const log of receipt.logs || []) {
    if (String(log.address).toLowerCase() !== USDT[network].contract) continue;     // only the genuine USDT contract
    if (log.topics?.[0] !== TRANSFER_TOPIC || log.topics.length !== 3) continue;
    found.push({ toAddress: '0x' + log.topics[2].slice(26), amount: toDecimal(log.data, USDT[network].decimals), currency: 'USDT' });
  }
  const tx = await rpc(RPC_URLS[network], 'eth_getTransactionByHash', [txHash]);
  if (tx && tx.to && tx.value && BigInt(tx.value) > 0n) found.push({ toAddress: tx.to, amount: toDecimal(tx.value, 18), currency: NATIVE[network] });

  const results = [];
  for (const f of found) results.push({ ...f, result: await handleTransfer({ network, txHash, blockNumber, ...f }) });
  return results;
}

async function recoverBtc(txid) {
  let tx, lastErr;
  for (const base of ['https://mempool.space/api/tx/', 'https://blockstream.info/api/tx/']) {
    try { tx = await getJson(base + txid); break; } catch (e) { lastErr = e; }
  }
  if (!tx) throw new Error(`Could not look up the Bitcoin transaction (${lastErr?.message || 'unreachable'})`);
  if (!tx.status?.confirmed) throw new Error('That transaction has no confirmations yet. Try again after its first confirmation.');

  const perAddress = new Map();
  for (const out of tx.vout || []) if (out.scriptpubkey_address) perAddress.set(out.scriptpubkey_address, (perAddress.get(out.scriptpubkey_address) || 0) + Number(out.value));
  const results = [];
  for (const [toAddress, sats] of perAddress) {
    const result = await handleTransfer({ network: 'BTC', txHash: txid, toAddress, amount: sats / 1e8, currency: 'BTC', blockNumber: tx.status.block_height });
    if (result !== 'unknown-address') results.push({ toAddress, amount: sats / 1e8, currency: 'BTC', result });
  }
  return results;
}

async function recoverDeposit(network, txHash) {
  if (EVM_NETWORKS.includes(network)) {
    if (!/^0x[a-fA-F0-9]{64}$/.test(txHash)) throw new Error('Enter a valid transaction hash (0x…)');
    return { results: (await recoverEvm(network, txHash)).filter(r => r.result !== 'unknown-address') };
  }
  if (network === 'BTC') {
    if (!/^[a-fA-F0-9]{64}$/.test(txHash)) throw new Error('Enter a valid Bitcoin transaction ID');
    return { results: await recoverBtc(txHash.toLowerCase()) };
  }
  throw new Error('Unsupported network');
}

module.exports = { recoverDeposit };
