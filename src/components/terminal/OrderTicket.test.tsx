import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testMarket } from "@/test/market-fixture";
import { OrderTicket } from "./OrderTicket";

const mocks = vi.hoisted(() => ({ place: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "test-user" } }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => mocks.place }));
vi.mock("@/lib/trading.functions", () => ({ placeMarketOrder: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/components/terminal/AppShell", () => ({ usePaperAccount: () => ({ data: { cash_usd: 10000, reserved_cash_usd: 0 } }) }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({ data: queryKey[0] === "app-config" ? { fee_bps: 100, quote_stale_seconds: 30 } : queryKey[0] === "position" ? { qty: 10000, reserved_qty: 0 } : null }),
}));
vi.mock("./bits", () => ({ PaperBadge: () => null }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("offline paper ticket", () => {
  it("blocks both order directions immediately on disconnect even with fresh executable reserves and reference", () => {
    const props = { m: testMarket(), reference: { "SOL/USD": { price: 100, updatedAt: Date.now(), source: "test", fresh: true } } };
    const page = render(<OrderTicket {...props} feedConnected />);
    fireEvent.change(screen.getByRole("textbox", { name: "Amount (USD)" }), { target: { value: "25" } });
    expect(screen.getByRole("button", { name: "Paper buy TEST" })).toBeEnabled();
    page.rerender(<OrderTicket {...props} feedConnected={false} />);
    const buy = screen.getByRole("button", { name: "Paper buy TEST" });
    expect(buy).toBeDisabled(); fireEvent.click(buy);
    fireEvent.click(screen.getByRole("button", { name: "Sell" }));
    const sell = screen.getByRole("button", { name: "Paper sell TEST" });
    expect(sell).toBeDisabled(); fireEvent.click(sell);
    expect(mocks.place).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Buy" }));
    page.rerender(<OrderTicket {...props} feedConnected />);
    expect(screen.getByRole("button", { name: "Paper buy TEST" })).toBeEnabled();
  });
});