import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { createHash } from "node:crypto";
import { pilotOwnerAllowed,pilotOrigin,pilotParams,validPilotSession,PILOT_ORIGINS,PILOT_PROMOTION,PILOT_TAG } from "./owner-pilot.server";
import { PLAN_PRICE_IDS, PLAN_PRODUCT } from "./core";
const uid="1a2b3c4d-1111-4444-aaaa-aaaaaaaaaaaa";
const origin=PILOT_ORIGINS[0], customer="cus_fixture";
const fixtureHash=createHash("sha256").update(uid).digest("hex");
const session={id:"cs_fixture",object:"checkout.session",livemode:true,mode:"subscription",status:"open",customer,client_reference_id:uid,metadata:{user_id:uid,pilot:PILOT_TAG},currency:"gbp",amount_subtotal:500,amount_total:0,total_details:{amount_discount:500},payment_method_collection:"if_required",allow_promotion_codes:false,adaptive_pricing:{enabled:false},success_url:origin+"/membership?checkout=success",cancel_url:origin+"/membership?checkout=cancelled&pilot=1",url:"https://checkout.stripe.com/c/pay/cs_fixture"};
const price={id:PLAN_PRICE_IDS.live.gbp,product:PLAN_PRODUCT,active:true,livemode:true,type:"recurring",currency:"gbp",unit_amount:500,recurring:{interval:"month",interval_count:1,usage_type:"licensed"}};
const s=vi.hoisted(()=>({from:vi.fn(),rpc:vi.fn(),row:{} as Record<string,unknown>,mode:"live",sessions:[] as object[],returnedSession:{} as object,fetch:vi.fn()}));
vi.mock("@/integrations/supabase/client.server",()=>({supabaseAdmin:{from:s.from,rpc:s.rpc}}));
vi.mock("./owner-pilot.server",async importOriginal=>{
 const real=await importOriginal<typeof import("./owner-pilot.server")>();
 return {...real,pilotOwnerAllowed:(id:string,expected?:string)=>real.pilotOwnerAllowed(id,expected??"c7b7dd703592347863cce5b478f4805eae3ec23f58c451ffaad4383d0d6991bd")};
});
import { createOwnerPilotCheckout } from "./stripe.server";
const open=()=>createOwnerPilotCheckout(uid,"owner@example.invalid",origin);
const list=(data:object[])=>({object:"list",data,has_more:false});
const response=(value:object)=>new Response(JSON.stringify(value),{status:200});
beforeEach(()=>{
 vi.stubEnv("STRIPE_LIVE_SECRET_KEY","rk_live_fixture");vi.stubEnv("STRIPE_LIVE_WEBHOOK_SECRET","whsec_fixture");vi.stubEnv("BILLING_LIVE_CHECKOUT_OPEN","");
 s.row={mode:"live",user_id:uid,stripe_customer_id:customer,status:null,stripe_subscription_id:null};s.mode="live";s.sessions=[];s.returnedSession=session;
 s.rpc.mockImplementation(async (name:string)=>({data:name==="billing_mode"?s.mode:true,error:null}));
 s.from.mockImplementation(()=>{const q={select:()=>q,eq:()=>q,or:()=>q,update:(value:object)=>{Object.assign(s.row,value);return q;},maybeSingle:async()=>({data:s.row,error:null})};return q;});
 s.fetch.mockImplementation(async (input:string,init:RequestInit)=>{
  const path=new URL(input).pathname;
  if(path.endsWith("/subscriptions"))return response(list([]));
  if(path.includes("/prices/"))return response(price);
  if(path.endsWith("/line_items"))return response(list([{quantity:1,price}]));
  if(path.endsWith("/checkout/sessions") && init.method==="GET")return response(list(s.sessions));
  if(path.endsWith("/checkout/sessions") && init.method==="POST")return response(s.returnedSession);
  throw Error("unexpected network request");
 });vi.stubGlobal("fetch",s.fetch);
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.clearAllMocks();});
describe("private pilot only",()=>{
 it("only allows exact verified owner hash and exact preview origins",async()=>{
  expect(await pilotOwnerAllowed(uid,fixtureHash)).toBe(true);
  expect(await pilotOwnerAllowed(uid,"NOT_CONFIGURED")).toBe(false);
  expect(await pilotOwnerAllowed("2a2b3c4d-1111-4444-aaaa-aaaaaaaaaaaa",fixtureHash)).toBe(false);
  expect(pilotOrigin("https://bondfirecrypto.com")).toBe(false);
  expect(pilotOrigin(origin)).toBe(true);
 });
 it("pins only GBP, exact forever promotion, no card",()=>{
  const p=Object.fromEntries(pilotParams(customer,uid,origin));
  expect(p["line_items[0][price]"]).toBe(PLAN_PRICE_IDS.live.gbp);
  expect(p["discounts[0][promotion_code]"]).toBe(PILOT_PROMOTION);
  expect(p["payment_method_collection"]).toBe("if_required");expect(p["allow_promotion_codes"]).toBeUndefined();
  expect(p["subscription_data[metadata][user_id]"]).toBe(uid);
 });
 it.each([{amount_total:1},{allow_promotion_codes:true},{currency:"usd"},{customer:"cus_other"},{payment_method_collection:"always"},{livemode:false},{adaptive_pricing:{enabled:true}},{success_url:"https://example.com"},{status:"complete"},{url:"https://example.com"}])("rejects altered or nonzero session %j",over=>expect(validPilotSession({...session,...over},customer,uid,origin)).toBe(false));
 it("does not touch Stripe on wrong user, canonical origin, disabled mode or open public sales",async()=>{
  expect(await createOwnerPilotCheckout("2a2b3c4d-1111-4444-aaaa-aaaaaaaaaaaa","owner@example.invalid",origin)).toMatchObject({error:"unavailable"});
  expect(await createOwnerPilotCheckout(uid,"owner@example.invalid","https://bondfirecrypto.com")).toMatchObject({error:"unavailable"});
  s.mode="disabled";expect(await open()).toMatchObject({error:"sales_held"});s.mode="live";
  vi.stubEnv("BILLING_LIVE_CHECKOUT_OPEN","true");expect(await open()).toMatchObject({error:"sales_held"});
  expect(s.fetch).not.toHaveBeenCalled();
 });
 it("returns only valid zero-cost session and uses stable idempotency key",async()=>{
  expect(await open()).toEqual({url:session.url});
  const post=s.fetch.mock.calls.find(([,init])=>init.method==="POST");
  expect(post?.[1].headers["Idempotency-Key"]).toBe("bondfire-"+PILOT_TAG+"-"+uid);
  expect(new URLSearchParams(post?.[1].body).get("discounts[0][promotion_code]")).toBe(PILOT_PROMOTION);
 });
 it("does not return nonzero amount and will not create a second session",async()=>{
  s.returnedSession={...session,amount_total:500};expect(await open()).toMatchObject({error:"unavailable"});
  s.fetch.mockClear();s.sessions=[{...session,status:"expired"}];expect(await open()).toMatchObject({error:"unavailable"});
  expect(s.fetch.mock.calls.some(([,init])=>init.method==="POST")).toBe(false);
  s.sessions=[session];expect(await open()).toEqual({url:session.url});
  expect(s.fetch.mock.calls.some(([,init])=>init.method==="POST")).toBe(false);
 });
});
