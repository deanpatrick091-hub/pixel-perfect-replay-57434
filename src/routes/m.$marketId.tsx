import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { useFeed } from "@/lib/feed/client";
import { quoteUsd } from "@/lib/feed/types";
import { fmtAge, fmtPrice, fmtQty, shortAddr } from "@/lib/format";
import { SetupState } from "@/components/terminal/AppShell";
import { CopyButton, ExplorerLink, StatusDot, TokenAvatar } from "@/components/terminal/bits";
import { readSavedChart, type SavedChart } from "@/lib/chart/revisit";
import { DexMarketStats } from "@/components/terminal/DexMarketStats";
import { PriceChart } from "@/components/terminal/PriceChart";
import { dexChartUrl, TerminalChart } from "@/components/terminal/TerminalChart";
import { PracticeTicket } from "@/components/terminal/PracticeTicket";
import { PracticeFillRail } from "@/components/terminal/PracticeFillRail";
import { usePractice } from "@/lib/practice/store";
import type { PracticeQuote } from "@/lib/practice/ledger";
import { marketPracticeQuote, usePairQuote } from "@/lib/practice/pair-quote";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/m/$marketId")({
  head: () => ({
    meta: [
      { title: "Token terminal — bondfire" },
      { name: "description", content: "Live chart, swap tape and paper order ticket for a Solana meme-coin market." },
      { property: "og:title", content: "Token terminal — bondfire" },
      { property: "og:description", content: "Live candles from real swaps and a paper order ticket." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Terminal,
});

function Terminal() {
  const { marketId } = Route.useParams();
  const feed = useFeed(`market:${marketId}`);
  const navigate = useNavigate();
  const workerUrl = feed.workerUrl;
  const [loaded, setLoaded] = useState<"loading" | "ok" | "missing">("loading");
  const [saved, setSaved] = useState<SavedChart | null>(null);
  useEffect(() => { setSaved(readSavedChart(marketId)); }, [marketId]);
  const [mobileTab, setMobileTab] = useState<"chart" | "tape" | "trade">("chart");
  const { account: practice } = usePractice();
  const [practiceQuote, setPracticeQuote] = useState<PracticeQuote | null>(null);
  const [review, setReview] = useState<{ marketId: string; seq: number } | null>(null);
  const myFills = useMemo(() => practice.fills.filter(f => f.marketId === marketId), [practice.fills, marketId]);
  function showFills() {
    setMobileTab("chart");
    setReview(v => ({ marketId, seq: (v?.seq ?? 0) + 1 }));
  }

  useEffect(() => {
    if (!workerUrl) return;
    let cancelled = false;
    setLoaded("loading");
    void feed.loadMarket(marketId, () => !cancelled).then((m) => {
      if (!cancelled) setLoaded(m ? "ok" : "missing");
    }).catch(() => {
      if (!cancelled) setLoaded("loading");
    });
    return () => { cancelled = true; };
  }, [marketId, workerUrl, feed]);

  const m = feed.markets.get(marketId);
  const orderQuote = usePairQuote(m, practiceQuote) ?? marketPracticeQuote(m, feed.reference);
  const exactSaved = saved?.market === marketId ? saved : null;
  // A saved chart is public data only. Never create a synthetic MarketSummary or order ticket.
  const hasDexRoute = dexChartUrl(marketId) !== null;
  if (!m && !exactSaved && !hasDexRoute) {
    if (feed.status === "setup") return <SetupState />;
    return (
      <div className="grid h-full place-items-center p-6 text-sm text-muted-foreground">
        {loaded === "missing" ? "This market isn't tracked by the live service (it may have been evicted or never observed)." : "Loading market…"}
      </div>
    );
  }
  const tape = m ? feed.tapes.get(marketId) ?? [] : [];
  const siblings = [...feed.markets.values()].filter((x) => x.mint === m?.mint);
  const dest = m?.migratedTo ? feed.markets.get(m.migratedTo) : null;

  return (
    <div className="flex h-full flex-col">
      {m ? <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-3 py-2">
        <div className="flex items-center gap-2">
          <TokenAvatar m={m} size={32} />
          <div>
            <div className="flex items-center gap-1.5">
              <h1 className="font-semibold">{m.symbol}</h1>
              <span className="text-xs text-muted-foreground">{m.name}</span>
            </div>
            <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <span>{m.chain}</span>·<span>mint {shortAddr(m.mint)}</span><CopyButton value={m.mint} label="mint" /><ExplorerLink address={m.mint} kind="token" />
              <span>· {m.kind === "curve" ? "curve" : "pool"} {shortAddr(m.address)}</span><CopyButton value={m.address} label="market address" /><ExplorerLink address={m.address} />
            </div>
          </div>
        </div>
        <DexMarketStats m={m} workerUrl={feed.workerUrl} onPracticeQuote={setPracticeQuote} />
        <div className="ml-auto flex items-center gap-2 text-xs">
          <label className="flex items-center gap-1 text-muted-foreground">Pool
            <select value={m.id} onChange={(e) => navigate({ to: "/m/$marketId", params: { marketId: e.target.value } })} className="rounded border border-border bg-surface px-1 py-0.5 text-foreground">
              {siblings.map((s) => <option key={s.id} value={s.id}>{s.venue} · {s.kind === "curve" ? "curve" : "pool"} · {s.quoteCcy}{s.status !== "active" ? ` (${s.status})` : ""}</option>)}
            </select>
          </label>
          <StatusDot status={feed.status} lastAt={feed.lastMessageAt} />
        </div>
      </div> : <div role="status" className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{exactSaved ? "Saved market" : "Solana market"} · {shortAddr(marketId.split(":").at(-1) ?? "")}</span>
        <span>{loaded === "missing" ? "Native market details unavailable" : "Waiting for live market details"}. Paper orders are unavailable.</span>
      </div>}

      {m?.status === "migrated" && (
        <div className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
          <span>Pre-migration history</span>
          {dest && (
            <Link to="/m/$marketId" params={{ marketId: dest.id }} className="inline-flex items-center gap-1 font-semibold text-foreground underline">Open current pool <ArrowRight className="h-3 w-3" /></Link>
          )}
        </div>
      )}

      {m && <div className="flex border-b border-border lg:hidden" role="tablist">
        {(["chart", "tape", "trade"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={mobileTab === t} onClick={() => setMobileTab(t)} className={cn("flex-1 py-2 text-xs capitalize", mobileTab === t ? "border-b-2 border-primary" : "text-muted-foreground")}>{t}</button>
        ))}
      </div>}

      <div className={cn("grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)]", m && "lg:grid-cols-[minmax(0,1fr)_300px] lg:grid-rows-[1fr_240px]")}>
        <div className={cn("min-h-[320px] min-w-0 border-border lg:border-r lg:border-b", mobileTab !== "chart" && "hidden lg:block")}>
          <TerminalChart key={marketId} marketId={marketId} showNative={review?.marketId === marketId ? review.seq : 0}
            fills={<PracticeFillRail key={review?.marketId === marketId ? review.seq : 0} fills={myFills} initiallyOpen={review?.marketId === marketId} />} native={
            <PriceChart saved={exactSaved} marketId={marketId} quoteCcy={m?.quoteCcy ?? "SOL"} tick={tape[0]?.receivedAt ?? 0}
              liveTrades={m?.tradeFeed === "live"} historyEnabled={Boolean(workerUrl)} defaultTimeframe="1s" paperFills={myFills} />
          } />
        </div>
        {m && <><aside className={cn("scroll-thin overflow-y-auto border-border lg:row-span-2", mobileTab !== "trade" && "hidden lg:block")}>
          <PracticeTicket key={m.id} m={m} quote={orderQuote} showFills={showFills} markets={feed.markets} />
        </aside>
        <div className={cn("flex min-h-0 flex-col border-border lg:border-r", mobileTab !== "tape" && "hidden lg:flex")}>
          <div className="flex items-center gap-2 border-b border-border px-2 py-1 text-xs">
            <span className="font-semibold">Live swaps</span>
            <span className="text-muted-foreground">public on-chain trades · not your paper fills</span>
          </div>
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-background text-left text-muted-foreground">
                <tr><th className="px-2 py-1 font-normal">Age</th><th className="font-normal">Side</th><th className="text-right font-normal">Price</th><th className="text-right font-normal">{m.symbol}</th><th className="text-right font-normal">{m.quoteCcy}</th><th className="px-2 text-right font-normal">Tx</th></tr>
              </thead>
              <tbody>
                {tape.length === 0 && <tr><td colSpan={6} className="p-3 text-muted-foreground">{m.tradeFeed === "live" ? "Waiting for the next swap…" : "Live swaps unavailable."}</td></tr>}
                {tape.map((t) => (
                  <tr key={t.id} className="row-in border-b border-border/40">
                    <td className="num px-2 py-1 text-muted-foreground">{fmtAge(t.receivedAt)}</td>
                    <td className={t.side === "buy" ? "text-up" : "text-down"}>{t.side}</td>
                    <td className="num text-right">{fmtPrice(quoteUsd(feed.reference, t.quoteCcy) ? t.priceQuote * quoteUsd(feed.reference, t.quoteCcy)! : null)}</td>
                    <td className="num text-right">{fmtQty(t.baseQty)}</td>
                    <td className="num text-right">{t.quoteQty.toFixed(3)}</td>
                    <td className="px-2 text-right"><a className="text-muted-foreground hover:text-foreground" href={`https://solscan.io/tx/${t.signature}`} target="_blank" rel="noreferrer">{t.signature.slice(0, 6)}</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div></>}
      </div>
    </div>
  );
}
