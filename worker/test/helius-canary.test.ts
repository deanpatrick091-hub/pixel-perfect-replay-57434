import { test } from "node:test";
import assert from "node:assert/strict";
import { createHeliusCanary, validateHeliusCanaryEndpoint } from "../src/history/heliusCanary.ts";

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
