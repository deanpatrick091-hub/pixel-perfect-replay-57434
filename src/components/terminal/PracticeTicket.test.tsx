import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { applyPracticeOrder, newPractice, type PracticeAccount, type PracticeOrder, type PracticeQuote, type PracticeResult } from "@/lib/practice/ledger";
import { testMarket } from "@/test/market-fixture";

vi.mock("@/lib/practice/reserve-marks", () => ({ useReserveMarks: (_: unknown, marks: unknown) => marks }));
const mock = vi.hoisted(() => ({ use: vi.fn(), place: vi.fn() }));
vi.mock("@/lib/practice/store", () => ({ usePractice: mock.use, placePractice: mock.place }));
import { PracticeTicket } from "./PracticeTicket";
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const m = {
  ...testMarket(), id: "solana:pool:Hx48NzUo263Cy9Kgeggg542vmsB2iogPTJwCq2t8iGuR",
  address: "Hx48NzUo263Cy9Kgeggg542vmsB2iogPTJwCq2t8iGuR", mint: "DB7tYqfvCE6q3NmmJi3YqAtxxA2zTY5hsV4xHyhJpump",
  tradeFeed: "unavailable" as const, reserveBase: null, reserveQuote: null,
};
const quote = (): PracticeQuote => ({ marketId: m.id, mint: m.mint, symbol: "TEST", usd: 2, sol: .02, at: Date.now() - 100 });
it("buys and sells on an exact current practice quote without a wallet or a live tape", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ pairs: [] }))));
  let account: PracticeAccount = newPractice();
  mock.use.mockImplementation(() => ({ account, ready: true, failure: false }));
  mock.place.mockImplementation(async (o:PracticeOrder, q:PracticeQuote) => {
    const r = applyPracticeOrder(account, o, q); account = r.account; return r;
  });
  const show = vi.fn();
  const onFillSaved = vi.fn();
  const page = render(<PracticeTicket m={m} quote={quote()} showFills={show} onFillSaved={onFillSaved} />);
  fireEvent.click(screen.getByRole("button",{name:"$100"}));
  const submit = screen.getByRole("button",{name:"Paper buy"});
  expect(submit).toBeEnabled();
  expect(onFillSaved).not.toHaveBeenCalled();
  fireEvent.click(submit); fireEvent.click(submit);
  expect(await screen.findByText(/Paper buy saved/)).toBeInTheDocument();
  expect(mock.place).toHaveBeenCalledTimes(1);
  expect(account.cashUsd).toBe(9900);
  expect(onFillSaved).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({marketId:m.id, side:"buy"}));
  fireEvent.click(screen.getByRole("button",{name:"View on chart"}));
  expect(show).toHaveBeenCalledOnce();
  page.rerender(<PracticeTicket m={m} quote={{...quote(),usd:3}} showFills={show} onFillSaved={onFillSaved} />);
  fireEvent.click(screen.getByRole("button",{name:"sell"}));
  fireEvent.click(screen.getByRole("button",{name:"100%"}));
  fireEvent.click(screen.getByRole("button",{name:"Paper sell"}));
  await waitFor(() => expect(account.cashUsd).toBe(10047.01));
  expect(screen.getByText(/Paper sell saved/)).toBeInTheDocument();
  expect(Object.keys(account.positions)).toHaveLength(0);
  expect(onFillSaved).toHaveBeenCalledTimes(2);
  expect(onFillSaved).toHaveBeenLastCalledWith(expect.objectContaining({marketId:m.id, side:"sell"}));
});
it("does not place an order if the saved ledger or exact quote is unavailable", () => {
  mock.use.mockReturnValue({account:newPractice(), ready:true,failure:false});
  const page = render(<PracticeTicket m={m} quote={{...quote(),mint:"different"}} />);
  fireEvent.click(screen.getByRole("button",{name:"$25"}));
  expect(screen.getByRole("button",{name:"Paper buy"})).toBeDisabled();
  page.rerender(<PracticeTicket m={m} quote={{...quote(),at:Date.now()-90000}} />);
  expect(screen.getByRole("button",{name:"Paper buy"})).toBeDisabled();
  expect(mock.place).not.toHaveBeenCalled();
});

