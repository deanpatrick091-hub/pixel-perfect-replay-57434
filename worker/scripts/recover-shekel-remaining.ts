// Offline newest-to-oldest finalized Shekel recovery. No live worker, database or execution path.
// Run from worker/: node --import tsx scripts/recover-shekel-remaining.ts [--max-minutes 45]
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRpc } from "../src/history/rpc.ts";
import { runRangeBackfill, type RangeCheckpoint } from "../src/history/rangeBackfill.ts";
import { compactRangeEvidence, evidenceHash } from "../src/history/compactRangeEvidence.ts";

const POOL = "3knRoa81oD2XNwms3RkbEVkF8RQp4LTESmMo11kC2jyT";
const MINT = "8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump";
const OLDEST_START = 1796248842;
const args = process.argv.slice(2);
const arg = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const maxMinutes = Number(arg("max-minutes") ?? 45);
if (!Number.isFinite(maxMinutes) || maxMinutes < 1 || maxMinutes > 50) throw new Error("--max-minutes must be between 1 and 50");
const deadline = Date.now() + maxMinutes * 60_000;
const workDir = "/tmp/rb/shekel-sequence";
const evidenceDir = new URL("../evidence/", import.meta.url).pathname;
await mkdir(workDir, { recursive: true });
await mkdir(evidenceDir, { recursive: true });
const client = createRpc({ url: process.env["SOLANA_RPC_URL"] || "https://api.mainnet-beta.solana.com", maxRps: 0.8, maxConcurrent: 1, maxQueue: 10, transportRetries: 0 });
const saveJson = async (file: string, value: unknown) => {
  await writeFile(`${file}.tmp`, JSON.stringify(value));
  await rename(`${file}.tmp`, file);
};
const loadCheckpoint = async (file: string): Promise<RangeCheckpoint | null> => {
  try { return JSON.parse(await readFile(file, "utf8")) as RangeCheckpoint; }
  catch (e: unknown) { if ((e as { code?: string }).code === "ENOENT") return null; throw e; }
};
const blockTime = async (slot: number): Promise<number> => {
  const b = await client.rpc<{ blockTime?: number }>("getBlock", [slot, { encoding: "json", commitment: "finalized", transactionDetails: "none", maxSupportedTransactionVersion: 1, rewards: false }], 2);
  if (!Number.isSafeInteger(b?.blockTime)) throw new Error(`boundary slot ${slot} has no finalized block time`);
  return b.blockTime as number;
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The completed 1796249112–1796249121 range starts at boundary slot 476729752.
let newerLowerSlot = Number(arg("newer-lower-slot") ?? 476729752);
let newestEnd = Number(arg("newest-end") ?? 1796249111);
const ranges: unknown[] = [];
const progressFile = `${evidenceDir}shekel-1796248842-1796249141.progress.json`;
const writeProgress = async (reason: string) => {
  const remainingStart = OLDEST_START;
  const remainingEnd = newestEnd;
  const progress = {
    format: "shekel-offline-recovery-progress-v1", pool: POOL, mint: MINT,
    requestedOriginalWindow: { startTs: 1796248842, endTs: 1796249141 },
    thisRunWindow: { startTs: OLDEST_START, endTs: 1796249111 },
    completedNewestFirst: ranges,
    remainingInclusive: remainingStart <= remainingEnd ? { startTs: remainingStart, endTs: remainingEnd, seconds: remainingEnd - remainingStart + 1 } : null,
    reason, fiveMinuteComplete: remainingStart > remainingEnd,
    note: "Only listed compact ranges are finalized and complete. No production chart availability is implied.",
  };
  await saveJson(progressFile, { ...progress, progressHash: evidenceHash(progress) });
};

try {
  while (newestEnd >= OLDEST_START && Date.now() < deadline) {
    const startTs = Math.max(OLDEST_START, newestEnd - 9), endTs = newestEnd;
    // A boundary strictly above this range is normally the first slot after the newer range's lower boundary.
    let endSlot = newerLowerSlot + 1;
    let endBoundaryTime = await blockTime(endSlot);
    while (endBoundaryTime <= endTs) { endSlot++; endBoundaryTime = await blockTime(endSlot); }
    // Step back conservatively, then validate; every numeric slot between both boundaries is audited.
    let startSlot = Math.max(0, newerLowerSlot - 48);
    let startBoundaryTime = await blockTime(startSlot);
    while (startBoundaryTime >= startTs) {
      startSlot = Math.max(0, startSlot - 24);
      if (startSlot === 0 && startBoundaryTime >= startTs) throw new Error("cannot establish lower slot boundary");
      startBoundaryTime = await blockTime(startSlot);
    }
    const stem = `shekel-${startTs}-${endTs}`;
    const checkpointFile = `${workDir}/${stem}.checkpoint.json`;
    let result;
    for (let round = 0; round < 4; round++) {
      result = await runRangeBackfill({ pool: POOL, mint: MINT, startTs, endTs, startSlot, endSlot, maxBlocks: 128, checkpointEvery: 10 }, {
        rpc: client.rpc,
        load: () => loadCheckpoint(checkpointFile),
        save: (cp) => saveJson(checkpointFile, cp),
      });
      if (result.complete) break;
      if (result.stoppedBy === "rate_limited") {
        const wait = Math.max(1_000, client.cooldownUntil() - Date.now() + 250);
        console.log(JSON.stringify({ range: { startTs, endTs }, rateLimitedWaitMs: wait }));
        await sleep(wait);
      } else if (result.stoppedBy !== "block_budget") break;
    }
    if (!result) throw new Error("range did not run");
    const cp = await loadCheckpoint(checkpointFile);
    if (!cp) throw new Error("range checkpoint missing");
    const compact = compactRangeEvidence(cp, { start: startBoundaryTime, end: endBoundaryTime });
    if (!result.complete) {
      const partialFile = `${evidenceDir}${stem}.partial.json`;
      await saveJson(partialFile, compact);
      // Keep newestEnd at endTs: the entire partial range remains in the unverified remainder.
      await writeProgress(`${result.stoppedBy}: partial evidence ${stem}.partial.json; full local resume file ${checkpointFile}`);
      console.log(JSON.stringify({ stopped: result.stoppedBy, range: { startTs, endTs }, incompleteReasons: result.incompleteReasons }));
      break;
    }
    const evidenceFile = `${evidenceDir}${stem}.json`;
    await saveJson(evidenceFile, compact);
    ranges.push({
      startTs, endTs, startSlot, endSlot, startBoundaryTime, endBoundaryTime,
      checkedSlots: cp.slotCoverage?.checked, poolTransactions: compact.totals.enumerated,
      swaps: compact.totals.swaps, evidenceFile: `worker/evidence/${stem}.json`,
      bytes: Buffer.byteLength(JSON.stringify(compact)), contentSha256: compact.hashes.content,
    });
    newestEnd = startTs - 1;
    newerLowerSlot = startSlot;
    await writeProgress(newestEnd < OLDEST_START ? "remaining requested window fully recovered" : "bounded run continuing newest to oldest");
    console.log(JSON.stringify({ complete: { startTs, endTs, swaps: compact.totals.swaps, transactions: compact.totals.enumerated }, remainingEnd: newestEnd, rpc: client.stats }));
    await sleep(1_000);
  }
  if (newestEnd < OLDEST_START) await writeProgress("remaining requested window fully recovered");
  else if (Date.now() >= deadline) await writeProgress("time budget reached between bounded ranges; no partial range is claimed complete");
} catch (error) {
  await writeProgress(`stopped on error: ${(error as Error).message}`);
  throw error;
}
