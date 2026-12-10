import { fmtUsd } from "@/lib/format";
import type { PracticeFill } from "./ledger";

export type PnlCardData = {
  title: string;
  kind: "open" | "realised";
  pnl: number;
  basis: number | null;
  value: number | null;
  estimated?: boolean;
  time: number;
};

const minor = (n: number) => Math.round(n * 100);

export function openPnlCard(title: string, pnl: number, basis: number, value: number, estimated: boolean, time = Date.now()): PnlCardData {
  return { title, kind: "open", pnl, basis, value, estimated, time };
}

export function fillPnlCard(fill: PracticeFill): PnlCardData | null {
  if (fill.side !== "sell" || fill.realizedUsd == null) return null;
  // Recover the exact fee-adjusted cost basis already used by the saved ledger.
  const proceeds = minor(fill.notionalUsd) - minor(fill.feeUsd);
  const basis = proceeds - minor(fill.realizedUsd);
  return { title: fill.symbol || fill.mint.slice(0, 6), kind: "realised", pnl: fill.realizedUsd,
    basis: basis >= 0 ? basis / 100 : null, value: proceeds / 100, time: fill.time };
}

export function realisedPnlCard(fills: readonly PracticeFill[], pnl: number, time = Date.now()): PnlCardData {
  let net = 0, basis = 0, total = 0, found = false;
  for (const fill of fills) {
    if (fill.side !== "sell" || fill.realizedUsd == null) continue;
    const p = minor(fill.realizedUsd);
    const proceeds = minor(fill.notionalUsd) - minor(fill.feeUsd);
    found = true;
    net += proceeds;
    basis += proceeds - p;
    total += p;
  }
  // Do not show partial denominators for a ledger with missing or inconsistent fills.
  const matched = found && total === minor(pnl) && basis >= 0;
  return { title: "Portfolio", kind: "realised", pnl, basis: matched ? basis / 100 : null,
    value: matched ? net / 100 : null, time };
}

export function pnlCardCopy(data: PnlCardData) {
  const sign = Number.isFinite(data.pnl) ? (Math.sign(minor(data.pnl)) || 0) : 0;
  const pnl = Number.isFinite(data.pnl) ? (sign > 0 ? "+" : sign < 0 ? "−" : "") + fmtUsd(Math.abs(minor(data.pnl)) / 100) : "—";
  const rate = data.basis != null && data.basis > 0 ? data.pnl / data.basis * 100 : null;
  const rateRounded = rate != null && Number.isFinite(rate) ? minor(rate) : null;
  const percent = rateRounded == null ? "—" : (rateRounded > 0 ? "+" : rateRounded < 0 ? "−" : "") +
    (Math.abs(rateRounded) / 100).toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 }) + "%";
  const title = data.title.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  return {
    title: Array.from(title || "Portfolio").slice(0, 40).join(""),
    label: data.kind === "open" ? "Unrealised P&L" : "Realised P&L",
    pnl, percent, sign,
    basisLabel: data.kind === "open" ? "Cost basis" : "Cost sold",
    valueLabel: data.kind === "open" ? "Position value" : "Net proceeds",
    basis: fmtUsd(data.basis), value: fmtUsd(data.value),
    note: data.estimated ? "ESTIMATE · LAST FILL USED WHERE NEEDED" : "PAPER TRADING · VIRTUAL USD",
  };
}
