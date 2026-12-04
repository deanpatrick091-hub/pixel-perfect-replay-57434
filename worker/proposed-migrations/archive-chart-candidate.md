# Candidate: recovered PumpSwap swaps on the chart, retained across worker restarts

Status: code + tests only. Nothing below has been executed. No migration, seed, env var, deploy or publish was run.

## What it does
- `0005_recovered_pumpswap_history.sql` (additive, not applied): `recovered_history_ranges` + `recovered_pumpswap_swaps`.
  PK `(pool, signature, instruction_pos)`; guard trigger rejects a swap whose pool/mint differ from its range or whose
  block_time is outside the range. anon/authenticated get SELECT only; no write grant/policy; no SECURITY DEFINER; no API write path.
- `0006_seed_shekel_recovered_history.sql` (not applied): generated offline by `worker/scripts/build-archive-seed.ts` from the
  audited manifest (`ee72a86`, content sha256 `bdbc6184…e233`), after re-checking both manifest hashes. 2,583 swaps,
  range `[1796248842,1796249141]`, pool `3knRoa81…jyT`, mint `8ynqhT…pump`. Every INSERT is `ON CONFLICT DO NOTHING` (re-runs add nothing).
- Worker (`src/history/archive.ts`, `service.ts`): when `HISTORY_ARCHIVE_URL` + `HISTORY_ARCHIVE_PUBLISHABLE_KEY` are set, a market's
  archive is read once (bounded: 50 ranges, 20,000 swaps, 1,000-row pages, 10s timeout, 60s retry on failure) **only after the exact
  pool is verified on-chain**, then validated fail-closed (exact pool/mint/SOL/complete range/time bounds/price=quote/base/unique id;
  a range whose rows don't match its declared count is dropped whole). Unset = off, identical behaviour to today.
- Chart merge: inside an archived range the archive is authoritative and live/RPC swaps there are dropped (and any matching id
  is dropped anywhere), so nothing is counted twice. Order is finalized slot → transactionIndex → event. No bars are filled between
  ranges; the snapshot's `archive.ranges` lists each bounded range and the chart status line says gaps between ranges aren't covered.
- Archived swaps live only inside the history service's chart builder. They never reach the Store, quotes, reserves, reference
  prices, feed state, paper orders or fills.

## Finding in the committed evidence
The manifest's stored `candles1s` open/close were built with CandleBuilder's swap-id text tie-break within a second: 283 of 300
seconds have o/c that differ from canonical finalized order. Swap rows, h/l/volume/counts are correct. The archive serves swap
rows, and the chart rebuilds o/c in canonical order (tested), so the stored candle o/c are not used. Evidence files are unchanged.

## Storage sizing (free tier)
~2,583 rows ≈ 1 MB with indexes. The 20k-swap per-pool cap ≈ 8 MB. Worker read: ≤ 21 requests per viewed pool per process start.

## Sequence (needs explicit approval at each step; not executed)
1. Review `0005` SQL; apply it with the database migration tool (additive; production app unaffected).
2. Review and apply `0006` as a data-only migration (idempotent).
3. Verify read-only: `select count(*) from recovered_pumpswap_swaps where range_id='shekel-3knRoa81-1796248842-1796249141'` = 2583,
   and that an anon insert is refused.
4. Merge this worker change via a reviewed PR to `main` (Render auto-deploys main), then set on Render:
   `HISTORY_ARCHIVE_URL=<backend URL>`, `HISTORY_ARCHIVE_PUBLISHABLE_KEY=<publishable key>` (public key, not a secret).
5. Publish the site for the status-line text (optional; the worker change works without it).

## Disable / rollback
- Fastest: unset either Render env var → archive off on next restart; chart returns to live/RPC only.
- Data: `delete from recovered_history_ranges where id='shekel-3knRoa81-1796248842-1796249141'` (cascades swaps).
- Schema (only if wanted): drop the two tables and `recovered_swap_guard()`; nothing else depends on them.

## Limits
- Only the one audited 300-second Shekel range; other periods remain whatever live RPC backfill shows.
- Not verified here: the deployed Render image, real backend reads (tables don't exist), and the chart in a browser with archive data
  (the preview discovers the production worker, which doesn't serve this code).
