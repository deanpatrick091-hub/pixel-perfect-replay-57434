import { useEffect, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FeedStatus, MarketSummary } from "@/lib/feed/types";
import { testMarket } from "@/test/market-fixture";

const state = vi.hoisted(() => ({
  marketId: "solana:amm:test", status: "connected" as FeedStatus,
  markets: new Map<string, MarketSummary>(), tapes: new Map(), reference: null,
  workerUrl: null as string | null, setupReason: "Service asleep", lastMessageAt: 0,
  loadMarket: vi.fn(), mounts: 0, unmounts: 0, connected: false,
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
vi.mock("@/components/terminal/OrderTicket", () => ({ OrderTicket: ({ feedConnected }: { feedConnected: boolean }) => {
  state.connected = feedConnected; return null;
} }));
vi.mock("@/components/terminal/PriceChart", () => ({ PriceChart: () => {
  const [range, setRange] = useState(0);
  useEffect(() => { state.mounts++; return () => { state.unmounts++; }; }, []);
  return <button onClick={() => setRange(42)}>Range {range}</button>;
} }));
import { Route } from "./m.$marketId";
const Terminal = Route.options.component;

afterEach(() => {
  cleanup(); state.markets.clear(); state.status = "connected"; state.marketId = "solana:amm:test";
  state.workerUrl = null; state.mounts = 0; state.unmounts = 0; vi.clearAllMocks();
});
const terminal = () => { if (!Terminal) throw new Error("Missing terminal"); return <Terminal />; };

describe("known market through outages", () => {
  it("keeps the same chart and manual range mounted through setup, stale and reconnection; gates orders", () => {
    state.markets.set(state.marketId, testMarket());
    const page = render(terminal());
    fireEvent.click(screen.getByRole("button", { name: "Range 0" }));
    for (const status of ["setup", "stale", "reconnecting", "connected"] as const) {
      state.status = status; page.rerender(terminal());
      expect(state.mounts).toBe(1);
      expect(state.unmounts).toBe(0);
      expect(screen.getByRole("button", { name: "Range 42" })).toBeInTheDocument();
      expect(state.connected).toBe(status === "connected");
    }
  });

  it("keeps setup for unknown markets, without borrowing another market's chart", () => {
    state.markets.set("another-market", testMarket()); state.status = "setup";
    render(terminal());
    expect(state.mounts).toBe(0);
    expect(screen.getByText("Never-connected setup")).toBeInTheDocument();
  });

  it("a failed offline market reload does not discard the known market or unmount the chart", async () => {
    state.markets.set(state.marketId, testMarket()); state.workerUrl = "https://worker.example";
    state.loadMarket.mockRejectedValue(new Error("offline"));
    await act(async () => { render(terminal()); });
    expect(state.mounts).toBe(1);
    expect(state.markets.get(state.marketId)?.address).toBe("test-pool");
  });
});