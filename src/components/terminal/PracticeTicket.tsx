import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { MarketSummary } from "@/lib/feed/types";
import { fmtPrice, fmtQty, fmtUsd } from "@/lib/format";
import { applyPracticeOrder, practiceTotals, previewPractice, quoteIsFresh, type PracticeFill, type PracticeOrder, type PracticeQuote } from "@/lib/practice/ledger";
import { placePractice, usePractice } from "@/lib/practice/store";
import { mergePracticeMark, usePracticeMarks } from "@/lib/practice/marks";
import { useValuationPositions } from "@/lib/practice/valuation-positions";
import { useReserveMarks } from "@/lib/practice/reserve-marks";
import { cn } from "@/lib/utils";
import { fillPnlCard, openPnlCard, realisedPnlCard } from "@/lib/practice/pnl-card";
import { PnlCardTrigger, usePnlCard } from "./PracticePnlCardTrigger";

export function PracticeTicket({ m, quote, showFills, onFillSaved, markets }: {
  markets?: ReadonlyMap<string, MarketSummary>; m: MarketSummary; quote: PracticeQuote | null; showFills?: () => void; onFillSaved?: (fill: PracticeFill) => void;
}) {
  const { account, ready, failure } = usePractice();
  const pnlCard = usePnlCard();
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [all, setAll] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filled, setFilled] = useState<PracticeFill | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const retry = useRef<{ key: string; order: PracticeOrder } | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const position = account.positions[m.mint];
  const held = position?.qty ?? 0;
  const openPositions = useValuationPositions(ready && !failure ? Object.values(account.positions) : [], markets);
  const valuation = usePracticeMarks(openPositions, null, m.mint);
  const positionedMarketId = openPositions.find(p => p.mint === m.mint)?.marketId;
  const selectedMark = quote?.marketId === positionedMarketId
    ? mergePracticeMark(valuation[m.mint]?.marketId === positionedMarketId ? valuation[m.mint] : undefined, quote, now) : undefined;
  const marks = selectedMark ? { ...valuation, [m.mint]: selectedMark } : valuation;
  const currentMarks = useReserveMarks(openPositions, marks, m.mint);
  const total = practiceTotals({...account, positions:Object.fromEntries(openPositions.map(p => [p.mint,p]))}, currentMarks, now);
  const eligible = m.status === "active" && quoteIsFresh(quote, now) && quote.marketId === m.id && quote.mint === m.mint;
  const input = { marketId: m.id, mint: m.mint, side, amount: all ? held : Number(amount), all };
  let preview: ReturnType<typeof previewPractice> | null = null;
  let invalid: string | null = null;
  if (eligible && input.amount > 0) {
    try { preview = previewPractice(account, { ...input, id: "preview-only" }, quote, now); }
    catch (e) { invalid = e instanceof Error ? e.message : "This practice order is unavailable."; }
  }

  async function submit() {
    if (!ready || failure || inFlight.current || m.status !== "active" || !preview) return;
    if (!quoteIsFresh(quote) || quote.marketId !== m.id || quote.mint !== m.mint) {
      setError("Waiting for a current practice price.");
      return;
    }
    const key = JSON.stringify(input);
    const order = retry.current?.key === key ? retry.current.order : { ...input, id: crypto.randomUUID() };
    retry.current = { key, order };
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      // Check again before opening a transaction, then recheck price/balance in the saved transaction.
      applyPracticeOrder(account, order, quote);
      const { fill, duplicate } = await placePractice(order, quote);
      // A saved order can finish after the user has navigated to another market.
      if (!mounted.current) return;
      setFilled(fill);
      setAmount("");
      setAll(false);
      retry.current = null;
      if (!duplicate) onFillSaved?.(fill);
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn’t save this practice trade."); }
    finally { inFlight.current = false; setPending(false); }
  }
  const unavailable = failure ? "This browser can’t save practice trades."
    : !ready ? "Opening your practice account…"
    : m.status !== "active" ? "Choose an active pool to trade this token."
    : !eligible ? "Waiting for a current practice price."
    : invalid;
  function updateAmount(value: string, max = false) {
    retry.current = null;
    setAmount(value);
    setAll(max);
    setError(null);
  }

  return <section aria-label="Practice trading" className="flex flex-col gap-3 p-3">
    <div className="flex items-center justify-between gap-1">
      <h2 className="text-sm font-semibold">Paper trading</h2>
      <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium uppercase text-muted-foreground">Virtual funds</span>
    </div>
    <dl className="grid grid-cols-2 gap-2 rounded border border-border bg-background p-2 text-xs">
      <div><dt className="text-muted-foreground">Cash</dt><dd className="num font-semibold">{ready && !failure ? fmtUsd(account.cashUsd) : "—"}</dd></div>
      <div><dt className="text-muted-foreground">Equity{total.estimated ? " (est.)" : ""}</dt><dd className="num font-semibold">{ready && !failure ? fmtUsd(total.equity) : "—"}</dd></div>
      <div><dt className="text-muted-foreground">Open P&L{total.estimated ? " (est.)" : ""}</dt><dd className={cn("num", total.unrealized < 0 ? "text-down" : "text-up")}>{ready && !failure
        ? openPositions.length ? <PnlCardTrigger label="Portfolio open" value={total.unrealized} onOpen={pnlCard.open}
          build={() => openPnlCard("Portfolio", total.unrealized, openPositions.reduce((sum, p) => sum + p.costUsd, 0), total.value, total.estimated, now)} />
          : fmtUsd(total.unrealized) : "—"}</dd></div>
      <div><dt className="text-muted-foreground">Closed P&L</dt><dd className={cn("num", account.realizedUsd < 0 ? "text-down" : "text-up")}>{ready && !failure
        ? account.fills.some(f => f.side === "sell" && f.realizedUsd != null) ? <PnlCardTrigger label="Portfolio closed" value={account.realizedUsd}
          onOpen={pnlCard.open} build={() => realisedPnlCard(account.fills, account.realizedUsd, now)} /> : fmtUsd(account.realizedUsd) : "—"}</dd></div>
    </dl>
    <div className="grid grid-cols-2 gap-1 rounded bg-background p-0.5" role="group" aria-label="Trade side">
      {(["buy", "sell"] as const).map(s => <button key={s} type="button" disabled={pending}
        className={cn("rounded py-2 text-xs font-semibold capitalize", side === s ? (s === "buy" ? "bg-up text-up-foreground" : "bg-down text-down-foreground") : "text-muted-foreground")}
        aria-pressed={side === s} onClick={() => { if (side !== s) { setSide(s); updateAmount(""); } }}>{s}</button>)}
    </div>
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {side === "buy" ? "Amount (virtual USD)" : "Amount (virtual tokens)"}
      <input inputMode="decimal" disabled={pending} value={amount} onChange={e => updateAmount(e.target.value.replace(/[^0-9.]/g, ""))}
        placeholder="0.00" className="num rounded border border-input bg-background px-2 py-2 text-base text-foreground" />
    </label>
    <div className="grid grid-cols-4 gap-1.5 lg:flex lg:flex-wrap lg:gap-1" role="group"
      aria-label={side === "buy" ? "Quick buy amounts" : "Quick sell percentages"}>
      {side === "buy"
        ? [25, 50, 100, 250].map(x => <Button key={x} type="button" size="xs" variant="chip" className="h-11 min-w-0 px-1 lg:h-7 lg:px-2" disabled={pending} onClick={() => updateAmount(String(x))}>${x}</Button>)
        : [25, 50, 75, 100].map(x => <Button key={x} type="button" size="xs" variant="chip" className="h-11 min-w-0 px-1 lg:h-7 lg:px-2" disabled={pending || held <= 0}
          onClick={() => updateAmount(String(held * x / 100), x === 100)}>{x}%</Button>)}
    </div>
    {side === "sell" && <div className="text-xs text-muted-foreground">Held: <span className="num">{fmtQty(held)} {m.symbol}</span></div>}
    <dl className="grid grid-cols-2 gap-y-1 rounded border border-border bg-background p-2 text-xs">
      <dt className="text-muted-foreground">Reference price</dt><dd className="num text-right">{eligible && quote ? fmtPrice(quote.usd) : "—"}</dd>
      <dt className="text-muted-foreground">Practice fee (1%)</dt><dd className="num text-right">{preview ? fmtUsd(preview.feeUsd) : "—"}</dd>
      <dt className="text-muted-foreground">You receive</dt><dd className="num text-right">{preview ? side === "buy" ? fmtQty(preview.qty) : fmtUsd(preview.notionalUsd - preview.feeUsd) : "—"}</dd>
    </dl>
    <Button type="button" variant={side} disabled={pending || Boolean(unavailable) || !preview} onClick={() => void submit()}>
      {pending ? "Saving…" : side === "buy" ? "Paper buy" : "Paper sell"}
    </Button>
    {unavailable && <p className="text-xs text-muted-foreground" role="status">{unavailable}</p>}
    {error && <p className="text-xs text-foreground" role="alert">{error}</p>}
    {filled && <div role="status" className="rounded border border-border px-2 py-1 text-xs">
      <span>{filled.side === "buy" ? "Paper buy" : "Paper sell"} saved: {fmtQty(filled.qty)} @ {fmtPrice(filled.priceUsd)}</span>
      {filled.side === "sell" && filled.realizedUsd != null && <span className="ml-1"><PnlCardTrigger label={`${m.symbol} realised sell`}
        value={filled.realizedUsd} onOpen={pnlCard.open} build={() => fillPnlCard(filled)!} /></span>}
      {showFills && <Button type="button" size="xs" variant="ghost" onClick={showFills}>View on chart</Button>}
    </div>}
    <p className="text-[11px] text-muted-foreground">Simulated at the displayed reference price. Saved in this browser. No wallet or real funds.</p>
    {pnlCard.dialog}
  </section>;
}
