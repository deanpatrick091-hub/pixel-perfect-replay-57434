import { billingCredentials, checkoutSalesOpen, currencyForCountry, isPlanPrice, PLAN_PRICE_IDS, STRIPE_API_VERSION, type PlanCurrency } from './core';

// Temporary diagnostic for this project's authenticated, unpublished preview only.
// Do not publish this handler. It never accepts a key, price, host, or URL from a caller.
const PREVIEW_ORIGINS = new Set([
  'https://id-preview--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app',
  'https://id-preview-1--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app',
]);
type Env = Record<string, string | undefined>;
type PriceCheck = { httpStatus: number | null; exact: boolean };
const notChecked = (): PriceCheck => ({ httpStatus: null, exact: false });
const NO_STORE = { 'Cache-Control': 'no-store, private', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' };

export function makePreviewPreflight(fetchImpl: typeof fetch = fetch, now = Date.now) {
  // Single-flight and bounded to two read-only requests per warm runtime per 15 minutes.
  let checkedAt = -Infinity;
  let check: Promise<Record<PlanCurrency, PriceCheck>> | undefined;
  async function price(key: string, currency: PlanCurrency): Promise<PriceCheck> {
    try {
      const res = await fetchImpl(`https://api.stripe.com/v1/prices/${PLAN_PRICE_IDS.live[currency]}`, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': STRIPE_API_VERSION },
      });
      if (!res.ok) return { httpStatus: res.status, exact: false };
      const body = await res.json();
      return { httpStatus: res.status, exact: body?.active === true && isPlanPrice(body, currency, 'live') };
    } catch { return notChecked(); }
  }
  return async (request: Request, env: Env): Promise<Response> => {
    const url = new URL(request.url);
    if (request.method !== 'GET' || !PREVIEW_ORIGINS.has(url.origin) || url.pathname !== '/api/public/stripe-webhook' || url.search !== '?preflight=1') {
      return new Response('Not found', { status: 404, headers: NO_STORE });
    }
    const ctx = billingCredentials('live', env);
    const restrictedKeyFormat = !!ctx && /^rk_live_[A-Za-z0-9]+$/.test(ctx.key);
    const webhookSecretFormat = !!ctx?.webhookSecret?.startsWith('whsec_');
    const workerSecretFormat = (env['MARKET_ACCESS_TOKEN_SECRET']?.length ?? 0) >= 32;
    const salesHeld = !checkoutSalesOpen(ctx, env['BILLING_LIVE_CHECKOUT_OPEN']);
    let prices = { gbp: notChecked(), usd: notChecked() };
    if (ctx && restrictedKeyFormat && webhookSecretFormat && workerSecretFormat && salesHeld) {
      if (!check || now() - checkedAt >= 900_000) {
        checkedAt = now();
        check = Promise.all([price(ctx.key, 'gbp'), price(ctx.key, 'usd')]).then(([gbp, usd]) => ({ gbp, usd }));
      }
      prices = await check;
    }
    // The region value is diagnostic only; a real UK/US edge request must still be tested.
    const edgeCountry = request.headers.get('cf-ipcountry');
    return Response.json({ restrictedKeyFormat, webhookSecretFormat, workerSecretFormat, salesHeld,
      prices, configuredCurrency: currencyForCountry(edgeCountry), edgeCountryPresent: !!edgeCountry,
      readyForNextChecks: restrictedKeyFormat && webhookSecretFormat && workerSecretFormat && salesHeld && prices.gbp.exact && prices.usd.exact,
    }, { headers: NO_STORE });
  };
}
export const previewPreflight = makePreviewPreflight();
