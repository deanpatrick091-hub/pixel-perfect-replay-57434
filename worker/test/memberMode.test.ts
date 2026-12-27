import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { WebSocket } from "ws";
import { ACCESS_PROTOCOL, LIVE_AUDIENCE, TEST_AUDIENCE, verifyMemberAccess, workerAccessConfiguration } from "../src/memberAccess.ts";
import { config } from "../src/config.ts";
import { Store } from "../src/store.ts";
import { startServer } from "../src/server.ts";

const liveKey = "fixture-live-key-never-production-1234";
const testKey = "fixture-test-key-never-production-1234";
function token(key: string, aud: string, sub = "member") {
  const iat = Math.floor(Date.now() / 1000);
  const raw = Buffer.from(JSON.stringify({ sub, aud, iat, exp: iat + 120, nonce: "fixture" })).toString("base64url");
  return raw + "." + createHmac("sha256", key).update(raw).digest("base64url");
}

test("deployment config is explicit, mode/key/audience isolated, both keys or invalid mode fail closed", () => {
  assert.deepEqual(workerAccessConfiguration({ MARKET_ACCESS_TOKEN_SECRET: liveKey }), { mode: "live", key: liveKey, audience: LIVE_AUDIENCE });
  assert.deepEqual(workerAccessConfiguration({
    MARKET_ACCESS_DEPLOYMENT_MODE: "test", MARKET_ACCESS_TOKEN_SECRET_TEST: testKey,
  }), { mode: "test", key: testKey, audience: TEST_AUDIENCE });
  for (const env of [
    { MARKET_ACCESS_DEPLOYMENT_MODE: "preview", MARKET_ACCESS_TOKEN_SECRET_TEST: testKey },
    { MARKET_ACCESS_DEPLOYMENT_MODE: "live", MARKET_ACCESS_TOKEN_SECRET: liveKey, MARKET_ACCESS_TOKEN_SECRET_TEST: testKey },
    { MARKET_ACCESS_DEPLOYMENT_MODE: "test", MARKET_ACCESS_TOKEN_SECRET: liveKey, MARKET_ACCESS_TOKEN_SECRET_TEST: testKey },
    { MARKET_ACCESS_DEPLOYMENT_MODE: "test", MARKET_ACCESS_TOKEN_SECRET: testKey },
    { MARKET_ACCESS_TOKEN_SECRET_TEST: testKey },
  ]) assert.deepEqual(workerAccessConfiguration(env), { mode: "invalid", key: undefined, audience: null });
  assert.equal(verifyMemberAccess(token(testKey, LIVE_AUDIENCE), testKey, undefined, TEST_AUDIENCE), null);
  assert.equal(verifyMemberAccess(token(liveKey, TEST_AUDIENCE), liveKey, undefined, LIVE_AUDIENCE), null);
  assert.equal(verifyMemberAccess(token(testKey, TEST_AUDIENCE), testKey, undefined, TEST_AUDIENCE)?.sub, "member");
  assert.equal(verifyMemberAccess(token(liveKey, LIVE_AUDIENCE), liveKey, undefined, null), null);
});

test("live and sandbox HTTP, websocket initial access and renewal reject cross-mode tokens", { timeout: 10000 }, async () => {
  const keys = ["MARKET_ACCESS_DEPLOYMENT_MODE", "MARKET_ACCESS_MODE", "MARKET_ACCESS_TOKEN_SECRET", "MARKET_ACCESS_TOKEN_SECRET_TEST"] as const;
  const prior = keys.map(key => process.env[key]);
  config.port = 0; config.allowedOrigins = ["https://fixture.invalid"];
  try {
    for (const mode of ["live", "test"] as const) {
      process.env.MARKET_ACCESS_DEPLOYMENT_MODE = mode;
      process.env.MARKET_ACCESS_MODE = mode === "test" ? "staged-public" : "member"; // Must fail closed even if sandbox misconfigured.
      if (mode === "live") {
        process.env.MARKET_ACCESS_TOKEN_SECRET = liveKey; delete process.env.MARKET_ACCESS_TOKEN_SECRET_TEST;
      } else {
        delete process.env.MARKET_ACCESS_TOKEN_SECRET; process.env.MARKET_ACCESS_TOKEN_SECRET_TEST = testKey;
      }
      const key = mode === "live" ? liveKey : testKey;
      const correctAudience = mode === "live" ? LIVE_AUDIENCE : TEST_AUDIENCE;
      const wrongAudience = mode === "live" ? TEST_AUDIENCE : LIVE_AUDIENCE;
      const crossMode = token(mode === "live" ? testKey : liveKey, wrongAudience);
      const wrongClaimWithRightKey = token(key, wrongAudience);
      const correct = token(key, correctAudience);
      const running = startServer(new Store(), () => ({ feed: "fixture" }), () => {});
      try {
        await once(running.server, "listening");
        const url = "http://127.0.0.1:" + (running.server.address() as { port: number }).port;
        assert.equal((await fetch(url + "/health")).status, 200);
        for (const supplied of [crossMode, wrongClaimWithRightKey, null]) {
          const rejected = await fetch(url + "/api/snapshot", { headers: supplied ? { Authorization: "Bearer " + supplied } : undefined });
          assert.equal(rejected.status, 401);
          const ws = new WebSocket(url.replace("http:", "ws:") + "/ws", supplied ? [ACCESS_PROTOCOL, supplied] : undefined);
          assert.equal((await once(ws, "close"))[0], 1008);
        }
        assert.equal((await fetch(url + "/api/snapshot", { headers: { Authorization: "Bearer " + correct } })).status, 200);
        const ws = new WebSocket(url.replace("http:", "ws:") + "/ws", [ACCESS_PROTOCOL, correct]);
        assert.equal(JSON.parse(String((await once(ws, "message"))[0])).type, "hello");
        const close = once(ws, "close");
        ws.send(JSON.stringify({ op: "auth", token: wrongClaimWithRightKey }));
        assert.equal((await close)[0], 1008);
      } finally { running.close(); }
    }
  } finally {
    keys.forEach((key, i) => { if (prior[i] === undefined) delete process.env[key]; else process.env[key] = prior[i]; });
  }
});
