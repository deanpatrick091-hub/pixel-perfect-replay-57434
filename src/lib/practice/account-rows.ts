import { newPractice, type PracticeAccount, type PracticeFill } from "./ledger";

export type AccountRow = { cash_cents: number; realized_cents: number; fees_cents: number; revision: number };
export type PositionRow = { mint: string; symbol: string | null; market_id: string; qty: number; cost_cents: number; last_fill_usd: number };
export type FillRow = {
  id: string; market_id: string; mint: string; symbol: string | null; side: string; filled_at: string; quote_at: string;
  qty: number; price_usd: number; price_sol: number | null; notional_cents: number; fee_cents: number; realized_cents: number | null;
};

const usd = (cents: number) => Number(cents) / 100;

export function fillFromRow(r: FillRow): PracticeFill {
  return {
    id: r.id, marketId: r.market_id, mint: r.mint, symbol: r.symbol, side: r.side === "sell" ? "sell" : "buy",
    time: Date.parse(r.filled_at), quoteTime: Date.parse(r.quote_at), qty: Number(r.qty), priceUsd: Number(r.price_usd),
    priceSol: r.price_sol == null ? null : Number(r.price_sol), notionalUsd: usd(r.notional_cents), feeUsd: usd(r.fee_cents),
    realizedUsd: r.realized_cents == null ? null : usd(r.realized_cents),
  };
}

/** The account as the server recorded it. No row yet means a new account that has not traded. */
export function accountFromRows(account: AccountRow | null, positions: PositionRow[], fills: FillRow[]): PracticeAccount {
  if (!account) return newPractice();
  return {
    version: 1, cashUsd: usd(account.cash_cents), realizedUsd: usd(account.realized_cents), feesUsd: usd(account.fees_cents),
    positions: Object.fromEntries(positions.map(p => [p.mint, {
      mint: p.mint, symbol: p.symbol, marketId: p.market_id, qty: Number(p.qty), costUsd: usd(p.cost_cents), lastFillUsd: Number(p.last_fill_usd),
    }])),
    fills: fills.map(fillFromRow),
  };
}
