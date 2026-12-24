import { describe, expect, it, vi, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { clearHistoryCache, mergeSnapshot, useChartHistory, POLL_IDLE_MS, POLL_BUSY_MS, MIN_GAP_MS, STUCK_MS, FIRST_PAINT_POLL_MS, FIRST_PAINT_POLLS, type HistoryFetcher, type NudgeSubscribe } from "./useChartHistory";
import type { ChartHistory } from "./types";

const snap = (market: string, tf: string, swaps: number, state: ChartHistory["state"] = "ok"): ChartHistory => ({
  market, tf, source: "solana-rpc:pump-trade-event", state, candles: [], swaps, lastSuccessAt: 1, completedAt: 1, error: null,
});
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

afterEach(() => { vi.useRealTimers(); clearHistoryCache(); });

describe("useChartHistory polling", () => {
  it("polls once at a time and stops after unmount", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<HistoryFetcher>(async (m, tf) => snap(m, tf, 3));
    const { result, unmount } = renderHook(() => useChartHistory("A", "1m", fetcher, true));
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.current.data?.swaps).toBe(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_IDLE_MS); });
    expect(fetcher).toHaveBeenCalledTimes(2);
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_IDLE_MS * 4); });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not poll while inactive (hidden chart)", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<HistoryFetcher>(async (m, tf) => snap(m, tf, 1));
    renderHook(() => useChartHistory("A", "1m", fetcher, false));
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_IDLE_MS * 3); });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("drops a late response from the previous market and aborts it", async () => {
    vi.useFakeTimers();
    let resolveA: (v: ChartHistory) => void = () => {};
    let abortedA = false;
    const fetcher = vi.fn<HistoryFetcher>((m, tf, signal) => {
      if (m === "A") { signal.addEventListener("abort", () => { abortedA = true; }); return new Promise((r) => { resolveA = r; }); }
      return Promise.resolve(snap(m, tf, 7));
    });
    const { result, rerender } = renderHook(({ id }) => useChartHistory(id, "1m", fetcher, true), { initialProps: { id: "A" } });
    await flush();
    rerender({ id: "B" });
    await flush();
    expect(abortedA).toBe(true);
    await act(async () => { resolveA(snap("A", "1m", 99)); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.data?.market).toBe("B");
    expect(result.current.data?.swaps).toBe(7);
  });

  it("keeps the whole previous snapshot when a poll fails", async () => {
    vi.useFakeTimers();
    let fail = false;
    const fetcher = vi.fn<HistoryFetcher>(async (m, tf) => (fail ? null : snap(m, tf, 5)));
    const { result } = renderHook(() => useChartHistory("A", "1m", fetcher, true));
    await flush();
    fail = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_IDLE_MS); });
    expect(result.current.netErr).toBe(true);
    expect(result.current.data?.swaps).toBe(5);
  });

  it("a candle-less failure/empty after a worker restart keeps the whole previous snapshot", async () => {
    vi.useFakeTimers();
    let restarted = false;
    const withCandles = { ...snap("A", "1m", 4), candles: [{ t: 60, o: 1, h: 2, l: 1, c: 2, v: 1, buys: 4, sells: 0 } as any] };
    const fetcher = vi.fn<HistoryFetcher>(async (m, tf) => (restarted ? { ...snap(m, tf, 0, "unknown_market") } : withCandles));
    const { result } = renderHook(() => useChartHistory("A", "1m", fetcher, true));
    await flush();
    restarted = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_IDLE_MS); });
    expect(result.current.data?.swaps).toBe(4);
    expect(result.current.data?.candles.length).toBe(1);
    expect(result.current.data?.state).toBe("ok");
    expect(result.current.latest?.state).toBe("unknown_market");
    expect(result.current.latest?.swaps).toBe(0);
  });

  it("timeframe change shows a cached derived snapshot (flagged) until that timeframe's own snapshot arrives", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<HistoryFetcher>(async (m, tf) => snap(m, tf, tf === "5m" ? 2 : 9));
    const { result, rerender } = renderHook(({ tf }) => useChartHistory("A", tf, fetcher, true), { initialProps: { tf: "1m" } });
    await flush();
    expect(result.current.data?.tf).toBe("1m");
    rerender({ tf: "5m" });
    expect(result.current.data?.tf).toBe("5m");
    expect(result.current.cached).toBe(true);
    await flush();
    expect(result.current.data?.tf).toBe("5m");
    expect(result.current.data?.swaps).toBe(2);
    expect(result.current.cached).toBe(false);
    expect(fetcher).toHaveBeenLastCalledWith("A", "5m", expect.anything());
  });

  it("a new-swap nudge refetches right away, coalescing bursts", async () => {
    vi.useFakeTimers();
    let fire = () => {};
    const sub: NudgeSubscribe = (_id, f) => { fire = f; return () => { fire = () => {}; }; };
    let calls = 0;
    const fetcher = vi.fn<HistoryFetcher>(async (m, tf) => snap(m, tf, ++calls));
    renderHook(() => useChartHistory("A", "1m", fetcher, true, sub));
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    act(() => { fire(); fire(); fire(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(MIN_GAP_MS); });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("hidden while a request is in flight, then visible: polling resumes (iOS)", async () => {
    vi.useFakeTimers();
    let release: (v: ChartHistory) => void = () => {};
    let calls = 0;
    const fetcher = vi.fn<HistoryFetcher>((m, tf) => (++calls === 1 ? new Promise<ChartHistory>((r) => { release = r; }) : Promise.resolve(snap(m, tf, 2))));
    const vis = vi.spyOn(document, "visibilityState", "get");
    vis.mockReturnValue("visible");
    const { result } = renderHook(() => useChartHistory("A", "1m", fetcher, true));
    await flush();
    vis.mockReturnValue("hidden");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { release(snap("A", "1m", 1)); await vi.advanceTimersByTimeAsync(POLL_IDLE_MS * 3); });
    expect(fetcher).toHaveBeenCalledTimes(1); // no polling while hidden
    vis.mockReturnValue("visible");
    await act(async () => { window.dispatchEvent(new Event("pageshow")); await vi.advanceTimersByTimeAsync(0); });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.current.data?.swaps).toBe(2);
    vis.mockRestore();
  });

  it("a stuck request is aborted and retried; network failures retry automatically", async () => {
    vi.useFakeTimers();
    let aborted = false;
    let mode: "hang" | "fail" | "ok" = "hang";
    const fetcher = vi.fn<HistoryFetcher>((m, tf, signal) => {
      if (mode === "hang") { signal.addEventListener("abort", () => { aborted = true; }); return new Promise(() => {}); }
      return Promise.resolve(mode === "fail" ? null : snap(m, tf, 3));
    });
    const { result } = renderHook(() => useChartHistory("A", "1m", fetcher, true));
    await flush();
    mode = "fail";
    await act(async () => { await vi.advanceTimersByTimeAsync(STUCK_MS + 5_000); });
    expect(aborted).toBe(true);
    expect(result.current.netErr).toBe(true);
    const n = fetcher.mock.calls.length;
    mode = "ok";
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(fetcher.mock.calls.length).toBeGreaterThan(n);
    expect(result.current.netErr).toBe(false);
    expect(result.current.data?.swaps).toBe(3);
  });

  it("paints initial real candles as soon as the first short snapshot poll finds them", async () => {
    vi.useFakeTimers();
    const start = Date.now();
    const candle = {t:60,o:1,h:1,l:1,c:1,v:1,buys:1,sells:0};
    const fetcher = vi.fn<HistoryFetcher>(async (m, tf) => Date.now()-start < 900
      ? snap(m,tf,0,"loading")
      : { ...snap(m,tf,1), candles:[candle] });
    const { result } = renderHook(() => useChartHistory("A","1m",fetcher,true));
    await flush();
    expect(result.current.data?.candles).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(FIRST_PAINT_POLL_MS); });
    expect(Date.now()-start).toBe(1000);
    expect(result.current.data?.candles).toEqual([candle]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(FIRST_PAINT_POLL_MS); });
    expect(fetcher).toHaveBeenCalledTimes(2); // regular polling resumes after first genuine bar
  });

  it("bounds faster first-paint polls and never accelerates a rate-limit response", async () => {
    vi.useFakeTimers();
    let state: ChartHistory["state"] = "loading";
    const fetcher = vi.fn<HistoryFetcher>(async (m,tf) => snap(m,tf,0,state));
    renderHook(() => useChartHistory("A","1s",fetcher,true));
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(FIRST_PAINT_POLLS*FIRST_PAINT_POLL_MS); });
    expect(fetcher).toHaveBeenCalledTimes(FIRST_PAINT_POLLS+1);
    state = "rate_limited";
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_BUSY_MS); });
    const n=fetcher.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(FIRST_PAINT_POLL_MS); });
    expect(fetcher).toHaveBeenCalledTimes(n);
  });

  it.each(["rate_limited", "unavailable"] as const)("a cold %s response retains normal polling", async state => {
    vi.useFakeTimers();
    const fetcher = vi.fn<HistoryFetcher>(async(m,tf)=>snap(m,tf,0,state));
    renderHook(()=>useChartHistory("A","1s",fetcher,true));
    await flush();
    await act(async()=>{await vi.advanceTimersByTimeAsync(FIRST_PAINT_POLL_MS);});
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async()=>{await vi.advanceTimersByTimeAsync(POLL_BUSY_MS-FIRST_PAINT_POLL_MS);});
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("manual retry cancels a stuck request immediately and drops its late response", async () => {
    vi.useFakeTimers();
    let late!: (value: ChartHistory) => void;
    let aborted=false;
    const fetcher = vi.fn<HistoryFetcher>((m,tf,signal,opts) => {
      if (opts?.retry) return Promise.resolve(snap(m,tf,7));
      signal.addEventListener("abort",()=> { aborted=true; });
      return new Promise(resolve => { late=resolve; });
    });
    const {result}=renderHook(()=>useChartHistory("A","1s",fetcher,true));
    await flush();
    await act(async()=>{await vi.advanceTimersByTimeAsync(MIN_GAP_MS);result.current.retry();await vi.advanceTimersByTimeAsync(0);});
    expect(aborted).toBe(true);
    expect(fetcher).toHaveBeenLastCalledWith("A","1s",expect.anything(),{retry:true});
    expect(result.current.data?.swaps).toBe(7);
    await act(async()=>{late(snap("A","1s",99));await vi.advanceTimersByTimeAsync(0);});
    expect(result.current.data?.swaps).toBe(7);
  });

  it("retry() asks the worker to retry now", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<HistoryFetcher>(async (m, tf) => snap(m, tf, 0, "unavailable"));
    const { result } = renderHook(() => useChartHistory("A", "1m", fetcher, true));
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(MIN_GAP_MS); result.current.retry(); await vi.advanceTimersByTimeAsync(0); });
    expect(fetcher).toHaveBeenLastCalledWith("A", "1m", expect.anything(), { retry: true });
    // unavailable polls at the busy interval, not idle
    const n = fetcher.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_BUSY_MS); });
    expect(fetcher.mock.calls.length).toBe(n + 1);
  });
});

