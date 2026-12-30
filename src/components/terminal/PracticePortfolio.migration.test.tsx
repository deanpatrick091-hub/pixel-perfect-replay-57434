import { webcrypto } from "node:crypto";
import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarketSummary } from "@/lib/feed/types";
import { testMarket } from "@/test/market-fixture";
import { applyPracticeOrder, newPractice, practiceTotals, type PracticeAccount } from "@/lib/practice/ledger";
import accounts from "@/test/fixtures/cies-finalized-migration.json";
import { PracticePortfolio } from "./PracticePortfolio";
import { PracticeTicket } from "./PracticeTicket";

const marketFixture = (changes: Partial<MarketSummary>) => ({ ...testMarket(), ...changes });
const curveAddress = "5sFM5A96Uc9xZaULnXX4zCpfWXyxgLtQt2UcdVHS2khq";
const poolAddress = "FDU3HNWLC5eLUCBrUQx8XyJAS7rx8TkKL7MxAxWccEuD";
const otherAddress = "CTLNjAh25zM5kBa3z3WucrMfsax8DYKa1v4hFRnPZg2o";
const mint = "PrTbtF2f8hobyyCmCrdtY1qJEPGiycC37BrRX7qpump";
const curveId = `solana:curve:${curveAddress}`;
const poolId = `solana:pool:${poolAddress}`;
const sol = "So11111111111111111111111111111111111111112";
const feed = vi.hoisted(() => ({ workerUrl: null, markets: new Map<string, MarketSummary>() }));
vi.mock("@/lib/feed/client", () => ({ useFeed: () => feed }));
const state = vi.hoisted(() => ({ ready: true, failure: false, account: null as PracticeAccount | null }));
vi.mock("@/lib/practice/store", () => ({ usePractice: () => state, placePractice: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children, params }: { children: ReactNode; params?: { marketId: string } }) =>
  <a href={params ? "/m/" + encodeURIComponent(params.marketId) : "/"}>{children}</a> }));

function seed() {
  const now = Date.now();
  const buy = applyPracticeOrder(newPractice(),
    { id: "fixture-buy", side: "buy", amount: 100, mint, marketId: curveId },
    { marketId: curveId, mint, symbol: "CIES", usd: 1, sol: 0.02, at: now }, now);
  state.account = buy.account;
  feed.markets.set(curveId, marketFixture({id: curveId, address: curveAddress, mint, kind: "curve",
    venue: "pumpfun", quoteCcy: "SOL", status: "migrated", migratedTo: poolId}));
  feed.markets.set(poolId, marketFixture({id: poolId, address: poolAddress, mint, kind: "amm",
    venue: "pumpswap", quoteCcy: "SOL", status: "active", migratedFrom: curveId, stage: "migrated"}));
  return buy.account;
}

const pair = (pairAddress: string, dexId: string, priceUsd: string, priceNative: string) => ({
  chainId:"solana", dexId, pairAddress, baseToken:{address:mint}, quoteToken:{address:sol}, priceUsd, priceNative,
});
afterEach(() => { cleanup(); feed.markets.clear(); vi.unstubAllGlobals(); });

