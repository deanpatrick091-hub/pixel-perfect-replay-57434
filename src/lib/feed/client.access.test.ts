import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueWorkerAccess } from "@/lib/billing/worker-access.server";
import { FIXTURE_KEY, verifyWorkerToken } from "@/test/worker-token";
import { FeedClient } from "./client";
import { ACCESS_PROTOCOL, setWorkerAccess } from "./worker-access";

const stub = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: stub }));
const WORKER = "https://pixel-perfect-market-worker.onrender.com";
const end = () => new Date(Date.now() + 86_400_000).toISOString();

/** Stand-in for the service's socket: checks the pass the way the service does. */
class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 1; closed = false; sent: string[] = []; subject: string | null = null;
  onopen: (() => void) | null = null; onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null; onerror: (() => void) | null = null;
  constructor(public url: string, public protocols?: string[]) { Socket.all.push(this); }
  send(data: string) { this.sent.push(data); }
  close() { this.closed = true; this.readyState = 3; }
  /** What the service does with a renewal message: same account only. */
  async accept(message: string) {
    const m = JSON.parse(message) as { op?: string; token?: string };
    const claims = m.op === "auth" ? await verifyWorkerToken(m.token) : null;
    if (!claims || (this.subject && claims.sub !== this.subject)) { this.close(); return false; }
    this.subject = claims.sub; return true;
  }
}
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers(); Socket.all = []; stub.rpc.mockReset();
  vi.stubGlobal("WebSocket", Socket);
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ markets: [], seq: 1 })));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { setWorkerAccess(null); vi.useRealTimers(); vi.unstubAllGlobals(); });
async function start(url = WORKER) {
  stub.rpc.mockResolvedValue({ data: [{ last_heartbeat_at: new Date().toISOString(), public_url: url }] });
  const f = new FeedClient();
  f.start();
  await vi.advanceTimersByTimeAsync(0);
  return f;
}

describe("feed and the market-service pass", () => {
  it("opens no socket and sends no market request without a pass", async () => {
    const f = await start();
    expect(Socket.all).toHaveLength(0);
    await f.loadMarket("solana:pool:FDU3HNWLC5eLUCBrUQx8XyJAS7rx8TkKL7MxAxWccEuD");
    await f.history("solana:pool:FDU3HNWLC5eLUCBrUQx8XyJAS7rx8TkKL7MxAxWccEuD", "1s");
    await f.candles("solana:pool:FDU3HNWLC5eLUCBrUQx8XyJAS7rx8TkKL7MxAxWccEuD", "1m");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(f.status).toBe("setup");
    f.stop();
  });
  it("presents the pass as the socket's second subprotocol, never in the address", async () => {
    const access = await issueWorkerAccess("user-a", end(), FIXTURE_KEY);
    setWorkerAccess(access);
    const f = await start();
    expect(Socket.all).toHaveLength(1);
    const s = Socket.all[0] as Socket;
    expect(s.url).toBe("wss://pixel-perfect-market-worker.onrender.com/ws");
    expect(s.protocols).toEqual([ACCESS_PROTOCOL, access.token]);
    expect((await verifyWorkerToken(s.protocols?.[1]))?.sub).toBe("user-a");
    for (const call of fetchMock.mock.calls) {
      expect(String(call[0])).not.toContain(access.token);
      expect(new Headers((call[1] as RequestInit).headers).get("Authorization")).toBe(`Bearer ${access.token}`);
    }
    f.stop();
  });
  it("never opens a socket to, or sends the pass to, any other service address", async () => {
    setWorkerAccess(await issueWorkerAccess("user-a", end(), FIXTURE_KEY));
    const f = await start("https://market-worker.onrender.com");
    expect(Socket.all).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
    f.stop();
  });
  it("renews on the open socket for the same account; a different account's pass is rejected by the service", async () => {
    const first = await issueWorkerAccess("user-a", end(), FIXTURE_KEY);
    setWorkerAccess(first);
    const f = await start();
    const s = Socket.all[0] as Socket;
    s.subject = "user-a";
    const renewed = await issueWorkerAccess("user-a", end(), FIXTURE_KEY);
    setWorkerAccess(renewed);
    f.refreshMemberAccess();
    expect(s.sent).toEqual([JSON.stringify({ op: "auth", token: renewed.token })]);
    expect(await s.accept(s.sent[0] as string)).toBe(true);
    expect(Socket.all).toHaveLength(1); // renewal does not reconnect
    const other = await issueWorkerAccess("user-b", end(), FIXTURE_KEY);
    expect(await s.accept(JSON.stringify({ op: "auth", token: other.token }))).toBe(false);
    expect(s.closed).toBe(true);
    f.stop();
  });
  it("stop() closes the socket, forgets market data and makes no further request or status check", async () => {
    setWorkerAccess(await issueWorkerAccess("user-a", end(), FIXTURE_KEY));
    const f = await start();
    const s = Socket.all[0] as Socket;
    f.markets.set("x", {} as never);
    f.stop();
    expect(s.closed).toBe(true);
    expect(f.markets.size).toBe(0);
    expect(f.workerUrl).toBeNull();
    const rpcCalls = stub.rpc.mock.calls.length, fetches = fetchMock.mock.calls.length;
    setWorkerAccess(null);
    await vi.advanceTimersByTimeAsync(120_000);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stub.rpc.mock.calls.length).toBe(rpcCalls);
    expect(fetchMock.mock.calls.length).toBe(fetches);
    expect(Socket.all).toHaveLength(1);
  });
  it("after the pass is cleared (sign-out or lapse), a reconnect attempt sends nothing", async () => {
    setWorkerAccess(await issueWorkerAccess("user-a", end(), FIXTURE_KEY));
    const f = await start();
    setWorkerAccess(null);
    (Socket.all[0] as Socket).onclose?.();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(Socket.all).toHaveLength(1);
    const n = fetchMock.mock.calls.length;
    await f.history("solana:pool:FDU3HNWLC5eLUCBrUQx8XyJAS7rx8TkKL7MxAxWccEuD", "1s");
    expect(fetchMock.mock.calls.length).toBe(n);
    f.stop();
  });
});
