/** Landing-only, deterministic illustrative story. No real feed, token identity, API or account imports. */
export const STORY_SECONDS = 18;
export const START_CASH_CENTS = 1_000_000;
export const BUY_CENTS = 50_000;
export const ENTRY_INDEX = 21;
export const EXIT_INDEX = 34;
export const BUY_AT = 8.1;
export const SELL_AT = 13.1;

const closes = [21, 21, 21.15, 21.2, 21.8, 24.7, 17.8, 32.5, 19.4, 21.6, 21.1, 21.0, 21.2, 21.7, 22.9, 23.8, 27, 28, 30, 29, 30, 32, 31.4, 33, 34, 34.5, 35.2, 37.4, 59, 84, 77, 92, 86, 97, 99, 89, 58, 36, 12, 16, 14, 18, 16, 15] as const;
export type Candle = { open: number; close: number; high: number; low: number; volume: number };
export const CANDLES: Candle[] = closes.map((close, i) => {
  const open = i === 0 ? 20 : closes[i - 1]!;
  const spread = Math.abs(close - open);
  const wick = 0.6 + ((i * 17) % 8) * 0.21;
  return { open, close, high: Math.max(open, close) + wick + (spread > 12 ? 2 : 0), low: Math.min(open, close) - wick, volume: Math.min(1, 0.12 + spread / 25 + ((i * 11) % 10) / 100) };
});
export const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
export const smooth = (x: number) => { const p = clamp(x); return p * p * (3 - 2 * p); };
export const mix = (a: number, b: number, p: number) => a + (b - a) * p;

/** Value in displayed price units (millionths of a dollar). Position uses exact notional ratio. */
export function frameAt(seconds: number) {
  const t = clamp(seconds, 0, STORY_SECONDS);
  let index = t < 3 ? 15 : t < 6 ? mix(15, 20, smooth((t - 3) / 3)) :
    t < BUY_AT ? mix(20, ENTRY_INDEX, smooth((t - 6) / (BUY_AT - 6))) :
    t < 9 ? mix(ENTRY_INDEX, 25, smooth((t - BUY_AT) / (9 - BUY_AT))) :
    t < 12 ? mix(25, 33, smooth((t - 9) / 3)) :
    t < SELL_AT ? mix(33, EXIT_INDEX, smooth((t - 12) / (SELL_AT - 12))) :
    t < 15 ? mix(EXIT_INDEX, 40, smooth((t - SELL_AT) / (15 - SELL_AT))) : 40;
  // At exact fill instants the rendered candle close is exact; sale proceeds stay unchanged after the rug.
  if (t === BUY_AT) index = ENTRY_INDEX;
  if (t === SELL_AT) index = EXIT_INDEX;
  const last = Math.floor(index);
  const fraction = index - last;
  const price = mix(CANDLES[last]!.close, CANDLES[Math.min(last + 1, CANDLES.length - 1)]!.close, fraction);
  const entryPrice = CANDLES[ENTRY_INDEX]!.close;
  const exitPrice = CANDLES[EXIT_INDEX]!.close;
  const entered = t >= BUY_AT;
  const closed = t >= SELL_AT;
  const proceedsCents = Math.round(BUY_CENTS * exitPrice / entryPrice);
  const positionCents = entered && !closed ? Math.round(BUY_CENTS * price / entryPrice) : 0;
  const cashCents = !entered ? START_CASH_CENTS : closed ? START_CASH_CENTS - BUY_CENTS + proceedsCents : START_CASH_CENTS - BUY_CENTS;
  const realisedCents = closed ? proceedsCents - BUY_CENTS : 0;
  const unrealisedCents = entered && !closed ? positionCents - BUY_CENTS : 0;
  return { t, index, last, fraction, price, entered, closed, cashCents, positionCents,
    equityCents: cashCents + positionCents, realisedCents, unrealisedCents,
    pnlCents: realisedCents + unrealisedCents,
    phase: t < 3 ? "01 / The pulse" : t < 6 ? "02 / The market" : t < 9 ? "03 / The entry" : t < 12 ? "04 / The move" : t < 15 ? "05 / The exit" : "06 / Reset" };
}
export type StoryFrame = ReturnType<typeof frameAt>;
export const usd = (cents: number) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const signedUsd = (cents: number) => cents > 0 ? "+" + usd(cents) : usd(cents);
