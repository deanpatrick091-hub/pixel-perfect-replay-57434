import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { ACCESS_PROTOCOL, bearerToken, socketToken, verifyMemberAccess, memberGateRequired } from "../src/memberAccess.ts";
const now = 1_800_000_000;
const key = "test-only-public-fixture-not-a-secret";
const claim = { sub:"member-a", aud:"bondfire-market-worker", iat:now, exp:now+120, nonce:"fictional" };
function token(c: object) {
 const payload = Buffer.from(JSON.stringify(c)).toString("base64url");
 return payload + "." + createHmac("sha256", key).update(payload).digest("base64url");
}
test("worker access validates signature, audience, identity and short expiry", () => {
 const signed = token(claim);
 assert.equal(verifyMemberAccess(signed,key,now)?.sub,"member-a");
 for (const invalid of [null, undefined, "", signed+"x", token({...claim,aud:"elsewhere"}), token({...claim,exp:now}), token({...claim,exp:now+121})])
   assert.equal(verifyMemberAccess(invalid,key,now),null);
 assert.equal(verifyMemberAccess(signed,undefined,now),null);
 assert.equal(verifyMemberAccess(signed,key,now+120),null);
 assert.equal(verifyMemberAccess(signed,"wrong-key-with-sufficient-length-123",now),null);
});
test("worker accepts only explicit bearer/protocol carriers, not URL query tokens", () => {
 const signed = token(claim);
 assert.equal(bearerToken("Bearer "+signed),signed);
 assert.equal(bearerToken(signed),null);
 assert.equal(socketToken(ACCESS_PROTOCOL+", "+signed),signed);
 assert.equal(socketToken(signed),null);
 assert.equal(socketToken(ACCESS_PROTOCOL+", "+signed+", extra"),null);
});

test("staged-public compatibility must be explicit and have a signing key; otherwise fail closed", () => {
 assert.equal(memberGateRequired(undefined, key), true);
 assert.equal(memberGateRequired("member", key), true);
 assert.equal(memberGateRequired("staged-public", undefined), true);
 assert.equal(memberGateRequired("staged-public", "short"), true);
 assert.equal(memberGateRequired("staged-public", key), false);
});
