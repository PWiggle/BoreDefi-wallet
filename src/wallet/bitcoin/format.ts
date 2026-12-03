/** 1 BTC = 100_000_000 sats. */
export const SATS_PER_BTC = 100_000_000n;

/** Format a satoshi amount as "0.00000000 BTC". */
export function btcText(sats: bigint): string {
  const neg = sats < 0n;
  const v = neg ? -sats : sats;
  return `${neg ? '-' : ''}${v / SATS_PER_BTC}.${(v % SATS_PER_BTC).toString().padStart(8, '0')} BTC`;
}