it("refreshes open P&L separately from the fill quote", async () => {
  vi.useFakeTimers();
  const q = quote();
  const account = applyPracticeOrder(newPractice(),{id:"demo-pos",marketId:m.id,mint:m.mint,side:"buy",amount:100},q).account;
  mock.use.mockReturnValue({account,ready:true,failure:false});
  let price="3";
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({pairs:[{chainId:"solana",dexId:"pumpswap",
    pairAddress:m.address,baseToken:{address:m.mint},quoteToken:{address:"So11111111111111111111111111111111111111112"},
    priceUsd:price,priceNative:"0.05"}]}))));
  await act(async () => { render(<PracticeTicket m={m} quote={q} />); });
  expect(screen.getByText("$48.50")).toBeInTheDocument();
  price="4";
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(screen.getByText("$98.00")).toBeInTheDocument();
  expect(screen.getByText("$2.0000")).toBeInTheDocument();
  expect(screen.getByText("$9,900.00")).toBeInTheDocument();
  expect(mock.place).not.toHaveBeenCalled();
});

it("labels the mobile preset row and changes only the input until explicitly submitted", () => {
  mock.use.mockReturnValue({account:newPractice(), ready:true, failure:false});
  render(<PracticeTicket m={m} quote={quote()} />);
  const buy = screen.getByRole("group", {name:"Quick buy amounts"});
  expect(within(buy).getAllByRole("button")).toHaveLength(4);
  fireEvent.click(within(buy).getByRole("button", {name:"$50"}));
  expect(screen.getByLabelText("Amount (virtual USD)")).toHaveValue("50");
  fireEvent.click(screen.getByRole("button", {name:"sell"}));
  const sell = screen.getByRole("group", {name:"Quick sell percentages"});
  const sellButtons = within(sell).getAllByRole("button");
  expect(sellButtons).toHaveLength(4);
  sellButtons.forEach(button => expect(button).toBeDisabled());
  expect(mock.place).not.toHaveBeenCalled();
});


it("does not open a chart until persistence succeeds, or after a rejected save", async () => {
  mock.use.mockReturnValue({account:newPractice(), ready:true,failure:false});
  let reject!: (error: Error) => void;
  mock.place.mockImplementation(() => new Promise<PracticeResult>((_, r) => { reject = r; }));
  const onFillSaved = vi.fn();
  render(<PracticeTicket m={m} quote={quote()} onFillSaved={onFillSaved} />);
  fireEvent.click(screen.getByRole("button",{name:"$25"}));
  fireEvent.click(screen.getByRole("button",{name:"Paper buy"}));
  expect(onFillSaved).not.toHaveBeenCalled();
  await act(async () => reject(new Error("Save failed")));
  expect(screen.getByRole("alert")).toHaveTextContent("Save failed");
  expect(onFillSaved).not.toHaveBeenCalled();
});

it("keeps a late, persisted trade from navigating a newly selected market", async () => {
  const account = newPractice();
  mock.use.mockReturnValue({account, ready:true,failure:false});
  let finish!: () => void;
  mock.place.mockImplementation((o:PracticeOrder, q:PracticeQuote) => new Promise<PracticeResult>(resolve => {
    finish = () => resolve(applyPracticeOrder(account,o,q));
  }));
  const onFillSaved = vi.fn();
  const page = render(<PracticeTicket m={m} quote={quote()} onFillSaved={onFillSaved} />);
  fireEvent.click(screen.getByRole("button",{name:"$25"}));
  fireEvent.click(screen.getByRole("button",{name:"Paper buy"}));
  page.unmount();
  await act(async () => finish());
  expect(onFillSaved).not.toHaveBeenCalled();
});
