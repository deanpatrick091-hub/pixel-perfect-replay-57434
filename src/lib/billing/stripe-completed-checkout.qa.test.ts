/** Isolated sandbox-only phased proof. No production URL, no actual market fixture creation.
 * Prepare creates three disposable QA accounts with hosted sandbox sessions that an operator completes.
 * Verify retrieves real Stripe sessions, invoices, events, and server-confirmed memberships; no fake receipt.
 * Cleanup refuses to remove active sandbox subscriptions. A dashboard/portal operator cancels them first.
 */
import { afterAll, describe, expect, it } from "vitest";
import { appendFileSync } from "node:fs";
import { ClockAdvancementUnderway,waitReadyClock,advanceReadyClock,deleteReadyClock } from "./qa-clock-readiness";
import { QA_LOCAL_ORIGIN } from "./qa-return.server";
import { PLAN, PLAN_PRICE_IDS, RETURN_ORIGINS, STRIPE_API_VERSION, isTestKey, isPlanPrice, isStripeHostedUrl, pickSubscription, hasAccess } from "./core";
const e=process.env, REF="kjzmiuhukwbnehpkazfj";
const url="https://"+REF+".supabase.co";
const phase=e["BONDFIRE_QA_STRIPE_PHASE"];
const lifecycle=phase==="lifecycle";
const operatorMode=phase==="operator"||lifecycle;
const runtime=phase==="auto"||operatorMode;
const tag=e["BONDFIRE_QA_STRIPE_TAG"]??"";
const key=e["STRIPE_TEST_SECRET_KEY"]??"";
const apiKey=e["SUPABASE_SERVICE_ROLE_KEY"]??"";
const qaPassword=runtime ? crypto.randomUUID()+"Qa!9" : e["BONDFIRE_QA_SYNTHETIC_PASSWORD"]??"";
const expected=Object.freeze((lifecycle ? [
 {label:"gbp-discount",currency:"gbp" as const,invoice:0},
] : [
 {label:"gbp-paid",currency:"gbp" as const,invoice:500},
 {label:"gbp-discount",currency:"gbp" as const,invoice:0},
 {label:"usd-discount",currency:"usd" as const,invoice:0},
]));
const enabled=e["RUN_STRIPE_COMPLETED_QA"]==="1" && e["SUPABASE_URL"]===url && e["BONDFIRE_QA_CONFIRM"]===REF &&
 /^(prepare|verify|cleanup|auto|operator|lifecycle)$/.test(phase??"") && /^[a-z0-9]{6,20}$/.test(tag) && isTestKey(key) &&
 apiKey.startsWith("sb_secret_") && (!runtime||Boolean(e["BONDFIRE_QA_PROMOTION_CODE"])) && !e["STRIPE_LIVE_SECRET_KEY"] && !e["STRIPE_LIVE_WEBHOOK_SECRET"] && !e["MARKET_ACCESS_TOKEN_SECRET"];
