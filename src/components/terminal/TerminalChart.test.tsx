import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { dexChartUrl, TerminalChart } from "./TerminalChart";

afterEach(cleanup);
const id = "solana:pool:AXj4Cmyov118B4s48CPHxHqQU1hi1pVwJPKXgwNKnfWy";
it("starts the official exact-pair chart without a worker response and has an independent native fallback", () => {
  render(<TerminalChart marketId={id} native={<p>Verified native chart</p>} />);
  const frame = screen.getByTitle("DEX Screener chart for this exact market");
  expect(frame).toHaveAttribute("src", expect.stringMatching(/^https:\/\/dexscreener\.com\/solana\/AXj4Cmyov118B4s48CPHxHqQU1hi1pVwJPKXgwNKnfWy\?embed=1&/));
  const src = frame.getAttribute("src");
  if (!src) throw new Error("Missing exact-pair embed URL");
  expect(new URL(src).searchParams.get("interval")).toBe("1S");
  expect(new URL(src).searchParams.get("chartDefaultOnMobile")).toBe("1");
  expect(screen.getByText("Opening DEX Screener chart…")).toBeInTheDocument();
  expect(screen.queryByText("Verified native chart")).toBeNull();
  fireEvent.load(frame);
  expect(screen.queryByText("Opening DEX Screener chart…")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Native 1s" }));
  expect(screen.getByText("Verified native chart")).toBeVisible();
  expect(screen.queryByTitle("DEX Screener chart for this exact market")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "DEX Screener" }));
  expect(screen.getByText("Verified native chart")).not.toBeVisible();
  expect(screen.getByTitle("DEX Screener chart for this exact market")).toBeVisible();
});
it("never uses an arbitrary path or substitutes a similar token or a different chain", () => {
  expect(dexChartUrl(id + "?redirect=1")).toBeNull();
  expect(dexChartUrl(id.replace("solana:", "ethereum:"))).toBeNull();
  expect(dexChartUrl(id.replace("pool:", "symbol:"))).toBeNull();
  expect(dexChartUrl(id.replace("pool:", "curve:"))?.pair).toBe(dexChartUrl(id)?.pair);
});