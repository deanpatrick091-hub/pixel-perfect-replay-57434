# Explicit-range recovery: Shekel PumpSwap pool (real run)

Pool `3knRoa81oD2XNwms3RkbEVkF8RQp4LTESmMo11kC2jyT`, mint `8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump`, public mainnet RPC, 1 rps own client.

Window 1796249132–1796249141 (10 s, block time, inclusive):
- Listed rows scanned 8612 (8144 newer than range skipped), enumeration passed range start, not truncated.
- In-range signatures 467: 139 failed on chain (excluded), 328 fetched: 48 with verified pool swaps, 280 successful but with no swap event for this pool, 0 pending, 0 unresolved, 0 rejected events.
- 48 verified swaps -> 10 one-second candles (every second of the window). 0 rate-limit refusals, 338 requests, ~10 min.
- Rerun from checkpoint fetched 0 transactions and kept 48 swaps (resume/dedupe).
- No earlier decoded set exists for this exact window, so these are independently decoded swaps, not proven previously missing.

## Current independent re-verification

The original `/tmp/rb/s10.json` did not survive the sandbox reset. Before changing recovery code, a new finalized full-block audit was saved in commit `bd59329`, as `worker/evidence/shekel-1796249132-1796249141.json`.
- All 48 consecutive numerical in-range slots `476729851`–`476729898` were returned, plus boundary blocks `476729850` (1796249131) and `476729899` (1796249142).
- Full transactions in those blocks reference the exact pool in 467 signatures: 139 failed, 328 successful, 48 validated swaps, 280 successful without selected-pool swap events, zero rejected events.
- Ten real 1s candles, one real 1m candle, SOL/token denomination; all signature/instruction IDs, slot/block time and transaction indexes are checked in. A finalized `getTransaction` buy and sell independently matched the block-decoded samples exactly, including gross SOL quote amount and price.
- No RPC URL or credentials are in the evidence. The stored pool account is public-chain data. The earlier temporary pilot did not preserve a comparison set, so “previously missed” remains unproven.

The earlier address-listing run alone was **not sufficient whole-chain completeness proof**. Current recovery separates `enumerationComplete` from `complete`; full completeness requires independently bracketed finalized slot coverage. An arbitrary cursor, short/empty page, unavailable slot, rejected event or missing transaction time is never sufficient proof. Legacy v1 checkpoints must be retained as evidence and restarted in a separate v2 file, not silently trusted as complete.

## Hardened CLI verification and bounded progress

- The v2 finalized-slot CLI independently decoded the pilot again: 467 exact-pool signatures, 139 failed, 48 swaps, 280 no-pool-event successes, zero pending/unresolved/rejected/missing-time records. Every one of the 48 swap IDs and all ten 1s OHLCV candles matched the previously saved block evidence exactly.
- The first v2 audit used 51 RPC calls, including account re-verification and boundary blocks; provider `getBlock` allowance was reported as six per window, and method holds were honored. Zero 429/403 refusals. A completed-checkpoint resume made only three re-verification calls and did not fetch/decode additional history or duplicate any swaps. `fetchedThisRun` counts direct `getTransaction` calls; in slot mode, transactions are read in complete blocks instead.
- Adjacent range **1796249122–1796249131**: bounded rounds advanced 16 → 32 → 48 → 50 checked slots, preserving partial status until the final round. Finalized boundaries: slots `476729802` and `476729851`; 48 consecutive in-range slots `476729803`–`476729850`. Recovered 881 exact-pool signatures: 237 failed, 644 successful, 59 swaps and 585 successful no-pool-event transactions. Zero pending, unresolved, rejected or missing times; ten 1s candles. No rate-limit refusals in the four rounds.
- Together these are **107 validated swaps over 20 contiguous seconds**, not recovery of the whole requested five-minute range. **1796248841–1796249121 remains unverified/unrecovered**. These are independently decoded transactions, not proven previously missed transactions: no matching earlier decoded comparison set was available.
- Public-chain evidence and recoverable v2 checkpoints/reports are retained under `worker/evidence/`. They are not automatically served by the production chart. See `recovery-persistence-review.md` for the exact existing-storage gap and a schema proposal requiring approval before implementation.

Reproduce the pilot with the existing CLI (run from `worker/`, use a separate checkpoint path for a fresh decode):

```sh
node --import tsx scripts/range-backfill.ts \
  --pool 3knRoa81oD2XNwms3RkbEVkF8RQp4LTESmMo11kC2jyT \
  --mint 8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump \
  --start 1796249132 --end 1796249141 \
  --start-slot 476729850 --end-slot 476729899 \
  --max-blocks 8 --rps 0.8 --checkpoint /tmp/shekel-v2.json
```

Re-run the same command until terminal coverage is complete; bounded rounds remain visibly partial. For the adjacent segment, use its timestamps and boundary slots above and a different checkpoint. Never substitute a convenient arbitrary `--before` for independently verified slot/time bounds. Provider missing/skipped-or-pruned slot errors stop resumably as partial, never complete.

## Final checks

- Worker: **89/89 tests passed**, including cursor/short-page boundaries, cap/resume offsets, invalid counts/CLI arguments, rejected events/missing time, unavailable slots/loaded addresses, independent sample parsing, persisted-checkpoint restore and OHLCV ordering. Worker `tsgo -p tsconfig.json --noEmit` passed.
- Frontend: **80/80 tests passed**, 11 files. Automatic editor validation recorded `build OK` after the final source changes (2026-12-02T23:22:33Z); no standalone frontend build/typecheck was manually run because this environment runs them automatically.
- No browser/chart visual verification was claimed: production chart code was unchanged and has no durable recovery read path. No new schema/storage, credentials, production data provider, subscription, billing, Render setting, execution safeguard or release change was made.

Wider dry run 1796248841–1796249141 (5 min): >13,000 rows scanned, 5,000-signature bound hit (truncated; not complete). At ~1 getTransaction/s on free RPC a full 5-minute window needs roughly 1–3 hours of resumable runs.