type J=Record<string,unknown>;
const list=(j:J)=>Array.isArray(j["data"])?j["data"] as J[]:[];
const str=(v:unknown)=>typeof v==="string"?v:"";
const md=(j:J)=>j["metadata"] as J|undefined;
const eq=(got:unknown,expected:unknown,label:string)=>{if(got!==expected)throw Error("QA verification failed: "+label)};
async function stripe(path:string,method:"GET"|"POST"|"DELETE"="GET",body?:URLSearchParams,version=STRIPE_API_VERSION):Promise<J>{
 if(!enabled||!path.startsWith("/")||(version!==STRIPE_API_VERSION&&(!lifecycle||version!=="2026-12-16.endive"||!path.startsWith("/test_helpers/test_clocks"))))throw Error("Stripe QA only");
 const r=await fetch("https://api.stripe.com/v1"+path,{method,redirect:"error",signal:AbortSignal.timeout(15000),
 headers:{Authorization:"Bearer "+key,"Stripe-Version":version,...(body?{"Content-Type":"application/x-www-form-urlencoded"}:{})},...(body?{body}:{} )});
 if(!r.ok){
   // Inspect only the exact documented/observed Test Clock conflict; raw response never logged.
   if(lifecycle&&r.status===429&&method!=="GET"&&/^\/test_helpers\/test_clocks\/clock_[a-zA-Z0-9]+(?:\/advance)?$/.test(path)){
     const detail=await r.json().catch(()=>null) as {error?:{message?:string}}|null;
     if(/^Test clock advancement underway - cannot perform modifications[.]?$/.test(detail?.error?.message??""))throw new ClockAdvancementUnderway();
   }
   throw Error("Sandbox Stripe HTTP "+r.status+" (response withheld)");
 }
 const j=await r.json() as J;
 if(method==="DELETE" && (/^\/customers\/cus_[a-zA-Z0-9]+$/.test(path)||(lifecycle&&/^\/test_helpers\/test_clocks\/clock_[a-zA-Z0-9]+$/.test(path)))){eq(j["deleted"],true,"synthetic customer deletion");eq(j["id"],path.split("/").at(-1),"deleted synthetic customer identity");return j;}
 if(j["object"]!=="list" && j["livemode"]!==false)throw Error("Non-test Stripe object rejected");
 return j;
}
async function admin(path:string,method="GET",body?:J):Promise<{status:number;data:unknown}>{
 if(!enabled||!path.startsWith("/auth/v1/")&&!path.startsWith("/rest/v1/")) throw Error("Supabase QA only");
 const r=await fetch(url+path,{method,redirect:"error",signal:AbortSignal.timeout(15000),headers:{apikey:apiKey,"Content-Type":"application/json",Prefer:"return=representation"},
 ...(body?{body:JSON.stringify(body)}:{})});
 if(!r.ok){
   const allowed=["validation_failed","weak_password","email_address_invalid","email_exists","unexpected_failure","not_admin","over_request_rate_limit"];
   const body=await r.json().catch(()=>null) as J|null;
   const hint=body?.["error_code"]??body?.["code"];
   const safeHint=typeof hint==="string"&&allowed.includes(hint)?": "+hint:"";
   throw Error("Isolated Supabase HTTP "+r.status+safeHint+" (response withheld)");
 }
 const raw=await r.text();
 return{status:r.status,data:raw?JSON.parse(raw):null};
}
async function rows(path:string):Promise<J[]>{const x=(await admin(path)).data; if(!Array.isArray(x))throw Error("QA expected rows"); return x as J[];}
async function gate(){const r=await rows("/rest/v1/access_gate?select=billing_mode,members_only&id=eq.true");eq(r.length,1,"singleton gate");return r[0]!}
async function setGate(mode:"disabled"|"test",membersOnly:boolean){await admin("/rest/v1/access_gate?id=eq.true","PATCH",{billing_mode:mode,members_only:membersOnly})}
const mail=(label:string)=>`qa-bondfire-${tag}-${label}@example.com`;
async function users(){const r=(await admin("/auth/v1/admin/users?page=1&per_page=1000")).data as J;if(!Array.isArray(r["users"]))throw Error("QA Auth list schema mismatch");return r["users"] as J[];}
async function membership(uid:string){const r=await rows(`/rest/v1/memberships?select=*&mode=eq.test&user_id=eq.${uid}`);eq(r.length,1,"exact test membership");return r[0]!}
async function customerOf(uid:string){
 const m=await membership(uid);
 const customer=str(m["stripe_customer_id"]);
 if(!/^cus_[a-zA-Z0-9]+$/.test(customer))throw Error("Unexpected QA customer");
 const c=await stripe("/customers/"+customer);
 eq(md(c)?.["user_id"],uid,"Stripe customer owner");
 return{customer,c};
}
async function prices(){for(const c of ["gbp","usd"] as const){
 if(!isPlanPrice(await stripe("/prices/"+PLAN_PRICE_IDS.test[c]),c,"test"))throw Error("Exact sandbox plan price did not match");
}}
async function sessionList(customer:string){const j=await stripe("/checkout/sessions?customer="+customer+"&limit=100");eq(j["has_more"],false,"complete session list");return list(j)}
async function cleanUser(uid:string, cancelSynthetic=false,stripeAlreadyDeleted=false){
 const r=await rows(`/rest/v1/memberships?select=stripe_customer_id&mode=eq.test&user_id=eq.${uid}`);
 if(r.length&&!stripeAlreadyDeleted){
   const {customer}=await customerOf(uid);
   const subs=await stripe("/subscriptions?customer="+customer+"&status=all&limit=100");
   eq(subs["has_more"],false,"complete subscription list before cleanup");
   if(list(subs).some(s=>s["livemode"]!==false||s["customer"]!==customer))throw Error("Unrelated subscription refused");
   const active=list(subs).some(s=>!["canceled","incomplete_expired"].includes(str(s["status"])));
   if(active&&!cancelSynthetic)throw Error("Cancel only the three identified sandbox subscriptions in Dashboard or portal first");
   for(const s of await sessionList(customer)){
     if(s["livemode"]!==false||s["customer"]!==customer)throw Error("Unrelated session refused");
     if(s["status"]==="open")await stripe("/checkout/sessions/"+str(s["id"])+"/expire","POST");
   }
   // Customer deletion cancels associated *sandbox* subscriptions; only a synthetic customer whose
   // server metadata was verified in customerOf() may be removed by the explicitly authorized auto test.
   if(cancelSynthetic){await stripe("/customers/"+customer,"DELETE");}
 }
 for(const t of ["practice_fills","practice_positions","practice_accounts","practice_ledgers","memberships","paper_ledger","paper_fills","paper_orders","paper_positions","paper_accounts","user_settings","watchlist"])
   await admin(`/rest/v1/${t}?user_id=eq.${uid}`,"DELETE");
 await admin("/auth/v1/admin/users/"+uid,"DELETE");
}

