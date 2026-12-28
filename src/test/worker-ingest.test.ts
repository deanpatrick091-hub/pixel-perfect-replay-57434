import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ from: vi.fn(), select: vi.fn(), eq: vi.fn(), order: vi.fn(), limit: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (v: unknown) => v }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: h.from } }));
import { Route } from "@/routes/api/public/worker-ingest";
const GET = (Route as unknown as { server: { handlers: { GET: (x: { request: Request }) => Promise<Response> } } }).server.handlers.GET;
const key = "test-only-ingest-fixture-with-length";
const market = "solana:pool:11111111111111111111111111111111";
const base = "https://site.example/api/public/worker-ingest";
const call = (query = "", secret: string | null = key) => GET({ request: new Request(base + query, { headers: secret ? { authorization: "Bearer " + secret } : {} }) });
beforeEach(() => { vi.stubEnv("WORKER_INGEST_SECRET", key); vi.clearAllMocks(); h.from.mockReturnValue({ select: h.select }); h.select.mockReturnValue({ eq: h.eq }); h.eq.mockReturnValue({ eq: h.eq, order: h.order, limit: h.limit }); h.order.mockReturnValue({ limit: h.limit }); });
afterEach(() => vi.unstubAllEnvs());
describe("worker-only historical identity lookup", () => {
  it("rejects guests and bad secrets before every database read", async () => {
    expect((await call("?market=" + encodeURIComponent(market), null)).status).toBe(401);
    expect((await call("?market=" + encodeURIComponent(market), "wrong")).status).toBe(401);
    expect(h.from).not.toHaveBeenCalled();
  });
  it("rejects invalid and duplicate exact market parameters", async () => {
    expect((await call("?market=wrong")).status).toBe(400);
    expect((await call("?market=" + encodeURIComponent(market) + "&market=" + encodeURIComponent(market))).status).toBe(400);
    expect(h.from).not.toHaveBeenCalled();
  });
  it("returns one exact market identity via the existing worker credential, without executable state", async () => {
    h.limit.mockResolvedValue({ data: [{ id: market, chain: "solana" }], error: null });
    const res = await call("?market=" + encodeURIComponent(market));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ markets: [{ id: market, chain: "solana" }] });
    expect(h.from).toHaveBeenCalledWith("markets"); expect(h.eq).toHaveBeenCalledWith("chain", "solana"); expect(h.eq).toHaveBeenCalledWith("id", market); expect(h.limit).toHaveBeenCalledWith(1);
    const columns = h.select.mock.calls[0]![0] as string;
    expect(columns).not.toContain("price_quote"); expect(columns).not.toContain("reserve_"); expect(columns).not.toContain("trade_feed");
  });
  it("distinguishes missing identity from transient backend failure", async () => {
    h.limit.mockResolvedValueOnce({ data: [], error: null }).mockResolvedValueOnce({ data: null, error: { message: "offline" } });
    expect(await (await call("?market=" + encodeURIComponent(market))).json()).toEqual({ markets: [] });
    expect((await call("?market=" + encodeURIComponent(market))).status).toBe(503);
  });
  it("preserves the authenticated original startup snapshot without market parameter", async () => {
    h.limit.mockResolvedValue({ data: [{ id: market }], error: null });
    expect(await (await call()).json()).toEqual({ markets: [{ id: market }] });
    expect(h.select).toHaveBeenCalledWith("*"); expect(h.order).toHaveBeenCalledWith("updated_at", { ascending: false }); expect(h.limit).toHaveBeenCalledWith(3000);
  });
});
