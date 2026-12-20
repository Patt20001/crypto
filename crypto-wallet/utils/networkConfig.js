/* Single source of truth for supported deposit/withdrawal networks.
   Used by the networks API, wallet routes, deposit watcher and webhook handler. */

const BTC_CONFIRMATIONS = Number(process.env.BTC_REQUIRED_CONFIRMATIONS) || 3;

const NETWORKS = [
  {
    id: 'BTC', name: 'Bitcoin', color: '#f7931a', confirmations: BTC_CONFIRMATIONS,
    explorer: 'https://mempool.space/address/', txExplorer: 'https://mempool.space/tx/',
    currencies: [{ symbol: 'BTC', minDeposit: 0.0001, minWithdraw: 0.001, fee: 0.0002, decimals: 8 }]
  },
  {
    id: 'ERC20', name: 'Ethereum (ERC20)', color: '#627eea', confirmations: 12,
    explorer: 'https://etherscan.io/address/', txExplorer: 'https://etherscan.io/tx/',
    currencies: [
      { symbol: 'USDT', minDeposit: 10,    minWithdraw: 20,    fee: 8,     decimals: 2 },
      { symbol: 'ETH',  minDeposit: 0.001, minWithdraw: 0.005, fee: 0.003, decimals: 6 }
    ]
  },
  {
    id: 'BEP20', name: 'BNB Chain (BEP20)', color: '#f0b90b', confirmations: 15,
    explorer: 'https://bscscan.com/address/', txExplorer: 'https://bscscan.com/tx/',
    currencies: [
      { symbol: 'USDT', minDeposit: 1,    minWithdraw: 5,    fee: 0.5,   decimals: 2 },
      { symbol: 'BNB',  minDeposit: 0.01, minWithdraw: 0.05, fee: 0.001, decimals: 4 }
    ]
  }
];

// On-chain token details (used to make sure a "USDT" deposit really is the genuine USDT contract)
const USDT = {
  ERC20: { contract: '0xdac17f958d2ee523a2206206994597c13d831ec7', decimals: 6 },
  BEP20: { contract: '0x55d398326f99059ff775485246999027b3197955', decimals: 18 }
};
const NATIVE = { ERC20: 'ETH', BEP20: 'BNB', BTC: 'BTC' };
const EVM_NETWORKS = ['ERC20', 'BEP20'];
const NETWORK_IDS = NETWORKS.map(n => n.id);

const byId = id => NETWORKS.find(n => n.id === id);
const currencyRule = (network, symbol) => byId(network)?.currencies.find(c => c.symbol === symbol) || null;
const requiredConfirmations = network => byId(network)?.confirmations || 0;

module.exports = { NETWORKS, NETWORK_IDS, EVM_NETWORKS, USDT, NATIVE, byId, currencyRule, requiredConfirmations };