type Browser=any; // local Playwright package loaded dynamically; never bundled into production code.
let browser:Browser;
let qaGateEntered=false;
let qaPrepared=false;
const createdMarkets=new Set<string>();
const operatorSessions:{label:string;sessionId:string;customer:string}[]=[];
let clockId:string|null=null, clockUid:string|null=null, clockCustomer:string|null=null;
function operatorNote(label:string){
 // Status file contains only allowlisted synthetic phase labels, never session URL/ID, email or secret.
 const path=e["BONDFIRE_QA_STATUS_FILE"]??"";
 if(!operatorMode||!path.startsWith("/")||!path.endsWith("/operator-status.txt"))return;
 if(!/^(?:READY (?:gbp-paid|gbp-discount|usd-discount)|WAITING FOR ALL THREE|WAITING FOR CHECKOUT|COMPLETED (?:gbp-paid|gbp-discount|usd-discount)|OPERATOR DEADLINE|LIFECYCLE ACTIVE|CLOCK ATTACHED|CLOCK READY|RENEWAL VERIFIED|RENEWAL NOT TESTED|PORTAL READY|CANCELLATION SCHEDULED|CANCELLATION VERIFIED|CANCELLATION DEADLINE)$/.test(label))throw Error("Invalid operator status label");
 appendFileSync(path,label+"\n",{encoding:"utf8",mode:0o600});
}
async function waitForOperator(){
 if(!operatorMode)throw Error("Operator-assisted mode required");
 eq(operatorSessions.length,lifecycle?1:3,"exact operator session count");
 operatorNote(lifecycle?"WAITING FOR CHECKOUT":"WAITING FOR ALL THREE");
 const completed=new Set<string>(),deadline=Date.now()+8*60_000;
 while(Date.now()<deadline){
   for(const entry of operatorSessions){
     if(completed.has(entry.label))continue;
     const session=await stripe("/checkout/sessions/"+entry.sessionId);
     eq(session["customer"],entry.customer,"operator exact session customer");
     if(session["status"]==="expired")throw Error("Operator sandbox session expired");
     if(session["status"]==="complete"){completed.add(entry.label);operatorNote("COMPLETED "+entry.label);}
   }
   if(completed.size===operatorSessions.length)return;
   await new Promise(r=>setTimeout(r,5000));
 }
 operatorNote("OPERATOR DEADLINE");
 throw Error("Operator sandbox completion deadline reached");
}
const localWorker="https://bondfire-market-worker.hostless.app";
async function getBrowser(){
 if(browser)return browser;
 const mod=e["BONDFIRE_QA_PLAYWRIGHT_MODULE"]??"";
 if(!mod.startsWith("/")||!mod.endsWith("/playwright/index.mjs"))throw Error("Expected locally installed Playwright module");
 const {chromium}=await import(/* @vite-ignore */ mod);
 browser=await chromium.launch({headless:true});
 return browser;
}
async function visibleField(page:Browser,label:string,selectors:string,required=true,waitMs=20_000){
 for(let i=0;i<Math.ceil(waitMs/300);i++){
  for(const frame of page.frames()){
   const loc=frame.locator(selectors);
   const n=await loc.count();
   for(let j=0;j<n;j++)if(await loc.nth(j).isVisible())return loc.nth(j);
  }
  await page.waitForTimeout(300);
 }
 if(!required)return null;
 throw Error("Required visible Stripe test form field unavailable: "+label+" (no bypass)");
}
async function visibleText(page:Browser,label:string,pattern:RegExp,required=true,waitMs=20_000){
 for(let i=0;i<Math.ceil(waitMs/300);i++){
  for(const frame of page.frames()){
   const loc=frame.getByText(pattern);
   const n=await loc.count();
   for(let j=0;j<n;j++)if(await loc.nth(j).isVisible())return loc.nth(j);
  }
  await page.waitForTimeout(300);
 }
 if(!required)return null;
 throw Error("Required visible Stripe test control unavailable: "+label);
}
async function loginPage(email:string,pw:string,mobile=false){
 const b=await getBrowser(); const context=await b.newContext(mobile?{viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2}:{viewport:{width:1280,height:900}});
 // This QA app has no heartbeat: explicitly fail if it attempts to send any QA token to production worker.
 await context.route("https://pixel-perfect-market-worker.onrender.com/**",async(route:Browser)=>{await route.abort();});
 await context.route("https://bondfire-market-worker.hostless.app/**",async(route:Browser)=>{await route.abort();});
 const page=await context.newPage();
 await page.goto(QA_LOCAL_ORIGIN+"/auth");
 await page.getByRole("textbox",{name:"Email address"}).fill(email);
 await page.getByLabel("Password",{exact:true}).fill(pw);
 await page.getByRole("button",{name:"Sign in",exact:true}).click();
 await page.waitForURL(QA_LOCAL_ORIGIN+"/",{timeout:45_000});
 return{context,page};
}
async function completeHosted(checkout:string,email:string,pw:string,free:boolean,currency:"gbp"|"usd"){
 if(!isStripeHostedUrl(checkout)||new URL(checkout).origin!=="https://checkout.stripe.com")throw Error("Refusing non-Stripe hosted Checkout");
 const {context,page}=await loginPage(email,pw,false);
 try{
  await page.goto(checkout,{waitUntil:"domcontentloaded",timeout:60_000});
  if(new URL(page.url()).origin!=="https://checkout.stripe.com")throw Error("Unexpected Checkout destination");
  console.log("QA stage: Stripe Checkout page loaded");
  const emailField=await visibleField(page,"email",'input[name="email"],input[type="email"]',false,1500);
  if(emailField&&!(await emailField.inputValue()))await emailField.fill(email);
  if(free){
   await (await visibleText(page,"promotion control",/^Add promotion code$/i)).click();
   await (await visibleField(page,"promotion code",'input[name="promotionCode"],input[placeholder*="romotion"],input[autocomplete="off"][aria-label*="romotion"]')).fill(e["BONDFIRE_QA_PROMOTION_CODE"]!);
   await page.getByRole("button",{name:"Apply",exact:true}).click();
   // Do NOT enter any card or workaround required-card UI for the 100% promotion.
   await page.waitForTimeout(1200);
  } else {
   const cardSelector='input[name="cardNumber"],input#cardNumber,input[autocomplete="cc-number"],input[data-elements-stable-field-name="cardNumber"],input[name="number"]';
   let card=await visibleField(page,"card number",cardSelector,false,3000);
   if(!card){
     const option=await visibleText(page,"card payment option",/^(Card|Credit card|Debit or credit card|Credit or debit card)$/i,false,3500);
     if(option)await option.click();
     card=await visibleField(page,"card number",cardSelector);
   }
   console.log("QA stage: Stripe card field visible");
   // Official Stripe sandbox test card. Never input live payment data.
   await card.fill("4242424242424242");
   await (await visibleField(page,"card expiry",'input[name="cardExpiry"],input#cardExpiry,input[autocomplete="cc-exp"],input[name="expiry"],input[data-elements-stable-field-name="cardExpiry"]')).fill("1234");
   await (await visibleField(page,"card CVC",'input[name="cardCvc"],input#cardCvc,input[autocomplete="cc-csc"],input[name="cvc"],input[data-elements-stable-field-name="cardCvc"]')).fill("123");
  }
  const country=await visibleField(page,"billing country",'select[name="billingCountry"],select#billingCountry,select[autocomplete="country"]',false,1500);
  if(country)await country.selectOption(currency==="gbp"?"GB":"US");
  const name=await visibleField(page,"billing name",'input[name="billingName"],input#billingName,input[autocomplete="cc-name"],input[autocomplete="name"]',false,1500);
  if(name&&!(await name.inputValue()))await name.fill("Bondfire Sandbox QA");
  const postcode=await visibleField(page,"postal code",'input[name="billingPostalCode"],input#billingPostalCode,input[autocomplete="postal-code"]',false,1500);
  if(postcode&&!(await postcode.inputValue()))await postcode.fill(currency==="gbp"?"SW1A 1AA":"10001");
  const submit=page.getByRole("button",{name:/^(Subscribe|Start subscription|Pay|Confirm subscription)/i}).first();
  await submit.waitFor({state:"visible",timeout:30_000});
  console.log("QA stage: submitting hosted sandbox form");
  await submit.click(); // one submission only; no retries, no challenge bypass.
  await page.waitForURL(QA_LOCAL_ORIGIN+"/membership?checkout=success",{timeout:90_000});
  await page.getByText("Membership confirmed.",{exact:true}).waitFor({state:"visible",timeout:60_000});
 }catch(error){
  const challenge=await visibleText(page,"verification challenge",/^(Verify you are human|Confirm you are human|Security check|Complete the security check)$/i,false,2500);
  if(challenge)throw Error("Stripe hosted verification challenge requires manual completion");
  throw error;
 }finally{await context.close()}
}
async function genuineWorkerMarket(){
 const r=await fetch(localWorker+"/api/snapshot",{redirect:"error",signal:AbortSignal.timeout(15_000),headers:{accept:"application/json"}});
 if(!r.ok)throw Error("Verified Hostless worker unavailable");
 const snap=await r.json() as {markets:J[];reference:Record<string,J>};
 const ref=snap.reference?.["SOL/USD"];
 const now=Date.now(), goodTime=(v:unknown)=>typeof v==="number"&&v<=now+5000&&v>=now-25_000,
 pos=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)&&v>0;
 if(!ref||!goodTime(ref["updatedAt"])||!pos(ref["price"])||ref["fresh"]!==true)throw Error("No genuine fresh SOL/USD reference; first fill not verified");
 const m=snap.markets?.find(m=>{
   const k=m["kind"]==="curve"?"curve":m["kind"]==="amm"?"pool":null;
   return k&&m["chain"]==="solana"&&m["id"]===`solana:${k}:${m["address"]}`&&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(str(m["mint"]))&& /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(str(m["address"]))&&
    m["status"]==="active"&&m["quoteCcy"]==="SOL"&&m["tradeFeed"]==="live"&&pos(m["priceQuote"])&&pos(m["reserveQuote"])&&pos(m["reserveBase"])&&str(m["quoteModel"])&&goodTime(m["stateUpdatedAt"]);
 });
 if(!m)throw Error("No genuine fresh exact-market quote; first fill not verified");
 const iso=(x:unknown)=>typeof x==="number"?new Date(x).toISOString():null;
 // Copy the real verified worker state, not fake market data, into disposable QA DB only.
 const market={id:m["id"],chain:m["chain"],kind:m["kind"],address:m["address"],mint:m["mint"],venue:m["venue"],quote_ccy:m["quoteCcy"],
  symbol:m["symbol"],name:m["name"],status:m["status"],stage:m["stage"],quote_model:m["quoteModel"],price_quote:m["priceQuote"],reserve_quote:m["reserveQuote"],reserve_base:m["reserveBase"],
  trade_feed:m["tradeFeed"],state_source:"hostless-read-only-qa",state_updated_at:iso(m["stateUpdatedAt"])};
 await admin("/rest/v1/markets","POST",market);
 createdMarkets.add(str(m["id"]));
 await admin("/rest/v1/reference_prices","POST",{pair:"SOL/USD",price:ref["price"],source:ref["source"],updated_at:iso(ref["updatedAt"])});
 return{marketId:str(m["id"]),mint:str(m["mint"]),symbol:str(m["symbol"])};
}

