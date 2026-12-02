// Read-only finalized CLI; independent bounded RPC, atomic checkpoint saves.
// --pool P --mint M --start TS --end TS [--before SIG] [--dry-run]
// [--start-slot N --end-slot N --max-blocks N] [--max-pages N --max-tx N --max-signatures N]
// [--rps R --checkpoint file.json --out report.json]
import { readFile, writeFile, rename } from "node:fs/promises";
import { createRpc } from "../src/history/rpc.ts";
import { runRangeBackfill, type RangeCheckpoint } from "../src/history/rangeBackfill.ts";
const a = process.argv.slice(2);
const arg = (k: string) => { const i = a.indexOf(`--${k}`); return i >= 0 ? a[i + 1] : undefined; };
const intArg = (k: string, fallback?: number, min = 1): number => {
  const v = arg(k); if (v == null && fallback != null && !a.includes(`--${k}`)) return fallback;
  if (v == null || !/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)) || Number(v) < min) throw new Error(`--${k} must be a safe integer >= ${min}`);
  return Number(v);
};
const pool = arg("pool"), mint = arg("mint");
if (!pool || !mint) throw new Error("--pool and --mint required");
const startTs = intArg("start", undefined, 0), endTs = intArg("end", undefined, 0);
const rps = Number(arg("rps") ?? 0.8);
if (!Number.isFinite(rps) || rps < 0.2 || rps > 1) throw new Error("--rps must be between 0.2 and 1 (independent free recovery budget)");
const file = arg("checkpoint") ?? `range-${pool.slice(0, 8)}-${startTs}-${endTs}.json`;
const maxPages = intArg("max-pages", 20), maxTx = intArg("max-tx", 200), maxSignatures = intArg("max-signatures", 5_000), maxBlocks = intArg("max-blocks", 8);
const startSlot = a.includes("--start-slot") ? intArg("start-slot", undefined, 0) : undefined;
const endSlot = a.includes("--end-slot") ? intArg("end-slot", undefined, 0) : undefined;
const client = createRpc({ url: process.env["SOLANA_RPC_URL"] || "https://api.mainnet-beta.solana.com", maxRps: rps, maxConcurrent: 1, maxQueue: 10, transportRetries: 0 });
const r = await runRangeBackfill({ pool, mint, startTs, endTs, ...(arg("before") ? { beforeSignature: arg("before") } : {}), dryRun: a.includes("--dry-run"), maxPages, maxTx, maxSignatures, maxBlocks, ...(startSlot != null ? { startSlot } : {}), ...(endSlot != null ? { endSlot } : {}) }, {
  rpc: client.rpc,
  load: async () => { try { return JSON.parse(await readFile(file, "utf8")) as RangeCheckpoint; } catch (e: unknown) { if ((e as { code?: string }).code === "ENOENT") return null; throw e; } },
  save: async (c) => { await writeFile(file + ".tmp", JSON.stringify(c)); await rename(file + ".tmp", file); },
});
const { candles1s, ...rest } = r;
console.log(JSON.stringify({ ...rest, candles1s: candles1s.length, rpc: client.stats }, null, 2));
const out = arg("out"); if (out) await writeFile(out, JSON.stringify(r, null, 2));