describe("released practice position across a verified curve migration", () => {
  function mockSources(opts: { proof?: boolean; quote?: boolean; lookalikeOnly?: boolean } = {}) {
    const {proof = true, quote = true, lookalikeOnly = false} = opts;
    return vi.fn(async (url:string, init:RequestInit) => {
      if (url.includes("publicnode.com")) {
        const {params:[addresses, cfg]} = JSON.parse(String(init.body));
        const value = addresses.map((a:string) => a === curveAddress ? accounts.curve :
          a === poolAddress && proof && cfg.commitment === "finalized" ? accounts.pool : null);
        return new Response(JSON.stringify({ result: {context:{slot:accounts.slot},value} }));
      }
      return new Response(JSON.stringify({pairs:[
        ...(quote && !lookalikeOnly ? [pair(poolAddress,"pumpswap","1.2","0.024")] : []),
        pair(otherAddress,"pumpswap","8","0.16"),
      ]}));
    });
  }

  it("marks from the exact proven pool and preserves the closed ledger and fill links", async () => {
    const before = seed();
    const serialized = JSON.stringify(before);
    vi.stubGlobal("crypto",webcrypto);
    const fetchMock = mockSources();
    vi.stubGlobal("fetch",fetchMock);
    render(<PracticePortfolio />);
    const [positions, fills] = screen.getAllByRole("table");
    await waitFor(() => {
      expect(within(positions!).getByRole("link",{name:"CIES"})).toHaveAttribute("href","/m/"+encodeURIComponent(poolId));
      expect(within(positions!).getByText("Current")).toBeInTheDocument();
    // The real WebCrypto PDA proof performs many asynchronous digests. On a constrained runner
    // they can exceed the Testing Library one-second default although the mocked RPC is instant.
    // Keep every exact-market/quote/ledger assertion and a finite bound.
    }, { timeout: 3500 });
    expect(within(positions!).getByText("$118.80")).toBeInTheDocument();
    expect(within(positions!).getByText("$18.80")).toBeInTheDocument();
    expect(within(fills!).getByRole("link",{name:"CIES"})).toHaveAttribute("href","/m/"+encodeURIComponent(curveId));
    expect(screen.getByText("$9,900.00")).toBeInTheDocument();
    expect(JSON.stringify(state.account)).toBe(serialized);
    expect(fetchMock.mock.calls.some(([url,init]) => url.includes("publicnode.com") &&
      JSON.parse(String(init.body)).params[1].commitment === "finalized")).toBe(true);
  });

  it("follows a finalized pool's reverse hint without a reciprocal curve pointer", async () => {
    seed();
    feed.markets.delete(curveId);
    vi.stubGlobal("crypto",webcrypto);
    vi.stubGlobal("fetch",mockSources());
    render(<PracticePortfolio />);
    const positions = screen.getAllByRole("table")[0]!;
    expect(await within(positions).findByText("$18.80")).toBeInTheDocument();
  });

  it("keeps the original holding if even reciprocal discovery IDs lack on-chain proof", async () => {
    seed();
    vi.stubGlobal("crypto",webcrypto);
    const fetchMock = mockSources({proof:false});
    vi.stubGlobal("fetch",fetchMock);
    render(<PracticePortfolio />);
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    const positions = screen.getAllByRole("table")[0]!;
    expect(within(positions).getByRole("link",{name:"CIES"})).toHaveAttribute("href","/m/"+encodeURIComponent(curveId));
    expect(within(positions).getByText("Last fill")).toBeInTheDocument();
    expect(within(positions).getByText("$99.00")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => url.includes(poolAddress))).toBe(false);
  });

  it("never values from another same-mint pool when the canonical pool lacks a quote", async () => {
    seed();
    vi.stubGlobal("crypto",webcrypto);
    vi.stubGlobal("fetch",mockSources({lookalikeOnly:true}));
    render(<PracticePortfolio />);
    const positions = screen.getAllByRole("table")[0]!;
    await waitFor(() => expect(within(positions).getByRole("link",{name:"CIES"})).toHaveAttribute("href","/m/"+encodeURIComponent(poolId)));
    expect(within(positions).getByText("Last fill")).toBeInTheDocument();
    expect(within(positions).getByText("$99.00")).toBeInTheDocument();
  });

  it("updates the Trade ticket without using the valuation mark as a fill quote", async () => {
    seed();
    vi.stubGlobal("crypto",webcrypto);
    vi.stubGlobal("fetch",mockSources());
    render(<PracticeTicket m={feed.markets.get(poolId)!} quote={null} markets={feed.markets} />);
    expect(await screen.findByText("$18.80")).toBeInTheDocument();
    expect(screen.getByText("$9,900.00")).toBeInTheDocument();
    expect(screen.getByRole("button",{name:"Paper buy"})).toBeDisabled();
    expect(screen.getByText("Waiting for a current practice price.")).toBeInTheDocument();
  });

  it("rejects a fresh destination price for valuation but permits an exact destination sell", () => {
    const buy = seed();
    const at = Date.now();
    const mark = { marketId: poolId, mint, symbol: "CIES", usd: 1.2, sol: 0.024, at };
    expect(practiceTotals(buy, { [mint]: mark }, at)).toEqual({value:99, unrealized:-1, equity:9999, estimated:true});
    const partial = applyPracticeOrder(buy, { id:"fixture-partial", marketId:poolId, mint, side:"sell", amount:49.5 }, mark, at).account;
    expect(partial.positions[mint]).toMatchObject({qty:49.5, costUsd:50, marketId:poolId});
    expect(partial.cashUsd).toBe(9958.81);
    const sold = applyPracticeOrder(buy, { id:"fixture-full", marketId:poolId, mint, side:"sell", amount:99, all:true }, mark, at).account;
    expect(sold.cashUsd).toBe(10017.61);
    expect(sold.realizedUsd).toBe(17.61);
    expect(sold.positions[mint]).toBeUndefined();
    expect(sold.fills.map(f => f.marketId)).toEqual([poolId, curveId]);
  });
});
