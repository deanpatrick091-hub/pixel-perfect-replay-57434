/** Deliberately local QA double for the checkout algorithm only. No SQL/HTTP/auth/credentials.
 * Production SQL/RLS behavior is separately tested by the isolated 13-check PGlite harness. */
type Row={mode:'test';user_id:string;stripe_customer_id:string;stripe_subscription_id:string|null;status:string|null;currency:string|null;current_period_end:string|null;cancel_at_period_end:boolean;synced_at:string|null};
let row:Row|null=null, lease:string|null=null;
export function resetMemory(){row=null;lease=null;}
export function currentCustomer(){return row?.stripe_customer_id??'';}
export const noticeStoreReady=async()=>true;
export const supabaseAdmin={
 async rpc(name:string,args?:Record<string,unknown>){
  if(name==='billing_mode')return {data:'test',error:null};
  if(name==='acquire_membership_checkout'){if(lease)return {data:false,error:null};lease=String(args?.['p_token']);return {data:true,error:null};}
  if(name==='release_membership_checkout'){if(lease===args?.['p_token'])lease=null;return {data:true,error:null};}
  throw Error('Unexpected fixture RPC');
 },
 from(table:string){
  if(table!=='memberships')throw Error('Unexpected fixture table');
  const filters=new Map<string,unknown>();let patch:Partial<Row>|null=null;
  const matches=()=>row&&[...filters].every(([k,v])=>row?.[k as keyof Row]===v);
  const q={
   select:(_columns:string)=>q,
   eq:(k:string,v:unknown)=>{filters.set(k,v);return q;},
   or:(_query:string)=>q, // One synthetic user, sequential test; actual timestamp ordering not modeled.
   update:(v:Partial<Row>)=>{patch=v;return q;},
   async maybeSingle(){if(!matches())return {data:null,error:null};if(patch&&row)row={...row,...patch};return {data:row,error:null};},
   async upsert(v:{mode:string;user_id:string;stripe_customer_id:string},_opts:unknown){if(v.mode!=='test')throw Error('Non-test fixture mode refused');if(!row)row={...v,mode:'test',stripe_subscription_id:null,status:null,currency:null,current_period_end:null,cancel_at_period_end:false,synced_at:null};return {data:null,error:null};},
  };return q;
 },
};
