// Offline only: verify saved finalized fixtures and supersede (never delete) three partial compact proofs.
import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { CandleBuilder } from "../../src/lib/market/candles.ts";
import { evidenceHash, type CompactRangeEvidence } from "../src/history/compactRangeEvidence.ts";
import { extractOfflineBoostBuyAndBurn } from "../src/history/offlineBoostBuyAndBurn.ts";
import { verifyPoolAccount } from "../src/history/pumpSwapEvents.ts";
import { orderSwaps } from "../src/history/service.ts";

const dir = new URL("../evidence/", import.meta.url).pathname;
const fixtureDir = `${dir}boost-buy-and-burn/`;
const pilot = JSON.parse(await readFile(`${dir}shekel-1796249132-1796249141.json`, "utf8"));
const pool = verifyPoolAccount(pilot.pool, pilot.mint, pilot.account);
const official = JSON.parse(await readFile(`${fixtureDir}official-layout.json`, "utf8"));
assert.equal(official.instruction.discriminator.join(","), "105,68,6,175,0,7,35,162");
assert.equal(official.event.discriminator.join(","), "63,69,28,22,48,92,194,185");
const blockPositions = JSON.parse(await readFile(`${fixtureDir}block-positions.json`, "utf8"));
const cases = [
  { short: "2Vqios1P", signature: "2Vqios1P4LVQV4qXNi4Ru7febjbCgwBEWnavZXsYbg7FAyqHEPXXsH1YMbaQ1wDhoVmBJcibPScosdBwNseSsjfC", slot: 476728534, blockTime: 1796248850, txIndex: 541, range: "1796248842-1796248851", base: "715009859874", quote: "654997872" },
  { short: "45XuJg2S", signature: "45XuJg2SQRNjyVriYj6Vsi4ViRfevfsYDM2LthSsx9pE2LeqQnpJB5ck4QNCgqgCyjiSHWGS4xnzjAPiVchM16dt", slot: 476728588, blockTime: 1796248861, txIndex: 391, range: "1796248852-1796248861", base: "457820162547", quote: "462484488" },
  { short: "2rzr4GXM", signature: "2rzr4GXM5pk7Ecq2MSSATpNCdcinatqU3YN7E5yDipyeZVPu8hPSVHrGZfMQwLNSvVVKRckJjbTYfgizMgNJF3CY", slot: 476728640, blockTime: 1796248872, txIndex: 191, range: "1796248872-1796248881", base: "629148605532", quote: "725505464" },
];
const audit = [];
for (const c of cases) {
  const position = blockPositions.positions.find((p: any) => p.signature === c.signature);
  assert.ok(position && position.slot === c.slot && position.blockTime === c.blockTime && position.transactionIndex === c.txIndex && typeof position.blockhash === "string");
  const fixturePath = `${fixtureDir}${c.signature}.json`;
  const tx = JSON.parse(await readFile(fixturePath, "utf8"));
  assert.equal(tx.slot, c.slot); assert.equal(tx.blockTime, c.blockTime); assert.equal(tx.meta.err, null);
  const result = extractOfflineBoostBuyAndBurn(tx, c.signature, pool, c.txIndex);
  assert.equal(result.rejectedEvents, 0); assert.equal(result.swaps.length, 1);
  const verified = result.boosts[0]!;
  assert.equal(verified.baseAmountBurned, c.base); assert.equal(verified.quoteAmountInUsed, c.quote);
  assert.equal(verified.swap.id, `${c.signature}:2.3`);
  const sourceName = `shekel-${c.range}.partial.json`, outName = `shekel-${c.range}.json`;
  const original = JSON.parse(await readFile(`${dir}${sourceName}`, "utf8")) as CompactRangeEvidence;
  const { hashes: originalHashes, ...originalContent } = original;
  assert.equal(originalHashes.content, evidenceHash(originalContent), `${sourceName}: preserve valid source proof`);
  assert.equal(original.complete, false); assert.deepEqual(original.incompleteReasons, ["rejected_events"]);
  assert.equal(original.totals.rejected, 1); assert.equal(original.totals.rejectedEvents, 1);
  assert.ok(original.swaps.every((s) => s.id !== verified.swap.id), "must not duplicate an already integrated swap");
  const second = original.seconds.find((s) => s.t === c.blockTime)!;
  assert.equal(second.rejectedTransactions, 1);
  assert.ok(original.swaps.filter((s) => s.slot === c.slot).every((s) => s.txIndex != null), "canonical slot order requires transaction indexes");

  const swaps = orderSwaps([...original.swaps, { ...verified.swap, rank: 0, txIndex: c.txIndex }]);
  const builder = new CandleBuilder();
  for (const s of swaps) builder.add({ id: s.id, ts: s.blockTime * 1000, price: s.price, baseQty: s.baseQty, quoteQty: s.quoteQty, side: s.side });
  const candles = new Map(builder.candles(1).map((candle) => [candle.t, candle]));
  const seconds = original.seconds.map((s) => {
    const secondSwaps = swaps.filter((w) => w.blockTime === s.t);
    return { ...s,
      swapTransactions: s.swapTransactions + (s.t === c.blockTime ? 1 : 0),
      rejectedTransactions: s.rejectedTransactions - (s.t === c.blockTime ? 1 : 0),
      swaps: secondSwaps.length, buys: secondSwaps.filter((w) => w.side === "buy").length, sells: secondSwaps.filter((w) => w.side === "sell").length,
      candle: candles.get(s.t) ?? null,
    };
  });
  const recovery = {
    format: "offline-boost-buy-and-burn-verification-v1", supersedes: `worker/evidence/${sourceName}`,
    fixture: `worker/evidence/boost-buy-and-burn/${c.signature}.json`, fixtureSha256: evidenceHash(tx),
    officialLayout: "worker/evidence/boost-buy-and-burn/official-layout.json", officialLayoutSha256: evidenceHash(official),
    retrieval: { method: "getTransaction", commitment: "finalized", encoding: "json", maxSupportedTransactionVersion: 1 },
    blockPosition: position,
    ...verified,
  };
  const base = {
    ...originalContent, complete: true, incompleteReasons: [], swaps, seconds,
    totals: { ...original.totals, decodedWithSwaps: original.totals.decodedWithSwaps + 1, rejected: 0, swaps: swaps.length, rejectedEvents: 0 },
    offlineBoostVerifications: [recovery],
  };
  const hashes = { ...originalHashes, swapRows: evidenceHash(Object.fromEntries(swaps.map((s) => [s.id, s]))), content: evidenceHash(base) };
  const completed = { ...base, hashes };
  await writeFile(`${dir}${outName}`, `${JSON.stringify(completed, null, 2)}\n`);
  audit.push({ signature: c.signature, slot: c.slot, blockTime: c.blockTime, txIndex: c.txIndex, swap: verified.swap,
    fixtureSha256: recovery.fixtureSha256, output: `worker/evidence/${outName}`, contentSha256: hashes.content });
}
const summary = { format: "shekel-offline-boost-audit-v1", officialLayoutSha256: evidenceHash(official), verified: audit,
  totals: { transactions: audit.length, recoveredSwaps: audit.length }, liveIngestionChanged: false, productionChanged: false };
await writeFile(`${fixtureDir}audit.json`, `${JSON.stringify({ ...summary, contentSha256: evidenceHash(summary) }, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 2));
