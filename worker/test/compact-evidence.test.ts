import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { canonicalJson, compactRangeEvidence, evidenceHash } from "../src/history/compactRangeEvidence.ts";
import type { RangeCheckpoint } from "../src/history/rangeBackfill.ts";

test("compact Shekel evidence retains every swap and per-second proof while hashing irrelevant rows", async () => {
  const cp = JSON.parse(await readFile(new URL("../evidence/shekel-1796249132-1796249141.checkpoint.json", import.meta.url), "utf8")) as RangeCheckpoint;
  const e = compactRangeEvidence(cp, { start: 1796249131, end: 1796249142 });
  assert.equal(e.complete, true);
  assert.equal(e.coverage.checkedSlots, 50);
  assert.equal(e.coverage.startBoundaryBlockTime, 1796249131);
  assert.equal(e.coverage.endBoundaryBlockTime, 1796249142);
  assert.equal(e.seconds.length, 10);
  assert.equal(e.totals.enumerated, 467);
  assert.equal(e.totals.failedTx, 139);
  assert.equal(e.totals.noPoolEvents, 280);
  assert.equal(e.totals.swaps, 48);
  assert.equal(e.swaps.length, 48);
  assert.equal(new Set(e.swaps.map((s) => s.id)).size, 48);
  assert.equal(e.seconds.reduce((n, s) => n + s.poolTransactions, 0), 467);
  assert.equal(e.seconds.reduce((n, s) => n + s.swaps, 0), 48);
  assert.ok(e.seconds.every((s) => s.candle && s.candle.t === s.t));
  assert.ok(Buffer.byteLength(JSON.stringify(e)) < Buffer.byteLength(JSON.stringify(cp)) / 3);
  assert.equal(e.hashes.transactionRecords, evidenceHash(cp.sigs));
  assert.equal(e.hashes.swapRows, evidenceHash(cp.swaps));
  assert.equal(e.hashes.sourceCheckpoint, evidenceHash(cp));
  const { hashes, ...content } = e;
  assert.equal(hashes.content, evidenceHash(content));
  assert.equal(canonicalJson({ b: 1, a: [2, 3] }), '{"a":[2,3],"b":1}');
});

test("compact evidence fails closed and represents seconds without swaps as empty", async () => {
  const cp = JSON.parse(await readFile(new URL("../evidence/shekel-1796249132-1796249141.checkpoint.json", import.meta.url), "utf8")) as RangeCheckpoint;
  cp.startTs -= 1;
  cp.slotCoverage!.done = false;
  cp.slotCoverage!.error = "slot unavailable";
  const e = compactRangeEvidence(cp);
  assert.equal(e.complete, false);
  assert.ok(e.incompleteReasons.includes("finalized_slot_coverage_not_verified"));
  assert.equal(e.seconds[0]?.t, cp.startTs);
  assert.equal(e.seconds[0]?.swaps, 0);
  assert.equal(e.seconds[0]?.candle, null);
});
