// Read-only CLI: resumable range backfill for one verified PumpSwap pool from public Solana RPC.
// usage: tsx scripts/range-backfill.ts --pool P --mint M --start TS --end TS [--before SIG] [--dry-run]
//        [--max-pages N] [--max-tx N] [--rps R] [--checkpoint file.json] [--out report.json]
import { readFile, writeFile, rename } from "node:fs/promises";
import { createRpc } from "../src/history/rpc.ts";
import { runRangeBackfill, type RangeCheckpoint } from "../src/history/rangeBackfill.ts";

const a = process.argv.slice(2);
const arg = (k: string) => { const i = a.indexOf(`--${k}`); return i >= 0 ? a[i + 1] : undefined; };
const pool = arg("pool")!, mint = arg("mint")!, startTs = Number(arg("start")), endTs = Number(arg("end"));
if (!pool || !mint) { console.error("--pool and --mint required"); process.exit(2); }
const file = arg("checkpoint") ?? `range-${pool.slice(0, 8)}-${startTs}-${endTs}.json`;
// Separate low-priority client: its own small budget, never shared with the running worker.
const client = createRpc({ url: process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com", maxRps: Number(arg("rps") ?? 0.8), maxConcurrent: 1, maxQueue: 10 });
const r = await runRangeBackfill({ pool, mint, startTs, endTs, beforeSignature: arg("before"), dryRun: a.includes("--dry-run"),
  maxPages: Number(arg("max-pages") ?? 20), maxTx: Number(arg("max-tx") ?? 200) }, {
  rpc: client.rpc,
  load: async () => { try { return JSON.parse(await readFile(file, "utf8")) as RangeCheckpoint; } catch (e: any) { if (e.code === "ENOENT") return null; throw e; } },
  save: async (c) => { await writeFile(file + ".tmp", JSON.stringify(c)); await rename(file + ".tmp", file); },
});
const { candles1s, ...rest } = r;
console.log(JSON.stringify({ ...rest, candles1s: candles1s.length, rpc: client.stats }, null, 2));
if (arg("out")) await writeFile(arg("out")!, JSON.stringify(r, null, 2));
