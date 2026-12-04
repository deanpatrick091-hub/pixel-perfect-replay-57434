import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bs58 from "bs58";
import { Keypair, PublicKey } from "@solana/web3.js";
import { PUMPSWAP_PROGRAM, WSOL, SWAP_AUTHORITY, verifyPoolAccount } from "../src/history/pumpSwapEvents.ts";
import { createHistoryService, orderSwaps } from "../src/history/service.ts";
import { bundledShekelArchive, rowsFromManifest, validateArchive, mergeForChart, type ArchiveSource, type ArchiveSwapRow, type ArchiveRangeRow } from "../src/history/archive.ts";
import { CandleBuilder } from "../../src/lib/market/candles.ts";
import { market } from "./helpers.ts";
import { marketId } from "../src/store.ts";

const MANIFEST = JSON.parse(readFileSync(new URL("../src/history/shekel-1796248842-1796249141.manifest.json", import.meta.url), "utf8"));
const SHEKEL_POOL = "3knRoa81oD2XNwms3RkbEVkF8RQp4LTESmMo11kC2jyT", SHEKEL_MINT = "8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump";
const STORED_OC_DIFFERS = 283; // seconds whose stored manifest o/c used swap-id text tie-break
const RANGE = "shekel-3knRoa81-1796248842-1796249141";

