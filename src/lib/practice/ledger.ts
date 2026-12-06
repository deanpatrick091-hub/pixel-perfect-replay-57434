export const STARTING_CASH = 10_000;
export const FEE_RATE = 0.01;
export const QUOTE_MS = 45_000;
const MAX_FILLS = 5000;
const MAX_USD = 1_000_000;
const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const route = /^solana:(?:curve|pool):[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const finite = (n: number) => Number.isFinite(n);
const positive = (n: number) => finite(n) && n > 0;
const cents = (money: number) => Math.round(money * 100);
const dollars = (minor: number) => minor / 100;
const identifier = /^[A-Za-z0-9_-]{8,120}$/;
const EPS = 1e-8;

export type PracticeQuote = { marketId: string; mint: string; symbol: string | null; usd: number; sol: number | null; at: number };
export type PracticeFill = {
  id: string; marketId: string; mint: string; symbol: string | null; side: "buy" | "sell";
  time: number; quoteTime: number; qty: number; priceUsd: number; priceSol: number | null;
  notionalUsd: number; feeUsd: number; realizedUsd: number | null;
};
export type PracticePosition = { mint: string; symbol: string | null; marketId: string; qty: number; costUsd: number; lastFillUsd: number };
export type PracticeAccount = { version: 1; cashUsd: number; realizedUsd: number; feesUsd: number; positions: Record<string, PracticePosition>; fills: PracticeFill[] };
export const newPractice = (): PracticeAccount => ({ version: 1, cashUsd: STARTING_CASH, realizedUsd: 0, feesUsd: 0, positions: {}, fills: [] });
export type PracticeOrder = {
  id: string; marketId: string; mint: string; side: "buy" | "sell"; amount: number;
  all?: boolean;
};
export type PracticeResult = { account: PracticeAccount; fill: PracticeFill; duplicate: boolean };
export type PracticePreview = Pick<PracticeFill, "qty" | "notionalUsd" | "feeUsd" | "realizedUsd"> & { cashAfterUsd: number; label: string };
export function quoteIsFresh(q: PracticeQuote | null, now = Date.now()): q is PracticeQuote {
  return !!q && route.test(q.marketId) && address.test(q.mint) && positive(q.usd) && q.usd <= MAX_USD &&
    finite(q.at) && q.at <= now + 5_000 && now - q.at < QUOTE_MS &&
    (q.sol == null || positive(q.sol));
}

export function previewPractice(account: PracticeAccount, order: PracticeOrder, quote: PracticeQuote | null, now = Date.now()): PracticePreview {
  if (!quoteIsFresh(quote, now) || quote.marketId !== order.marketId || quote.mint !== order.mint) {
    throw new Error("Waiting for a current practice price.");
  }
  if (!positive(order.amount) || !identifier.test(order.id) || (order.side !== "buy" && order.side !== "sell")) {
    throw new Error("Enter a valid amount.");
  }
  const prev = account.positions[quote.mint];
  const cash = cents(account.cashUsd);
  if (order.side === "buy") {
    const total = cents(order.amount);
    if (order.amount > MAX_USD || total < 100) throw new Error("Minimum practice buy is $1.");
    if (total > cash) throw new Error("Not enough virtual cash.");
    const fee = Math.round(total * FEE_RATE);
    const notional = total - fee;
    const qty = dollars(notional) / quote.usd;
    if (!positive(qty) || !finite(qty + (prev?.qty ?? 0))) throw new Error("This quote can’t be used.");
    return { qty, notionalUsd: dollars(notional), feeUsd: dollars(fee), cashAfterUsd: dollars(cash - total),
      realizedUsd: null, label: "You get (virtual tokens)" };
  }
  if (!prev || !positive(prev.qty)) throw new Error("No virtual tokens to sell.");
  const qty = order.all ? prev.qty : order.amount;
  if (qty > prev.qty) throw new Error("Not enough virtual tokens.");
  const total = cents(qty * quote.usd);
  if (!Number.isSafeInteger(total) || total > cents(MAX_USD) || total < 1) throw new Error("This sale is outside the practice limits.");
  const fee = Math.round(total * FEE_RATE);
  const basis = qty === prev.qty ? cents(prev.costUsd) : Math.round(cents(prev.costUsd) * (qty / prev.qty));
  const net = total - fee;
  return { qty, notionalUsd: dollars(total), feeUsd: dollars(fee), cashAfterUsd: dollars(cash + net),
    realizedUsd: dollars(net - basis), label: "You get (virtual cash)" };
}

export function applyPracticeOrder(account: PracticeAccount, order: PracticeOrder, quote: PracticeQuote | null, now = Date.now()): PracticeResult {
  const previous = account.fills.find(f => f.id === order.id);
  if (previous) {
    if (previous.marketId !== order.marketId || previous.side !== order.side || previous.mint !== order.mint) throw new Error("Duplicate trade identifier.");
    return { account, fill: previous, duplicate: true };
  }
  if (account.fills.length >= MAX_FILLS) throw new Error("This practice account has reached its trade-history limit.");
  const p = previewPractice(account, order, quote, now);
  if (!quote) throw new Error("Waiting for a current practice price.");
  const prev = account.positions[quote.mint];
  const buying = order.side === "buy";
  const totalQty = buying ? (prev?.qty ?? 0) + p.qty : prev!.qty - p.qty;
  const cost = buying ? cents(prev?.costUsd ?? 0) + cents(p.notionalUsd) + cents(p.feeUsd)
    : cents(prev!.costUsd) - (cents(p.notionalUsd) - cents(p.feeUsd) - cents(p.realizedUsd!));
  const positions = { ...account.positions };
  if (!buying && totalQty === 0) delete positions[quote.mint];
  else positions[quote.mint] = { mint: quote.mint, symbol: quote.symbol, marketId: quote.marketId, qty: totalQty,
    costUsd: dollars(Math.max(0, cost)), lastFillUsd: quote.usd };
  const fill: PracticeFill = { id: order.id, marketId: quote.marketId, mint: quote.mint, symbol: quote.symbol, side: order.side,
    time: now, quoteTime: quote.at, qty: p.qty, priceUsd: quote.usd, priceSol: quote.sol,
    notionalUsd: p.notionalUsd, feeUsd: p.feeUsd, realizedUsd: p.realizedUsd };
  return { account: { ...account, cashUsd: p.cashAfterUsd, positions, fills: [fill, ...account.fills],
    feesUsd: dollars(cents(account.feesUsd) + cents(p.feeUsd)),
    realizedUsd: dollars(cents(account.realizedUsd) + cents(p.realizedUsd ?? 0)) }, fill, duplicate: false };
}

/** Reuse exact-market public marks when available. Otherwise use a clearly labeled last-trade estimate. */
export function practiceTotals(account: PracticeAccount, marks: Record<string, PracticeQuote>, now = Date.now()) {
  let value = 0, unrealized = 0, estimated = false;
  for (const position of Object.values(account.positions)) {
    const q = marks[position.mint] ?? null;
    const live = quoteIsFresh(q, now) && q.mint === position.mint && q.marketId === position.marketId;
    const mark = live ? q.usd : position.lastFillUsd;
    const v = position.qty * mark;
    value += v;
    unrealized += v - position.costUsd;
    if (!live) estimated = true;
  }
  return { value, unrealized: Math.abs(unrealized) < EPS ? 0 : unrealized, equity: account.cashUsd + value, estimated };
}
