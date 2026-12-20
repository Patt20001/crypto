const express = require('express');
const { NETWORKS } = require('../utils/networkConfig');
const router = express.Router();

router.get('/', (req, res) => res.json(NETWORKS));

router.get('/:id', (req, res) => {
  const n = NETWORKS.find(x => x.id === req.params.id);
  if (!n) return res.status(404).json({ error: 'Unknown network' });
  res.json(n);
});

module.exports = router;
