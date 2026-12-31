import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { ATTACHMENT, CONFIRMATION, PREVIEW, PROBE_KEY, createProbe } from "./owner-probe.server";
import { sendTemplateEmail } from "./send-email";

const { transport } = vi.hoisted(() => ({ transport: vi.fn(async (_payload: unknown, _options: unknown) => ({ status: "sent" })) }));
vi.mock("@lovable.dev/email-js", () => ({ sendLovableEmail: transport, cancelLovableEmail: vi.fn(), EmailAPIError: class extends Error {} }));
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it("renders the actual immutable managed email helper and attachment but never calls a real provider", async () => {
  vi.stubEnv("LOVABLE_API_KEY", "fake-unit-test-only");
  const user = { id: "843bed6c-3685-4c4f-b37d-2f4db6509999", email: "owner@example.test", email_confirmed_at: "2026-12-30T00:00:00Z" };
  const env = { BONDFIRE_OWNER_EMAIL_TEST_ENABLED: "once-20261230-v1", BONDFIRE_OWNER_EMAIL_TEST_UUID_SHA256: createHash("sha256").update(user.id).digest("hex"), BONDFIRE_OWNER_EMAIL_TEST_RECIPIENT: "approved@example.test" };
  const request = new Request(PREVIEW + "/_serverFn/test", { method: "POST", headers: { Origin: PREVIEW } });
  const probe = createProbe();
  expect(await probe(request, env, user.id, user, "check", sendTemplateEmail)).toBe("ready");
  expect(transport).not.toHaveBeenCalled();
  expect(await probe(request, env, user.id, user, CONFIRMATION, sendTemplateEmail)).toBe("accepted");
  expect(transport).toHaveBeenCalledTimes(1);
  const payload = transport.mock.calls[0]?.[0];
  expect(payload).toMatchObject({
    to: "approved@example.test", from: { name: "Bondfire", address: "noreply@bondfirecrypto.com" }, sender_domain: "notify.bondfirecrypto.com",
    subject: "TEST — Bondfire email delivery (no charge)", purpose: "transactional", label: "owner-delivery-probe", idempotency_key: PROBE_KEY,
    html: expect.stringContaining("No subscription, payment, or charge"), text: expect.stringContaining("No subscription, payment, or charge"),
    attachments: [{ filename: "bondfire-delivery-test.txt", content_type: "text/plain", content: new TextEncoder().encode(ATTACHMENT) }],
  });
});