const CLOCK_API="2026-12-16.endive";
async function exactSignedEvent(type:string,objectId:string,predicate:(v:J)=>boolean=()=>true){
 for(let i=0;i<35;i++){
  const events=await stripe("/events?type="+encodeURIComponent(type)+"&limit=100");
  const event=list(events).find(x=>{const o=((x["data"] as J|undefined)?.["object"] as J|undefined);return x["livemode"]===false&&o?.["id"]===objectId&&predicate(o)});
  if(event){
   const actual=await stripe("/events/"+str(event["id"]));
   eq(actual["type"],type,"lifecycle exact event type");
   const processed=await rows("/rest/v1/stripe_events?select=id,processed_at&mode=eq.test&id=eq."+str(actual["id"]));
   if(processed[0]?.["processed_at"])return;
  }
  await new Promise(r=>setTimeout(r,1500));
 }
 throw Error("Actual lifecycle signed event not processed");
}
async function readExactClock(id:string){
 const c=await stripe("/test_helpers/test_clocks/"+id,"GET",undefined,CLOCK_API);
 return {id:str(c["id"]),status:str(c["status"]),frozenTime:Number(c["frozen_time"])};
}
async function advanceClock(target:number){
 if(!clockId)throw Error("No verified sandbox test clock");
 const id=clockId;
 await advanceReadyClock(()=>readExactClock(id),async next=>{
  await stripe("/test_helpers/test_clocks/"+id+"/advance","POST",new URLSearchParams({frozen_time:String(next)}),CLOCK_API);
 },id,target);
}
async function lifecycleProof(uid:string,customer:string,subId:string,initialSub:J){
 if(!lifecycle)throw Error("Isolated lifecycle mode required");
 operatorNote("LIFECYCLE ACTIVE");
 let sub=initialSub;
 let period=Number(sub["current_period_end"]);
 if(!Number.isInteger(period)||period<=Date.now()/1000)throw Error("Initial lifecycle period invalid");
 // New documented Test Clock endpoint can attach to an existing exact synthetic customer.
 try{
  const initialFrozen=Math.floor(Date.now()/1000)+60;
  const clock=await stripe("/test_helpers/test_clocks","POST",new URLSearchParams({customer,frozen_time:String(initialFrozen),name:"Bondfire isolated lifecycle "+tag}),CLOCK_API);
  const id=str(clock["id"]);
  if(!/^clock_[A-Za-z0-9]+$/.test(id))throw Error("Unexpected test clock identity");
  clockId=id;clockUid=uid;clockCustomer=customer;
  const c=await stripe("/customers/"+customer);
  eq(c["test_clock"],clockId,"clock attached to exact synthetic customer");
  eq(md(c)?.["user_id"],uid,"clock customer owner");
  operatorNote("CLOCK ATTACHED");
  await waitReadyClock(()=>readExactClock(id),id,initialFrozen);
  operatorNote("CLOCK READY");
 }catch(error){
  // Explicit 400 or 403 from attach may mean account/config unsupported; no additional scope requested.
  if(clockId||!(error instanceof Error)||!/^Sandbox Stripe HTTP (400|403) /.test(error.message))throw error;
  operatorNote("RENEWAL NOT TESTED");
 }
 if(clockId){
  await advanceClock(period+2*3600);
  const renewed=await stripe("/subscriptions/"+subId);
  const renewedPeriod=Number(renewed["current_period_end"]);
  eq(renewed["status"],"active","active after actual renewal");
  if(!(renewedPeriod>period))throw Error("Actual renewal period did not advance");
  let renewedInvoice:J|undefined;
  for(let i=0;i<30;i++){const invoices=await stripe("/invoices?customer="+customer+"&subscription="+subId+"&limit=10");renewedInvoice=list(invoices).find(i=>i["billing_reason"]==="subscription_cycle"&&i["status"]==="paid");if(renewedInvoice)break;await new Promise(r=>setTimeout(r,2000));}
  if(!renewedInvoice)throw Error("Actual renewal invoice missing");
  eq(renewedInvoice["livemode"],false,"actual renewed invoice sandbox");
  eq(renewedInvoice["amount_paid"],0,"actual renewed discounted invoice zero");
  eq(renewedInvoice["currency"],"gbp","actual renewal currency");
  await exactSignedEvent("invoice.paid",str(renewedInvoice["id"]));
  const row=await membership(uid);
  eq(Date.parse(str(row["current_period_end"])),renewedPeriod*1000,"webhook renewed database period");
  sub=renewed;period=renewedPeriod;
  operatorNote("RENEWAL VERIFIED");
 }
 const {createPortal,membershipView}=await import("./stripe.server");
 const portal=await createPortal(uid,QA_LOCAL_ORIGIN);
 if(!("url" in portal)||!isStripeHostedUrl(portal.url))throw Error("Sandbox lifecycle portal creation failed");
 operatorNote("PORTAL READY");
 let canceled:J|null=null;
 const deadline=Date.now()+6*60_000;
 while(Date.now()<deadline){
  const v=await stripe("/subscriptions/"+subId);
  if(v["status"]==="canceled"||v["cancel_at_period_end"]===true){canceled=v;break;}
  await new Promise(r=>setTimeout(r,4000));
 }
 if(!canceled){operatorNote("CANCELLATION DEADLINE");throw Error("Operator portal cancellation deadline reached");}
 if(canceled["status"]!=="canceled"){
  await exactSignedEvent("customer.subscription.updated",subId,v=>v["cancel_at_period_end"]===true);
  const row=await membership(uid);
  eq(row["cancel_at_period_end"],true,"signed cancellation database flag");
  const view=await membershipView(uid,[row as never],false);
  eq(view.active,true,"scheduled cancellation keeps current access");
  operatorNote("CANCELLATION SCHEDULED");
  if(clockId){
   await advanceClock(period+3600);
   canceled=await stripe("/subscriptions/"+subId);
   eq(canceled["status"],"canceled","actual end-of-period cancellation");
  }
 }
 if(canceled["status"]==="canceled"){
  await exactSignedEvent("customer.subscription.deleted",subId,v=>v["status"]==="canceled");
  const row=await membership(uid);
  eq(row["status"],"canceled","signed cancellation database status");
  const view=await membershipView(uid,[row as never],false);
  eq(view.active,false,"canceled membership denied");
  operatorNote("CANCELLATION VERIFIED");
 }
}

