import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ state: "none" as string, mode: "test" as "test" | "live" | null, configured: true, checkout: "success" as string | undefined, pilot: undefined as string | undefined, refresh: vi.fn(async () => ({})), data: null as object | null }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: object) => ({ options, useSearch: () => ({ checkout: m.checkout, pilot: m.pilot }) }),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/hooks/use-membership", () => ({ useMembership: () => ({ state: m.state, data: m.data, refresh: m.refresh, retry: vi.fn() }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: { currency: "gbp", configured: m.configured, mode: m.mode } }) }));
vi.mock("@/lib/billing.functions", () => ({ getPlan: vi.fn(), startCheckout: vi.fn(), startOwnerPilot: vi.fn(), openBillingPortal: vi.fn() }));
import { Route } from "@/routes/membership";
const Membership = (Route as unknown as { options: { component: () => ReactNode } }).options.component;

afterEach(() => { cleanup(); m.refresh.mockClear(); m.configured = true; m.mode = "test"; m.pilot = undefined; });

describe("returning from checkout", () => {
  it("does not grant access from a success address alone: the server is asked and the account stays unsubscribed", async () => {
    m.state = "none"; m.checkout = "success"; m.data = null;
    render(<Membership />);
    await waitFor(() => expect(m.refresh).toHaveBeenCalled());
    expect(screen.queryByText("Membership confirmed.")).toBeNull();
    expect(screen.queryByRole("link", { name: "Start practising" })).toBeNull();
    expect(screen.getByText(/Access starts once it is confirmed/)).toBeVisible();
    expect(screen.getByRole("button", { name: /Subscribe · £5.00 per month/ })).toBeEnabled();
  });
  it("confirms only once the server reports an active membership", () => {
    m.state = "active"; m.checkout = "success"; m.data = { status: "active", currentPeriodEnd: null, cancelAtPeriodEnd: false };
    render(<Membership />);
    expect(screen.getByText("Membership confirmed.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Start practising" })).toHaveAttribute("href", "/");
    expect(screen.queryByRole("button", { name: /Subscribe/ })).toBeNull();
  });
  it("does not show sandbox branding in live or unconfigured mode", () => {
    m.state = "none"; m.checkout = "cancelled"; m.data = null; m.mode = "live";
    const { rerender } = render(<Membership />);
    expect(screen.queryByText(/Test mode/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Start practising" })).toBeNull();
    m.mode = null; rerender(<Membership />);
    expect(screen.queryByText(/Test mode/)).toBeNull();
    m.mode = "test"; rerender(<Membership />);
    expect(screen.getByText(/Test mode/)).toBeVisible();
  });
  it("blocks the Subscribe button during a live sales hold, without hiding active member or billing actions", () => {
    m.state = "none"; m.checkout = undefined; m.data = null; m.mode = "live"; m.configured = false;
    const { rerender } = render(<Membership />);
    expect(screen.getByRole("button", { name: /Subscribe/ })).toBeDisabled();
    expect(screen.getByText(/New memberships aren’t open yet/)).toBeVisible();
    m.state = "active"; m.data = { status: "active", currentPeriodEnd: null, cancelAtPeriodEnd: false };
    rerender(<Membership />);
    expect(screen.getByRole("link", { name: "Start practising" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("button", { name: "Manage billing" })).toBeEnabled();
    expect(screen.queryByText(/New memberships aren’t open yet/)).toBeNull();
  });
  it("does not show a pilot button on the ordinary app even with a pilot query", () => {
    m.state = "none"; m.pilot = "1"; m.checkout = undefined; m.configured = false; m.mode = "live";
    render(<Membership />);
    expect(screen.queryByRole("button", { name: /Owner pilot/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Subscribe/ })).toBeDisabled();
  });
  it("shows both exact prices and the monthly terms", () => {
    m.state = "signed_out"; m.checkout = undefined; m.data = null;
    render(<Membership />);
    expect(screen.getByText("£5.00")).toBeVisible();
    expect(screen.getByText("$6.00")).toBeVisible();
    expect(screen.getByText(/Renews automatically every month/)).toBeVisible();
    expect(m.refresh).not.toHaveBeenCalled();
  });
});
