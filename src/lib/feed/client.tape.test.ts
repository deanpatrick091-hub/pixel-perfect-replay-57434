vi.mock("@/lib/feed/worker-access", () => ({ ACCESS_PROTOCOL:"bondfire-member-v1", workerAccessToken:()=>"test-token", workerFetch:(url:string, init?:RequestInit)=>fetch(url,init) }));
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {FeedClient} from "./client";

const stub = vi.hoisted(() => ({rpc: vi.fn()}));
vi.mock("@/integrations/supabase/client", () => ({supabase:stub}));
const origin = "https://market-worker.onrender.com";
const market = "solana:pool:FDU3HNWLC5eLUCBrUQx8XyJAS7rx8TkKL7MxAxWccEuD";
const row = (id: string, receivedAt: number, marketId = market) => ({id, receivedAt, marketId});
const snapshot = (tape: unknown[], id = market) => new Response(JSON.stringify({market:{id}, tape}));
const ids = (f: FeedClient) => (f.tapes.get(market) ?? []).map(x=>x.id);
class Socket {
  static latest: Socket;
  onmessage!: (event: {data:string}) => void;
  constructor() { Socket.latest = this; }
  close() {}
  deliver(...trades: unknown[]) { this.onmessage({data:JSON.stringify({type:"batch",seq:1,markets:[],trades})}); }
}
beforeEach(()=>{vi.useFakeTimers();vi.stubGlobal("WebSocket", Socket);stub.rpc.mockReset();});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
async function client() {
  stub.rpc.mockResolvedValue({ data:[{ last_heartbeat_at:new Date().toISOString(),public_url:origin }]});
  const f=new FeedClient();
  f.start();
  await vi.advanceTimersByTimeAsync(0);
  return f;
}

describe("exact-market tape reconciliation",()=>{
  it("keeps a new live row when an older snapshot returns late", async ()=>{
    const f=await client();
    f.tapes.set(market,[row("seed",1) as never]);
    let finish!: (r:Response)=>void;
    vi.stubGlobal("fetch", vi.fn(()=>new Promise<Response>(r=>{finish=r;})));
    const pending=f.loadMarket(market);
    Socket.latest.deliver(row("live",2));
    expect(ids(f)).toEqual(["live","seed"]);
    finish(snapshot([row("seed",1)]));
    await pending;
    expect(ids(f)).toEqual(["live","seed"]);
  });
  it("keeps first-visit rows, rejects other markets, and caps ordered unique entries", async()=>{
    const f=await client();
    let finish!: (r:Response)=>void;
    vi.stubGlobal("fetch", vi.fn(()=>new Promise<Response>(r=>{finish=r;})));
    const pending=f.loadMarket(market);
    Socket.latest.deliver(row("new",300),row("same",298),row("invalid",900,"wrong"));
    finish(snapshot([row("same",999),...Array.from({length:205},(_,i)=>row("s"+i,i))]));
    await pending;
    expect(ids(f)).toHaveLength(200);
    expect(ids(f).slice(0,4)).toEqual(["new","same","s204","s203"]);
    expect(ids(f)).not.toContain("invalid");
  });
  it("does not replace tape on a wrong market response", async()=>{
    const f=await client();
    vi.stubGlobal("fetch",vi.fn(async()=>snapshot([row("unexpected",1)],"wrong")));
    expect(await f.loadMarket(market)).toBeNull();
    expect(ids(f)).toEqual([]);
  });
});
