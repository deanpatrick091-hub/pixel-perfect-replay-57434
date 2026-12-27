import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ user: { id: "user-a" } as { id: string } | null, issue: vi.fn(), refresh: vi.fn(), stop: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: h.user, ready: true }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/billing.functions", () => ({ getWorkerAccess: (...a: unknown[]) => h.issue(...a) }));
vi.mock("@/lib/feed/client", () => ({ feed: { refreshMemberAccess: h.refresh, stop: h.stop } }));
import { RENEW_MS, useWorkerAccess } from "./use-worker-access";
import { setWorkerAccess, workerAccessToken } from "@/lib/feed/worker-access";

const URL = "https://pixel-perfect-market-worker.onrender.com/api/snapshot";
const pass = (userId: string, token: string, ttl = 110_000) => ({ token, userId, expiresAt: Date.now() + ttl });
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
beforeEach(() => { vi.useFakeTimers(); h.user = { id: "user-a" }; h.issue.mockReset(); h.refresh.mockReset(); h.stop.mockReset(); });
afterEach(() => { setWorkerAccess(null); vi.useRealTimers(); });

describe("market-service pass in the app", () => {
  it("asks for nothing until the membership is active", async () => {
    const { result } = renderHook(() => useWorkerAccess(false, vi.fn()));
    await flush();
    expect(h.issue).not.toHaveBeenCalled();
    expect(result.current.status).toBe("pending");
    expect(workerAccessToken(URL)).toBeNull();
  });
  it("is ready only after this account's pass is in place, then renews about every 45 seconds", async () => {
    h.issue.mockImplementationOnce(async () => pass("user-a", "t1")).mockImplementationOnce(async () => pass("user-a", "t2"));
    const { result } = renderHook(() => useWorkerAccess(true, vi.fn()));
    expect(result.current.status).toBe("pending");
    expect(workerAccessToken(URL)).toBeNull();
    await flush();
    expect(result.current.status).toBe("ready");
    expect(workerAccessToken(URL)).toBe("t1");
    await act(async () => { await vi.advanceTimersByTimeAsync(RENEW_MS - 1); });
    expect(h.issue).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(h.issue).toHaveBeenCalledTimes(2);
    expect(workerAccessToken(URL)).toBe("t2");
    expect(h.refresh).toHaveBeenCalledTimes(2);
    expect(RENEW_MS).toBe(45_000);
  });
  it("drops a reply that arrives after switching account, and never holds the old account's pass", async () => {
    let finishA!: (v: unknown) => void;
    h.issue.mockImplementationOnce(() => new Promise(r => { finishA = r; })).mockImplementationOnce(async () => pass("user-b", "tb"));
    const page = renderHook(() => useWorkerAccess(true, vi.fn()));
    h.user = { id: "user-b" };
    page.rerender();
    await flush();
    expect(workerAccessToken(URL)).toBe("tb");
    await act(async () => { finishA(pass("user-a", "ta")); await vi.advanceTimersByTimeAsync(0); });
    expect(workerAccessToken(URL)).toBe("tb");
    expect(page.result.current.status).toBe("ready");
    expect(h.stop).toHaveBeenCalledTimes(1); // the first account's feed was stopped on the switch
  });
  it("refuses a pass issued for a different account", async () => {
    const onRevoked = vi.fn();
    h.issue.mockResolvedValue(pass("user-b", "wrong"));
    const { result } = renderHook(() => useWorkerAccess(true, onRevoked));
    await flush();
    expect(workerAccessToken(URL)).toBeNull();
    expect(result.current.status).toBe("error");
    expect(onRevoked).toHaveBeenCalledTimes(1);
  });
  it("on a refused renewal clears the pass at once, stops the feed and re-checks membership", async () => {
    const onRevoked = vi.fn();
    h.issue.mockImplementationOnce(async () => pass("user-a", "t1")).mockResolvedValue({ error: "membership" });
    const { result } = renderHook(() => useWorkerAccess(true, onRevoked));
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(RENEW_MS); });
    expect(workerAccessToken(URL)).toBeNull();
    expect(h.stop).toHaveBeenCalledTimes(1);
    expect(onRevoked).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe("error");
    await act(async () => { await vi.advanceTimersByTimeAsync(RENEW_MS * 3); });
    expect(h.issue).toHaveBeenCalledTimes(2); // no further renewals
  });
  it("a failed renewal keeps the unexpired pass, then locks at expiry; a later success restores it", async () => {
    h.issue.mockImplementationOnce(async () => pass("user-a", "t1")).mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ error: "unavailable" }).mockImplementationOnce(async () => pass("user-a", "t4"));
    const { result } = renderHook(() => useWorkerAccess(true, vi.fn()));
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(RENEW_MS); });
    expect(workerAccessToken(URL)).toBe("t1");
    await act(async () => { await vi.advanceTimersByTimeAsync(RENEW_MS); });
    await act(async () => { await vi.advanceTimersByTimeAsync(110_000 - 2 * RENEW_MS); });
    expect(workerAccessToken(URL)).toBeNull();
    expect(result.current.status).toBe("error");
    expect(h.stop).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(RENEW_MS); });
    expect(workerAccessToken(URL)).toBe("t4");
    expect(result.current.status).toBe("ready");
  });
  it("a first attempt that fails stays locked and can be retried", async () => {
    h.issue.mockResolvedValueOnce({ error: "unavailable" }).mockImplementationOnce(async () => pass("user-a", "t2"));
    const { result } = renderHook(() => useWorkerAccess(true, vi.fn()));
    await flush();
    expect(result.current.status).toBe("error");
    act(() => result.current.retry());
    await flush();
    expect(result.current.status).toBe("ready");
  });
  it("locks when the signing key is not configured; retry can recover", async () => {
    h.issue.mockResolvedValueOnce({ error: "not_configured" }).mockImplementationOnce(async () => pass("user-a", "t2"));
    const { result } = renderHook(() => useWorkerAccess(true, vi.fn()));
    await flush();
    expect(result.current.status).toBe("error");
    expect(workerAccessToken(URL)).toBeNull();
    expect(h.stop).toHaveBeenCalledTimes(1);
    act(() => result.current.retry());
    await flush();
    expect(result.current.status).toBe("ready");
    expect(workerAccessToken(URL)).toBe("t2");
  });
  it("locks at the exact expiry even if a renewal request is still hanging", async () => {
    h.issue.mockImplementationOnce(async () => pass("user-a", "t1", 60_000)).mockImplementation(() => new Promise(() => {}));
    const { result } = renderHook(() => useWorkerAccess(true, vi.fn()));
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
    expect(result.current.status).toBe("ready");
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(workerAccessToken(URL)).toBeNull();
    expect(result.current.status).toBe("error");
    expect(h.stop).toHaveBeenCalledTimes(1);
  });
  it.each(["sign-out", "lapse"])("clears the pass and stops the feed on %s", async (how) => {
    h.issue.mockImplementation(async () => pass("user-a", "t1"));
    const page = renderHook(({ on }: { on: boolean }) => useWorkerAccess(on, vi.fn()), { initialProps: { on: true } });
    await flush();
    expect(workerAccessToken(URL)).toBe("t1");
    if (how === "sign-out") { h.user = null; page.rerender({ on: true }); } else page.rerender({ on: false });
    expect(workerAccessToken(URL)).toBeNull();
    expect(h.stop).toHaveBeenCalledTimes(1);
    const n = h.issue.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(RENEW_MS * 2); });
    expect(h.issue.mock.calls.length).toBe(n);
  });
});
