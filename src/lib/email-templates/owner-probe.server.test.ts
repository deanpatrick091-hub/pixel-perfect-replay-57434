import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { ATTACHMENT, CONFIRMATION, PREVIEW, PROBE_KEY, createProbe, diagnoseOwnerProbe, probeRecipient } from "./owner-probe.server";
const identity = { id: "843bed6c-3685-4c4f-b37d-2f4db6509999", email: "owner@example.test", email_confirmed_at: "2026-12-30T00:00:00Z" };
const env = { BONDFIRE_OWNER_EMAIL_TEST_ENABLED: "once-20261230-v1", BONDFIRE_OWNER_EMAIL_TEST_UUID_SHA256: createHash("sha256").update(identity.id).digest("hex"), BONDFIRE_OWNER_EMAIL_TEST_RECIPIENT: "approved@example.test" };
const req = (url = PREVIEW, origin: string | null = PREVIEW, method = "POST") => new Request(url + "/_serverFn/test", { method, headers: origin ? { Origin: origin } : {} });
const sender = () => vi.fn(async (..._args: Parameters<Parameters<ReturnType<typeof createProbe>>[5]>) => ({ sent: true as const }));
describe("private owner email delivery probe", () => {
  it("does not send during availability checks; sends only once after explicit click", async () => {
    const probe = createProbe(), send = sender();
    expect(await probe(req(), env, identity.id, identity, "check", send)).toBe("ready");
    expect(send).not.toHaveBeenCalled();
    expect(await probe(req(), env, identity.id, identity, CONFIRMATION, send)).toBe("accepted");
    expect(send).toHaveBeenCalledExactlyOnceWith("owner-delivery-probe", env.BONDFIRE_OWNER_EMAIL_TEST_RECIPIENT, {
      idempotencyKey: PROBE_KEY,
      attachments: [{ filename: "bondfire-delivery-test.txt", content_type: "text/plain", content: new TextEncoder().encode(ATTACHMENT) }],
    });
    expect(await probe(req(), env, identity.id, identity, CONFIRMATION, send)).toBe("attempted");
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("doesn't send for guest, unconfirmed, wrong owner, or mismatched session", async () => {
    const probe = createProbe(), send = sender();
    expect(await probe(req(), env, identity.id, null, CONFIRMATION, send)).toBe("unavailable");
    expect(await probe(req(), env, identity.id, { ...identity, email_confirmed_at: "" }, CONFIRMATION, send)).toBe("unavailable");
    expect(await probe(req(), env, "wrong", { ...identity, id: "wrong" }, CONFIRMATION, send)).toBe("unavailable");
    expect(await probe(req(), env, "wrong", identity, CONFIRMATION, send)).toBe("unavailable");
    expect(send).not.toHaveBeenCalled();
  });
  it("denies production, spoofed/missing Origin, GET, alternate preview, and arbitrary origins", async () => {
    const probe = createProbe(), send = sender();
    for (const request of [req("https://bondfirecrypto.com"), req("https://pixel-perfect-replay-57434.lovable.app"), req(PREVIEW,"https://bondfirecrypto.com"),req(PREVIEW, null),req(PREVIEW,PREVIEW,"GET"),req("https://preview--05c8e19c-2db3-4f33-896c-0f9126c1b9fe.lovable.app"),req("https://evil.test","https://evil.test")]) {
      expect(await probe(request, env, identity.id, identity, CONFIRMATION, send)).toBe("unavailable");
    }
    expect(send).not.toHaveBeenCalled();
  });
  it("denies missing or invalid server-only configuration", async () => {
    const probe = createProbe(), send = sender();
    for (const configuration of [{...env,BONDFIRE_OWNER_EMAIL_TEST_ENABLED:undefined}, {...env,BONDFIRE_OWNER_EMAIL_TEST_ENABLED:"true"}, {...env,BONDFIRE_OWNER_EMAIL_TEST_UUID_SHA256:undefined}, {...env,BONDFIRE_OWNER_EMAIL_TEST_UUID_SHA256:"abc"}, {...env,BONDFIRE_OWNER_EMAIL_TEST_RECIPIENT:undefined}, {...env,BONDFIRE_OWNER_EMAIL_TEST_RECIPIENT:"one@example.test,two@example.test"}]) {
      expect(await probe(req(), configuration, identity.id, identity, CONFIRMATION, send)).toBe("unavailable");
    }
    expect(send).not.toHaveBeenCalled();
  });
  it("refuses a repeat after ambiguous delivery error", async () => {
    const probe = createProbe(), send = vi.fn(async () => { throw new Error("test provider failure"); });
    expect(await probe(req(),env,identity.id,identity,CONFIRMATION,send)).toBe("not_sent");
    expect(await probe(req(),env,identity.id,identity,CONFIRMATION,send)).toBe("attempted");
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("uses identical provider idempotency key across instances (provider-side dedupe)", async () => {
    const send = sender();
    await createProbe()(req(),env,identity.id,identity,CONFIRMATION,send);
    await createProbe()(req(),env,identity.id,identity,CONFIRMATION,send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
  });
});

describe("read-only owner diagnostics", () => {
  it("only returns boolean checks to the authenticated pinned owner", () => {
    const config = { ...env, LOVABLE_API_KEY: "synthetic" };
    expect(diagnoseOwnerProbe(req(), config, identity.id, identity)).toEqual({
      exactRequestOrigin: true, enabled: true, recipientConfigured: true, emailServiceConfigured: true,
    });
    expect(diagnoseOwnerProbe(req(PREVIEW, "https://bondfirecrypto.com"), config, identity.id, identity)).toBeNull();
    expect(diagnoseOwnerProbe(req(PREVIEW, null), config, identity.id, identity)).toBeNull();
    expect(diagnoseOwnerProbe(req(PREVIEW, PREVIEW, "GET"), config, identity.id, identity)).toBeNull();
    expect(diagnoseOwnerProbe(req(), config, "wrong", identity)).toBeNull();
    expect(diagnoseOwnerProbe(req(), config, identity.id, null)).toBeNull();
  });
  it("diagnoses proxy URL without weakening the send guard", async () => {
    const rewritten = req("https://internal.example.test");
    expect(diagnoseOwnerProbe(rewritten, env, identity.id, identity)?.exactRequestOrigin).toBe(false);
    expect(probeRecipient(rewritten, env, identity.id, identity)).toBeNull();
    const send = sender();
    expect(await createProbe()(rewritten, env, identity.id, identity, CONFIRMATION, send)).toBe("unavailable");
    expect(send).not.toHaveBeenCalled();
  });
  it("can diagnose disabled send configuration, never permits sending", () => {
    const disabled = { ...env, BONDFIRE_OWNER_EMAIL_TEST_ENABLED: undefined, BONDFIRE_OWNER_EMAIL_TEST_RECIPIENT: undefined };
    expect(diagnoseOwnerProbe(req(), disabled, identity.id, identity)).toEqual({
      exactRequestOrigin: true, enabled: false, recipientConfigured: false, emailServiceConfigured: false,
    });
    expect(probeRecipient(req(), disabled, identity.id, identity)).toBeNull();
  });
});
