import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { dexChartUrl, TerminalChart } from "./TerminalChart";

afterEach(() => { cleanup(); vi.useRealTimers(); });
const id = "solana:pool:AXj4Cmyov118B4s48CPHxHqQU1hi1pVwJPKXgwNKnfWy";
it("starts the official exact-pair chart without a worker response and has an independent native fallback", () => {
  render(<TerminalChart marketId={id} native={<p>Verified native chart</p>} />);
  const frame = screen.getByTitle("DEX Screener chart for this exact market");
  expect(frame).toHaveAttribute("src", expect.stringMatching(/^https:\/\/dexscreener\.com\/solana\/AXj4Cmyov118B4s48CPHxHqQU1hi1pVwJPKXgwNKnfWy\?embed=1&/));
  const src = frame.getAttribute("src");
  if (!src) throw new Error("Missing exact-pair embed URL");
  expect(new URL(src).searchParams.get("interval")).toBe("1S");
  expect(new URL(src).searchParams.get("chartType")).toBe("marketCap");
  expect(new URL(src).searchParams.get("loadChartSettings")).toBe("0");
  expect(new URL(src).searchParams.get("chartDefaultOnMobile")).toBe("1");
  expect(screen.getByText("Opening market chart…")).toBeInTheDocument();
  expect(screen.queryByText("Verified native chart")).toBeNull();
  fireEvent.load(frame);
  expect(screen.queryByText("Opening market chart…")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Native 1s" }));
  expect(screen.getByText("Verified native chart")).toBeVisible();
  expect(screen.getByTitle("DEX Screener chart for this exact market")).not.toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Chart" }));
  expect(screen.getByText("Verified native chart")).not.toBeVisible();
  expect(screen.getByTitle("DEX Screener chart for this exact market")).toBe(frame);
  expect(frame).toBeVisible();
});
it("never uses an arbitrary path or substitutes a similar token or a different chain", () => {
  expect(dexChartUrl(id + "?redirect=1")).toBeNull();
  expect(dexChartUrl(id.replace("solana:", "ethereum:"))).toBeNull();
  expect(dexChartUrl(id.replace("pool:", "symbol:"))).toBeNull();
  expect(dexChartUrl(id.replace("pool:", "curve:"))?.pair).toBe(dexChartUrl(id)?.pair);
});
it("clears its opening message even when an eager frame loads before hydration", () => {
  vi.useFakeTimers();
  render(<TerminalChart marketId={id} native={null} />);
  expect(screen.getByText("Opening market chart…")).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(6_000));
  expect(screen.queryByText("Opening market chart…")).toBeNull();
  expect(screen.getByRole("button", { name: "Native 1s" })).toBeVisible();
});
it("opens the native chart for an explicit fill review without a separate fill strip", () => {
  const page = render(<TerminalChart marketId={id} native={<p>Verified native chart and markers</p>} />);
  expect(screen.getByTitle("DEX Screener chart for this exact market")).toBeVisible();
  page.rerender(<TerminalChart marketId={id} native={<p>Verified native chart and markers</p>} showNative={1} />);
  expect(screen.getByText("Verified native chart and markers")).toBeVisible();
  expect(screen.getByTitle("DEX Screener chart for this exact market")).not.toBeVisible();
  expect(screen.queryByText(/My paper fills/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Chart" }));
  expect(screen.getByTitle("DEX Screener chart for this exact market")).toBeVisible();
});

it("retains only the current exact market iframe when switching coins", () => {
  const page = render(<TerminalChart key={id} marketId={id} native={null} />);
  const before = screen.getByTitle("DEX Screener chart for this exact market");
  const other = "solana:curve:GqBCkq7asvnTJa8jcL4iAFwQJWizEHELJvvxAibaV5KJ";
  page.rerender(<TerminalChart key={other} marketId={other} native={null} />);
  const frame = screen.getByTitle("DEX Screener chart for this exact market");
  expect(frame).not.toBe(before);
  expect(frame).toHaveAttribute("src", dexChartUrl(other)?.embed);
  expect(screen.getAllByTitle("DEX Screener chart for this exact market")).toHaveLength(1);
});
