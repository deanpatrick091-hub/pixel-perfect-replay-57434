import { describe, expect, it } from "vitest";
import { breadcrumbs, hasMarketNamespace, marketHead, ORIGIN, searchHead, searchPages, sitemapXml, utilityHead, type SearchPath } from "./seo";

describe("search inventory", () => {
  it("lists only declared search pages on the canonical origin", () => {
    const urls = Array.from(sitemapXml().matchAll(/<loc>(.*?)<\/loc>/g), m => m[1] ?? "");
    expect(ORIGIN).toBe("https://bondfirecrypto.com");
    expect(urls).toEqual(["/", "/getting-started", "/faq", "/about"].map(path => ORIGIN + path));
    expect(urls.every(url => !/portfolio|\/auth|\/m\/|\/status|\/membership|\/reset-password/.test(url))).toBe(true);
  });
  it("matches unique metadata, canonical and breadcrumbs to each page", () => {
    const paths = Object.keys(searchPages) as SearchPath[];
    for (const key of ["title", "description", "image"] as const) {
      expect(new Set(paths.map(path => searchPages[path][key])).size).toBe(paths.length);
    }
    for (const path of paths) {
      expect(searchHead(path).links).toEqual([{ rel: "canonical", href: ORIGIN+path }]);
      expect(searchPages[path].title.length).toBeGreaterThanOrEqual(50);
      expect(searchPages[path].title.length).toBeLessThanOrEqual(60);
      expect(searchPages[path].description.length).toBeGreaterThanOrEqual(130);
      expect(searchPages[path].description.length).toBeLessThanOrEqual(160);
      if (path !== "/") expect(breadcrumbs(path).map(crumb => crumb.path)).toEqual(["/",path]);
    }
  });
  it("keeps account and thin token pages reachable but not indexed", () => {
    for (const head of [utilityHead("/auth"),utilityHead("/portfolio"),marketHead("solana:pool:known"),searchHead("/status")]) {
      expect(head.meta).toContainEqual({name:"robots", content:"noindex, follow"});
    }
    expect(marketHead("solana:pool:known").links[0]?.href).toBe(ORIGIN+"/m/solana%3Apool%3Aknown");
  });
  it("does not treat temporary market outages as invalid URLs", () => {
    expect(hasMarketNamespace("solana:pool:Hx48NzUo263Cy9Kgeggg542vmsB2iogPTJwCq2t8iGuR")).toBe(true);
    expect(hasMarketNamespace("solana:curve:GA6zwCqzf5ssKhQtLDHfXqgUCfUHsfq3V3Q1aXnMRdKz")).toBe(true);
    expect(hasMarketNamespace("solana:amm:a")).toBe(true);
    expect(hasMarketNamespace("not-a-solana-market")).toBe(false);
    expect(hasMarketNamespace("solana:pool:a/b")).toBe(false);
  });
});