async function verifyGenuineFill(uid:string,email:string,pw:string){
 const m=await genuineWorkerMarket();
 const {placeAccountOrder}=await import("@/lib/practice/account.server");
 const id="qa-real-"+crypto.randomUUID(), order={id,marketId:m.marketId,mint:m.mint,side:"buy" as const,amount:25,all:false};
 const first=await placeAccountOrder(uid,order);
 if(!first.ok)throw Error("Genuine worker exact-market paper order did not fill (no fabricated quote)");
 eq(first.fill.marketId,m.marketId,"filled exact market");eq(first.fill.mint,m.mint,"filled exact mint");
 const repeat=await placeAccountOrder(uid,order);
 if(!repeat.ok||repeat.duplicate!==true)throw Error("Genuine order idempotency failed");
 const pub=e["SUPABASE_PUBLISHABLE_KEY"]??"";
 if(!pub.startsWith("sb_publishable_"))throw Error("QA publishable key missing");
 for(let i=0;i<2;i++){
   const auth=await fetch(url+"/auth/v1/token?grant_type=password",{method:"POST",headers:{apikey:pub,"Content-Type":"application/json"},body:JSON.stringify({email,password:pw}),redirect:"error"});
   if(!auth.ok)throw Error("Independent QA Auth login failed");
   const token=(await auth.json() as J)["access_token"];
   const fill=await fetch(url+"/rest/v1/practice_fills?select=id,market_id,mint&id=eq."+id,{headers:{apikey:pub,Authorization:"Bearer "+str(token)},redirect:"error"});
   const f=await fill.json() as J[];
   if(!fill.ok||f.length!==1||f[0]?.["market_id"]!==m.marketId||f[0]?.["mint"]!==m.mint)throw Error("Independent signed-in device did not see exact fill");
   const {context,page}=await loginPage(email,pw,i===0);
   try{await page.goto(QA_LOCAL_ORIGIN+"/portfolio");await page.getByRole("heading",{name:"Practice portfolio",exact:true}).waitFor({timeout:60_000});
     const fillTable=page.locator("section").filter({has:page.getByRole("heading",{name:"Practice fills",exact:true})});
     await fillTable.getByRole("row").filter({hasText:m.symbol||m.mint.slice(0,6)}).filter({hasText:"Buy"}).waitFor({timeout:60_000});
   } finally {await context.close()}
 }
 console.log("Genuine fresh exact Hostless market paper fill, idempotency and both independent mobile/desktop QA Portfolio views verified");
}
describe.skipIf(!enabled)("Three real Stripe-hosted sandbox Checkout completions (QA only)",()=>{
 afterAll(async()=>{
   if(!runtime||!qaGateEntered)return;
   let clean=true;
   try {if(browser)await browser.close();}catch{clean=false;}
   // Close gate and disable billing before any cleanup.
   try {await setGate("disabled",true);}catch{clean=false;}
   for(const id of createdMarkets){try{await admin("/rest/v1/markets?id=eq."+encodeURIComponent(id),"DELETE");}catch{clean=false;}}
   if(createdMarkets.size)try{await admin("/rest/v1/reference_prices?pair=eq.SOL%2FUSD","DELETE");}catch{clean=false;}
   try{
     const all=await users();
     if(clockId&&clockUid&&clockCustomer){
       try{
         const c=await stripe("/customers/"+clockCustomer);
         eq(c["test_clock"],clockId,"cleanup exact synthetic clock");
         eq(md(c)?.["user_id"],clockUid,"cleanup exact owner");
         const id=clockId;
         await deleteReadyClock(()=>readExactClock(id),async()=>{await stripe("/test_helpers/test_clocks/"+id,"DELETE",undefined,CLOCK_API)},id);
       }catch{clean=false;}
     }
     for(const x of expected){const u=all.find(u=>u["email"]===mail(x.label));if(u)try{await cleanUser(str(u["id"]),true,!!clockId&&str(u["id"])===clockUid)}catch{clean=false;}}
     if((await users()).some(u=>expected.some(x=>u["email"]===mail(x.label))))clean=false;
   }catch{clean=false;}
   try {await setGate("disabled",false);}catch{clean=false;}
   expect(clean).toBe(true);
   console.log("Scoped auto QA cleanup complete; billing mode disabled and staged gate restored");
 },180_000);
 it.skipIf(phase!=="prepare"&&!runtime)("prepare paid GBP + discounted GBP + discounted USD sessions with no URL or key logged",async()=>{
  console.log("QA stage: checking exact test prices");
  await prices();
  console.log("QA stage: checking pristine isolated project");
  const g=await gate();eq(g["billing_mode"],"disabled","fresh QA mode");eq(g["members_only"],false,"fresh QA gate");
  eq((await users()).length,0,"no existing QA Auth users");
  console.log("QA stage: isolated raw API reads passed");
  const {billingContext,createCheckout}=await import("./stripe.server");
  const disabledCtx=await billingContext();
  eq(disabledCtx,null,"SDK confirms disabled billing mode");
  console.log("QA stage: SDK disabled mode verified");
  const pw=qaPassword;
  if(new TextEncoder().encode(pw).length<16||new TextEncoder().encode(pw).length>72)throw Error("QA password length outside supported 16–72 byte range");
  const created:string[]=[];
  qaGateEntered=true;
  await setGate("test",true);
  console.log("QA stage: isolated test gate enabled");
  try{
    const ctx=await billingContext();
    eq(ctx?.mode,"test","SDK confirms test billing mode");
    console.log("QA stage: SDK test mode verified");
    for(const x of expected){
      const email=mail(x.label);
      console.log("QA stage: creating disposable QA Auth account");
      const u=(await admin("/auth/v1/admin/users","POST",{email,password:pw,email_confirm:true})).data as J;
      const uid=str(u["id"]); if(!/^[0-9a-f-]{36}$/i.test(uid))throw Error("Unexpected synthetic Auth UID");
      created.push(uid);
      console.log("QA stage: disposable QA Auth account created");
      console.log("QA stage: starting authorized test checkout");
      const result=await createCheckout(uid,email,x.currency,runtime?QA_LOCAL_ORIGIN:RETURN_ORIGINS[3] as string);
      if(!("url" in result)||!isStripeHostedUrl(result.url)){
        const err="error" in result?result.error:"invalid_url";
        throw Error("Sandbox hosted Checkout creation failed: "+err);
      }
      console.log("QA stage: sandbox hosted Checkout created");
      const {customer}=await customerOf(uid);
      const sessions=(await sessionList(customer)).filter(s=>s["status"]==="open");
      eq(sessions.length,1,"one exact open Checkout");
      eq(sessions[0]?.["livemode"],false,"test Checkout");
      eq(sessions[0]?.["client_reference_id"],uid,"account reference");
      eq(sessions[0]?.["currency"],x.currency,"exact fixed currency");
      eq(sessions[0]?.["amount_total"],PLAN.prices[x.currency].unitAmount,"undiscounted amount");
      eq(sessions[0]?.["allow_promotion_codes"],true,"allow code in hosted Checkout");
      eq(sessions[0]?.["payment_method_collection"],"if_required","card only if needed");
      if(runtime) {
        eq(sessions[0]?.["success_url"],QA_LOCAL_ORIGIN+"/membership?checkout=success","safe exact QA return");
        if(operatorMode){
          const sessionId=str(sessions[0]?.["id"]);
          if(!/^cs_test_[A-Za-z0-9]+$/.test(sessionId))throw Error("Exact operator test session id missing");
          operatorSessions.push({label:x.label,sessionId,customer});
          operatorNote("READY "+x.label);
        }else{
          await completeHosted(result.url,email,pw,x.invoice===0,x.currency);
          console.log("Completed hosted sandbox Checkout and returned to QA membership:",x.label);
        }
      } else console.log("Prepared synthetic QA email label:",email); // Never logs Checkout URL/session IDs.
    }
    if(operatorMode)await waitForOperator();
    qaPrepared=true;
    // Deliberate pause: QA gate/test mode retained until completed and explicit cleanup; not production.
  }catch(error){
    for(const uid of created)try{await cleanUser(uid,runtime)}catch{console.log("Synthetic QA cleanup incomplete; inspect isolated project only.")}
    await setGate("disabled",false);
    throw error;
  }
 },780_000);
 it.skipIf(phase!=="verify"&&!runtime)("verify actual completed sandbox checkouts, invoices, event proof, active membership and portal",async()=>{
  if(runtime&&!qaPrepared)throw Error("QA prepare stage incomplete; no further operation");
  await prices();const g=await gate();eq(g["billing_mode"],"test","test mode");eq(g["members_only"],true,"private QA gate");
  const all=await users();
  const {membershipView,createPortal}=await import("./stripe.server");
  let genuineOrderAccount:{uid:string;email:string}|null=null;
  for(const x of expected){
    const u=all.find(u=>u["email"]===mail(x.label));
    if(!u)throw Error("Expected synthetic QA account not found for "+x.label);
    const uid=str(u["id"]);const {customer}=await customerOf(uid);
    const sessions=(await sessionList(customer)).filter(s=>s["status"]==="complete");
    eq(sessions.length,1,"exact completed sandbox Checkout "+x.label);
    const session=sessions[0]!;
    eq(session["livemode"],false,"sandbox completed");
    eq(session["currency"],x.currency,"exact completed currency");
    eq(session["amount_total"],x.invoice,"actual charged test total");
    eq(session["client_reference_id"],uid,"exact account identity");
    if(x.invoice>0)eq(session["payment_status"],"paid","normal paid test");
    else if(!["paid","no_payment_required"].includes(str(session["payment_status"])))throw Error("Zero-total not completed");
    const subId=str(session["subscription"]);
    if(!/^sub_[a-zA-Z0-9]+$/.test(subId))throw Error("Exact linked subscription missing");
    const sub=await stripe("/subscriptions/"+subId+"?expand[]=discounts");
    const selected=pickSubscription([sub],uid,customer,"test");
    if(!selected||!hasAccess({status:selected.status,currentPeriodEnd:selected.currentPeriodEnd}))throw Error("Test subscription not active");
    eq(selected.currency,x.currency,"exact plan currency");
    if(x.invoice===0){
      const discounts=[sub["discount"],...(Array.isArray(sub["discounts"])?sub["discounts"]:[])].filter(v=>v&&typeof v==="object") as J[];
      const forever=discounts.some(d=>{
        const c=d["coupon"] as J|undefined;
        return c?.["id"]==="b58RQeOP"&&c["duration"]==="forever"&&c["percent_off"]===100;
      });
      if(!forever)throw Error("Expected exact forever coupon not confirmed");
    }
    const invoices=await stripe("/invoices?customer="+customer+"&subscription="+subId+"&limit=10");
    const initial=list(invoices).find(v=>v["billing_reason"]==="subscription_create");
    if(!initial)throw Error("Actual initial invoice missing");
    eq(initial["livemode"],false,"sandbox invoice");
    eq(initial["status"],"paid","completed invoice");
    eq(initial["amount_paid"],x.invoice,"actual paid or zero invoice");
    const next=await stripe("/invoices/upcoming?customer="+customer+"&subscription="+subId);
    eq(next["currency"],x.currency,"next invoice currency");
    eq(next["amount_due"],x.invoice,"next invoice amount");
    const events=await stripe("/events?type=checkout.session.completed&limit=100&created[gte]="+Number(session["created"]??0));
    const ev=list(events).find(v=>((v["data"] as J|undefined)?.["object"] as J|undefined)?.["id"]===session["id"]);
    if(!ev)throw Error("Actual completed Checkout event not found");
    const actual=await stripe("/events/"+str(ev["id"]));
    eq(actual["livemode"],false,"real sandbox event retrieved");
    eq(actual["type"],"checkout.session.completed","exact real event type");
    let processed:J[]=[];
    for(let attempt=0;attempt<30;attempt++){processed=await rows("/rest/v1/stripe_events?select=id,processed_at&mode=eq.test&id=eq."+str(actual["id"]));if(processed[0]?.["processed_at"]||!runtime||e["BONDFIRE_QA_SIGNED_LISTENER_UNAVAILABLE"]==="1")break;await new Promise(r=>setTimeout(r,1000));}
    if(runtime&&e["BONDFIRE_QA_SIGNED_LISTENER_UNAVAILABLE"]!=="1"&&!processed[0]?.["processed_at"])throw Error("Actual signed Stripe CLI event delivery was not confirmed");
    console.log("Actual signed delivery "+x.label+": "+(processed[0]?.["processed_at"]?"processed":"not yet verified"));
    const view=await membershipView(uid,await rows(`/rest/v1/memberships?select=mode,status,currency,current_period_end,cancel_at_period_end&user_id=eq.${uid}`) as never,true);
    eq(view.active,true,"server confirmed active membership");eq(view.mode,"test","sandbox entitlement");
    if(lifecycle){await lifecycleProof(uid,customer,subId,sub);continue;}
    const p=await createPortal(uid,runtime?QA_LOCAL_ORIGIN:RETURN_ORIGINS[3] as string);
    if(!("url" in p)||!isStripeHostedUrl(p.url))throw Error("Sandbox portal link unavailable");
    console.log("Verified actual sandbox Checkout + invoice + next invoice + event + active membership + portal:",x.label);
    if(runtime&&x.label==="gbp-paid")genuineOrderAccount={uid,email:mail(x.label)};
  }
  if(runtime&&genuineOrderAccount)await verifyGenuineFill(genuineOrderAccount.uid,genuineOrderAccount.email,qaPassword);
 },780_000);
 it.skipIf(phase!=="cleanup")("remove only verified synthetic QA rows after operator cancels sandbox subscriptions",async()=>{
  const all=await users();
  for(const x of expected){
    const u=all.find(u=>u["email"]===mail(x.label));
    if(!u)continue;await cleanUser(str(u["id"]));
  }
  await setGate("disabled",false);
  eq((await users()).length,0,"QA synthetic Auth accounts removed");
  console.log("Cleanup restored disabled/staged-off isolated QA switch");
 },180_000);
});
