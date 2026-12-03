// Audit all checked-in compact range artifacts without any network or production access.
import { readdir, readFile } from "node:fs/promises";
import { CandleBuilder } from "../../src/lib/market/candles.ts";
import { evidenceHash, type CompactRangeEvidence } from "../src/history/compactRangeEvidence.ts";
import { extractOfflineBoostBuyAndBurn } from "../src/history/offlineBoostBuyAndBurn.ts";
import { verifyPoolAccount } from "../src/history/pumpSwapEvents.ts";
import { orderSwaps } from "../src/history/service.ts";
import assert from "node:assert/strict";

const dir = new URL("../evidence/", import.meta.url).pathname;
const ranges: CompactRangeEvidence[] = [], supersededPartials: string[] = [];
const names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort();
const pilot = JSON.parse(await readFile(`${dir}shekel-1796249132-1796249141.json`, "utf8"));
const pool = verifyPoolAccount(pilot.pool, pilot.mint, pilot.account);
const blockPositions = JSON.parse(await readFile(`${dir}boost-buy-and-burn/block-positions.json`, "utf8"));
let verifiedBoosts = 0;
for (const name of names) {
  const value = JSON.parse(await readFile(`${dir}${name}`, "utf8")) as { format?: string };
  if (value.format !== "finalized-pumpswap-range-evidence-v1") continue;
  const e = value as CompactRangeEvidence;
  const { hashes, ...content } = e;
  assert.equal(hashes.content, evidenceHash(content), `${name}: content hash`);
  assert.equal(hashes.swapRows, evidenceHash(Object.fromEntries(e.swaps.map((s) => [s.id, s]))), `${name}: swap hash`);
  assert.equal(new Set(e.swaps.map((s) => s.id)).size, e.swaps.length, `${name}: duplicate swap ID`);
  assert.equal(e.seconds.length, e.endTs - e.startTs + 1, `${name}: second coverage`);
  assert.equal(e.seconds[0]?.t, e.startTs, `${name}: first second`);
  assert.equal(e.seconds.at(-1)?.t, e.endTs, `${name}: last second`);
  for (const recovery of e.offlineBoostVerifications ?? []) {
    const position = blockPositions.positions.find((p: any) => p.signature === recovery.swap.signature);
    assert.ok(position && position.slot === recovery.swap.slot && position.blockTime === recovery.swap.blockTime && position.transactionIndex === recovery.txIndex && typeof position.blockhash === "string", `${name}: finalized block position`);
    const fixture = JSON.parse(await readFile(new URL(`../${String(recovery.fixture).replace(/^worker\//, "")}`, import.meta.url), "utf8"));
    assert.equal(recovery.fixtureSha256, evidenceHash(fixture), `${name}: boost fixture hash`);
    const result = extractOfflineBoostBuyAndBurn(fixture, recovery.swap.signature, pool, recovery.txIndex);
    assert.equal(result.rejectedEvents, 0, `${name}: boost rejection`);
    assert.deepEqual(result.boosts[0]?.swap, recovery.swap, `${name}: independently verified boost swap`);
    assert.ok(e.swaps.some((s) => s.id === recovery.swap.id), `${name}: integrated boost swap`);
    verifiedBoosts++;
  }
  const b = new CandleBuilder();
  for (const s of orderSwaps(e.swaps)) b.add({ id: s.id, ts: s.blockTime * 1000, price: s.price, baseQty: s.baseQty, quoteQty: s.quoteQty, side: s.side });
  const candles = new Map(b.candles(1).map((c) => [c.t, c]));
  for (const s of e.seconds) {
    assert.deepEqual(s.candle, candles.get(s.t) ?? null, `${name}: candle at ${s.t}`);
    assert.equal(s.swaps, e.swaps.filter((w) => w.blockTime === s.t).length, `${name}: swap count at ${s.t}`);
    assert.equal(s.buys, e.swaps.filter((w) => w.blockTime === s.t && w.side === "buy").length, `${name}: buys at ${s.t}`);
    assert.equal(s.sells, e.swaps.filter((w) => w.blockTime === s.t && w.side === "sell").length, `${name}: sells at ${s.t}`);
    assert.equal(s.poolTransactions, s.failedTransactions + s.noSwapTransactions + s.swapTransactions + s.pendingTransactions + s.unresolvedTransactions + s.rejectedTransactions, `${name}: transaction count at ${s.t}`);
  }
  assert.equal(e.totals.swaps, e.swaps.length, `${name}: total swaps`);
  assert.equal(e.totals.enumerated, e.seconds.reduce((n, s) => n + s.poolTransactions, 0), `${name}: total transactions`);
  if (name.endsWith(".partial.json") && names.includes(name.replace(/\.partial\.json$/, ".json"))) {
    supersededPartials.push(name);
    continue; // Preserve and hash the original, but do not double-count its ranges or swaps.
  }
  if (e.complete) {
    assert.equal(e.coverage.done, true, `${name}: incomplete slot cursor`);
    assert.equal(e.coverage.checkedSlots, e.coverage.endSlot - e.coverage.startSlot + 1, `${name}: numeric slots`);
    assert.equal(e.coverage.nextSlot, e.coverage.endSlot + 1, `${name}: next slot`);
    assert.equal(e.coverage.skippedSlots, 0, `${name}: skipped slots`);
    assert.ok(e.coverage.startBoundaryBlockTime != null && e.coverage.startBoundaryBlockTime < e.startTs, `${name}: lower boundary`);
    assert.ok(e.coverage.endBoundaryBlockTime != null && e.coverage.endBoundaryBlockTime > e.endTs, `${name}: upper boundary`);
    assert.deepEqual(e.incompleteReasons, [], `${name}: incomplete reasons`);
    assert.equal(e.totals.pending + e.totals.unresolved + e.totals.rejected + e.totals.missingBlockTime, 0, `${name}: unresolved rows`);
  }
  ranges.push(e);
}
ranges.sort((a, b) => a.startTs - b.startTs);
for (let i = 1; i < ranges.length; i++) assert.equal(ranges[i]?.startTs, (ranges[i - 1]?.endTs ?? 0) + 1, "compact ranges must be contiguous and non-overlapping");
const allIds = ranges.flatMap((r) => r.swaps.map((s) => s.id));
assert.equal(new Set(allIds).size, allIds.length, "duplicate swap ID across compact ranges");
console.log(JSON.stringify({
  ranges: ranges.length,
  coveredInclusive: ranges.length ? { startTs: ranges[0]?.startTs, endTs: ranges.at(-1)?.endTs } : null,
  allComplete: ranges.every((r) => r.complete),
  transactions: ranges.reduce((n, r) => n + r.totals.enumerated, 0),
  uniqueSwaps: new Set(allIds).size,
  oneSecondCandles: ranges.reduce((n, r) => n + r.seconds.filter((s) => s.candle).length, 0),
  independentlyVerifiedBoosts: verifiedBoosts,
  preservedSupersededPartials: supersededPartials,
  bytes: ranges.reduce((n, r) => n + Buffer.byteLength(JSON.stringify(r)), 0),
}, null, 2));
