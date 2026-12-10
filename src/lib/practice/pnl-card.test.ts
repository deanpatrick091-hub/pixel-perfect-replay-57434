import { describe, expect, it } from "vitest";
import { applyPracticeOrder, newPractice, type PracticeQuote } from "./ledger";
import { fillPnlCard, openPnlCard, pnlCardCopy, realisedPnlCard } from "./pnl-card";

const mint = "PrTbtF2f8hobyyCmCrdtY1qJEPGiycC37BrRX7qpump";
const marketId = "solana:curve:5sFM5A96Uc9xZaULnXX4zCpfWXyxgLtQt2UcdVHS2khq";
const now = 1796917000000;
const quote: PracticeQuote = { mint, marketId, symbol: "TST", usd: 2, sol: null, at: now };

describe("paper P&L cards", () => {
  it("shows signed profit and percentages from the same open-position snapshot and marks estimates", () => {
    expect(pnlCardCopy(openPnlCard("TST", 20, 100, 120, true, now))).toMatchObject({
      title: "TST", pnl: "+$20.00", percent: "+20.00%", sign: 1, label: "Unrealised P&L",
      basis: "$100.00", value: "$120.00", note: "ESTIMATE · LAST FILL USED WHERE NEEDED",
    });
    expect(pnlCardCopy(openPnlCard("TST", -25, 100, 75, false, now))).toMatchObject({
      pnl: "−$25.00", percent: "−25.00%", sign: -1,
    });
  });

  it("uses the exact fee-adjusted basis on a profitable partial sell and a losing final sell", () => {
    const bought = applyPracticeOrder(newPractice(), { id: "test-buy-card", mint, marketId, side: "buy", amount: 100 }, quote, now);
    expect(fillPnlCard(bought.fill)).toBeNull();
    const partial = applyPracticeOrder(bought.account, { id: "test-partial-sale", mint, marketId, side: "sell",
      amount: 24.75 }, { ...quote, usd: 4 }, now);
    expect(fillPnlCard(partial.fill)).toMatchObject({ title: "TST", kind: "realised", pnl: 48.01, basis: 50, value: 98.01 });
    const closed = applyPracticeOrder(partial.account, { id: "test-final-sale", mint, marketId, side: "sell",
      amount: 24.75, all: true }, { ...quote, usd: 1 }, now);
    expect(fillPnlCard(closed.fill)).toMatchObject({ pnl: -25.5, basis: 50, value: 24.5 });
    expect(realisedPnlCard(closed.account.fills, closed.account.realizedUsd, now)).toMatchObject({
      title: "Portfolio", pnl: 22.51, basis: 100, value: 122.51,
    });
  });

  it("never invents a percentage or value when relevant data is missing", () => {
    expect(pnlCardCopy(realisedPnlCard([], 22.51, now))).toMatchObject({
      pnl: "+$22.51", percent: "—", basis: "—", value: "—",
    });
    expect(pnlCardCopy(openPnlCard("TST", -0.00001, 100, 100, false, now))).toMatchObject({ pnl: "$0.00", percent: "0.00%", sign: 0 });
  });
});
