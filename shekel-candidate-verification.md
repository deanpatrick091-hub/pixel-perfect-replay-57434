# Shekel chart candidate — 2026-12-02

Base independently inspected in this checkout: `d5989ad`. No publish, deployment, billing, provider, execution or pool-validation changes.

## Confirmed causes and fixes

- `worker/src/history/service.ts`: `hint()` returned at the 600-pending cap **before** the existing exact-pool log parser. Recent notifications now displace oldest idle lowest-priority work inside that same cap. Displaced provisional swaps are removed, never orphaned; dropped transactions remain coverage gaps. Duplicates do not evict extra work. This conservatively reuses the existing lane and full-transaction reconciliation, rather than introducing a separate feed or loosening validation.
- Slow recent/backfill decode loops could occupy a round after the 15-second newest-scan deadline. Historical loops now yield when that deadline becomes due. In-flight RPC cannot be preempted. Shared priority, request rate, method holds and global backoffs are unchanged.
- Flat OHLC candles were only native one-pixel borders. A chart primitive adds a two-pixel doji at the **actual** single price, without touching OHLC, volume or autoscale. An empty chart hides price axis/crosshair ticks. Sparse bars, partial coverage, provisional volume, pool liquidity and unavailable tape are disclosed separately.

## Exact real market

Pool `3knRoa81oD2XNwms3RkbEVkF8RQp4LTESmMo11kC2jyT`, mint `8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump`; migrated Shekel, PumpSwap, SOL quote. Not the uppercase launch-only token. Account/PDA/mint/WSOL/vault checks and transaction decimal checks were unchanged.

An isolated local read-only history service ran against free public Solana RPC at the existing 2 requests/second budget. It had no ingest, PumpPortal connection or order capability. This is a local candidate, **not** the deployed worker.

### Observed candidate coverage

- First requested snapshot: zero candles; first recorded real candle 1.294 seconds later. Warm local process, **not Render cold-start timing**.
- Final recorded snapshot about 258 seconds later: **178 decoded swaps, five 1m candles, 132 pending transactions**, partial coverage.
- **36 provisional live swaps, all 36 transaction-reconciled, zero mismatches**, 108 notifications with 72 failed transactions excluded. One websocket reconnect occurred. No guarantee every successful trade was delivered.
- **204 RPC requests, zero 429/403**, 17 per-method holds. These are actual candidate measurements, not a controlled before/after benchmark.
- Observed newest real timestamps crossed 22:11, 22:12, 22:13 and 22:14 UTC minute buckets; candles were appended and last-interval values changed across recorded real responses. Worker notification-to-chart last value 1ms, median 0ms; median chain-time-to-chart 1.484s. These are **worker-local**, not browser latency.

### Comparison only

Documented DEX Screener pair endpoint at roughly 22:10 UTC returned the same pool/mint/WSOL and 795 buys + 538 sells = **1,333 trades in its rolling five-minute window**. Later it returned 419 + 317 = 736. These windows differ from the candidate's viewed/cold-history interval: they are not like-for-like completeness percentages or proof of parity. Many trades legitimately aggregate into one second or minute bar. The earlier handover's 2,272/22/700 figures were not reused as fresh measurements. No GeckoTerminal request or third-party production integration was added.

The token dropped sharply during observation: same-pool DEX price changed from 0.000001205 to 0.00000003044 SOL/token. A real successful transaction `3VHeyjHhSQiRhFHHW8seb4xUDzNTmgHnrH2dU2zRBrNcgnf7zLCjpcCvS6H92FPo3zqiU5fXzrGR4RiisjM82SNi` yielded 190061.691025 tokens / 0.004950740 SOL = 0.000000026048068778619877 SOL/token; pool mint balances showed decimals 6, WSOL 9. Official public PumpSwap IDL fields matched existing amount offsets. The historical large red move was not smoothed or rescaled away. Header-versus-chart differences at different fetch moments are not silently corrected.

## Browser evidence

Signed-in Playwright: desktop 1280×1800, phone 390×844, exact pool; examined screenshots. HTTP-only test proxy presented the deployed worker's allowed published Origin and supplied candidate history responses. Orders remained paused because the local market websocket was not connected.

- Initial cold desktop plot: zero data, price axis/crosshair hidden; actual chart width 978px and height 1325px.
- First live pass: desktop 1s 12→16 bars, phone 1s 31→35; 1m 2→3 across real responses. Chronological unique timestamps checked; real one-price red/green dojis visible before dragging; latest inside plot, no page errors.
- Manual pan retained bar spacing during older merges; logical ranges shifted by the prepended count rather than snapping back. Latest returned newest to the plot. Genuine large price moves can still make quieter later bars look flat: no synthetic smoothing or log-price switch added.
- Final desktop check used real candidate responses. The bounded five-minute local server ended during the final phone check; that particular phone 1s attempt had no data and is **not** claimed as live verification.
- Final phone recheck used explicitly recorded real candidate snapshots (not invented trades): 12→73 bars via an older-history replay, newest x stayed unchanged during pan/backfill; Latest x=277.217px inside a 316px plot. 1m showed five real candles, newest x=267.415px inside 310px. Phone Trade-tab hide/return worked; no page errors. This replay verifies final rendering/merge behavior, **not live transport**.

## Final checks

- Site: **80/80 tests**, 11 files, passed after the final source edits.
- Worker: **72/72 tests**, passed after the final source edits; native TypeScript checker `tsgo -p worker/tsconfig.json --noEmit` exit 0.
- Editor-managed site typecheck/production build: latest observability entry **build OK at 2026-12-02T22:16:53Z**. No manual site build/typecheck run, as required by this environment.
- New regressions: saturation admission, duplicate notification, cooldown preserved, provisional eviction/removal, cold pool without transaction-proven decimals, chronological timestamps/reconciliation, slow decode yielding to newest scan, exact doji coordinates and immutable OHLC/volume.
- Existing cache/timeframe, viewport, failed/truncated/unrelated logs, strict pool validation and offline execution tests passed unchanged.

## Remaining limitations

Free RPC still bounds cold historical coverage. A busy market can exceed the pending/scan/memory caps; gaps remain disclosed, and pending provisional bars can be removed at eviction/retry exhaustion. Current swaps use the existing fast log lane only after a transaction proves pool decimals. This improves saturation correctness but does not establish DEX Screener historical 1s parity, full five-minute coverage, Render cold-start performance, or production websocket-to-browser latency. No new licensed data source was introduced. Paid subscription configuration, free Render hosting and paper-execution safeguards were unchanged. Nothing deployed.