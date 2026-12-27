# Membership rollout notes (draft only, nothing applied to the live app)

## What accepting this draft changes in the live app
- Runs migrations 0005-0008: membership records, member-only read rules on markets, reference prices, settings and worker status, membership checks inside `place_market_order` / `reset_paper_account`, the account practice ledger, and a member-only `worker_service_status()`.
- From that moment every visitor without an active membership sees the lock. Nobody can be a member until the Stripe test key, webhook secret and the two test prices exist, so accept only when those are ready.

## Owner steps in the Stripe sandbox
1. Product "Bondfire membership" with two monthly recurring prices: GBP 5.00 with lookup key `bondfire_membership_monthly_gbp`, USD 6.00 with lookup key `bondfire_membership_monthly_usd`. No trial.
2. Restricted test key (`rk_test_...`) with write on Customers, Checkout Sessions, Customer portal sessions; read on Subscriptions and Prices. Save as `STRIPE_SECRET_KEY`. Live keys are refused by the code.
3. Webhook endpoint `https://<live app>/api/public/stripe-webhook` for: checkout.session.completed, customer.subscription.created/updated/deleted/paused/resumed, invoice.paid, invoice.payment_failed. Save its signing secret as `STRIPE_WEBHOOK_SECRET`.
4. Enable the customer portal (cancel, update payment method) in the sandbox.
5. The promotion code lives only in Stripe. It is typed on Stripe's checkout page and never stored in the app.

## Worker (separately hosted) - coordinated needs, not changed here
- Its HTTP and websocket endpoints (`/api/history`, `/api/search`, `/api/dex-stats`, `/health`, live socket) are public and limited only by allowed origins. A non-member who knows the worker address can still read market and chart data there. Locking this needs a worker release that verifies a short-lived member token issued by the app; until then only the app's screens and its own data are members only.
- The worker never reads the app's data with a visitor key: it writes and restores through `/api/public/worker-ingest` with the shared secret, which is unaffected by the member-only rules.
- The optional recovered-swap archive (`HISTORY_ARCHIVE_URL` / `HISTORY_ARCHIVE_PUBLISHABLE_KEY`) is off. If it is ever enabled it reads with a visitor key, so its table would need its own read rule and would not be member-only.
- After accepting, the app only learns the worker address for active members; the worker itself needs no redeploy for that.

## Checkout and confirmation safety
- Checkout creation holds a 90-second per-account SQL lock; eight simultaneous requests cannot create eight sessions. Existing exact-plan open sessions are reused, older incompatible ones are expired. Failed calls return unavailable rather than start another subscription.
- Gate checks re-read Stripe. Failures lock the app; SQL refuses confirmation older than five minutes, including direct legacy calls.
- The official Connect Stripe form is blocked in drafts: Stripe account/configuration is project-wide. Configure from the main project thread only; do not paste keys in chat. A Stripe key is now saved by the owner; the webhook secret is still absent. No Stripe resources were created or changed during this work.

## Known limits
- The practice price is fetched by the app server from the public DEX Screener pair listing per order (free, no key). If it is slow, rate-limited or does not match the exact pair, the order is refused, never filled at a browser value.
- The account view loads the newest 1,000 fills; totals come from the account record.
- Sign-in has no password recovery page yet.
- Legal terms, refund policy, tax setup and Stripe eligibility review are owner decisions and are not included.

## Rollback
- Delete or do not accept the draft. After acceptance, the lock can be lifted by a follow-up change that removes the gate and the member-only read rules; no data is deleted either way.

## Release-blocker pass (24 Dec 2026, draft only)

- Return pages: only `https://bondfirecrypto.com`, `https://pixel-perfect-replay-57434.lovable.app` and the two exact preview hosts. Anything else, including localhost, a forged Origin or `www.`, returns to `https://bondfirecrypto.com`. In an embedded preview the Stripe page is a new-tab link; then press **Refresh membership** in the preview. A top-level page keeps the same-tab redirect.
- Sign-up confirmation returns to the address the page is open on; password reset returns to `<that address>/reset-password`. Both addresses (live and old) with `/reset-password` must be in the sign-in redirect list of the live app before release. Not changed from this draft.
- Stripe API pinned to `2024-11-20.acacia`; `adaptive_pricing[enabled]=false`. An open checkout is reused only if user, customer, currency, exact price, return pages, promo setting and conversion setting all match; otherwise it is expired. Session creation carries a stable idempotency key and the existing account lease.
- Currency: the hosting edge's country header only (GB -> GBP 500, else USD 600). On the published app the edge overwrites that header; on a local dev server it can be set by hand, which is how the GBP sandbox test ran.
- Practice price: worker-delivered market row first (so brand-new curves work again), exact-pair lookup second. No change to chart, feed, worker or the legacy `place_market_order` checks.
- Rate limits: no general per-user request limiter was added (the backend has no standard one). Per-user protection is by serialization: one checkout lease per account, one row lock per practice account, order-id idempotency.
- Sandbox results: `RUN_STRIPE_SANDBOX=1 bunx vitest run src/lib/billing/stripe.sandbox.test.ts` (8 checks; the member ones need `QA_MEMBER_UID` and `QA_MEMBER_CUSTOMER`). Two synthetic accounts completed hosted Checkout with the promotion code: GBP and USD, total 0.00, no card field, subscription `active`, 100% off forever.
- Not verifiable here: the Stripe CLI listener needs "Debugging Tools: Write" on the restricted key, so no real notification was delivered; invoices could not be read (key has no Invoices: Read), so the next 0.00 invoice is inferred from the 100%-forever discount on the active subscription, not read directly. `STRIPE_WEBHOOK_SECRET` is still not saved.
