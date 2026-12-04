import { test } from "node:test";
import assert from "node:assert/strict";

test("metered trade safety: both a key and explicit opt-in are required", async () => {
  const originalKey = process.env.PUMPPORTAL_API_KEY;
  const originalFlag = process.env.ENABLE_TRADE_SUBSCRIPTIONS;
  try {
    let n = 0;
    for (const [key, flag, expected] of [["", "false", false], ["test-key", "false", false], ["", "true", false], ["test-key", "true", true]] as const) {
      process.env.PUMPPORTAL_API_KEY = key; process.env.ENABLE_TRADE_SUBSCRIPTIONS = flag;
      const { tradeSubsEnabled } = await import(`../src/config.ts?trade-safety=${n++}`);
      assert.equal(tradeSubsEnabled(), expected);
    }
  } finally {
    if (originalKey == null) delete process.env.PUMPPORTAL_API_KEY; else process.env.PUMPPORTAL_API_KEY = originalKey;
    if (originalFlag == null) delete process.env.ENABLE_TRADE_SUBSCRIPTIONS; else process.env.ENABLE_TRADE_SUBSCRIPTIONS = originalFlag;
  }
});

import { publicRpcOrigin } from "../src/config.ts";

test("public RPC status hides credentials from query, path, userinfo and malformed inputs", () => {
  assert.equal(publicRpcOrigin("https://user:secret@provider.example/v2/path-secret?api-key=query-secret#fragment-secret"), "https://provider.example");
  assert.equal(publicRpcOrigin("wss://provider.example:443/v2/ws-secret"), "wss://provider.example");
  assert.equal(publicRpcOrigin("private-credential"), "configured endpoint");
});

import { createRpc } from "../src/history/rpc.ts";
import { createLiveLogs } from "../src/history/liveLogs.ts";
test("provider credential echoes do not escape HTTP or WS diagnostics", async () => {
  const secret = "secret-in-error";
  const rpc = createRpc({ url: "https://provider.example/v2/" + secret, maxRps: 20, transportRetries: 0,
    fetch: async () => Response.json({ error: { code: -32602, message: secret } }) });
  await assert.rejects(() => rpc.rpc("getAccountInfo", []), (err: Error) => err.message.includes("-32602") && !err.message.includes(secret));
  const net = createRpc({ url: "https://provider.example", maxRps: 20, transportRetries: 0,
    fetch: async () => { throw new Error(secret); } });
  await assert.rejects(() => net.rpc("getAccountInfo", []), (err: Error) => !err.message.includes(secret));
  assert.ok(!JSON.stringify(net.stats).includes(secret));
  const ws = createLiveLogs({ url: "wss://provider.example/" + secret, maxSubs: 1, onHint() {},
    connect: () => { throw new Error(secret); } });
  try { ws.setWanted(["test"]); assert.equal(ws.stats.lastError, "websocket configuration rejected"); } finally { ws.stop(); }
});
