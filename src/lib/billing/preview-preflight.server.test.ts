import { describe, it, expect, vi } from 'vitest';
import { makePreviewPreflight } from './preview-preflight.server';
import { PLAN_PRICE_IDS, PLAN_PRODUCT } from './core';
const preview = 'https://id-preview--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app/api/public/stripe-webhook?preflight=1';
const fixtures = { STRIPE_LIVE_SECRET_KEY: 'rk_live_FixtureOnly001', STRIPE_LIVE_WEBHOOK_SECRET: 'whsec_fixtureOnly', MARKET_ACCESS_TOKEN_SECRET: 'fixture_only_'.repeat(4) };
const mockPrice = (currency: 'gbp' | 'usd') => ({ id: PLAN_PRICE_IDS.live[currency], product: PLAN_PRODUCT, active: true, livemode: true, type: 'recurring', currency, unit_amount: currency === 'gbp' ? 500 : 600, recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed', trial_period_days: null } });
const mocked = () => vi.fn<typeof fetch>().mockImplementation(async (url) => Response.json(mockPrice(String(url).endsWith(PLAN_PRICE_IDS.live.gbp) ? 'gbp' : 'usd')));
describe('private preview-only read-only production preflight', () => {
  it.each(['https://bondfirecrypto.com', 'https://pixel-perfect-replay-57434.lovable.app', 'https://different.lovable.app', 'http://id-preview--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app'])('rejects %s', async origin => {
    const f = mocked(); const result = await makePreviewPreflight(f)(new Request(origin + '/api/public/stripe-webhook?preflight=1'), fixtures);
    expect(result.status).toBe(404); expect(f).not.toHaveBeenCalled();
  });
  it('rejects arbitrary query and method', async () => {
    const f = mocked(), run = makePreviewPreflight(f);
    for (const req of [new Request(preview + '&x=1'), new Request(preview, { method: 'POST' })]) expect((await run(req, fixtures)).status).toBe(404);
    expect(f).not.toHaveBeenCalled();
  });
  it('uses only exact two GET prices, returns no secrets, and coalesces requests', async () => {
    const f = mocked(), run = makePreviewPreflight(f); const req = new Request(preview, { headers: {'cf-ipcountry':'GB'} });
    const [r1,r2] = await Promise.all([run(req,fixtures),run(req,fixtures)]);
    expect(f).toHaveBeenCalledTimes(2);
    for (const [url, init] of f.mock.calls) { expect(url).toMatch(/^https:\/\/api\.stripe\.com\/v1\/prices\/price_/); expect(init?.method).toBe('GET'); expect(init?.redirect).toBe('error'); }
    const body = await r1.text(); expect(body).not.toContain(fixtures.STRIPE_LIVE_SECRET_KEY); expect(body).not.toContain(fixtures.STRIPE_LIVE_WEBHOOK_SECRET); expect(body).not.toContain(fixtures.MARKET_ACCESS_TOKEN_SECRET);
    expect(JSON.parse(body)).toMatchObject({readyForNextChecks:true, configuredCurrency:'gbp', prices:{gbp:{exact:true},usd:{exact:true}}}); expect(await r2.json()).toMatchObject({readyForNextChecks:true}); expect(r1.headers.get('Cache-Control')).toContain('no-store');
  });
  it.each([{STRIPE_LIVE_SECRET_KEY:'sk_test_Fixture'}, {STRIPE_LIVE_SECRET_KEY:'sk_live_Fixture'}, {BILLING_LIVE_CHECKOUT_OPEN:'true'}, {MARKET_ACCESS_TOKEN_SECRET:'short'}, {STRIPE_LIVE_WEBHOOK_SECRET:'wrong'}])('fails closed with invalid configuration', async bad => {
    const f = mocked(); const r = await makePreviewPreflight(f)(new Request(preview), {...fixtures,...bad}); expect(await r.json()).toMatchObject({readyForNextChecks:false}); expect(f).not.toHaveBeenCalled();
  });
  it('rejects wrong price, without relaying response bodies or errors', async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({...mockPrice('gbp'),active:false})).mockResolvedValueOnce(new Response('sensitive error body',{status:403}));
    const r = await makePreviewPreflight(f)(new Request(preview), fixtures); const body=await r.text(); expect(body).not.toContain('sensitive error body'); expect(JSON.parse(body)).toMatchObject({readyForNextChecks:false,prices:{gbp:{httpStatus:200,exact:false},usd:{httpStatus:403,exact:false}}});
  });
});
