import { useEffect, useState, type ReactNode } from "react";
import { preconnect } from "react-dom";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";

const SOLANA_MARKET = /^solana:(?:curve|pool):([1-9A-HJ-NP-Za-km-z]{32,44})$/;

export function dexChartUrl(marketId: string) {
  const address = SOLANA_MARKET.exec(marketId)?.[1];
  if (!address) return null;
  const pair = `https://dexscreener.com/solana/${address}`;
  // DEX Screener's “Embed this chart” widget. No private endpoints, symbol search, or market substitution.
  const query = new URLSearchParams({
    embed: "1", loadChartSettings: "0", trades: "0", tabs: "0", info: "0",
    chartLeftToolbar: "0", chartDefaultOnMobile: "1", chartTheme: "dark",
    theme: "dark", chartStyle: "0", chartType: "marketCap", interval: "1S",
  });
  return { pair, embed: `${pair}?${query}` };
}

function DexFrame({ src, hidden }: { src: string; hidden: boolean }) {
  const [opening, setOpening] = useState(true);
  useEffect(() => {
    // An eager iframe may finish before hydration attaches onLoad. The cross-origin
    // provider owns its loading/error screen; never leave our status stuck behind it.
    const timer = window.setTimeout(() => setOpening(false), 6_000);
    return () => window.clearTimeout(timer);
  }, []);
  return <div hidden={hidden} className="relative min-h-0 flex-1 bg-background">
    {opening && <div role="status" className="pointer-events-none absolute inset-0 grid place-items-center text-xs text-muted-foreground">
      Opening market chart…
    </div>}
    <iframe title="DEX Screener chart for this exact market" src={src} loading="eager" referrerPolicy="no-referrer"
      className="relative h-full w-full border-0" onLoad={() => setOpening(false)} />
  </div>;
}

export function TerminalChart({ marketId, native, showNative = 0 }: {
  marketId: string;
  /** Native view is isolated from the external embed and remains chart-only. */
  native: ReactNode; showNative?: number;
}) {
  const dex = dexChartUrl(marketId);
  const [mode, setMode] = useState<"dex" | "native">("dex");
  const [nativeOpened, setNativeOpened] = useState(false);
  useEffect(() => {
    if (!showNative) return;
    setNativeOpened(true);
    setMode("native");
  }, [showNative]);
  if (!dex) return native;
  preconnect("https://dexscreener.com");
  return <section aria-label="Market chart" className="flex h-full min-h-[320px] flex-col">
    <div className="flex shrink-0 items-center gap-2 border-b border-border bg-surface px-2 text-xs">
      <div className="flex min-w-0 items-center gap-1 py-0.5" role="group" aria-label="Chart source">
        <Button variant="ghost" size="xs" aria-pressed={mode === "dex"} onClick={() => setMode("dex")}
          className="h-auto whitespace-nowrap rounded px-2 py-1.5 text-muted-foreground hover:text-foreground aria-pressed:bg-surface-2 aria-pressed:text-foreground">Chart</Button>
        <Button variant="ghost" size="xs" aria-pressed={mode === "native"} onClick={() => { setNativeOpened(true); setMode("native"); }}
          className="h-auto whitespace-nowrap rounded px-2 py-1.5 text-muted-foreground hover:text-foreground aria-pressed:bg-surface-2 aria-pressed:text-foreground">Native 1s</Button>
      </div>
      <a href={dex.pair} target="_blank" rel="noreferrer" aria-label="Open this exact market chart"
        className="ml-auto inline-flex shrink-0 items-center gap-1 px-1 text-muted-foreground hover:text-foreground">
        <span className="hidden sm:inline">Open pair</span><ExternalLink aria-hidden className="size-3.5" />
      </a>
    </div>
    {/* Retain exactly one selected market frame while reviewing native fills. Returning
        to the standard chart does not reload it or discard its provider-owned view. */}
    <DexFrame key={dex.embed} src={dex.embed} hidden={mode !== "dex"} />
    {nativeOpened && <div hidden={mode !== "native"} className="min-h-0 flex-1">{native}</div>}
  </section>;
}
