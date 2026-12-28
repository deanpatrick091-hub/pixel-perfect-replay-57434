vi.mock("@/lib/feed/worker-access", () => ({ ACCESS_PROTOCOL:"bondfire-member-v1", workerAccessToken:()=>"test-token", workerFetch:(url:string, init?:RequestInit)=>fetch(url,init) }));
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { DexMarketStats, parseDexMarketStats } from "./DexMarketStats";
import type { MarketSummary } from "@/lib/feed/types";
const address = "CTLNjAh25zM5kBa3z3WucrMfsax8DYKa1v4hFRnPZg2o";
const mint = "DdXjuQjAHLeZRurBgQqdPZm8t6Asr7DxaYDcFVWLpump";
const m = { id: `solana:curve:${address}`, address, mint, chain: "solana", quoteCcy: "SOL", kind: "curve", venue: "pumpfun", curveProgress: null } as const;
const market = m as MarketSummary;
const snapshot = (ident = m as Pick<MarketSummary,"id"|"address"|"mint">) => ({
  asOf: Date.now(), marketId: ident.id, address: ident.address, mint: ident.mint, quoteCcy: "SOL", source: "DexScreener",
  priceUsd: 0.00139, priceNative: 0.0000568, marketCapUsd: 8402, fdvUsd: 31065, liquidityUsd: 1254,
  windows: { m5: { changePct: -0.53, buys:0, sells:0, volumeUsd:23.15 }, h1: { buys:25, sells:3, volumeUsd:761.42 } },
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
test("rejects wrong and stale snapshots rather than painting a similar token", () => {
  const d=snapshot();
  expect(parseDexMarketStats({ ...d, address: "sibling-pool" },m)).toBeNull();
  expect(parseDexMarketStats({ ...d, asOf: Date.now()-100000 },m)).toBeNull();
  expect(parseDexMarketStats({ ...d, source: "worker" },m)).toBeNull();
  expect(parseDexMarketStats(d,m)?.windows.h6.buys).toBeNull();
  expect(parseDexMarketStats(d,m)?.windows.m5.buys).toBe(0);
});

test("renders exact DEX values and uses corresponding activity windows", async () => {
  const f=vi.fn(async (_url: string) => new Response(JSON.stringify(snapshot())));
  vi.stubGlobal("fetch", f);
  render(<DexMarketStats m={market} workerUrl="https://worker.example" />);
  const pair = await screen.findByRole("link", { name: /View exact pair/ });
  expect(pair).toHaveAttribute("href", `https://dexscreener.com/solana/${address}`);
  expect(screen.queryByText(/DexScreener/)).not.toBeInTheDocument();
  expect(f.mock.calls[0]?.[0]).toContain(encodeURIComponent(m.id));
  expect(screen.getByText("$8.4K")).toHaveAttribute("title","$8,402.00");
  expect(screen.getByText("-0.53%")).toBeInTheDocument();
  expect(screen.getByText("25")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Stats activity period"), { target: { value: "m5" } });
  expect(screen.getByTitle("$23.15")).toBeInTheDocument();
  expect(screen.getAllByText("0")).toHaveLength(2);
  expect(screen.queryByText("25")).not.toBeInTheDocument();
});

test("a late response from a prior pair does not overwrite the new pair", async () => {
  let oldResolve: (r:Response)=>void = () => {};
  const delayed = new Promise<Response>(resolve => { oldResolve=resolve; });
  const next = { ...market, id: "solana:pool:sibling", address:"sibling", kind:"amm" as const, venue:"pumpswap" };
  const f=vi.fn().mockImplementationOnce(() => delayed).mockImplementationOnce(async () => new Response(JSON.stringify({...snapshot(next), marketCapUsd:9999})));
  vi.stubGlobal("fetch",f);
  const view=render(<DexMarketStats m={market} workerUrl="https://worker.example" />);
  view.rerender(<DexMarketStats m={next} workerUrl="https://worker.example" />);
  await waitFor(() => expect(screen.getByTitle("$9,999.00")).toBeInTheDocument());
  await act(async () => oldResolve(new Response(JSON.stringify(snapshot()))));
  expect(screen.queryByTitle("$8,402.00")).not.toBeInTheDocument();
});
