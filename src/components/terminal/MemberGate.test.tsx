import { useEffect, type ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MembershipState } from "@/hooks/use-membership";

const m = vi.hoisted(() => ({ state: "loading" as string, retry: vi.fn(), mounts: 0 }));
vi.mock("@/hooks/use-membership", () => ({ useMembership: () => ({ state: m.state, retry: m.retry }) }));
const a = vi.hoisted(() => ({ status: "ready" as string, retry: vi.fn(), enabled: [] as boolean[] }));
vi.mock("@/hooks/use-worker-access", () => ({ useWorkerAccess: (enabled: boolean) => { a.enabled.push(enabled); return { status: a.status, retry: a.retry }; } }));
vi.mock("./PublicShell", () => ({ PublicShell: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a> }));
import { MemberGate } from "./MemberGate";

/** Stands in for the app frame: mounting it would open the feed and request market data. */
function App() {
  useEffect(() => { m.mounts++; void fetch("https://worker.example/api/markets"); }, []);
  return <p>Live markets and chart</p>;
}
afterEach(() => { cleanup(); m.mounts = 0; a.status = "ready"; a.enabled = []; vi.unstubAllGlobals(); });

describe("member gate", () => {
  it.each(["loading", "signed_out", "none", "lapsed", "error"])("mounts nothing of the app and sends no request while %s", (state) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    m.state = state;
    render(<MemberGate onLapse={vi.fn()}><App /></MemberGate>);
    expect(screen.queryByText("Live markets and chart")).toBeNull();
    expect(m.mounts).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("offers sign-in when signed out and membership when signed in without one", () => {
    m.state = "signed_out";
    const page = render(<MemberGate onLapse={vi.fn()}><App /></MemberGate>);
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/auth");
    m.state = "none";
    page.rerender(<MemberGate onLapse={vi.fn()}><App /></MemberGate>);
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
    expect(screen.getByRole("link", { name: "View membership" })).toHaveAttribute("href", "/membership");
  });
  it("opens the app only for a server-confirmed active membership", () => {
    vi.stubGlobal("fetch", vi.fn());
    m.state = "active";
    render(<MemberGate onLapse={vi.fn()}><App /></MemberGate>);
    expect(screen.getByText("Live markets and chart")).toBeVisible();
  });
  it.each(["lapsed", "none", "signed_out"])("closes the open app and leaves the page when the membership becomes %s", (next) => {
    vi.stubGlobal("fetch", vi.fn());
    const onLapse = vi.fn<(s: MembershipState) => void>();
    m.state = "active";
    const page = render(<MemberGate onLapse={onLapse}><App /></MemberGate>);
    m.state = next;
    page.rerender(<MemberGate onLapse={onLapse}><App /></MemberGate>);
    expect(screen.queryByText("Live markets and chart")).toBeNull();
    expect(onLapse).toHaveBeenCalledWith(next);
  });
  it("closes existing connections by leaving the page when an active check fails", () => {
    vi.stubGlobal("fetch", vi.fn());
    const onLapse = vi.fn();
    m.state = "active";
    const page = render(<MemberGate onLapse={onLapse}><App /></MemberGate>);
    m.state = "error";
    page.rerender(<MemberGate onLapse={onLapse}><App /></MemberGate>);
    expect(screen.queryByText("Live markets and chart")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
    expect(onLapse).toHaveBeenCalledWith("error");
  });
  it.each(["pending", "error"])("keeps the app unmounted while the market-service pass is %s, even with an active membership", (status) => {
    const fetchSpy = vi.fn(); vi.stubGlobal("fetch", fetchSpy);
    m.state = "active"; a.status = status;
    const page = render(<MemberGate onLapse={vi.fn()}><App /></MemberGate>);
    expect(screen.queryByText("Live markets and chart")).toBeNull();
    expect(m.mounts).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    a.status = "ready";
    page.rerender(<MemberGate onLapse={vi.fn()}><App /></MemberGate>);
    expect(screen.getByText("Live markets and chart")).toBeVisible();
  });
  it("asks for a pass only once the membership is active", () => {
    vi.stubGlobal("fetch", vi.fn());
    for (const state of ["loading", "signed_out", "none", "lapsed", "error"]) {
      m.state = state; a.enabled = [];
      render(<MemberGate onLapse={vi.fn()}><App /></MemberGate>);
      expect(a.enabled.every(e => e === false)).toBe(true);
      cleanup();
    }
  });
});

describe("public home landing", () => {
  it.each(["loading", "signed_out", "none", "lapsed", "error"])("shows a designed membership offer and never opens markets while %s", (state) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    m.state = state;
    render(<MemberGate landing onLapse={vi.fn()}><App /></MemberGate>);
    expect(screen.getByRole("heading", { name: /Master the market\. Before risking real money\./ })).toBeVisible();
    expect(screen.getByText("£5.00")).toBeVisible();
    expect(screen.getByText("$6.00")).toBeVisible();
    expect(screen.getByRole("link", { name: /Get full access|Unlock Bondfire|Manage membership/ })).toHaveAttribute("href", "/membership");
    expect(screen.queryByText("Live markets and chart")).toBeNull();
    expect(m.mounts).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(a.enabled.every(e => e === false)).toBe(true);
  });
  it("only replaces the landing with the real terminal after membership and the signed worker pass", () => {
    vi.stubGlobal("fetch", vi.fn());
    m.state = "signed_out";
    const page = render(<MemberGate landing onLapse={vi.fn()}><App /></MemberGate>);
    expect(screen.getByRole("heading", { name: /Master the market/ })).toBeVisible();
    m.state = "active"; a.status = "pending";
    page.rerender(<MemberGate landing onLapse={vi.fn()}><App /></MemberGate>);
    expect(m.mounts).toBe(0);
    expect(screen.queryByText("Live markets and chart")).toBeNull();
    a.status = "ready";
    page.rerender(<MemberGate landing onLapse={vi.fn()}><App /></MemberGate>);
    expect(screen.getByText("Live markets and chart")).toBeVisible();
    expect(screen.queryByRole("heading", { name: /Master the market/ })).toBeNull();
  });
});
