import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  uid: "user-a" as string | null, authChange: (_e: string, _s: {user:{id:string}} | null) => {}, place: vi.fn(), queries: [] as string[],
  accounts: {} as Record<string, object>, accountReads: [] as (object | null)[],
  fills: {} as Record<string, object[]>, positions: {} as Record<string, object[]>,
}));
vi.mock("@/lib/practice.functions", () => ({ placePracticeOrder: db.place }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ ready:true, user:db.uid ? { id:db.uid } : null }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  auth: {
    getSession: async () => ({ data: { session: db.uid ? { user: { id: db.uid } } : null } }),
    onAuthStateChange: (cb: (e: string, s: {user:{id:string}} | null) => void) => { db.authChange = cb; return { data: { subscription: { unsubscribe() {} } } }; },
  },
  from: (table: string) => {
    let uid = "";
    const q = {
      select: () => q, order: () => q, limit: () => q,
      eq: (_c: string, v: string) => { uid = v; db.queries.push(`${table}:${v}`); return q; },
      maybeSingle: async () => ({ data: db.accountReads.length ? db.accountReads.shift() : db.accounts[uid] ?? null, error: null }),
      then: (ok: (r: { data: object[]; error: null }) => unknown) => Promise.resolve({ data: (table === "practice_fills" ? db.fills : db.positions)[uid] ?? [], error: null }).then(ok),
    };
    return q;
  },
} }));
import { placePractice, usePractice } from "./store";

const order = { id: "order-0001", marketId: "solana:pool:AXj4Cmyov118B4s48CPHxHqQU1hi1pVwJPKXgwNKnfWy", mint: "8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump", side: "buy" as const, amount: 25 };
const row = (revision: number, cash_cents: number) => ({ cash_cents, realized_cents: 0, fees_cents: 1000, revision });
const fill = (revision: number) => ({ id: `fill-${revision}`, market_id: order.marketId, mint: order.mint, symbol: "X", side: "buy", filled_at: "2026-12-24T00:00:00Z", quote_at: "2026-12-24T00:00:00Z", qty: 10, price_usd: 1, price_sol: 0.01, notional_cents: 1000, fee_cents: 10, realized_cents: null, revision });
const position = (qty: number) => ({ mint: order.mint, symbol: "X", market_id: order.marketId, qty, cost_cents: qty*100, last_fill_usd:1 });
const changed = (event: string) => db.authChange(event, db.uid ? {user:{id:db.uid}} : null);
beforeEach(() => { db.accounts = { "user-a": row(1, 900000) }; db.fills = { "user-a": [fill(1)] }; db.positions = { "user-a": [position(10)] }; db.accountReads = []; db.queries.length = 0; db.uid = "user-a"; });
afterEach(() => { cleanup(); db.place.mockReset(); });

