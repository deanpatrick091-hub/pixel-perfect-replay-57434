import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { createCanonicalChartLookup } from "../src/history/restoreCanonicalPool.ts";
import { migrationAddresses } from "../src/history/verifyMigration.ts";
import { PUMPSWAP_PROGRAM, WSOL } from "../src/history/pumpSwapEvents.ts";

const mint = "3RqSSiRsp8qXJZtZf1pW3NoojYboUH5DXf8x7XKtpump";
const exact = "AXj4Cmyov118B4s48CPHxHqQU1hi1pVwJPKXgwNKnfWy";
const chartId = "solana:pool:" + exact;
const pair = { chainId: "solana", dexId: "pumpswap", pairAddress: exact, baseToken: { address: mint, name: "Santa Musk", symbol: "$MUSKMAS" }, quoteToken: { address: WSOL, symbol: "SOL" }, priceUsd: "99999", liquidity: { usd: 99999 } };
const k = (text: string) => new PublicKey(text).toBuffer();
function canonicalAccount() {
  const p = migrationAddresses(mint)!;
  assert.equal(p.pool, exact);
  const [, bump] = PublicKey.findProgramAddressSync([Buffer.from("pool"), Buffer.alloc(2), k(p.authority), k(mint), k(WSOL)], new PublicKey(PUMPSWAP_PROGRAM));
  const data = Buffer.alloc(243);
  Buffer.from([241,154,109,4,17,177,109,188]).copy(data);
  data[8] = bump;
  k(p.authority).copy(data, 11); k(mint).copy(data, 43); k(WSOL).copy(data, 75);
  Buffer.alloc(32, 10).copy(data, 139); Buffer.alloc(32, 25).copy(data, 171);
  return { owner: PUMPSWAP_PROGRAM, executable: false, data: [data.toString("base64"), "base64"] };
}

test("an uncatalogued exact canonical pool reopens as chart-only on a fresh worker", async () => {
  let calls = 0;
  const deps = {
    enabled: true, cooling: () => false, indexPair: async () => pair,
    rpc: async <T>(method: string, args: unknown[], priority: number) => {
      calls++;
      assert.equal(method, "getAccountInfo"); assert.equal(priority, 1);
      assert.deepEqual(args, [exact, {encoding:"base64",commitment:"finalized"}]);
      return { value: canonicalAccount() } as T;
    },
  };
  for (let i = 0; i < 2; i++) {
    const lookup = createCanonicalChartLookup(deps);
    const [a, b] = await Promise.all([lookup.get(chartId), lookup.get(chartId)]);
    assert.equal(a, b); assert.equal(a?.id, chartId); assert.equal(a.mint, mint);
    assert.equal(a.tradeFeed, "unavailable"); assert.equal(a.quoteModel, null); assert.equal(a.priceQuote, null);
    assert.equal(a.reserveQuote, null); assert.equal(a.liquidityUsd, null); assert.equal(a.stateUpdatedAt, null);
    assert.equal((await lookup.get(chartId))?.id, a?.id);
  }
  assert.equal(calls, 2);
});

test("a blocked or mismatched DEX listing cannot prevent a verified native chart", async () => {
  const rpc = async <T>() => ({value: canonicalAccount()}) as T;
  for (const indexPair of [async () => null, async () => { throw new Error("rate limit"); },
    async () => ({...pair, baseToken: {...pair.baseToken, address: WSOL}})]) {
    const lookup = createCanonicalChartLookup({enabled:true, cooling: () => false, rpc, indexPair});
    const chart = await lookup.get(chartId);
    assert.equal(chart?.id, chartId);
    assert.equal(chart?.name, null);
    await new Promise(setImmediate);
    assert.equal((await lookup.get(chartId))?.name, null);
  }
});

test("rejects a mismatched owner or noncanonical address and defers during RPC cooldown", async () => {
  let calls = 0, cooling = true;
  const rpc = async <T>() => { calls++; return {value: {...canonicalAccount(), owner: WSOL}} as T; };
  const lookup = createCanonicalChartLookup({ enabled:true, cooling: () => cooling, rpc, indexPair: async () => pair });
  assert.equal(await lookup.get(chartId), null); assert.equal(calls, 0);
  cooling = false;
  assert.equal(await lookup.get(chartId), null); assert.equal(calls, 1);
  assert.equal(lookup.pending(chartId), false);
  const other = createCanonicalChartLookup({enabled:true,cooling:()=>false,indexPair:async()=>pair,
    rpc:async<T>()=>({value:canonicalAccount()}) as T});
  assert.equal(await other.get("solana:pool:"+new PublicKey(Buffer.alloc(32, 8)).toBase58()), null);
});

test("unknown-address traffic is bounded and cannot move lookup budget to a paid route", async () => {
  let now = 1000, requests = 0;
  const o = createCanonicalChartLookup({ enabled:true, cooling: () => false, now: () => now,
    indexPair: async () => { throw new Error("No optional labels for a missing account"); },
    rpc: async <T>() => { requests++; return { value: null } as T; },
  });
  const input=(i:number)=>"solana:pool:" + new PublicKey(Buffer.alloc(32,i+1)).toBase58();
  await Promise.all(Array.from({length:40},(_,i)=>o.get(input(i))));
  assert.equal(requests,1);
  for (let i=1;i<110;i++) { now += 16_000; await o.get(input(i)); }
  assert.equal(requests,96);
  assert.equal(await o.get("solana:curve:"+exact), null);
  assert.equal(await o.get("solana:pool:"+exact+"/x"), null);
  assert.equal(requests,96);
});
