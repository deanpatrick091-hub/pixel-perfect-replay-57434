import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { CandleBuilder } from "../../src/lib/market/candles.ts";
import { orderSwaps } from "../src/history/service.ts";
import { verifyPoolAccount, extractPumpSwapSwaps } from "../src/history/pumpSwapEvents.ts";
import type { VerifiedSwap } from "../src/history/pumpEvents.ts";
import { runRangeBackfill, type RangeCheckpoint } from "../src/history/rangeBackfill.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

test("public Shekel evidence covers all 48 finalized in-range slots and 48 swaps, with independent buy/sell samples", async () => {
  const p = JSON.parse(await readFile(new URL("../evidence/shekel-1796249132-1796249141.json", import.meta.url), "utf8"));
  assert.equal(p.pool, "3knRoa81oD2XNwms3RkbEVkF8RQp4LTESmMo11kC2jyT");
  assert.equal(p.mint, "8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump");
  assert.equal(p.startTs, 1796249132); assert.equal(p.endTs, 1796249141);
  assert.equal(p.blocks.length, 50); assert.equal(p.blocks[0].slot, 476729850); assert.equal(p.blocks[49].slot, 476729899);
  assert.ok(p.blocks[0].blockTime < p.startTs && p.blocks[49].blockTime > p.endTs);
  for (let i = 1; i < p.blocks.length; i++) assert.equal(p.blocks[i].slot, p.blocks[i - 1].slot + 1);
  assert.equal(p.records.length, 467); assert.equal(p.records.filter((r: any) => r.failed).length, 139);
  assert.equal(p.swaps.length, 48); assert.equal(new Set(p.swaps.map((s: any) => s.id)).size, 48);
  assert.equal(p.rejected, 0);
  const pool = verifyPoolAccount(p.pool, p.mint, p.account);
  assert.deepEqual(p.samples.map((s: any) => s.expected.side).sort(), ["buy", "sell"]);
  for (const sample of p.samples) {
    const decoded = extractPumpSwapSwaps(sample.tx, sample.signature, pool);
    assert.equal(decoded.rejectedEvents, 0);
    assert.deepEqual(decoded.swaps.find(s => s.id === sample.expected.id), sample.expected);
    assert.deepEqual(p.swaps.find((s: any) => s.id === sample.expected.id)?.price, sample.expected.price);
  }
  const b = new CandleBuilder();
  const swaps: (VerifiedSwap & { rank: number; txIndex: number | null })[] = p.swaps;
  for (const s of orderSwaps(swaps)) {
    assert.ok(s.blockTime >= 1796249132 && s.blockTime <= 1796249141);
    assert.match(s.id, /:\d+\.\d+$/);
    b.add({ id: s.id, ts: s.blockTime * 1000, price: s.price, baseQty: s.baseQty, quoteQty: s.quoteQty, side: s.side });
  }
  assert.equal(b.candles(1).length, 10); assert.equal(b.candles(60).length, 1);
  assert.deepEqual(b.candles(1), p.candles1s); assert.deepEqual(b.candles(60), p.candles1m);
});

test("checked-in pilot checkpoint survives restore and re-verification without fetching or duplicating trades", async () => {
  const p = JSON.parse(await readFile(new URL("../evidence/shekel-1796249132-1796249141.json", import.meta.url), "utf8"));
  const cp: RangeCheckpoint = JSON.parse(await readFile(new URL("../evidence/shekel-1796249132-1796249141.checkpoint.json", import.meta.url), "utf8"));
  const calls: string[] = [];
  const r = await runRangeBackfill({ pool: p.pool, mint: p.mint, startTs: p.startTs, endTs: p.endTs, startSlot: 476729850, endSlot: 476729899 }, {
    load: async () => cp, save: async () => {},
    rpc: async <T>(m: string, a: unknown[]): Promise<T> => {
      calls.push(m);
      if (m === "getAccountInfo") return { value: p.account } as T;
      if (m === "getBlock") return { blockTime: a[0] === 476729850 ? 1796249131 : 1796249142, transactions: [] } as T;
      throw new Error("completed restore must never refetch transactions");
    },
  });
  assert.deepEqual(calls, ["getAccountInfo", "getBlock", "getBlock"]);
  assert.equal(r.complete, true); assert.equal(r.swaps, 48); assert.equal(r.signatures.enumerated, 467);
  assert.deepEqual(r.candles1s, p.candles1s);
  assert.deepEqual(Object.keys(cp.swaps).sort(), p.swaps.map((s: any) => s.id).sort());
});

test("CLI count arguments reject missing, fractional and nonfinite values before any network access", async () => {
  const cli = new URL("../scripts/range-backfill.ts", import.meta.url).pathname;
  for (const value of ["0", "-1", "1.5", "NaN", "Infinity", ""]) {
    await assert.rejects(promisify(execFile)(process.execPath, ["--import", "tsx", cli, "--pool", "P", "--mint", "M", "--start", "1", "--end", "2", "--max-pages", ...(value ? [value] : [])]), (err: any) => {
      assert.match(err.stderr, /--max-pages must be a safe integer/); return true;
    });
  }
});