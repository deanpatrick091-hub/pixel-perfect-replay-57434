import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { drawPnlCard } from "@/lib/practice/pnl-card-art";
import { openPnlCard } from "@/lib/practice/pnl-card";
import PracticePnlCard from "./PracticePnlCard";

vi.mock("@/lib/practice/pnl-card-art", async (load) => ({
  ...await load<typeof import("@/lib/practice/pnl-card-art")>(),
  drawPnlCard: vi.fn(),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("P&L artwork dialog", () => {
  it("renders the initial canvas in the portal and exports a PNG without changing themes first", async () => {
    let rev = 0;
    const context = URL;
    vi.stubGlobal("URL", Object.assign(class extends context {}, {
      createObjectURL: vi.fn(() => `blob:card-${++rev}`),
      revokeObjectURL: vi.fn(),
    }));
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => callback(new Blob(["png"], { type: "image/png" })));
    const data = openPnlCard("CIES", -1, 100, 99, true, 1796929200000);
    try {
      render(<PracticePnlCard data={data} onClose={vi.fn()} />);
      expect((await screen.findByRole("link", { name: "Save PNG" })).getAttribute("href")).toBe("blob:card-1");
      expect(drawPnlCard).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), data, "ember", null, true);
      fireEvent.click(screen.getByRole("button", { name: "Midnight" }));
      expect(screen.getByRole("button", { name: "Midnight" }).getAttribute("aria-pressed")).toBe("true");
      expect((await screen.findByRole("link", { name: "Save PNG" })).getAttribute("href")).toBe("blob:card-2");
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:card-1");
      expect(localStorage.getItem("bondfire-pnl-background")).toBe("midnight");
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });
});
