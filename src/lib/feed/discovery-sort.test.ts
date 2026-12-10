import { describe, expect, it, vi } from "vitest";
import { sortedDiscoverMarkets } from "./discovery-sort";

describe("discovery ordering", () => {
  it("preserves ranking and stable launch ties, calculating each score only once", () => {
    const m = [{ id:"first", launchedAt:2, score:4 }, { id:"low", launchedAt:3, score:1 },
      { id:"older", launchedAt:1, score:4 }, { id:"second", launchedAt:2, score:4 }];
    const getScore = vi.fn((row: typeof m[number]) => row.score);
    expect(sortedDiscoverMarkets(m,getScore,3).map(t=>t.id)).toEqual(["first","second","older"]);
    expect(getScore).toHaveBeenCalledTimes(m.length);
    expect(m.map(t=>t.id)).toEqual(["first","low","older","second"]);
  });
});
