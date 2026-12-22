import { useEffect, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PracticeFill } from "@/lib/practice/ledger";
import type { FeedStatus, MarketSummary } from "@/lib/feed/types";
import { updateSavedChart } from "@/lib/chart/revisit";
import { testMarket } from "@/test/market-fixture";

const state = vi.hoisted(() => ({
  marketId: "solana:amm:test", status: "connected" as FeedStatus,
  markets: new Map<string, MarketSummary>(), tapes: new Map(), reference: null,
  workerUrl: null as string | null, setupReason: "Service asleep", lastMessageAt: 0,
  loadMarket: vi.fn(), mounts: 0, unmounts: 0, hasPracticeQuote: false,
}));
vi.mock("@/lib/feed/client", () => ({ useFeed: () => state }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: object) => ({ options, useParams: () => ({ marketId: state.marketId }) }),
  useNavigate: () => vi.fn(), Link: () => null,
}));
vi.mock("@/components/terminal/AppShell", () => ({ SetupState: () => <div>Never-connected setup</div> }));
vi.mock("@/components/terminal/bits", () => ({
  CopyButton: () => null, Delta: () => null, ExplorerLink: () => null,
  FeedBadge: () => null, StatusDot: () => null, TokenAvatar: () => null,
}));
vi.mock("@/components/terminal/PracticeTicket", () => ({ PracticeTicket: ({ quote, onFillSaved }: { quote: unknown; onFillSaved?: (fill: PracticeFill) => void }) => {
  state.hasPracticeQuote = !!quote; return <><button onClick={() => onFillSaved?.({ marketId: state.marketId } as PracticeFill)}>Save fill</button><button onClick={() => onFillSaved?.({ marketId: "other-market" } as PracticeFill)}>Other fill</button></>;
} }));
vi.mock("@/components/terminal/PriceChart", () => ({ PriceChart: () => {
  const [range, setRange] = useState(0);
  useEffect(() => { state.mounts++; return () => { state.unmounts++; }; }, []);
  return <button onClick={() => setRange(42)}>Range {range}</button>;
} }));
import { Route } from "./m.$marketId";
const Terminal = Route.options.component;

afterEach(() => {
  cleanup(); window.localStorage.clear(); state.markets.clear(); state.status = "connected"; state.marketId = "solana:amm:test";
  state.workerUrl = null; state.mounts = 0; state.unmounts = 0; vi.clearAllMocks();
});
const terminal = () => { if (!Terminal) throw new Error("Missing terminal"); return <Terminal />; };

describe("known market through outages", () => {
  it("keeps the same chart and manual range through status changes without inventing a practice quote", () => {
    state.markets.set(state.marketId, testMarket());
    const page = render(terminal());
    fireEvent.click(screen.getByRole("button", { name: "Range 0" }));
    for (const status of ["setup", "stale", "reconnecting", "connected"] as const) {
      state.status = status; page.rerender(terminal());
      expect(state.mounts).toBe(1);
      expect(state.unmounts).toBe(0);
      expect(screen.getByRole("button", { name: "Range 42" })).toBeInTheDocument();
      expect(state.hasPracticeQuote).toBe(false);
      expect(screen.queryByText(/Market feed reconnecting|Market feed is stale|Service asleep|Paper orders paused/i)).not.toBeInTheDocument();
    }
  });

  it("allocates half the old desktop height to swaps without removing mobile tabs", () => {
    state.markets.set(state.marketId, testMarket());
    const { container } = render(terminal());
    expect(container.querySelector('[class*="lg:grid-rows-"]')).toHaveClass("lg:grid-rows-[1fr_120px]");
    for (const name of ["chart", "tape", "trade"]) expect(screen.getByRole("tab", { name })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "tape" }));
    expect(screen.getByRole("tab", { name: "tape" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Live swaps")).toBeInTheDocument();
  });

  it("automatically shows the marker chart after an exact-market saved fill, without changing the default source", () => {
    state.marketId = "solana:pool:Hx48NzUo263Cy9Kgeggg542vmsB2iogPTJwCq2t8iGuR";
    state.markets.set(state.marketId, {...testMarket(),id:state.marketId});
    const page = render(terminal());
    expect(screen.getByTitle("DEX Screener chart for this exact market")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", {name:"trade"}));
    fireEvent.click(screen.getByRole("button", {name:"Other fill"}));
    expect(screen.getByRole("tab", {name:"trade"})).toHaveAttribute("aria-selected","true");
    fireEvent.click(screen.getByRole("button", {name:"Save fill"}));
    expect(screen.getByRole("tab", {name:"chart"})).toHaveAttribute("aria-selected","true");
    expect(screen.getByRole("button", {name:"Native 1s"})).toHaveAttribute("aria-pressed","true");
    expect(screen.queryByTitle("DEX Screener chart for this exact market")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name:"Chart"}));
    expect(screen.getByTitle("DEX Screener chart for this exact market")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name:"Save fill"}));
    expect(screen.getByRole("button", {name:"Native 1s"})).toHaveAttribute("aria-pressed","true");
    state.marketId = "solana:pool:Gy9FthUtgENKupP3npxP3U1JRB9UfwnSZqRQMdcRphCS";
    state.markets.set(state.marketId,{...testMarket(),id:state.marketId});
    page.rerender(terminal());
    expect(screen.getByTitle("DEX Screener chart for this exact market")).toBeInTheDocument();
  });

  it("keeps setup for unknown markets, without borrowing another market's chart", () => {
    state.markets.set("another-market", testMarket()); state.status = "setup";
    render(terminal());
    expect(state.mounts).toBe(0);
    expect(screen.getByText("Never-connected setup")).toBeInTheDocument();
  });

  it("paints a saved 1s chart with the worker asleep and hands off without losing range", () => {
    state.marketId = "solana:pool:Hx48NzUo263Cy9Kgeggg542vmsB2iogPTJwCq2t8iGuR";
    state.status = "setup";
    state.hasPracticeQuote = false;
    const now = Date.now();
    updateSavedChart({market:state.marketId,tf:"1s",source:"solana-rpc:pumpswap-buy-sell-event",
      marketKind:"amm",poolVerified:true,support:{status:"pool_verified",detail:null},state:"partial",
      coverage:"in_progress",swaps:1,provisionalSwaps:0, lastSuccessAt:now, completedAt:null,error:null,
      candles:[{t:Math.floor(now/1000)-1,o:1,h:1,l:1,c:1,v:1,buys:1,sells:0}]});
    const page = render(terminal());
    expect(screen.getByText(/Waiting for live market details/)).toBeInTheDocument();
    expect(state.hasPracticeQuote).toBe(false);
    expect(screen.getByTitle("DEX Screener chart for this exact market")).toBeInTheDocument();
    expect(state.mounts).toBe(0);
    fireEvent.click(screen.getByRole("button", { name:"Native 1s" }));
    fireEvent.click(screen.getByRole("button", { name:"Range 0" }));
    state.markets.set(state.marketId, {...testMarket(),id:state.marketId});
    state.status = "connected";
    page.rerender(terminal());
    expect(screen.getByRole("button", {name:"Range 42"})).toBeInTheDocument();
    expect(state.mounts).toBe(1);
    expect(state.unmounts).toBe(0);
  });

  it("a failed offline market reload does not discard the known market or unmount the chart", async () => {
    state.markets.set(state.marketId, testMarket()); state.workerUrl = "https://worker.example";
    state.loadMarket.mockRejectedValue(new Error("offline"));
    await act(async () => { render(terminal()); });
    expect(state.mounts).toBe(1);
    expect(state.markets.get(state.marketId)?.address).toBe("test-pool");
  });
});
