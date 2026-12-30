<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Architecture
- App emails use Lovable managed sending through the server-only email template helper; do not add queues or public send endpoints, because delivery and suppression are managed by Lovable.
- Upstream market feeds live only in `worker/` (always-on Node service, deployed separately); never connect to PumpPortal or other paid feeds from the browser or server functions — they need persistent sockets and keys stay server-side.
- The worker pushes executable market state to `/api/public/worker-ingest` (shared-secret gated); the site discovers the worker's public URL from `worker_status` heartbeats, so the frontend has no feed config. The browser reads only the latest heartbeat (time/status/URL) through the security-definer `worker_service_status()` RPC so a long-dead worker shows as offline, not never-connected; ingest rejects per-row chain+address conflicts instead of failing the batch.
- All paper-trading money movement happens inside SQL functions (`place_market_order`, `reset_paper_account`) with a per-user row lock and idempotency keys; users can only read their tables (RLS).
- Member practice trading moves money only in `apply_practice_order` (service-role only, row lock, order-id idempotency, revision); the server function supplies the verified user id and a price it read itself: first the worker-ingested `markets` row for the exact id/address/mint plus the SOL/USD reference (older timestamp, 45s window, a stored but mismatched or inactive market is refused with no fallback), else one bounded exact-pair lookup, so the browser never sends a price or balance. Browser-only (IndexedDB) history is read-only in `local-store.ts` and never merged.
- Every page outside the `src/lib/access.ts` allowlist renders behind `MemberGate`, which mounts nothing until the server confirms an active membership; data rules and server functions enforce the same check themselves because the gate protects only the screen.
- Stripe return pages use only the exact origins in `RETURN_ORIGINS` (`src/lib/billing/core.ts`), defaulting to the live address; never localhost or a wildcard host, because Stripe must be able to send a real browser back. Checkout is created with adaptive pricing off on the pinned API version, and an open session is reused only when `isReusableSession` matches exactly.
- Stripe is the source of truth for membership: webhooks only trigger a re-read, an event is done only after `processed_at` is set, and an older reading never overwrites a newer one. Only test-mode keys are accepted.
- Quote math and candle aggregation live in `src/lib/market/`, shared by the UI and the worker; keep them dependency-free.
- Never render invented tokens, prices or candles; show an explicit unavailable/setup state instead.
- Chart history for Pump.fun curves and exact verified SOL-quoted PumpSwap pools comes from free public Solana RPC (`worker/src/history/`), decoded only from validated Pump TradeEvent / PumpSwap BuyEvent and SellEvent self-CPIs; PumpSwap account owner, discriminator, pool PDA, base/quote mints and vaults are verified before scanning, then each buy/sell parent and event accounts plus transaction vault decimals must match. Chart prices/volume use gross pool quote notional excluding separately reported fees; it is read-only, worked only for viewed markets, cached per market, budgeted through one shared bounded priority queue (live hint > newest > backfill; 429/403 are global backoffs, never retried around), and must never feed quotes, executable state or paper orders. `logsSubscribe` notifications trigger the same getTransaction validation; for verified PumpSwap pools (after one tx-verified swap) events logged by PumpSwap itself on the rebuilt invocation stack for the exact pool may chart provisionally (`signature:log<n>`), replaced by the verified events of that transaction; truncated/ambiguous logs fall back. Polled signature scans remain the gap-safe catch-up. Swap identity (`signature:instructionPosition`) stays separate from chart order (slot, valid RPC `transactionIndex` else RPC listing rank, event position); incomplete coverage is never reported as empty/complete, backfill bounds and per-market memory caps are disclosed.
- Chart viewport rules (narrow fixed bar spacing from the plot width for dense data, a bounded wider spacing for sparse data so it is readable before any zoom, minimum visible bar slots, tail-only updates, backfill prepends shift the logical range so the view stays put) live in `src/lib/chart/viewport.ts` and are unit-tested; the chart never auto-fits sparse data across the screen.
- Chart snapshot revisions are ordered before empty-cache retention within a known worker instance: newer revisions apply even with zero candles, older revisions are ignored; resets and same-revision transient failures retain whole valid snapshots to avoid rollback or mixed metadata.
- The worker's SOL/USD reference never alternates between disagreeing sources: the fallback is used only when deep SOL/stable DEX pairs agree with each other and with a recent primary value, because every USD figure (header, tape, paper fills) multiplies by it.
- Chart default is a compact traded-interval view (only real candles side by side, real timestamps, compressed quiet intervals counted and disclosed); an optional time-spaced mode expands gaps as bounded time-only whitespace. Never join opens to closes or invent bars. Price labels use data-adaptive significant digits (`priceDigits`) so ticks stay distinct. Buy/sell quote volume comes from verified event direction, independent of candle colour. Candle tone (`candleTone`): close vs open when they differ; a one-price candle uses the move from the previous real close first, verified all-sell side only as fallback — colour only, never altering OHLC.
- DEX Screener is called only through the single client in `worker/src/dexscreener.ts` (continuous token bucket, bounded concurrency, in-flight sharing, 30-pool batches, global Retry-After cooldown on 429) so independent loops can never burst into 429 storms; cached bodies keep their real fetch time.
- A stale heartbeat with a safe https `public_url` triggers a bounded, visible-page-only browser wake (`src/lib/feed/wake.ts`: timed `/health` probes, deduped, cancelled on URL change/hide, ready only on ok JSON) because free hosts sleep and are woken only by inbound traffic; no cron/keep-alive. "Live" requires a real websocket message, not just an open socket.
- The shared Solana RPC client honors provider headers: `x-ratelimit-method-remaining: 0` holds only that method for a window (no global 429 cooldown for scans/other methods), Retry-After is a floor for cooldowns, and identical in-flight calls are shared; backfill decodes take a bounded slice per round so newest swaps and the gap-safe scan stay first. Free public RPC allows ~10 getTransaction per ~10s, which bounds cold history load.
- The browser keeps a per-session snapshot cache keyed by market|timeframe: revisits and timeframe switches paint cached real candles (or an exact re-bucket of a finer cached timeframe that divides the target) immediately, flagged "cached" until a fresh response for that key arrives.
- A known market's terminal and chart stay mounted during feed outages to preserve history and viewport; order previews and submissions require a connected feed in addition to existing freshness/verification checks, so retained display data is never executable.
- Saturation evicts oldest idle low-priority work and its provisional bars; slow decodes yield to due scans, preserving budget and honest gaps.
- Flat dojis are screen-only marks at actual OHLC; empty charts hide price ticks, avoiding implied data.
