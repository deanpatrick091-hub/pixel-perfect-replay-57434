# Explicit-range recovery: Shekel PumpSwap pool (real run)

Pool `3knRoa81oD2XNwms3RkbEVkF8RQp4LTESmMo11kC2jyT`, mint `8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump`, public mainnet RPC, 1 rps own client.

Window 1796249132–1796249141 (10 s, block time, inclusive):
- Listed rows scanned 8612 (8144 newer than range skipped), enumeration passed range start, not truncated.
- In-range signatures 467: 139 failed on chain (excluded), 328 fetched: 48 with verified pool swaps, 280 successful but with no swap event for this pool, 0 pending, 0 unresolved, 0 rejected events.
- 48 verified swaps -> 10 one-second candles (every second of the window). 0 rate-limit refusals, 338 requests, ~10 min.
- Rerun from checkpoint fetched 0 transactions and kept 48 swaps (resume/dedupe).
- No earlier decoded set exists for this exact window, so these are independently decoded swaps, not proven previously missing.

Wider dry run 1796248841–1796249141 (5 min): >13,000 rows scanned, 5,000-signature bound hit (truncated; not complete). At ~1 getTransaction/s on free RPC a full 5-minute window needs roughly 1–3 hours of resumable runs.