describe("account practice store", () => {
  it("shows the signed-in member's saved account and never another person's after a switch", async () => {
    const hook = renderHook(() => usePractice());
    await waitFor(() => expect(hook.result.current).toMatchObject({ ready: true, failure: false, account: { cashUsd: 9000, feesUsd: 10 } }));
    db.uid = "user-b";
    act(() => changed("SIGNED_IN"));
    expect(hook.result.current.ready).toBe(false);
    expect(hook.result.current.account.cashUsd).not.toBe(9000);
    await waitFor(() => expect(hook.result.current.account.cashUsd).toBe(10_000));
    expect(hook.result.current.ready).toBe(true);
    expect(db.queries.filter(q => q.endsWith(":user-b")).length).toBe(4);
  });
  it("sends the order only: no price, quote time, balance or user", async () => {
    db.place.mockImplementation(async () => { db.accounts["user-a"] = row(2, 897500); db.fills["user-a"] = [fill(2),fill(1)]; return { ok: true, duplicate: false, revision: 2, fill: { id: order.id, priceUsd: 0.5 } }; });
    const r = await placePractice({ ...order, all: undefined } as never, { marketId: order.marketId, mint: order.mint, symbol: "X", usd: 999, sol: 1, at: Date.now() });
    expect(db.place).toHaveBeenCalledTimes(1);
    const sent = db.place.mock.calls[0]?.[0] as { data: Record<string, unknown> };
    expect(Object.keys(sent.data).sort()).toEqual(["all", "amount", "id", "marketId", "mint", "side"]);
    expect(JSON.stringify(sent)).not.toContain("999");
    expect(r.fill).toMatchObject({ priceUsd: 0.5 });
  });
  it("never briefly renders the old account before an auth event or after the last unmount", async () => {
    const first=renderHook(() => usePractice());
    await waitFor(() => expect(first.result.current.account.cashUsd).toBe(9000));
    db.uid="user-b";
    first.rerender();
    expect(first.result.current.ready).toBe(false);
    expect(first.result.current.account.cashUsd).not.toBe(9000);
    first.unmount();
    const second=renderHook(() => usePractice());
    expect(second.result.current.ready).toBe(false);
    expect(second.result.current.account.cashUsd).not.toBe(9000);
    await waitFor(() => expect(second.result.current).toMatchObject({ready:true,account:{cashUsd:10000}}));
    db.uid=null; act(() => changed("SIGNED_OUT"));
    expect(second.result.current.ready).toBe(false);
  });
  it("rejects a mixed revision and reads again before publishing coherent cash, holdings and fills", async () => {
    db.accounts["user-a"]=row(2,897500);db.fills["user-a"]=[fill(2),fill(1)];db.positions["user-a"]=[position(20)];
    db.accountReads=[row(1,900000),row(2,897500),row(2,897500),row(2,897500)];
    const page=renderHook(()=>usePractice());
    await waitFor(()=>expect(page.result.current).toMatchObject({ready:true,failure:false,account:{cashUsd:8975}}));
    expect(page.result.current.account.positions[order.mint]?.qty).toBe(20);
    expect(page.result.current.account.fills.map(f=>f.id)).toEqual(["fill-2","fill-1"]);
    expect(db.queries.filter(q=>q==="practice_accounts:user-a")).toHaveLength(4);
  });
  it("bounds retries, rejects snapshots with missing newest fills, and fails closed", async()=>{
    db.accounts["user-a"]=row(2,897500);db.fills["user-a"]=[fill(1)];db.accountReads=[row(1,900000),row(2,897500),row(2,897500),row(2,897500),row(2,897500),row(2,897500)];
    const page=renderHook(()=>usePractice());
    await waitFor(()=>expect(page.result.current).toMatchObject({ready:true,failure:true}));
    expect(page.result.current.account.cashUsd).not.toBe(8975);
    expect(db.queries.filter(q=>q==="practice_accounts:user-a")).toHaveLength(6);
  });
  it("rejects a saved fill completion when the user switches accounts before the response", async()=>{
    let complete!: (v:unknown)=>void;
    db.place.mockImplementation(()=>new Promise(resolve=>{complete=resolve;}));
    const pending=placePractice(order);
    await waitFor(()=>expect(db.place).toHaveBeenCalledTimes(1));
    db.uid="user-b";
    complete({ok:true,duplicate:false,revision:2,fill:{id:order.id}});
    await expect(pending).rejects.toThrow("Account changed");
    expect(db.queries.some(q=>q.endsWith(":user-b"))).toBe(false);
  });
  it("reports the server's refusal and a failed request as errors without changing the account", async () => {
    db.place.mockResolvedValue({ ok: false, code: "membership", error: "An active Bondfire membership is required to place paper trades." });
    await expect(placePractice(order)).rejects.toThrow("An active Bondfire membership is required");
    db.place.mockRejectedValue(new Error("Unauthorized"));
    await expect(placePractice(order)).rejects.toThrow("Couldn’t save this practice trade.");
  });
});
