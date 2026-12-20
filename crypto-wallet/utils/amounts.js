/* Raw on-chain integer amount (hex or decimal string) -> decimal number, using the token's real decimals. */
function toDecimal(raw, decimals) {
  let v; try { v = BigInt(raw); } catch { return NaN; }
  if (v < 0n) return NaN;
  const s = v.toString().padStart(decimals + 1, '0');
  return Number(`${s.slice(0, s.length - decimals)}.${s.slice(s.length - decimals)}`);
}
module.exports = { toDecimal };