describe("mergeSnapshot after a worker restart", () => {
  const candle = (t: number) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1, buys: 1, sells: 0, buyVolume: 1, sellVolume: 0 });
  const h = (swaps: number, oldestTs: number, newestTs: number, coverage: ChartHistory["coverage"] = "in_progress"): ChartHistory => ({
    ...snap("A", "1m", swaps, "partial"), coverage, oldestTs, newestTs, candles: [candle(oldestTs), candle(newestTs)],
  });
  it("a smaller reload starting later, with nothing newer, keeps the whole previous snapshot", () => {
    const prev = h(361, 1000, 9000);
    const r = mergeSnapshot(prev, h(20, 8000, 9000));
    expect(r.data).toBe(prev);
    expect(r.latest?.swaps).toBe(20);
  });
  it("a reload that brings a newer swap replaces the snapshot (current data wins)", () => {
    const next = h(21, 8000, 9060);
    expect(mergeSnapshot(h(361, 1000, 9000), next).data).toBe(next);
  });
  it("same worker, newer version: an authoritative removal of a provisional edge swap replaces the snapshot", () => {
    const prev = { ...h(10, 1000, 9000), instance: "w1", version: 5 };
    const next = { ...h(9, 1060, 9000), instance: "w1", version: 6 };
    expect(mergeSnapshot(prev, next).data).toBe(next);
  });
  it("same worker, strictly newer revision: a correction removing every candle applies", () => {
    const prev = { ...h(1, 1000, 1000), instance: "w1", version: 5 };
    const next = { ...snap("A", "1m", 0, "unavailable"), instance: "w1", version: 6, coverage: "in_progress" as const, missingTransactions: 1 };
    expect(mergeSnapshot(prev, next)).toEqual({ data: next, latest: null });
    expect(mergeSnapshot(prev, { ...next, state: "empty" })).toEqual({ data: { ...next, state: "empty" }, latest: null });
  });
  it("same worker, older revision: rejects rollback even if it claims more or newer swaps", () => {
    const prev = { ...h(10, 1000, 9000), instance: "w1", version: 6 };
    const next = { ...h(20, 500, 9060), instance: "w1", version: 5 };
    expect(mergeSnapshot(prev, next)).toEqual({ data: prev, latest: null });
    expect(mergeSnapshot(prev, { ...next, candles: [], swaps: 0, state: "unavailable" })).toEqual({ data: prev, latest: null });
  });
  it("same worker, same revision: transient empty retains the whole cached snapshot", () => {
    const prev = { ...h(10, 1000, 9000), instance: "w1", version: 6 };
    const next = { ...snap("A", "1m", 0, "unavailable"), instance: "w1", version: 6 };
    expect(mergeSnapshot(prev, next)).toEqual({ data: prev, latest: next });
  });
  it("empty resets with changed or absent instance do not compare revision numbers", () => {
    const prev = { ...h(10, 1000, 9000), instance: "w1", version: 6 };
    for (const identity of [{ instance: "w2", version: 99 }, { version: 99 }]) {
      const next = { ...snap("A", "1m", 0, "loading"), ...identity };
      expect(mergeSnapshot(prev, next)).toEqual({ data: prev, latest: next });
    }
  });
  it("a different worker instance with a smaller later-starting snapshot is still treated as a restart", () => {
    const prev = { ...h(361, 1000, 9000), instance: "w1", version: 50 };
    expect(mergeSnapshot(prev, { ...h(20, 8000, 9000), instance: "w2", version: 3 }).data).toBe(prev);
  });
  it("normal growth replaces the snapshot", () => {
    const next = h(400, 500, 9000);
    expect(mergeSnapshot(h(361, 1000, 9000), next)).toEqual({ data: next, latest: null });
  });
});