/** Simulates the persisted table: rows survive in a file, every "process" reads them fresh. */
function fileSource(path: string): ArchiveSource {
  return { name: "file", async load(pool, mint) {
    const d = JSON.parse(readFileSync(path, "utf8")) as { ranges: ArchiveRangeRow[]; swaps: ArchiveSwapRow[] };
    return { ranges: d.ranges.filter((r) => r.pool === pool && r.mint === mint), swaps: d.swaps.filter((s) => s.pool === pool && s.mint === mint) };
  } };
}
const candlesOf = (swaps: { slot: number; txIndex: number; eventIndex: number; blockTime: number; price: number; baseQty: number; quoteQty: number; side: "buy" | "sell" }[], sec: number) => {
  const b = new CandleBuilder(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  orderSwaps(swaps.map((s, i) => ({ ...s, rank: i }))).forEach((s, i) => b.add({ id: String(i).padStart(10, "0"), ts: s.blockTime * 1000, price: s.price, baseQty: s.baseQty, quoteQty: s.quoteQty, side: s.side }));
  return b.candles(sec);
};

test("audited Shekel manifest -> persisted rows -> fresh read after restart reproduces 2583 swaps and the 300 exact 1s candles", async () => {
  const { range, swaps } = rowsFromManifest(MANIFEST, RANGE);
  assert.equal(range.pool, SHEKEL_POOL); assert.equal(range.mint, SHEKEL_MINT);
  const path = join(mkdtempSync(join(tmpdir(), "arch-")), "db.json");
  writeFileSync(path, JSON.stringify({ ranges: [range], swaps: [...swaps].reverse() }));   // storage order is irrelevant
  for (let restart = 0; restart < 2; restart++) {
    const v = validateArchive(SHEKEL_POOL, SHEKEL_MINT, await fileSource(path).load(SHEKEL_POOL, SHEKEL_MINT));
    assert.equal(v.swaps.length, 2583); assert.equal(v.rejectedRows, 0); assert.deepEqual(v.rejectedRanges, []);
    assert.deepEqual(v.ranges.map((r) => [r.startTs, r.endTs]), [[1796248842, 1796249141]]);
    const c = candlesOf(v.swaps, 1);
    const canon = orderSwaps(v.swaps.map((s) => ({ ...s, rank: 0 })));
    const textOrdered = new Set<number>();
    assert.equal(c.length, 300);
    MANIFEST.candles1s.forEach((m: any, i: number) => {
      const x = c[i];
      assert.equal(x.t, m.t);
      for (const k of ["h", "l"] as const) assert.ok(Math.abs(x[k] - m[k]) <= 1e-15, `${m.t} ${k}`);
      // Open/close come from canonical finalized order (slot, txIndex, event), not the manifest's stored o/c, which
      // CandleBuilder tie-broke by swap-id text within a second (documented in archive-chart-candidate.md).
      const sec = canon.filter((s) => s.blockTime === m.t);
      assert.equal(x.o, sec[0].price); assert.equal(x.c, sec.at(-1)!.price);
      if (x.o !== m.o || x.c !== m.c) textOrdered.add(m.t);
      assert.ok(Math.abs(x.v - m.v) < 1e-6); assert.equal(x.buys, m.buys); assert.equal(x.sells, m.sells);
    });
    assert.equal(textOrdered.size, STORED_OC_DIFFERS);
  }
});

test("wrong pool, mint, quote, incomplete ranges and out-of-range rows fail closed; a partial import is never charted", () => {
  const { range, swaps } = rowsFromManifest(MANIFEST, RANGE);
  const other = Keypair.generate().publicKey.toBase58();
  assert.equal(validateArchive(other, SHEKEL_MINT, { ranges: [range], swaps }).swaps.length, 0);
  assert.equal(validateArchive(SHEKEL_POOL, other, { ranges: [range], swaps }).swaps.length, 0);
  for (const bad of [{ quote_ccy: "USDC" }, { complete: false }, { venue: "raydium" }, { end_ts: range.start_ts - 1 }, { evidence_sha256: "x" }])
    assert.equal(validateArchive(SHEKEL_POOL, SHEKEL_MINT, { ranges: [{ ...range, ...bad }], swaps }).swaps.length, 0, JSON.stringify(bad));
  // One row from another mint/pool, outside time bounds, or with inconsistent price -> range count mismatch -> whole range dropped.
  for (const patch of [{ mint: other }, { pool: other }, { block_time: range.end_ts + 1 }, { price: 1 }, { side: "swap" }, { instruction_pos: "x" }]) {
    const v = validateArchive(SHEKEL_POOL, SHEKEL_MINT, { ranges: [range], swaps: [{ ...swaps[0], ...patch } as ArchiveSwapRow, ...swaps.slice(1)] });
    assert.equal(v.swaps.length, 0, JSON.stringify(patch)); assert.equal(v.rejectedRows, 1); assert.match(v.rejectedRanges[0].reason, /declares 2583/);
  }
  const missing = validateArchive(SHEKEL_POOL, SHEKEL_MINT, { ranges: [range], swaps: swaps.slice(1) });
  assert.equal(missing.swaps.length, 0); assert.equal(missing.ranges.length, 0);
  const tampered = structuredClone(MANIFEST); tampered.verifiedSwaps[0].price *= 2;
  assert.throws(() => rowsFromManifest(tampered, RANGE), /hash mismatch/);
});

test("duplicate import (same rows twice, or a second overlapping range) counts each swap once", () => {
  const { range, swaps } = rowsFromManifest(MANIFEST, RANGE);
  const v = validateArchive(SHEKEL_POOL, SHEKEL_MINT, { ranges: [range], swaps: [...swaps, ...swaps] });
  assert.equal(v.swaps.length, 2583); assert.equal(v.rejectedRows, 2583);
  assert.equal(new Set(v.swaps.map((s) => s.id)).size, 2583);
});

test("packaged archive is pinned, scoped to the exact pool and mint, and reloads from disk", async () => {
  for (let i = 0; i < 2; i++) {
    const source = bundledShekelArchive();
    for (const [pool, mint] of [[SHEKEL_POOL, "wrong"], ["wrong", SHEKEL_MINT]]) {
      assert.deepEqual(await source.load(pool, mint), { ranges: [], swaps: [] });
    }
    const raw = await source.load(SHEKEL_POOL, SHEKEL_MINT);
    const validated = validateArchive(SHEKEL_POOL, SHEKEL_MINT, raw);
    assert.equal(raw.swaps.length, 2714);
    assert.equal(validated.swaps.length, 2714);
    assert.deepEqual(validated.ranges.map(r => [r.startTs, r.endTs]), [[1796248832, 1796249151]]);
    const old = rowsFromManifest(MANIFEST, RANGE);
    const original = validateArchive(SHEKEL_POOL, SHEKEL_MINT, { ranges: [old.range], swaps: old.swaps });
    const expanded = candlesOf(validated.swaps, 1);
    assert.equal(expanded.length, 320);
    assert.deepEqual(expanded.filter(c => c.t >= 1796248842 && c.t <= 1796249141), candlesOf(original.swaps, 1));
  }
});

test("chart merge: archive is authoritative inside its bounded range, live outside; ids dedupe; boundary-straddling minute counts once", () => {
  const { range, swaps } = rowsFromManifest(MANIFEST, RANGE);
  const a = validateArchive(SHEKEL_POOL, SHEKEL_MINT, { ranges: [range], swaps });
  const inside = { ...a.swaps[5], rank: 0 };                                   // same trade seen live (same id)
  const insideOther = { ...a.swaps[6], id: "X:1.1", rank: 1 };                   // provisional/live duplicate in a complete range
  const after = { id: "L:1.0", signature: "L", eventIndex: 0, slot: a.swaps.at(-1)!.slot + 10, txIndex: 3, blockTime: 1796249145, side: "buy" as const, baseQty: 1, quoteQty: 1e-6, price: 1e-6, trader: "", rank: 2 };
  const { live, archived } = mergeForChart([inside, insideOther, after], a);
  assert.deepEqual(live.map((s) => s.id), ["L:1.0"]); assert.equal(archived.length, 2583);
  const all = [...archived, ...live];
  const m1 = candlesOf(all, 60);
  assert.equal(m1.reduce((n, c) => n + c.buys + c.sells, 0), 2584);
  const boundary = m1.find((c) => c.t <= 1796249141 && c.t + 60 > 1796249145)!;   // minute containing range end + live swap
  const expect = a.swaps.filter((s) => s.blockTime >= boundary.t).length + 1;
  assert.equal(boundary.buys + boundary.sells, expect);
  assert.equal(boundary.c, 1e-6);                                                 // close is the later live trade by slot order
  assert.deepEqual(mergeForChart([after], null), { live: [after], archived: [] });
});

// ---- service integration with an exactly verified (fixture) pool ----
const key = () => Keypair.generate().publicKey.toBase58();
const mint = key(), creator = key();
const [address, bump] = PublicKey.findProgramAddressSync([Buffer.from("pool"), Buffer.alloc(2), new PublicKey(creator).toBuffer(), new PublicKey(mint).toBuffer(), new PublicKey(WSOL).toBuffer()], new PublicKey(PUMPSWAP_PROGRAM));
const poolData = Buffer.alloc(243);
Buffer.from([241, 154, 109, 4, 17, 177, 109, 188]).copy(poolData); poolData[8] = bump;
for (const [o, pk] of [[11, creator], [43, mint], [75, WSOL], [107, key()], [139, key()], [171, key()]] as const) Buffer.from(bs58.decode(pk)).copy(poolData, o);
const account = { owner: PUMPSWAP_PROGRAM, executable: false, data: [poolData.toString("base64"), "base64"] };
const pool = verifyPoolAccount(address.toBase58(), mint, account);
const m = market({ id: marketId("solana", "amm", pool.address), kind: "amm", address: pool.address, mint, venue: "pumpswap", stage: "migrated", priceQuote: 0.5, reserveQuote: 10, reserveBase: 20 });
void SWAP_AUTHORITY;
const sig = (i: number) => bs58.encode(Buffer.alloc(64, i + 1));
function fixtureDb(dir: string, poolAddr = pool.address, mintAddr = mint) {
  const r: ArchiveRangeRow = { id: "r1", chain: "solana", venue: "pumpswap", pool: poolAddr, mint: mintAddr, quote_ccy: "SOL", start_ts: 1000, end_ts: 1009, complete: true, swap_count: 3, evidence_sha256: "a".repeat(64), parser_revision: "t" };
  const rows: ArchiveSwapRow[] = [0, 1, 2].map((i) => ({ range_id: "r1", pool: poolAddr, mint: mintAddr, signature: sig(i), instruction_pos: "0.0", slot: 50 + i, tx_index: 1, event_index: 0, block_time: 1000 + i * 3, side: i % 2 ? "sell" : "buy", base_qty: 10, quote_qty: 10 * (i + 1), price: i + 1 }));
  const p = join(dir, "db.json"); writeFileSync(p, JSON.stringify({ ranges: [r], swaps: rows })); return p;
}
const svcWith = (archive?: ArchiveSource) => createHistoryService({ later: () => {}, coolingDown: () => false, archive, rpc: async <T,>(method: string): Promise<T> => (method === "getAccountInfo" ? { value: account } : []) as T });

test("service: archived candles appear only after exact pool verification, survive restart, never touch market/quote state", async () => {
  const path = fixtureDb(mkdtempSync(join(tmpdir(), "arch-")));
  const before = structuredClone(m);
  let first: unknown = null;
  for (let restart = 0; restart < 2; restart++) {
    const svc = svcWith(fileSource(path));
    svc.history(m, m.id, 60); await svc._inflight(m.id);          // verifies pool
    svc.history(m, m.id, 60); await new Promise((r) => setImmediate(r));
    const h = svc.history(m, m.id, 1) as any;
    assert.equal(h.archive.state, "ok"); assert.equal(h.archive.swaps, 3); assert.deepEqual(h.archive.ranges.map((r: any) => [r.startTs, r.endTs]), [[1000, 1009]]);
    assert.equal(h.swaps, 3); assert.equal(h.candles.length, 3);   // three real seconds; no filled gaps
    assert.equal(h.coverage, "incomplete");                        // bounded archive never implies continuous history
    if (first) assert.deepEqual(h.candles, first); else first = h.candles;
  }
  assert.deepEqual(m, before);
});

test("service: rows for another pool are never charted; archive outage leaves the live chart working", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arch-"));
  const svc = svcWith(fileSource(fixtureDb(dir, key())));
  svc.history(m, m.id, 60); await svc._inflight(m.id); svc.history(m, m.id, 60); await new Promise((r) => setImmediate(r));
  let h = svc.history(m, m.id, 1) as any;
  assert.equal(h.archive.swaps, 0); assert.equal(h.swaps, 0);
  const down = svcWith({ name: "x", load: async () => { throw new Error("archive read failed (503)"); } });
  down.history(m, m.id, 60); await down._inflight(m.id); down.history(m, m.id, 60); await new Promise((r) => setImmediate(r));
  h = down.history(m, m.id, 1) as any;
  assert.equal(h.archive.state, "unavailable"); assert.match(h.archive.error, /Verified archive unavailable/); assert.notEqual(h.state, "unavailable");
  assert.equal((svcWith().history(m, m.id, 1) as any).archive.state, "off");
});
