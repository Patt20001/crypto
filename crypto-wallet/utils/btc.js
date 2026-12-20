/* Bitcoin address helpers (no external dependencies).
   - Native SegWit (bech32, "bc1q…") encoding for deposit addresses (BIP173/BIP84)
   - Address validation for withdrawals: bech32/bech32m (SegWit, Taproot) and legacy base58check (1…, 3…) */
const crypto = require('crypto');
const sha256 = b => crypto.createHash('sha256').update(b).digest();
const ripemd160 = b => crypto.createHash('ripemd160').update(b).digest();

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_CONST = 1, BECH32M_CONST = 0x2bc830a3;
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}
const hrpExpand = hrp => [...[...hrp].map(c => c.charCodeAt(0) >> 5), 0, ...[...hrp].map(c => c.charCodeAt(0) & 31)];

function convertBits(data, from, to, pad) {
  let acc = 0, bits = 0; const out = []; const maxv = (1 << to) - 1;
  for (const v of data) {
    if (v < 0 || (v >> from) !== 0) return null;
    acc = (acc << from) | v; bits += from;
    while (bits >= to) { bits -= to; out.push((acc >> bits) & maxv); }
  }
  if (pad) { if (bits) out.push((acc << (to - bits)) & maxv); }
  else if (bits >= from || ((acc << (to - bits)) & maxv)) return null;
  return out;
}

function encodeSegwit(hrp, version, program) {
  const data = [version, ...convertBits(Array.from(program), 8, 5, true)];
  const c = version === 0 ? BECH32_CONST : BECH32M_CONST;
  const pm = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ c;
  const checksum = Array.from({ length: 6 }, (_, i) => (pm >>> (5 * (5 - i))) & 31);
  return hrp + '1' + [...data, ...checksum].map(d => CHARSET[d]).join('');
}

function decodeSegwit(addr) {
  if (typeof addr !== 'string' || addr.length < 14 || addr.length > 90) return null;
  if (addr !== addr.toLowerCase() && addr !== addr.toUpperCase()) return null;      // no mixed case
  addr = addr.toLowerCase();
  const pos = addr.lastIndexOf('1');
  if (pos < 1 || pos + 7 > addr.length) return null;
  const hrp = addr.slice(0, pos);
  const data = [...addr.slice(pos + 1)].map(ch => CHARSET.indexOf(ch));
  if (data.some(d => d < 0)) return null;
  const pm = polymod([...hrpExpand(hrp), ...data]);
  const version = data[0];
  if (version === 0 ? pm !== BECH32_CONST : pm !== BECH32M_CONST) return null;
  const program = convertBits(data.slice(1, -6), 5, 8, false);
  if (!program || program.length < 2 || program.length > 40) return null;
  if (version === 0 && program.length !== 20 && program.length !== 32) return null;
  if (version > 16) return null;
  return { hrp, version, program };
}

function decodeBase58Check(addr) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{25,35}$/.test(addr)) return null;
  let n = 0n;
  for (const ch of addr) n = n * 58n + BigInt(B58.indexOf(ch));
  let hex = n.toString(16); if (hex.length % 2) hex = '0' + hex;
  const lead = addr.match(/^1*/)[0].length;
  const bytes = Buffer.concat([Buffer.alloc(lead), Buffer.from(hex === '00' ? '' : hex, 'hex')]);
  if (bytes.length !== 25) return null;
  const payload = bytes.subarray(0, 21);
  const check = sha256(sha256(payload)).subarray(0, 4);
  return check.equals(bytes.subarray(21)) ? { version: payload[0], hash: payload.subarray(1) } : null;
}

/* True for valid Bitcoin MAINNET addresses: bc1q… / bc1p… (SegWit, Taproot) and 1… / 3… (legacy). */
function isValidBtcAddress(addr) {
  addr = String(addr || '').trim();
  const seg = decodeSegwit(addr);
  if (seg) return seg.hrp === 'bc';
  const b58 = decodeBase58Check(addr);
  return !!b58 && (b58.version === 0x00 || b58.version === 0x05);
}

/* Native SegWit (P2WPKH) address from a compressed secp256k1 public key. */
function p2wpkhAddress(compressedPubKey) {
  const hash160 = ripemd160(sha256(Buffer.from(compressedPubKey)));
  return encodeSegwit('bc', 0, hash160);
}

module.exports = { isValidBtcAddress, p2wpkhAddress, encodeSegwit, decodeSegwit };
