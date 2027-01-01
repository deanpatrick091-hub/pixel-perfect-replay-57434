import { afterEach, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => options,
}));

import { Route } from "../routes/lovable/email/transactional/preview";

const route = Route as unknown as {
  server: { handlers: { POST: (input: { request: Request }) => Promise<Response> } };
};
const preview = (authorization?: string) => route.server.handlers.POST({
  request: new Request("https://example.test/lovable/email/transactional/preview", {
    method: "POST",
    headers: authorization ? { Authorization: authorization } : {},
  }),
});

afterEach(() => vi.unstubAllEnvs());

it("fails closed without server configuration", async () => {
  vi.stubEnv("LOVABLE_API_KEY", "");
  expect((await preview()).status).toBe(500);
});

it("rejects unauthenticated and incorrectly authenticated callers", async () => {
  vi.stubEnv("LOVABLE_API_KEY", "email-preview-test-only");
  expect((await preview()).status).toBe(401);
  expect((await preview("Bearer incorrect-test-token")).status).toBe(401);
});

it("returns only the temporary registered preview metadata to an authorized caller without sending mail", async () => {
  vi.stubEnv("LOVABLE_API_KEY", "email-preview-test-only");
  const response = await preview("Bearer email-preview-test-only");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ templates: [{ displayName: "Temporary Bondfire owner delivery probe", html: "", status: "preview_data_required", subject: "", templateName: "owner-delivery-probe" }] });
});