import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MembershipState } from "@/hooks/use-membership";

const m = vi.hoisted(() => ({
  searches: {} as Record<string, Record<string, unknown>>,
  navigate: vi.fn(),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
  auth: {
    signUp: vi.fn(),
    signInWithPassword: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
    getSession: vi.fn(),
    onAuthStateChange: vi.fn(),
  },
  google: vi.fn(),
  refresh: vi.fn(),
  retry: vi.fn(),
  checkout: vi.fn(),
  portal: vi.fn(),
  planRefetch: vi.fn(),
  membership: { state: "signed_out" as string, data: null as Record<string, unknown> | null },
  plan: { data: { currency: "gbp", configured: true, mode: "live" } as Record<string, unknown> | null, isError: false, isFetching: false },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: (route: string) => (options: unknown) => ({ options, useSearch: () => m.searches[route] ?? {} }),
  useNavigate: () => m.navigate,
  Link: ({ children, to, search, ...rest }: { children: ReactNode; to: string; search?: Record<string, string> }) =>
    <a href={to + (search ? "?" + new URLSearchParams(search) : "")} {...rest}>{children}</a>,
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ ...m.plan, refetch: m.planRefetch }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/owner-email-probe.functions", () => ({ ownerEmailProbe: vi.fn(async () => "unavailable"), ownerEmailProbeDiagnostics: vi.fn(async () => null) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: m.auth } }));
vi.mock("@/integrations/lovable/index", () => ({ lovable: { auth: { signInWithOAuth: m.google } } }));
vi.mock("@/hooks/use-membership", () => ({
  useMembership: () => ({ ...m.membership, refresh: m.refresh, retry: m.retry }),
}));
vi.mock("@/lib/billing.functions", () => ({
  getPlan: vi.fn(),
  startCheckout: m.checkout,
  openBillingPortal: m.portal,
}));
vi.mock("sonner", () => ({ toast: m.toast }));

import { Route as AuthRoute } from "@/routes/auth";
import { Route as MemberRoute } from "@/routes/membership";
import { Route as ResetRoute } from "@/routes/reset-password";
const Auth = AuthRoute.options.component as ComponentType;
const Membership = MemberRoute.options.component as ComponentType;
const Reset = ResetRoute.options.component as ComponentType;

function fillAuth(email = "test@example.invalid", pw = "fixture-password") {
  fireEvent.change(screen.getByLabelText("Email address"), { target: { value: email } });
  fireEvent.change(screen.getByLabelText("Password", { exact: true }), { target: { value: pw } });
}

function membership(state: MembershipState, data: Record<string, unknown> | null = null) {
  m.membership = { state, data };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.searches = {};
  membership("signed_out");
  m.plan = { data: { currency: "gbp", configured: true, mode: "live" }, isError: false, isFetching: false };
  m.auth.signUp.mockResolvedValue({ data: { session: null }, error: null });
  m.auth.signInWithPassword.mockResolvedValue({ error: null });
  m.auth.resetPasswordForEmail.mockResolvedValue({ error: null });
  m.auth.updateUser.mockResolvedValue({ error: null });
  m.auth.getSession.mockResolvedValue({ data: { session: null } });
  m.auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  m.google.mockResolvedValue({ redirected: true });
  m.refresh.mockResolvedValue({ active: false });
  m.checkout.mockResolvedValue({ error: "sales_held" });
  m.portal.mockResolvedValue({ error: "unavailable" });
});
afterEach(cleanup);

describe("public auth onboarding", () => {
  it("honours signup deep link and shows verified account information before the action", async () => {
    m.searches["/auth"] = { mode: "signup" };
    render(<Auth />);
    expect(screen.getByRole("heading", { level: 1, name: "Create account" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeVisible();
    expect(screen.getByRole("link", { name: "About and trading risks" })).toHaveAttribute("href", "/about");
    expect(screen.getByRole("link", { name: "Account FAQ" })).toHaveAttribute("href", "/faq");
    expect(screen.getByRole("link", { name: "Billing, refunds and support" })).toHaveAttribute("href", "mailto:mixllzwos@gmail.com");
    fillAuth();
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(m.auth.signUp).toHaveBeenCalledWith({ email: "test@example.invalid", password: "fixture-password", options: { emailRedirectTo: window.location.origin } }));
    expect(await screen.findByRole("status")).toHaveTextContent("Check your email");
    expect(m.navigate).not.toHaveBeenCalled();
  });
  it("preserves password sign-in, new/current password autocomplete and navigation", async () => {
    render(<Auth />);
    expect(screen.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
    const password = screen.getByLabelText("Password", { exact: true });
    expect(password).toHaveAttribute("autocomplete", "current-password");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(password).toHaveAttribute("type", "text");
    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(password).toHaveAttribute("type", "password");
    fillAuth();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(m.navigate).toHaveBeenCalledWith({ to: "/" }));
    expect(m.auth.signInWithPassword).toHaveBeenCalledWith({ email: "test@example.invalid", password: "fixture-password" });
  });
  it("requests reset only with a valid email, preserving the exact origin", async () => {
    render(<Auth />);
    fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
    expect(m.auth.resetPasswordForEmail).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "test@example.invalid" } });
    fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
    await waitFor(() => expect(m.auth.resetPasswordForEmail).toHaveBeenCalledWith("test@example.invalid", { redirectTo: window.location.origin + "/reset-password" }));
    expect(await screen.findByRole("status")).toHaveTextContent("If that email has an account");
  });
  it("keeps the Google OAuth origin and does not navigate before redirected authentication", async () => {
    render(<Auth />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    await waitFor(() => expect(m.google).toHaveBeenCalledWith("google", { redirect_uri: window.location.origin }));
    expect(m.navigate).not.toHaveBeenCalled();
  });
});

describe("public subscription interface", () => {
  it("shows exact regional monthly pricing and directs guests to sign up or sign in", () => {
    render(<Membership />);
    expect(screen.getByText("£5.00")).toBeVisible();
    expect(screen.getByText("$6.00")).toBeVisible();
    expect(screen.getByText(/Renews automatically every month until cancelled/)).toBeVisible();
    expect(screen.getByRole("link", { name: /Create account to subscribe/ })).toHaveAttribute("href", "/auth?mode=signup");
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/auth");
    expect(screen.queryByRole("button", { name: /Subscribe/ })).toBeNull();
  });
  it("holds new checkout while server configuration is closed", () => {
    membership("none");
    m.plan.data = { currency: "gbp", configured: false, mode: "live" };
    render(<Membership />);
    expect(screen.getByRole("button", { name: /Subscribe · £5.00 per month/ })).toBeDisabled();
    expect(screen.getByText(/New memberships aren’t open yet/)).toBeVisible();
    expect(m.checkout).not.toHaveBeenCalled();
  });
  it("does not promise checkout to signed-out visitors when sales are held", () => {
    m.plan.data = { currency: "gbp", configured: false, mode: "live" };
    render(<Membership />);
    expect(screen.getByRole("link", { name: "Create account" })).toBeVisible();
    expect(screen.getByText(/New memberships aren’t open yet/)).toBeVisible();
    expect(screen.queryByRole("link", { name: /Create account to subscribe/ })).toBeNull();
    expect(m.checkout).not.toHaveBeenCalled();
  });
  it("does not use stale checkout availability while refetching", () => {
    membership("none");
    m.plan.isFetching = true;
    render(<Membership />);
    expect(screen.getByRole("button", { name: /Subscribe/ })).toBeDisabled();
    expect(m.checkout).not.toHaveBeenCalled();
  });
  it("calls the existing configured plan checkout without client currency, price or discount", async () => {
    membership("none");
    m.plan.data = { currency: "usd", configured: true, mode: "live" };
    render(<Membership />);
    fireEvent.click(screen.getByRole("button", { name: /Subscribe · \$6.00 per month/ }));
    await waitFor(() => expect(m.checkout).toHaveBeenCalledWith({ data: { returnTo: window.location.origin } }));
  });
  it("does not advertise a full standard charge to active members and keeps billing portal available", async () => {
    membership("active", { status: "active", active: true, currency: "gbp", currentPeriodEnd: "2027-01-30T12:00:00Z", cancelAtPeriodEnd: false });
    render(<Membership />);
    expect(screen.queryByText("£5.00")).toBeNull();
    expect(screen.queryByText("$6.00")).toBeNull();
    expect(screen.getByRole("link", { name: /Start practising/ })).toHaveAttribute("href", "/");
    expect(screen.queryByRole("button", { name: /Subscribe/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Manage billing" }));
    await waitFor(() => expect(m.portal).toHaveBeenCalledWith({ data: { returnTo: window.location.origin } }));
  });
  it.each(["past_due", "paused", "trialing", "unpaid", "incomplete"])("does not start a duplicate subscription when existing status is %s", status => {
    membership("lapsed", { status, active: false });
    render(<Membership />);
    expect(screen.queryByRole("button", { name: /Subscribe/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Manage billing" })).toBeVisible();
  });
  it("never unlocks a membership simply because the success query is present", async () => {
    membership("none");
    m.searches["/membership"] = { checkout: "success" };
    render(<Membership />);
    expect(screen.getByText(/Checking your payment with Stripe/)).toBeVisible();
    expect(screen.queryByRole("link", { name: /Start practising/ })).toBeNull();
    await waitFor(() => expect(m.refresh).toHaveBeenCalled());
  });
  it("does not redirect to an untrusted checkout URL returned by a mock", async () => {
    membership("none");
    m.checkout.mockResolvedValue({ url: "https://untrusted.example.invalid/" });
    render(<Membership />);
    fireEvent.click(screen.getByRole("button", { name: /Subscribe/ }));
    await waitFor(() => expect(m.toast.error).toHaveBeenCalledWith("Billing is unavailable right now. Try again shortly."));
  });
});

describe("password recovery presentation", () => {
  it("shows only the expired or absent-link recovery path without a session", async () => {
    render(<Reset />);
    expect(await screen.findByRole("link", { name: /Back to sign in/ })).toHaveAttribute("href", "/auth");
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(m.auth.updateUser).not.toHaveBeenCalled();
  });
  it("preserves the existing session-bound password update flow", async () => {
    m.auth.getSession.mockResolvedValue({ data: { session: { user: { id: "fixture-user" } } } });
    render(<Reset />);
    fireEvent.change(await screen.findByLabelText("New password"), { target: { value: "new-fixture-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Save password" }));
    await waitFor(() => expect(m.auth.updateUser).toHaveBeenCalledWith({ password: "new-fixture-password" }));
    expect(m.navigate).toHaveBeenCalledWith({ to: "/" });
  });
});
