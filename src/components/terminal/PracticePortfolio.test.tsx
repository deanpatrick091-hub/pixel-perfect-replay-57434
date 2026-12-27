import type { ReactNode } from "react";
import { act, cleanup, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PracticeAccount } from "@/lib/practice/ledger";
import { setWorkerAccess } from "@/lib/feed/worker-access";
import { PracticePortfolio } from "./PracticePortfolio";

vi.mock("@/lib/practice/reserve-marks", () => ({ useReserveMarks: (_: unknown, marks: unknown) => marks }));
const feed = vi.hoisted(() => ({ workerUrl: null as string | null }));
vi.mock("@/lib/feed/client", () => ({ useFeed: () => feed }));
const state = vi.hoisted(() => ({ ready: true, failure: false, account: null as PracticeAccount | null }));
vi.mock("@/lib/practice/store", () => ({ usePractice: () => state }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: ReactNode }) => <a>{children}</a> }));

const account = (): PracticeAccount => ({
  version: 1, cashUsd: 9900, realizedUsd: 14, feesUsd: 1, fills: [],
  positions: {
    mint: { mint: "mint", symbol: "DEMO", marketId: "solana:pool:example", qty: 10, costUsd: 90, lastFillUsd: 2 },
  },
});

afterEach(() => { cleanup(); state.ready = true; state.failure = false; feed.workerUrl = null; setWorkerAccess(null); vi.useRealTimers(); vi.unstubAllGlobals(); });
describe("practice portfolio", () => {
  it("separates virtual cash and realised results from estimated value", () => {
    state.account = account();
    state.account.fills.push({
      id: "test-fill", marketId: "solana:pool:example", mint: "mint", symbol: "DEMO",
      side: "sell", time: 1700000000000, quoteTime: 1700000000000, qty: 10,
      priceUsd: 2, priceSol: null, notionalUsd: 20, feeUsd: 1, realizedUsd: 14,
    });
    render(<PracticePortfolio />);
    expect(screen.getByText("$9,900.00")).toBeInTheDocument();
    expect(screen.getByText("Equity (est.)")).toBeInTheDocument();
    expect(screen.getByText("$9,920.00")).toBeInTheDocument();
    expect(screen.getByText(/last practice fill price, not a live quote/)).toBeInTheDocument();
    const [positions, fills] = screen.getAllByRole("table");
    expect(within(positions!).getByText("Last fill")).toBeInTheDocument();
    expect(within(fills!).getByText("Sell")).toBeInTheDocument();
    expect(within(fills!).getByText("$14.00")).toBeInTheDocument();
  });

  it("updates estimated equity from a fresh matching pool quote without changing cash", async () => {
    const address = "CTLNjAh25zM5kBa3z3WucrMfsax8DYKa1v4hFRnPZg2o";
    const mint = "DdXjuQjAHLeZRurBgQqdPZm8t6Asr7DxaYDcFVWLpump";
    const marketId = `solana:pool:${address}`;
    state.account = { ...account(), positions: { [mint]: { mint, marketId, symbol: "DEMO", qty: 10, costUsd: 90, lastFillUsd: 2 } } };
    feed.workerUrl = "https://pixel-perfect-market-worker.onrender.com";
    setWorkerAccess({ token: "portfolio-test-fixture", expiresAt: Date.now() + 60_000, userId: "fixture-user" });
    const f = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({
      source: "DexScreener", marketId, address, mint, quoteCcy: "SOL", priceUsd: 3, asOf: Date.now(),
    })));
    vi.stubGlobal("fetch", f);
    render(<PracticePortfolio />);
    expect(await screen.findByText("Current")).toBeInTheDocument();
    expect(screen.getByText("$9,930.00")).toBeInTheDocument();
    expect(screen.getByText("$9,900.00")).toBeInTheDocument();
    expect(screen.queryByText("Equity (est.)")).not.toBeInTheDocument();
    const workerUrl = `https://pixel-perfect-market-worker.onrender.com/api/dex-stats?market=${encodeURIComponent(marketId)}`;
    await waitFor(() => expect(f).toHaveBeenCalledWith(workerUrl, expect.objectContaining({ credentials: "omit", redirect: "error" })));
    const workerRequest = f.mock.calls.find(([url]) => url === workerUrl);
    expect(new Headers(workerRequest?.[1]?.headers).get("Authorization")).toBe("Bearer portfolio-test-fixture");
    const indexedRequest = f.mock.calls.find(([url]) => url.startsWith("https://api.dexscreener.com/"));
    expect(indexedRequest).toBeDefined();
    expect(new Headers(indexedRequest?.[1]?.headers).has("Authorization")).toBe(false);
  });

  it("reprices open P&L on the next five-second batch and leaves closed P&L alone", async () => {
    vi.useFakeTimers();
    const address = "CTLNjAh25zM5kBa3z3WucrMfsax8DYKa1v4hFRnPZg2o";
    const mint = "DdXjuQjAHLeZRurBgQqdPZm8t6Asr7DxaYDcFVWLpump";
    const marketId = `solana:pool:${address}`;
    state.account = { ...account(), positions: { [mint]: { mint, marketId, symbol: "DEMO", qty: 10, costUsd: 90, lastFillUsd: 2 } } };
    let price = "3";
    const f = vi.fn(async () => new Response(JSON.stringify({pairs: [{chainId:"solana",dexId:"pumpswap",pairAddress:address,
      baseToken:{address:mint},quoteToken:{address:"So11111111111111111111111111111111111111112"},priceUsd:price,priceNative:"0.05"}]})));
    vi.stubGlobal("fetch", f);
    await act(async () => { render(<PracticePortfolio />); });
    expect(screen.getByText("$9,930.00")).toBeInTheDocument();
    price="4";
    await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
    expect(f).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(f).toHaveBeenCalledTimes(2);
    expect(screen.getByText("$9,940.00")).toBeInTheDocument();
    expect(screen.getByText("$9,900.00")).toBeInTheDocument();
    expect(screen.getByText("$14.00")).toBeInTheDocument();
  });

  it("does not display an assumed balance while the browser ledger is loading or unavailable", () => {
    state.account = account();
    state.ready = false;
    const page = render(<PracticePortfolio />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading");
    state.ready = true;
    state.failure = true;
    page.rerender(<PracticePortfolio />);
    expect(screen.getByRole("status")).toHaveTextContent("Couldn’t load your practice account");
    expect(screen.queryByText("$9,900.00")).not.toBeInTheDocument();
  });
});
