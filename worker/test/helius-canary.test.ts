import { test } from "node:test";
import assert from "node:assert/strict";
import { createHeliusCanary } from "../src/history/heliusCanary.ts";
import { validateHeliusCanaryEndpoint } from "../src/history/heliusEndpoint.ts";

const credential = "redacted-test-credential";
const url = "https://mainnet.helius-rpc.com/?api-key=" + credential;

test("only the expected official Helius mainnet endpoint is permitted", () => {
  assert.equal(validateHeliusCanaryEndpoint(url)?.host, "mainnet.helius-rpc.com");
  for (const v of [
    "http://mainnet.helius-rpc.com/?api-key=" + credential,
    "https://mainnet.helius-rpc.com.example.com/?api-key=" + credential,
    "https://example.com/?api-key=" + credential,
    url + "&api-key=" + credential, url + "#secret", "https://test:test@mainnet.helius-rpc.com/?api-key=" + credential,
  ]) assert.equal(validateHeliusCanaryEndpoint(v), null);
});

test("HTTP canary is bounded, read-only, fails on absent proof, never leaks endpoint", async () => {
  let calls = 0;
  const canary = createHeliusCanary({ endpoint: url, fetch: async (input, init) => {
    assert.equal(init?.redirect, "error");
    assert.equal(input, url);
    calls++;
    const request = JSON.parse(String(init?.body));
    assert.equal(request.method, "getTransaction"); // next exact pool check intentionally fails here
    assert.equal(request.params[1].maxSupportedTransactionVersion, 1);
    assert.equal(request.params[1].commitment, "finalized");
    return Response.json({ error: { code: -32603, message: credential } });
  }, probe: async () => { throw new Error("should not connect"); } });
  assert.equal(canary.status().state, "off");
  await Promise.all([canary.start(), canary.start(), canary.start()]);
  assert.equal(calls, 1);
  assert.equal(canary.status().requests, 1);
  assert.equal(canary.status().state, "failed");
  assert.equal(JSON.stringify(canary.status()).includes(credential), false);
  const disabled = createHeliusCanary({ fetch: async () => { throw new Error("unexpected call"); } });
  await disabled.start();
  assert.equal(disabled.status().state, "off");
});

test("status sanitizes unexpected endpoint settings without any request", async () => {
  const canary = createHeliusCanary({endpoint:"https://example.com/"+credential,
    fetch:async()=>{throw new Error("unexpected call");}});
  await canary.start();
  assert.equal(canary.status().state,"failed");
  assert.equal(canary.status().requests,0);
  assert.equal(JSON.stringify(canary.status()).includes(credential),false);
});

import { createRpc, RpcLimited } from "../src/history/rpc.ts";
test("production opt-in stays off absent valid Helius secret and explicit enable flag", async () => {
  const oldUrl = process.env.HELIUS_CANARY_RPC_URL, oldPrimary = process.env.HELIUS_CHART_PRIMARY;
  const endpoint = "https://mainnet.helius-rpc.com/?api-key=test-only-not-a-secret";
  try {
    for (const [enabled, url, shouldEnable] of [
      ["false", endpoint, false], ["true", "https://example.com/token", false], ["true", endpoint, true],
    ] as const) {
      process.env.HELIUS_CHART_PRIMARY = enabled;
      process.env.HELIUS_CANARY_RPC_URL = url;
      const { config, publicRpcOrigin } = await import(`../src/config.ts?provider-test=${enabled}-${shouldEnable}`);
      assert.equal(config.heliusPrimary, shouldEnable);
      if (shouldEnable) {
        assert.equal(publicRpcOrigin(config.solanaRpcUrl), "https://mainnet.helius-rpc.com");
        assert.equal(publicRpcOrigin(config.solanaWsUrl), "wss://mainnet.helius-rpc.com");
        assert.ok(config.rpcMaxRps <= 2);
      }
    }
  } finally {
    if (oldUrl == null) delete process.env.HELIUS_CANARY_RPC_URL; else process.env.HELIUS_CANARY_RPC_URL = oldUrl;
    if (oldPrimary == null) delete process.env.HELIUS_CHART_PRIMARY; else process.env.HELIUS_CHART_PRIMARY = oldPrimary;
  }
});

test("conservative free RPC budget stops requests until next UTC day and never phones another provider", async () => {
  const d = 86_400_000;
  const nextDay = d * 21_000;
  let now = nextDay - 60_000, hits = 0;
  const client = createRpc({ url: "https://provider.test", now: () => now, maxRps: 20, transportRetries: 0, heliusBudget: 11,
    fetch: async (url, opts) => { hits++; assert.equal(url, "https://provider.test"); assert.equal(opts?.redirect, "error"); return Response.json({ result: 42 }); } });
  assert.equal(await client.rpc("getAccountInfo", []), 42);
  now += 100;
  assert.equal(await client.rpc("getTransaction", []), 42);
  now += 100;
  await assert.rejects(client.rpc("getTransaction", []), RpcLimited);
  assert.equal(client.stats.cooldownUntil, nextDay);
  assert.equal(client.stats.cooldownReason, "local_free_budget");
  assert.equal(client.stats.dailyEstimatedCredits, 11);
  assert.equal(hits, 2);
  now = nextDay + 100;
  assert.equal(await client.rpc("getTransaction", []), 42);
  assert.equal(client.stats.dailyEstimatedCredits, 10);
  assert.equal(hits, 3);
});
