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
- Together these are **107 validated swaps over 20 contiguous seconds**, not recovery of the whole requested five-minute range. **1796248842–1796249121 remains unverified/unrecovered** (the earlier 1796248841 note was off by one). These are independently decoded transactions, not proven previously missed transactions: no matching earlier decoded comparison set was available.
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

## Compact continuation evidence

Newest-to-oldest continuation uses the same finalized `getBlock` parser and exact pool re-verification. Each completed ten-second range has a compact `finalized-pumpswap-range-evidence-v1` artifact under `worker/evidence/`: exact time/slot boundaries, per-second transaction/swap counts and real candles, every unique validated swap row, and SHA-256 hashes over canonical sorted-key JSON. The `transactionRecords` hash commits to all omitted failed/no-swap transaction records without adding a large per-transaction Git blob; `sourceCheckpoint`, `swapRows`, and `content` bind the original checkpoint, actual swaps and compact artifact respectively. Full bounded resume files remain under `/tmp/rb/`; completed compact evidence and the overall progress checkpoint are durable Git artifacts, not live worker state or production chart data.

`worker/scripts/recover-shekel-remaining.ts` processes only non-overlapping ten-second ranges and stops with the exact inclusive remainder on a provider boundary/slot failure or time budget. `worker/scripts/compact-range-evidence.ts` converts a bounded full checkpoint to the same audit format. A zero-swap second has a zero count and `candle: null`; no empty candle is synthesized.

## Newest-first continuation: final checkpoint

Completed eight contiguous ten-second ranges covering **1796249062–1796249141 inclusive (80 seconds)**. The six newly added compact ranges contain **474 unique verified swaps from 7,706 exact-pool transactions**; including the prior two ranges, the total is **581 swaps from 9,054 transactions and 80 real 1s candles**. Every completed range has independently bracketing finalized blocks and every numeric slot checked, with zero pending, unresolved, rejected or missing-time records.

| Range (inclusive) | Boundary slots | Pool transactions | Unique swaps |
| --- | --- | ---: | ---: |
| 1796249132–1796249141 | 476729850–476729899 | 467 | 48 |
| 1796249122–1796249131 | 476729802–476729851 | 881 | 59 |
| 1796249112–1796249121 | 476729752–476729803 | 747 | 60 |
| 1796249102–1796249111 | 476729704–476729757 | 1008 | 54 |
| 1796249092–1796249101 | 476729656–476729709 | 1323 | 80 |
| 1796249082–1796249091 | 476729608–476729664 | 2047 | 87 |
| 1796249072–1796249081 | 476729560–476729615 | 1619 | 106 |
| 1796249062–1796249071 | 476729512–476729567 | 962 | 87 |

The exact unrecovered remainder is **1796248842–1796249061 inclusive (220 seconds)**. The run stopped at a completed range boundary for the response time/service budget, not because coverage was complete. The automated sequence made 319 requests at no more than 0.8 rps, honored the provider's six-`getBlock` method window, and observed zero HTTP 429/403 responses. `worker/evidence/shekel-1796248842-1796249141.final.json` binds every range, count, boundary and evidence hash; `worker/evidence/shekel-1796248842-1796249141.progress.json` records the same remainder and stopping reason.

The six new compact artifacts total **239,119 bytes**. Compact forms of the two prior checkpoints add 60,563 bytes, giving **299,682 bytes for 581 swaps/80 seconds** (about 516 bytes per swap, including range/second metadata). At the same observed ratio, a conservative 100,000-swap raw JSON cap is about **51.6 MB**, excluding database/index overhead; this is sizing only, not a claim about a backend plan quota. No production storage was touched.

Run `node --import tsx scripts/audit-compact-ranges.ts` from `worker/` to verify all new artifacts offline: content/swap hashes, unique IDs, contiguous non-overlapping ranges, per-second counts and exact OHLCV reconstruction. These remain independently decoded swaps, not proven previously missed.

## Final checks

- Worker: **91/91 tests passed**, including compact evidence integrity/empty seconds, cursor/short-page boundaries, cap/resume offsets, invalid counts/CLI arguments, rejected events/missing time, unavailable slots/loaded addresses, independent sample parsing, persisted-checkpoint restore and OHLCV ordering. Worker `tsgo -p tsconfig.json --noEmit` passed.
- No frontend source changed in this continuation; no browser or production chart verification was performed. The final offline auditor passed over all six new compact ranges.
- No browser/chart visual verification was claimed: production chart code was unchanged and has no durable recovery read path. No new schema/storage, credentials, production data provider, subscription, billing, Render setting, execution safeguard or release change was made.

## Final offline BoostBuyAndBurn verification and complete 300-second audit

Pump.fun's official `pump_amm.json` defines `boost_buy_and_burn` (`694406af000723a2`) and `BoostBuyAndBurnEvent` (`3f451c16305cc2b9`). The saved relevant official layout and its source SHA-256 are in `worker/evidence/boost-buy-and-burn/official-layout.json`. A separate offline-only verifier (`worker/src/history/offlineBoostBuyAndBurn.ts`) now handles this explicit account layout; it is not imported by live ingestion, routes, quote or execution code.

For each of the three formerly rejected transactions, the verifier requires the exact PumpSwap parent/discriminator, pool PDA, Shekel/WSOL mints, pool vaults, global-config and boost-vault PDAs, writable authority signer, paired BuyEvent and BoostBuyAndBurnEvent self-CPIs, token transfer/burn CPIs, instruction arguments, event amounts, and signed pre/post token/reserve movements. The third transaction's closed zero-balance boost vault is accepted only because its pre-balance equals executed quote input and its event/post remaining amount is exactly zero. Finalized `getBlock` signatures independently confirm transaction indexes 541, 391 and 191 in slots 476728534, 476728588 and 476728640 respectively.

The three original partial compact proofs remain preserved and hash-valid. Separate completed artifacts add exactly one verified buy to each formerly unresolved second. The combined v2 manifest sorts by slot, finalized transaction index and instruction position (with the deterministic rank tie-break), never lexicographic signature text. Final result: **300/300 verified seconds, 2,583 unique verified swaps, 300 real one-second candles, 44,366 exact-pool transactions, zero unresolved or unscanned seconds**. The 28 compact ranges account for 2,476 swaps/43,018 transactions; the two earlier complete proofs add 107 swaps/1,348 transactions.

Reproduce offline from `worker/`: `node --import tsx scripts/verify-shekel-boost.ts`, then `node --import tsx scripts/build-shekel-manifest.ts` and `node --import tsx scripts/audit-compact-ranges.ts`. The auditor re-hashes every original and completed range, re-verifies every real fixture and block position, checks cross-range unique IDs, transaction/swap counts and canonical OHLCV. Final verification: **97/97 worker tests passed** and `npx tsc --noEmit` passed. This is finalized offline public-chain evidence, not production chart availability or proof that these swaps were absent from an earlier decoded set. No deployment, production schema/data, paid feed, subscription, credential, live-ingestion or execution change was made.

The earlier wider dry run began at 1796248841, hit its 5,000-signature bound and was not complete; it is historical evidence only and was not used for this non-overlapping continuation.
