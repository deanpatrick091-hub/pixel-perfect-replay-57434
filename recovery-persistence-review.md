# Durable recovered history: current blocker and narrow proposal

## Verified existing paths
- `worker/src/history/service.ts` and `worker/src/store.ts` keep chart swaps/candles in process memory. Free Render local files are ephemeral, so a local recovery checkpoint is not a production persistence path.
- `worker/src/restore.ts` restores **market identity/metadata only**, never swaps or chart evidence.
- `src/routes/api/public/worker-ingest.ts` accepts markets, reference prices and worker heartbeat. Its authenticated GET returns markets only.
- Read-only inspection of the existing backend confirmed no recovered-swap/history table. Backend configuration reports no storage bucket. `worker_status.stats/coverage`, market reserves and paper fills are not appropriate places to smuggle history.
- Git-backed `worker/evidence/` now preserves the exact pilot proof and recoverable checkpoints across sandbox resets. These files are verification artifacts, **not an automatic chart source** or a scalable operational store.

## No production changes in this candidate
No table, bucket, credentials, ingest endpoint, chart read endpoint or quote/execution path was changed. The production chart still cannot serve these recovered swaps. This is an architecture/persistence gap, not a new-credential requirement.

## Proposed next step (requires approval first)
Use the existing backend and worker-ingest authentication, with separate app-owned recovery storage rather than repurposing market/execution data:
1. A recovery range record bound to chain, exact pool, base mint, SOL quote, time/slot bounds, parser revision and explicit slot coverage/pending/rejected status.
2. Verified swaps keyed uniquely by `(pool, signature, instruction position)`, carrying actual slot/block time, transaction index, direction, base/quote quantities and public provenance. Retain recoverable source evidence/checkpoint separately or alongside each bounded range.
3. Only the secret-gated worker recovery importer may write, after current exact pool verification and the existing parser. A public pool-scoped SELECT/read path returns bounded chart-only rows and coverage metadata. No caller-supplied pool can redirect recovery to another mint/denomination.
4. Merge with live chart swaps by the existing swap identity and chronological order, retaining separate coverage for disjoint ranges. Never let these rows enter reserves, reference prices, trade feed status, quote previews or paper execution.
5. Test restart/readback, duplicate imports, wrong pool/mint/quote rejection, superseded/parser-invalid evidence, partial ranges and viewport-preserving merges before enabling chart use.

This proposal needs new application persistence approved before implementation; no schema or storage provisioning has been performed. A bundled one-pool static sample would survive Render restarts, but silently serving that as general recovered history would not solve durable incremental recovery or honest range coverage.