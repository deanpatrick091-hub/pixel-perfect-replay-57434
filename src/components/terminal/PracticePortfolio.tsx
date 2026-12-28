import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { fmtPrice, fmtQty, fmtUsd } from "@/lib/format";
import { useFeed } from "@/lib/feed/client";
import { practiceTotals, quoteIsFresh } from "@/lib/practice/ledger";
import { usePracticeMarks } from "@/lib/practice/marks";
import { useReserveMarks } from "@/lib/practice/reserve-marks";
import { useValuationPositions } from "@/lib/practice/valuation-positions";
import { usePractice } from "@/lib/practice/store";
import { fillPnlCard, openPnlCard, realisedPnlCard } from "@/lib/practice/pnl-card";
import { PnlCardTrigger, usePnlCard } from "./PracticePnlCardTrigger";
import { PaperBadge } from "./bits";

function LedgerTable({ title, headings, children }: { title: string; headings: string[]; children: ReactNode }) {
  return (
    <section className="panel overflow-hidden">
      <h2 className="border-b border-border px-3 py-2 text-sm font-semibold">{title}</h2>
      <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>{headings.map(heading => <th key={heading} scope="col" className="px-3 py-2 font-normal">{heading}</th>)}</tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </section>
  );
}

export function PracticePortfolio() {
  const { account, ready, failure } = usePractice();
  const pnlCard = usePnlCard();
  const feed = useFeed();
  const positions = useValuationPositions(ready && !failure ? Object.values(account.positions) : [], feed.markets);
  const indexed = usePracticeMarks(positions, feed.workerUrl);
  const marks = useReserveMarks(positions, indexed);
  const now = Date.now();
  const totals = practiceTotals({...account, positions:Object.fromEntries(positions.map(p => [p.mint,p]))}, marks, now);
  const stats = [
    ["Virtual cash", account.cashUsd],
    ["Positions value", totals.value],
    ["Equity", totals.equity],
    ["Unrealised P&L", totals.unrealized],
    ["Realised P&L", account.realizedUsd],
    ["Fees paid", account.feesUsd],
  ] as const;
  return (
    <section className="space-y-3" aria-label="Practice portfolio">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-sm font-semibold">Practice portfolio</h1>
        <PaperBadge />
        <p className="basis-full text-xs text-muted-foreground">No real funds. Your practice account and trades are saved to your Bondfire account.</p>
      </div>
      {failure && <p role="status" className="text-xs text-muted-foreground">Couldn’t load your practice account. Check your connection and try again.</p>}
      {!ready ? <p role="status" className="text-xs text-muted-foreground">Loading your practice account…</p> : !failure && <>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {stats.map(([label, value], index) => (
            <div key={label} className="panel px-3 py-2">
              <dt className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}{totals.estimated && index >= 1 && index <= 3 ? " (est.)" : ""}</dt>
              <dd className="num text-sm font-semibold">
                {index === 3 && positions.length > 0 ? <PnlCardTrigger value={value} label="Portfolio unrealised"
                  onOpen={pnlCard.open} build={() => openPnlCard("Portfolio", value, positions.reduce((sum, p) => sum + p.costUsd, 0), totals.value, totals.estimated, now)} />
                  : index === 4 && account.fills.some(f => f.side === "sell" && f.realizedUsd != null) ? <PnlCardTrigger value={value}
                    label="Portfolio realised" onOpen={pnlCard.open} build={() => realisedPnlCard(account.fills, value, now)} /> : fmtUsd(value)}
              </dd>
            </div>
          ))}
        </dl>
        {totals.estimated && <p className="text-xs text-muted-foreground">When a current quote is unavailable, we use your last practice fill price, not a live quote.</p>}
        <LedgerTable title="Open positions" headings={["Token", "Quantity", "Avg entry", "Mark", "Value", "Unrealised P&L"]}>
          {positions.length === 0
            ? <tr><td colSpan={6} className="px-3 py-3 text-muted-foreground">No practice positions yet. <Link className="underline" to="/">Find a market</Link></td></tr>
            : positions.map(p => {
              const q = marks[p.mint] ?? null;
              const live = quoteIsFresh(q, now) && q.marketId === p.marketId && q.mint === p.mint;
              const mark = live ? q.usd : p.lastFillUsd;
              const value = p.qty * mark;
              return <tr key={p.mint} className="border-t border-border/40">
                <th scope="row" className="px-3 py-1.5 font-semibold"><Link className="hover:text-primary" to="/m/$marketId" params={{ marketId: p.marketId }}>{p.symbol ?? p.mint.slice(0, 6)}</Link></th>
                <td className="num px-3 py-1.5">{fmtQty(p.qty)}</td>
                <td className="num px-3 py-1.5">{fmtPrice(p.costUsd / p.qty)}</td>
                <td className="num px-3 py-1.5">{fmtPrice(mark)}<span className="ml-1 text-[10px] text-muted-foreground">{live ? "Current" : "Last fill"}</span></td>
                <td className="num px-3 py-1.5">{fmtUsd(value)}</td>
                <td className="num px-3 py-1.5"><PnlCardTrigger value={value - p.costUsd}
                  label={`${p.symbol ?? p.mint.slice(0, 6)} unrealised`} onOpen={pnlCard.open}
                  build={() => openPnlCard(p.symbol ?? p.mint.slice(0, 6), value - p.costUsd, p.costUsd, value, !live, now)} /></td>
              </tr>;
            })}
        </LedgerTable>
        <LedgerTable title="Practice fills" headings={["Time", "Token", "Side", "Quantity", "Price", "Notional", "Fee", "Realised P&L"]}>
          {account.fills.length === 0
            ? <tr><td colSpan={8} className="px-3 py-3 text-muted-foreground">No practice fills yet.</td></tr>
            : account.fills.map(f => <tr key={f.id} className="border-t border-border/40">
              <td className="px-3 py-1.5 text-muted-foreground"><time dateTime={new Date(f.time).toISOString()}>{new Date(f.time).toLocaleString()}</time></td>
              <td className="px-3 py-1.5"><Link className="hover:text-primary" to="/m/$marketId" params={{ marketId: f.marketId }}>{f.symbol ?? f.mint.slice(0, 6)}</Link></td>
              <td className={f.side === "buy" ? "px-3 py-1.5 text-up" : "px-3 py-1.5 text-down"}>{f.side === "buy" ? "Buy" : "Sell"}</td>
              <td className="num px-3 py-1.5">{fmtQty(f.qty)}</td>
              <td className="num px-3 py-1.5">{fmtPrice(f.priceUsd)}</td>
              <td className="num px-3 py-1.5">{fmtUsd(f.notionalUsd)}</td>
              <td className="num px-3 py-1.5">{fmtUsd(f.feeUsd)}</td>
              <td className="num px-3 py-1.5">{f.side === "sell" && f.realizedUsd != null
                ? <PnlCardTrigger value={f.realizedUsd} label={`${f.symbol ?? f.mint.slice(0, 6)} realised sell`}
                  onOpen={pnlCard.open} build={() => fillPnlCard(f)!} /> : fmtUsd(f.realizedUsd)}</td>
            </tr>)}
        </LedgerTable>
      </>}
      {pnlCard.dialog}
    </section>
  );
}
