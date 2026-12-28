import { describe, expect, it } from "vitest";
import { isPublicPath } from "./access";

describe("public page allowlist", () => {
  it("opens only sign-in, membership and informational pages", () => {
    for (const p of ["/auth", "/reset-password", "/membership", "/membership/", "/about", "/faq", "/getting-started"]) expect(isPublicPath(p)).toBe(true);
  });
  it("locks every app page, and anything unknown, by default", () => {
    for (const p of ["/", "/portfolio", "/status", "/m/solana:pool:AXj4Cmyov118B4s48CPHxHqQU1hi1pVwJPKXgwNKnfWy",
      "/membership/extra", "/auth/../portfolio", "/Membership", "/new-page", ""]) expect(isPublicPath(p)).toBe(false);
  });
});
