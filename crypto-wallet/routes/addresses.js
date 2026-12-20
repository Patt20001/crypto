const express = require('express');
const Address = require('../models/Address');
const { auth } = require('../middleware/auth');
const { NETWORK_IDS } = require('../utils/networkConfig');
const { isValidBtcAddress } = require('../utils/btc');
const router = express.Router();

router.get('/', auth, async (req, res) => {
  const list = await Address.find({ user: req.user._id }).sort({ createdAt: -1 });
  res.json(list);
});

router.post('/', auth, async (req, res) => {
  const { label, address, network = 'ERC20' } = req.body;
  if (!label || !address) return res.status(400).json({ error: 'Label and address required' });
  if (!NETWORK_IDS.includes(network)) return res.status(400).json({ error: 'Unsupported network' });
  const valid = network === 'BTC' ? isValidBtcAddress(address) : /^0x[a-fA-F0-9]{40}$/.test(address);
  if (!valid) return res.status(400).json({ error: `Invalid ${network} address` });
  try {
    const a = await Address.create({ user: req.user._id, label, address, network });
    res.json(a);
  } catch (e) {
    if (e.code === 11000) return res.status(409).json({ error: 'Address already saved' });
    res.status(500).json({ error: e.message });
  }
});

router.delete('/:id', auth, async (req, res) => {
  await Address.deleteOne({ _id: req.params.id, user: req.user._id });
  res.json({ ok: true });
});

module.exports = router;