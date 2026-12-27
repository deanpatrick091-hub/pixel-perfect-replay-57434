import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { membershipView } from "@/lib/billing/stripe.server";
import { fillFromRow, type FillRow } from "./account-rows";
import { quoteIsFresh, type PracticeFill, type PracticeQuote } from "./ledger";
import { parsePairQuote } from "./pair-quote";

export type AccountOrder = { id: string; marketId: string; mint: string; side: "buy" | "sell"; amount: number; all: boolean };
export type AccountOrderResult =
  | { ok: true; fill: PracticeFill; duplicate: boolean; revision: number }
  | { ok: false; code: "membership" | "quote" | "rejected" | "unavailable"; error: string };

export const MEMBERSHIP_REQUIRED = "An active Bondfire membership is required to place paper trades.";
const NO_QUOTE = "Waiting for a current practice price.";
const MARKET = /^solana:(?:curve|pool):([1-9A-HJ-NP-Za-km-z]{32,44})$/;

/**
 * The price for one exact market, fetched by the server itself from the public pair listing.
 * The pair address, token and SOL quote must all match; anything else, or a slow or failed
 * request, means no price and the order is refused rather than filled at a client value.
 */
export async function serverPairQuote(marketId: string, mint: string, fetcher: typeof fetch = fetch): Promise<PracticeQuote | null> {
  const address = MARKET.exec(marketId)?.[1];
  if (!address) return null;
  try {
    const res = await fetcher(`https://api.dexscreener.com/latest/dex/pairs/solana/${address}`,
      { redirect: "manual", signal: AbortSignal.timeout(4500), headers: { accept: "application/json" } });
    if (!res.ok) return null;
    const now = Date.now();
    const ageMs = Number(res.headers.get("age") ?? 0) * 1000;
    const upstream = Date.parse(res.headers.get("date") ?? "");
    const at = Math.min(now - (Number.isFinite(ageMs) && ageMs > 0 ? ageMs : 0), Number.isFinite(upstream) ? upstream : now);
    const body: unknown = await res.json();
    const quote = parsePairQuote(body, { marketId, mint, symbol: null }, at);
    if (!quoteIsFresh(quote)) return null;
    const pairs = (body as { pairs?: { pairAddress?: unknown; baseToken?: { symbol?: unknown } }[] }).pairs ?? [];
    const symbol = pairs.find(p => p?.pairAddress === address)?.baseToken?.symbol;
    return { ...quote, symbol: typeof symbol === "string" && symbol.length <= 32 ? symbol : null };
  } catch { return null; }
}

type MarketRow = {
  id: string; chain: string; kind: string; address: string; mint: string; quote_ccy: string; status: string;
  quote_model: string | null; price_quote: number | string | null; state_updated_at: string | null; symbol: string | null;
};
type ReferenceRow = { price: number | string | null; updated_at: string | null };
const FUTURE_MS = 5_000;
const positiveNumber = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * The practice price from the market state the worker itself delivered, the same rule the ticket used
 * before accounts: the exact market (id, address, token), on Solana, quoted in SOL, active, with a
 * quote model, a positive price and a positive SOL/USD reference. The older of the two timestamps is
 * the quote time; it must be current and neither may be in the future.
 * `refused` means this exact market is known and must not be priced another way.
 */
export function ingestedQuote(row: MarketRow | null, ref: ReferenceRow | null, marketId: string, mint: string, now = Date.now()):
  { quote: PracticeQuote } | { quote: null; refused: boolean } {
  if (!row) return { quote: null, refused: false };
  const match = /^solana:(curve|pool):([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(marketId);
  if (!match || row.id !== marketId || row.address !== match[2] || row.mint !== mint || row.kind !== (match[1] === "curve" ? "curve" : "amm") ||
    row.chain !== "solana" || row.quote_ccy !== "SOL" || row.status !== "active") return { quote: null, refused: true };
  const sol = positiveNumber(row.price_quote), fx = positiveNumber(ref?.price);
  const stateAt = Date.parse(row.state_updated_at ?? ""), fxAt = Date.parse(ref?.updated_at ?? "");
  if (!row.quote_model || !sol || !fx || !Number.isFinite(stateAt) || !Number.isFinite(fxAt) ||
    stateAt > now + FUTURE_MS || fxAt > now + FUTURE_MS) return { quote: null, refused: false };
  const quote = { marketId, mint, symbol: row.symbol && row.symbol.length <= 32 ? row.symbol : null, usd: sol * fx, sol, at: Math.min(stateAt, fxAt) };
  return quoteIsFresh(quote, now) ? { quote } : { quote: null, refused: false };
}

/**
 * Worker-delivered state first (covers new launches no public listing has indexed yet), then one
 * bounded exact-pair lookup. Read-only: nothing here writes market, feed or chart data.
 */
export async function serverPracticeQuote(marketId: string, mint: string): Promise<PracticeQuote | null> {
  const [market, reference] = await Promise.all([
    supabaseAdmin.from("markets").select("id,chain,kind,address,mint,quote_ccy,status,quote_model,price_quote,state_updated_at,symbol").eq("id", marketId).maybeSingle(),
    supabaseAdmin.from("reference_prices").select("price,updated_at").eq("pair", "SOL/USD").maybeSingle(),
  ]);
  if (market.error) return null;
  const own = ingestedQuote(market.data as MarketRow | null, reference.error ? null : reference.data as ReferenceRow | null, marketId, mint);
  if (own.quote) return own.quote;
  if (own.refused) return null;
  return serverPairQuote(marketId, mint);
}

/** `userId` comes from the verified session only. The price and all balances are decided here and in SQL. */
export async function placeAccountOrder(userId: string, order: AccountOrder): Promise<AccountOrderResult> {
  const { data: row, error: readError } = await supabaseAdmin.from("memberships")
    .select("mode,status,currency,current_period_end,cancel_at_period_end").eq("user_id", userId).limit(2);
  if (readError) return { ok: false, code: "unavailable", error: "Couldn’t confirm your membership. Try again." };
  let membership;
  try { membership = await membershipView(userId, row, false); }
  catch { return { ok: false, code: "unavailable", error: "Couldn’t confirm your membership. Try again." }; }
  if (!membership.active) return { ok: false, code: "membership", error: MEMBERSHIP_REQUIRED };

  const quote = await serverPracticeQuote(order.marketId, order.mint);
  if (!quote) return { ok: false, code: "quote", error: NO_QUOTE };

  const { data, error } = await supabaseAdmin.rpc("apply_practice_order", {
    p_user_id: userId, p_order_id: order.id, p_market_id: order.marketId, p_mint: order.mint, p_symbol: quote.symbol as string, // may be null: the function accepts a missing symbol
    p_side: order.side, p_amount: order.amount, p_all: order.all, p_price_usd: quote.usd, p_price_sol: quote.sol as number,
    p_quote_at: new Date(quote.at).toISOString(),
  });
  if (error) {
    if (error.code === "42501") return { ok: false, code: "membership", error: MEMBERSHIP_REQUIRED };
    // P0001 carries one of the order function's own plain-language refusals.
    if (error.code === "P0001") return { ok: false, code: "rejected", error: error.message };
    console.error("[practice] order failed", error.code);
    return { ok: false, code: "unavailable", error: "Couldn’t save this practice trade." };
  }
  const result = data as { duplicate?: boolean; revision?: number; fill?: FillRow } | null;
  if (!result?.fill) return { ok: false, code: "unavailable", error: "Couldn’t save this practice trade." };
  return { ok: true, fill: fillFromRow(result.fill), duplicate: result.duplicate === true, revision: result.revision ?? 0 };
}
