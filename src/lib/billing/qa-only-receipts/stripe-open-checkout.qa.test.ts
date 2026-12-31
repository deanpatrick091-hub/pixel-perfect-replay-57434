import { describe, it, expect, vi } from 'vitest';
import { isTestKey, RETURN_ORIGINS, PLAN_PRICE_IDS, STRIPE_API_VERSION } from './core';
import { TERMS_VERSION, subscriptionInformation } from './subscription-terms';
import { requestTermsEmail } from './subscription-terms.server';
import { currentCustomer,resetMemory,supabaseAdmin } from './qa-memory-db';
const env=process.env,key=env['STRIPE_TEST_SECRET_KEY']??'';
const forbidden=['STRIPE_LIVE_SECRET_KEY','STRIPE_LIVE_WEBHOOK_SECRET','STRIPE_SECRET_KEY','STRIPE_WEBHOOK_SECRET','BILLING_LIVE_CHECKOUT_OPEN','BILLING_TERMS_LIVE_SECRET','BILLING_NOTICE_TRANSPORT_VERSION','MARKET_ACCESS_TOKEN_SECRET','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','SUPABASE_PUBLISHABLE_KEY','LOVABLE_API_KEY','LOVABLE_SEND_URL'];
const opted=env['RUN_PRIVATE_BONDFIRE_CHECKOUT_QA']==='1';
const enabled=opted&&key.startsWith('rk_test_')&&isTestKey(key)&&forbidden.every(k=>!env[k]);
if(opted&&!enabled)throw Error('Refused: isolated test key only; live, DB and email credentials prohibited');
const actualFetch=globalThis.fetch;
const stripe=async(path:string,method='GET')=>{
 const r=await actualFetch('https://api.stripe.com/v1'+path,{method,redirect:'error',signal:AbortSignal.timeout(15_000),headers:{Authorization:'Bearer '+key,'Stripe-Version':STRIPE_API_VERSION}});
 if(!r.ok)throw Error('Stripe sandbox HTTP '+r.status+' (body withheld)');
 const j=await r.json();if(j.object!=='list'&&j.livemode!==false&&!(method==='DELETE'&&j.deleted===true))throw Error('Non-test object refused');return j;
};
describe('memory-only checkout test double, no external call',()=>{
 it('keeps one local checkout lease and protects release token',async()=>{resetMemory();expect((await supabaseAdmin.rpc('acquire_membership_checkout',{p_token:'a'})).data).toBe(true);expect((await supabaseAdmin.rpc('acquire_membership_checkout',{p_token:'b'})).data).toBe(false);await supabaseAdmin.rpc('release_membership_checkout',{p_token:'b'});expect((await supabaseAdmin.rpc('acquire_membership_checkout',{p_token:'c'})).data).toBe(false);await supabaseAdmin.rpc('release_membership_checkout',{p_token:'a'});expect((await supabaseAdmin.rpc('acquire_membership_checkout',{p_token:'c'})).data).toBe(true);resetMemory();});
});
describe.skipIf(!enabled)('real Stripe sandbox, memory-only QA and synthetic receipt',()=>{
 it('refuses missing/incorrect proof, verifies real exact GBP/USD sessions, reuse and expiry',async()=>{
  resetMemory();const userId=crypto.randomUUID(),email=`qa-receipt-${userId.replace(/-/g,'')}@example.com`;
  Object.assign(env,{BILLING_TEST_TERMS_REQUIRED:'true',BILLING_TERMS_TEST_SECRET:crypto.randomUUID()+crypto.randomUUID(),BILLING_TEST_NOTICE_TRANSPORT_VERSION:TERMS_VERSION,BILLING_TEST_NOTICE_RECIPIENT:email,LOVABLE_API_KEY:'synthetic-capture-no-provider'});
  // Candidate fetch can only access the official test-key Stripe API; no real email/DB/other destination.
  vi.stubGlobal('fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
   const url=new URL(String(input));if(url.origin!=='https://api.stripe.com'||new Headers(init?.headers).get('Authorization')!=='Bearer '+key)throw Error('Unexpected external request refused');
   return actualFetch(input,{...init,redirect:'error'});
  });
  try{
   const {createCheckout}=await import('./checkout-candidate');const origin=RETURN_ORIGINS[2]!;
   expect(await createCheckout(userId,email,'gbp',origin)).toEqual({error:'terms_required'});
   const capture=async(currency:'gbp'|'usd')=>{
    let code='';const sent=await requestTermsEmail({mode:'test',userId,email,currency},env,async(name,to,opts)=>{
     expect(name).toBe('subscription-terms');expect(to).toBe(email);expect(opts.essential).toBe(true);expect(opts.templateData['information']).toBe(subscriptionInformation(currency));expect(new TextDecoder().decode(opts.attachments[0]?.content)).toBe(subscriptionInformation(currency));code=opts.templateData['code']!;return {sent:true};});
    expect(sent).toBe(true);return {termsVersion:TERMS_VERSION,termsAccepted:true,immediateAccess:true,termsCode:code};
   };
   const gbp=await capture('gbp');expect(await createCheckout(userId,email,'gbp',origin,{...gbp,immediateAccess:false})).toEqual({error:'terms_required'});expect(await createCheckout(userId,email,'usd',origin,gbp)).toEqual({error:'terms_required'});expect(currentCustomer()).toBe('');
   const first=await createCheckout(userId,email,'gbp',origin,gbp);expect('url' in first).toBe(true);expect(await createCheckout(userId,email,'gbp',origin,gbp)).toEqual(first);
   const customer=currentCustomer();expect(customer).toMatch(/^cus_/);
   const verify=async(currency:'gbp'|'usd',expected:number)=>{const l=await stripe('/checkout/sessions?customer='+customer+'&status=open&limit=100');expect(l.has_more).toBe(false);expect(l.data).toHaveLength(1);const s=l.data[0];expect(s).toMatchObject({livemode:false,client_reference_id:userId,customer,mode:'subscription',currency,amount_total:expected,adaptive_pricing:{enabled:false},metadata:{user_id:userId,terms_version:TERMS_VERSION,immediate_service_requested:'true'}});expect(s.id).toMatch(/^cs_test_/);const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(subscriptionInformation(currency)))),b=>b.toString(16).padStart(2,'0')).join('');expect(s.metadata.terms_packet_sha256).toBe(digest);expect(s.metadata.terms_receipt_fingerprint).toMatch(/^[a-f0-9]{64}$/);expect(s.metadata.terms_code).toBeUndefined();const li=await stripe('/checkout/sessions/'+s.id+'/line_items?limit=2');expect(li.data).toHaveLength(1);expect(li.data[0].price.id).toBe(PLAN_PRICE_IDS.test[currency]);return s.id;};
   const old=await verify('gbp',500);const usd=await capture('usd');expect('url' in await createCheckout(userId,email,'usd',origin,usd)).toBe(true);await verify('usd',600);expect((await stripe('/checkout/sessions/'+old)).status).toBe('expired');
   console.log('Actual sandbox open-session proof verified; no completed checkout or email delivery.');
  }finally{
   vi.unstubAllGlobals();
   try{
    let customer=currentCustomer();if(!customer){const found=await stripe('/customers?email='+encodeURIComponent(email)+'&limit=100');expect(found.has_more).toBe(false);expect(found.data.length).toBeLessThanOrEqual(1);if(found.data[0])customer=found.data[0].id;}
    if(customer){const c=await stripe('/customers/'+customer);expect(c.metadata.user_id).toBe(userId);expect(c.email).toBe(email);const subs=await stripe('/subscriptions?customer='+customer+'&status=all&limit=100');expect(subs.has_more).toBe(false);expect(subs.data).toHaveLength(0);const sessions=await stripe('/checkout/sessions?customer='+customer+'&limit=100');expect(sessions.has_more).toBe(false);for(const s of sessions.data){expect(s.customer).toBe(customer);expect(s.livemode).toBe(false);expect(s.status).not.toBe('complete');if(s.status==='open')await stripe('/checkout/sessions/'+s.id+'/expire','POST');}const deleted=await stripe('/customers/'+customer,'DELETE');expect(deleted).toMatchObject({id:customer,deleted:true});}
   } finally {resetMemory();for(const k of ['BILLING_TEST_TERMS_REQUIRED','BILLING_TERMS_TEST_SECRET','BILLING_TEST_NOTICE_TRANSPORT_VERSION','BILLING_TEST_NOTICE_RECIPIENT','LOVABLE_API_KEY']) delete env[k];}
  }
 },180_000);
});
