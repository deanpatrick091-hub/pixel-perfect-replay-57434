import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { PUMP_PROGRAM, bondingCurvePda } from "./pumpEvents.ts";
import { PUMPSWAP_PROGRAM, WSOL, verifyPoolAccount } from "./pumpSwapEvents.ts";

const PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const LAYOUTS = [
  { prefix: Buffer.from([155,234,231,146,236,158,162,30]), count:25, mint:2, curve:3, amm:8, pool:9, authority:10, quote:14 },
  { prefix: Buffer.from([187,203,18,31,206,237,254,41]), count:27, mint:2, curve:4, amm:9, pool:10, authority:11, quote:3 },
];
const PUMP = new PublicKey(PUMP_PROGRAM), AMM = new PublicKey(PUMPSWAP_PROGRAM);
export function migrationAddresses(mint: string) {
  if (!PUBKEY.test(mint) || mint === WSOL) return null;
  try {
    const key = new PublicKey(mint);
    const [authority] = PublicKey.findProgramAddressSync([Buffer.from("pool-authority"), key.toBuffer()], PUMP);
    const [pool] = PublicKey.findProgramAddressSync([Buffer.from("pool"),Buffer.alloc(2),authority.toBuffer(), key.toBuffer(),new PublicKey(WSOL).toBuffer()],AMM);
    return {authority:authority.toBase58(),pool:pool.toBase58(),curve:bondingCurvePda(mint)};
  } catch { return null; }
}
export type MigrationProof = NonNullable<ReturnType<typeof migrationAddresses>> & {slot:number; blockTime:number; mint:string; signature:string};

/** The adapter's mint/signature are hints, not proof. The caller supplies a finalized full
 * transaction. Intentionally support top-level Pump migrate and migrate_v2 only: an inner
 * invocation could fail and be caught by its caller, even if the transaction succeeds. */
export function verifyMigrationTransaction(mint:string, signature:string, body:unknown): MigrationProof|null {
  try {
    const tx=body as any;
    if (!SIGNATURE.test(signature)||!tx?.meta||tx.meta.err!==null||tx.transaction?.signatures?.[0]!==signature||
        !Number.isSafeInteger(tx.slot)||tx.slot<=0||!Number.isSafeInteger(tx.blockTime)||tx.blockTime<=0) return null;
    const addr=migrationAddresses(mint), msg=tx.transaction.message;
    if(!addr||!Array.isArray(msg?.accountKeys)||!Array.isArray(msg?.instructions)||
      (msg.addressTableLookups?.length&&(!Array.isArray(tx.meta.loadedAddresses?.writable)||!Array.isArray(tx.meta.loadedAddresses?.readonly))))return null;
    const keys=[...msg.accountKeys,...(tx.meta.loadedAddresses?.writable??[]),...(tx.meta.loadedAddresses?.readonly??[])];
    const found=msg.instructions.filter((ix:any)=>{
      if(!Number.isSafeInteger(ix.programIdIndex)||keys[ix.programIdIndex]!==PUMP_PROGRAM||typeof ix.data!=="string"||ix.data.length>80||
        !Array.isArray(ix.accounts)||!ix.accounts.every((i:unknown)=>Number.isSafeInteger(i)&&Number(i)>=0&&Number(i)<keys.length))return false;
      let data:Uint8Array;try{data=bs58.decode(ix.data);}catch{return false;}
      const a=LAYOUTS.find(l=>data.length===8&&Buffer.from(data).equals(l.prefix));
      if(!a||ix.accounts.length<a.count)return false;
      const k=(i:number)=>keys[ix.accounts[i]];
      return k(a.mint)===mint&&k(a.curve)===addr.curve&&k(a.amm)===PUMPSWAP_PROGRAM&&k(a.pool)===addr.pool&&k(a.authority)===addr.authority&&k(a.quote)===WSOL;
    });
    return found.length===1 ? {...addr,mint,signature,slot:tx.slot,blockTime:tx.blockTime}:null;
  }catch{return null;}
}

export async function confirmSolMigration(mint:string, signature:string, receivedAt:number,
    rpc:<T>(method:string,params:unknown[],priority?:1)=>Promise<T>, freshnessMs=5*60_000) {
  if(!migrationAddresses(mint)||!SIGNATURE.test(signature)||!Number.isFinite(receivedAt))return null;
  const tx=await rpc<unknown>("getTransaction",[signature,{encoding:"json",commitment:"finalized",maxSupportedTransactionVersion:1}],1);
  const proof=verifyMigrationTransaction(mint,signature,tx);
  if(!proof||Math.abs(receivedAt-proof.blockTime*1000)>freshnessMs)return null;
  const a=await rpc<{value?:unknown}>("getAccountInfo",[proof.pool,{encoding:"base64",commitment:"finalized",minContextSlot:proof.slot}],1);
  try { return {proof, pool:verifyPoolAccount(proof.pool,mint,a?.value)}; } catch {return null;}
}
