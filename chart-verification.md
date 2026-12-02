# Chart outage verification — 2026-12-02

## Scope and confirmed cause

Inspected editor HEAD `10a27c9` (platform-generated changes on top of `0d5ac50`), root AGENTS.md, and existing chart/cache/feed tests. The saved `5b98531` spacing/capture-phase pan fixes are present. No publication or remote repository fetch was performed.

`src/routes/m.$marketId.tsx` returned SetupState before checking the selected market in the feed's existing market map. A temporary setup/offline state therefore unmounted PriceChart, destroying its chart API, timeframe, and manual viewport. Known selected markets now keep their terminal/chart mounted; unknown selected markets still receive setup. Failed market reloads are handled without removing known data or reporting an unhandled rejection; obsolete effect completions cannot overwrite loading state.

`OrderTicket.tsx` now explicitly requires a connected feed in addition to its existing market verification, reserve, quote-age and reference checks. Disconnection removes executable previews, disables buys/sells and guards submission itself. SQL/server execution safeguards are unchanged. Display history still has its separate read-only connection and may continue refreshing while the executable feed is offline.

## Automated checks

- Frontend: 79 tests in 10 files passed, including three new route outage regressions and one new ticket regression covering both directions with fresh reserves/reference, and existing snapshot/cache/order/viewport tests.
- Automatic editor typecheck and build: latest recorded entry `2026-12-02T21:51:36Z` is `build OK`, after the final frontend source/test edit. Type errors caught in the new test options were corrected before this result. No manual build/typecheck was run because this environment performs them automatically.
- Worker untouched: no worker tests/typecheck rerun needed under this request's conditional requirement. Paid feed settings, providers, dependencies, Render plan, pool validation, chart algorithms and paper-execution SQL unchanged.
- All content pages inspected have their own app-specific head metadata.

## Browser and real market evidence

Authenticated local browser at `http://localhost:8080`, desktop 1280×1800 and phone 390×844. Worker HTTP requests were proxied by the test browser using the published site's allowed Origin and returning the same real response bodies; worker settings were not altered. The actual local websocket remains Origin-restricted, so the executable feed stayed Connecting/offline. No paper order was submitted.

Exact 2000NV3 selection:

- ID: `solana:pool:DSsy7Y1QR1uQjaEGTdq5ve5XVntVv9W8h6ebzECQZrUR` (the worker uses `pool`, not `amm`, in this ID).
- Pool: `DSsy7Y1QR1uQjaEGTdq5ve5XVntVv9W8h6ebzECQZrUR`.
- Mint: `HnDQqt3sBHMiBohF6V7yXx6a3h9CWnE9sGKx5gGCpump`.
- Venue: pumpswap; quote: SOL; history support: pool_verified; poolVerified true.

Supported active curve selected from the real snapshot:

- BEER: `solana:curve:DPCqgaDQby89rTcJwEAAL8K5Xi3gKTt4YfnqUVpchUNT`.
- Mint: `4dnHeQA4P7cbrWwDY6zCMWBzHKuaePix1YKtw48Npump`.
- Venue: pumpfun; quote: SOL; active; support: supported.

For both markets/timeframes/viewports, the chart initially had nonzero width and height, strictly increasing real candle timestamps and a visible latest candle. Screenshots were examined before pan and during outage. No initial-versus-after-pan rendering failure was reproduced, so no chart layout/algorithm change was made.

- Pool initial desktop: 3 one-minute / 22 one-second candles; phone: 3 / 22. Initial latest x was 817.276px in the 979px desktop plot element and 272.610px in the 390px phone element.
- Curve desktop backfill: 1→2 one-minute candles and 14→15 one-second candles. Older bars appeared on the left. The previously newest candle stayed at exactly x=882.729px (1m) and x=881.276px (1s) after pan/backfill; logical ranges shifted by the prepended count. Phone eventually displayed 2 one-minute / 39 one-second candles and 69 decoded swaps, with its loaded coverage reported complete at that moment.
- Pool compact gaps disclosed no-loaded-swap intervals, not proven quiet intervals; e.g. 247 compressed one-second intervals in the partial initial snapshot. Real SOL-per-token OHLC was passed unchanged to the chart. No synthetic candles, bridged opens, or denomination changes.
- Injected missing/absent heartbeat on desktop/phone: the exact existing chart DOM node/API remained mounted with 22 candles and the same panned logical range; offline banner remained visible. Offline order buttons were disabled on desktop and on the phone's Trade tab. No page errors in these final runs.
- Latest was checked after a render wait, not immediately after click: after pan and 1s→1m→1s switches, logical `to` equalled `count - 1 + 5` and latest stayed inside the plot for both viewports. A newer real pool swap was visible in the later run: newest timestamp advanced from 1796247815 to 1796248489, same-unit close `2.0797812019595698e-10` SOL/token on both timeframes. Later desktop had 23 one-second / 4 one-minute candles; phone had 25 / 5 as older history arrived.
- Phone hiding the chart via Trade and returning to Chart preserved a usable chart. Existing timeframe/cache regression tests verify immediate real cached rendering and honest cached age/state.

## Limitations

Real history remained slow/incomplete on the pool: final responses had 29 decoded swaps with 105 pending transactions on desktop and 118 on phone (counts changed while scanning); coverage stayed in_progress and was disclosed as partial. Earlier user counts of 42/47 were not substituted for current observations. Free RPC cannot guarantee complete/instant history.

Real websocket delivery and continuous follow-Latest across active websocket pushes were **not verified** because the local Origin is not allowed by the deployed worker; newer swap arrival was observed through real history HTTP responses. No cold Render timing claim, live delivery latency claim, independent public-site SHA/publication confirmation, billing operation or release operation. The browser's injected outage is controlled test evidence, not a claim that the worker really went offline.

No credit refusal occurred during this request. Nothing deployed or published.