#!/usr/bin/env python3
"""Disposable hosted QA-only, derived from exact staging db/tests/membership_access.py.
No production URL, no secret logging, no Stripe calls; authentic Supabase Auth + PostgREST.
Uses scoped synthetic users/market state and restores switch in finally.
"""
import json, os, secrets, sys, uuid, urllib.request, urllib.error, urllib.parse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

REF = "kjzmiuhukwbnehpkazfj"
URL = "https://" + REF + ".supabase.co"
if os.environ.get("SUPABASE_URL") != URL or os.environ.get("BONDFIRE_QA_CONFIRM") != REF:
    sys.exit("Refusing: explicit new QA project URL and confirmation required.")
if sys.flags.optimize:
    sys.exit("Refusing to run with Python assertions disabled.")
if any(os.environ.get(x) for x in ("STRIPE_LIVE_SECRET_KEY", "STRIPE_LIVE_WEBHOOK_SECRET", "MARKET_ACCESS_TOKEN_SECRET")):
    sys.exit("Refusing to run with live Stripe or worker credentials.")
ANON, SERVICE = os.environ.get("SUPABASE_PUBLISHABLE_KEY", ""), os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
if not ANON or not SERVICE or ANON == SERVICE:
    sys.exit("Missing or invalid QA API credentials.")
def safe_key(k, prefix):
    return k.startswith(prefix) or k.count(".") == 2
if not safe_key(ANON, "sb_publishable_") or not safe_key(SERVICE, "sb_secret_"):
    sys.exit("Refusing: unexpected API credential type.")
if not ANON.startswith("sb_publishable_") and ANON.startswith("sb_secret_"):
    sys.exit("Refusing secret key in publishable slot.")
if SERVICE.startswith("sb_publishable_"):
    sys.exit("Refusing publishable key in server slot.")

BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
POOL, MINT = ["".join(secrets.choice(BASE58) for _ in range(42)) for _ in range(2)]
MARKET = f"solana:pool:{POOL}"
results = []
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*a,**kw):
        return None
opener = urllib.request.build_opener(NoRedirect)
def call(method, path, token=None, body=None, key=None, prefer=None):
    assert path.startswith(("/rest/v1/","/auth/v1/")) and not path.startswith("//")
    key = key or ANON
    headers = {"apikey": key, "Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    elif not key.startswith(("sb_publishable_","sb_secret_")):
        headers["Authorization"] = "Bearer " + key
    if prefer: headers["Prefer"] = prefer
    req = urllib.request.Request(URL + path, method=method, headers=headers, data=None if body is None else json.dumps(body).encode())
    try:
        with opener.open(req, timeout=20) as r:
            raw = r.read(); return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: return e.code, json.loads(raw)
        except Exception: return e.code, None
def ok_rows(path):
    status,rows=call("GET", path, key=SERVICE)
    if not (200<=status<300 and isinstance(rows,list)):
        raise RuntimeError("QA service-role read failed")
    return rows
def count_rows(table, filter_query=""):
    return len(ok_rows(f"/rest/v1/{table}?select=user_id" + ("&"+filter_query if filter_query else "")))
def admin_users():
    status, result=call("GET","/auth/v1/admin/users?page=1&per_page=1000",key=SERVICE)
    if not (200<=status<300 and isinstance(result,dict) and isinstance(result.get("users"),list)):
        raise RuntimeError("QA Auth admin read failed")
    return result["users"]
def check(name, ok, detail=""):
    # Deliberately do not print raw responses/headers/tokens.
    results.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name, flush=True)
def denied(r):
    return r[0] in (401, 403) or (isinstance(r[1], dict) and r[1].get("code") in ("42501","PGRST202","PGRST205"))
def msg(r):
    return r[1].get("message", "") if isinstance(r[1],dict) else str(r[1])
now = lambda d=0: (datetime.now(timezone.utc) + timedelta(seconds=d)).isoformat()

def order(uid, oid, side="buy", amount=25, price=0.5, quote_at=None, all_=False, market=MARKET, token=None, key=SERVICE):
    return call("POST", "/rest/v1/rpc/apply_practice_order", token=token, key=key, body={
        "p_user_id": uid, "p_order_id": oid, "p_market_id": market, "p_mint": MINT, "p_symbol": "TEST", "p_side": side,
        "p_amount": amount, "p_all": all_, "p_price_usd": price, "p_price_sol": 0.0025, "p_quote_at": quote_at or now()})

def gate(on=None):
    """Reads (and optionally sets) the staged members-only switch with the trusted server role."""
    if on is not None:
        r = call("PATCH", "/rest/v1/access_gate?id=eq.true", key=SERVICE, body={"members_only": on, "updated_at": now()}); assert r[0] < 300
    return call("GET", "/rest/v1/access_gate?select=members_only", key=SERVICE)[1][0]["members_only"]
gate_before = gate()
def billing_mode(mode=None):
    if mode is not None:
        r = call("PATCH", "/rest/v1/access_gate?id=eq.true", key=SERVICE, body={"billing_mode": mode})
        assert r[0] < 300
    r = call("GET", "/rest/v1/access_gate?select=billing_mode", key=SERVICE)
    assert r[0] < 300
    return r[1][0]["billing_mode"]
mode_before = billing_mode()
if mode_before not in ("disabled", "test"):
    sys.exit("Refusing to run where live billing or worker credentials are present.")

# Fresh project only. Do not race active Stripe/worker tests or use a prepopulated QA database.
if admin_users() or any(count_rows(t) for t in ("memberships","practice_fills","practice_accounts","practice_positions","practice_ledgers","paper_accounts")):
    sys.exit("Refusing to run: QA project already has accounts/fixtures. Run DB harness before Stripe tests.")
if ok_rows("/rest/v1/markets?select=id") or ok_rows("/rest/v1/reference_prices?select=pair") or ok_rows("/rest/v1/worker_status?select=id"):
    sys.exit("Refusing to run: QA project already has market/worker fixtures.")
password = secrets.token_urlsafe(24)
users, tag = {}, secrets.token_hex(4)
fixture_seeded = False
try:
    gate(True)
    r = call("POST", "/rest/v1/markets", key=SERVICE, body={"id":MARKET,"chain":"solana","kind":"amm","address":POOL,"mint":MINT,"venue":"qa","quote_ccy":"SOL","symbol":"QA_ONLY_SYNTHETIC","status":"active","stage":"migrated","trade_feed":"unavailable"})
    if not 200 <= r[0] < 300: raise RuntimeError("QA-only fixture market insert failed")
    fixture_seeded = True
    for name in "abc":
        email = f"rules-test-{tag}-{name}@example.com"
        s, u = call("POST", "/auth/v1/admin/users", key=SERVICE, body={"email": email, "password": password, "email_confirm": True})
        assert s < 300
        uid = str(uuid.UUID(u["id"]))
        users[name] = {"id":uid, "token":""}
        s, t = call("POST", "/auth/v1/token?grant_type=password", body={"email": email, "password": password})
        assert s < 300
        users[name]["token"] = t["access_token"]
    A, B, C = users["a"], users["b"], users["c"]
    # A: active member. B: signed in, never subscribed. C: marked active but the paid period has ended.
    r = call("POST", "/rest/v1/memberships", key=SERVICE, body=[
        {"mode": "test", "user_id": A["id"], "stripe_customer_id": f"cus_test_{tag}_a", "stripe_subscription_id": f"sub_test_{tag}_a", "synced_at": now(), "status": "active", "currency": "gbp", "current_period_end": now(20 * 86400)},
        {"mode": "test", "user_id": C["id"], "stripe_customer_id": f"cus_test_{tag}_c", "stripe_subscription_id": f"sub_test_{tag}_c", "synced_at": now(), "status": "active", "currency": "usd", "current_period_end": now(-60)}])
    assert r[0] < 300
    set_membership = lambda u, **f: call("PATCH", f"/rest/v1/memberships?mode=eq.test&user_id=eq.{u['id']}", key=SERVICE, body=f)

    gate(True)  # every check below, until the staged section, is the final members-only state
    print("-- billing mode isolation (local disposable users only)")
    billing_mode("disabled")
    check("disabled refuses active test membership", "membership required" in msg(order(A["id"], f"disabled-{tag}-0001")))
    for who, tok in (("visitor", None), ("member", A["token"])):
        r = call("GET", "/rest/v1/access_gate?select=billing_mode", token=tok)
        check(f"{who} cannot read the billing mode", denied(r) or r[1] == [], r)
        r = call("PATCH", "/rest/v1/access_gate?id=eq.true", token=tok, body={"billing_mode": "live"}, prefer="return=representation")
        check(f"{who} cannot switch billing mode", (denied(r) or r[1] == []) and billing_mode() == "disabled", r)
        check(f"{who} cannot call the private mode function", denied(call("POST", "/rest/v1/rpc/billing_mode", token=tok, body={})))
    # A second, independent synthetic live record for the same user, never sent to Stripe.
    r = call("POST", "/rest/v1/memberships", key=SERVICE, body={"mode": "live", "user_id": A["id"],
        "stripe_customer_id": f"cus_live_{tag}_a", "stripe_subscription_id": f"sub_live_{tag}_a", "synced_at": now(),
        "status": "canceled", "currency": "gbp", "current_period_end": now(86400)})
    assert r[0] < 300
    billing_mode("live")
    check("active test row cannot unlock live while live row is canceled",
          "membership required" in msg(order(A["id"], f"test-not-live-{tag}")))
    r = call("PATCH", f"/rest/v1/memberships?mode=eq.live&user_id=eq.{A['id']}", key=SERVICE,
             body={"status": "active", "synced_at": now()})
    assert r[0] < 300
    r = set_membership(A, status="canceled"); assert r[0] < 300
    billing_mode("test")
    check("active live row cannot unlock test while test row is canceled",
          "membership required" in msg(order(A["id"], f"live-not-test-{tag}")))
    r = call("DELETE", f"/rest/v1/memberships?mode=eq.live&user_id=eq.{A['id']}", key=SERVICE)
    assert r[0] < 300
    r = set_membership(A, status="active", synced_at=now()); assert r[0] < 300
    print("-- direct calls that bypass the app")
    check("visitor cannot call the order function", denied(order(A["id"], "bypass-anon-1", key=ANON)))
    check("member cannot call the order function directly (own id, own price)", denied(order(A["id"], "bypass-self-1", token=A["token"], key=ANON, price=0.0000001)))
    check("non-member cannot call the order function directly", denied(order(B["id"], "bypass-self-2", token=B["token"], key=ANON)))
    for who, tok in (("visitor", None), ("non-member", B["token"]), ("member", A["token"])):
        r = call("POST", "/rest/v1/rpc/save_practice_ledger", token=tok, body={"p_account": {"version": 1, "cashUsd": 1e9}, "p_expected_revision": 0})
        check(f"{who} cannot use the retired whole-ledger save", denied(r), r)
    check("retired ledger store stayed empty", count_rows("practice_ledgers") == 0)
    check("service role too cannot call retired ledger save", denied(call("POST","/rest/v1/rpc/save_practice_ledger",key=SERVICE,body={"p_account":{"version":1},"p_expected_revision":0})))
    for table, row in (("practice_accounts", {"user_id": A["id"], "cash_cents": 99999999}),
                       ("practice_fills", {"user_id": A["id"], "id": "forged-fill-1", "market_id": MARKET, "mint": MINT, "side": "sell", "quote_at": now(),
                                           "qty": 1, "price_usd": 1, "notional_cents": 1, "fee_cents": 0, "revision": 1}),
                       ("memberships", {"mode": "test", "user_id": B["id"], "stripe_customer_id": "cus_forged", "stripe_subscription_id": "sub_forged", "status": "active",
                                        "current_period_end": now(86400)})):
        r = call("POST", f"/rest/v1/{table}", token=(B if table == "memberships" else A)["token"], body=row)
        check(f"signed-in user cannot write {table} directly", denied(r), r)
    r = call("PATCH", f"/rest/v1/memberships?mode=eq.test&user_id=eq.{C['id']}", token=C["token"], body={"current_period_end": now(86400)}, prefer="return=representation")
    check("lapsed user cannot extend their own membership", denied(r) or r[1] == [], r)

    print("-- non-members get no app data")
    for who, u in (("non-member", B), ("lapsed member", C)):
        check(f"{who} reads no markets", call("GET", "/rest/v1/markets?select=id", token=u["token"])[1] == [])
        check(f"{who} reads no reference prices, settings or worker status", all(
            call("GET", f"/rest/v1/{t}?select=*", token=u["token"])[1] == [] for t in ("reference_prices", "app_config", "worker_status")))
        check(f"{who} gets no market service address", call("POST", "/rest/v1/rpc/worker_service_status", token=u["token"], body={})[1] == [])
        r = call("POST", "/rest/v1/rpc/place_market_order", token=u["token"], body={"p_market_id": "pump-nova-7f2a", "p_side": "buy", "p_amount": 10,
            "p_slippage_bps": 100, "p_expected_price_usd": 1, "p_idempotency_key": f"legacy-{tag}-{who[:3]}"})
        check(f"{who} cannot place a legacy paper order", "membership required" in msg(r), r)
        r = call("POST", "/rest/v1/rpc/reset_paper_account", token=u["token"], body={})
        check(f"{who} cannot reset the legacy paper account", "membership required" in msg(r), r)
        r = order(u["id"], f"svc-{tag}-{who[:3]}x")
        check(f"server order for a {who} is refused", "membership required" in msg(r), r)
    check("visitor reads no markets or service address", call("GET", "/rest/v1/markets?select=id")[1] == [] and
          call("POST", "/rest/v1/rpc/worker_service_status", body={})[1] == [])
    seeded = len(ok_rows("/rest/v1/markets?select=id&chain=eq.solana"))
    check("active member reads markets", len(call("GET", "/rest/v1/markets?select=id", token=A["token"])[1]) == seeded > 0, seeded)
    r = call("POST", "/rest/v1/rpc/place_market_order", token=A["token"], body={"p_market_id": "no-such-market", "p_side": "buy", "p_amount": 10,
        "p_slippage_bps": 100, "p_expected_price_usd": 1, "p_idempotency_key": f"legacy-{tag}-mem"})
    check("legacy order checks are unchanged for a member (reaches market validation)", "unknown market" in msg(r), r)

    print("-- server-side money movement")
    r = order(A["id"], f"buy-{tag}-0001")
    f = r[1]["fill"] if r[0] == 200 else {}
    check("member buy of $25.00 at $0.50: 1% fee, 49.5 tokens", r[0] == 200 and not r[1]["duplicate"] and f.get("fee_cents") == 25 and
          f.get("notional_cents") == 2475 and abs(float(f.get("qty", 0)) - 49.5) < 1e-9, r)
    def acct(u):
        row = ok_rows(f"/rest/v1/practice_accounts?select=cash_cents,fees_cents,realized_cents,revision&user_id=eq.{u['id']}")[0]
        return "|".join(str(row[k]) for k in ("cash_cents","fees_cents","realized_cents","revision"))
    check("cash moved exactly once", acct(A) == "997500|25|0|1", acct(A))
    r = order(A["id"], f"buy-{tag}-0001", price=0.01, amount=500)
    check("repeating an order id returns the first fill and moves nothing", r[0] == 200 and r[1]["duplicate"] and float(r[1]["fill"]["price_usd"]) == 0.5 and acct(A) == "997500|25|0|1", r)
    r = order(A["id"], f"buy-{tag}-0001", side="sell")
    check("an order id cannot be reused for a different trade", "Duplicate trade identifier" in msg(r), r)
    for name, kw in (("45+ seconds old", {"quote_at": now(-46)}), ("from the future", {"quote_at": now(30)}), ("zero", {"price": 0}), ("absurdly high", {"price": 2_000_000})):
        r = order(A["id"], f"bad-{tag}-{name[:4].strip().replace('+','x').replace(' ','x')}", **kw)
        check(f"a price that is {name} is refused", "Waiting for a current practice price" in msg(r), r)
    check("a non-exact market id is refused", "valid amount" in msg(order(A["id"], f"bad-{tag}-mkt1", market="solana:symbol:TEST")))
    check("buying more than the cash balance is refused", "Not enough virtual cash" in msg(order(A["id"], f"bad-{tag}-cash", amount=999_999)))
    check("selling more than is held is refused", "Not enough virtual tokens" in msg(order(A["id"], f"bad-{tag}-sell", side="sell", amount=1000)))
    check("refused orders moved nothing", acct(A) == "997500|25|0|1", acct(A))
    with ThreadPoolExecutor(8) as pool:
        rs = list(pool.map(lambda i: order(A["id"], f"par-{tag}-{i:04d}", amount=10), range(8)))
    check("8 orders at once all fill, serialised: cash and revision exact", all(x[0] == 200 for x in rs) and acct(A) == "989500|105|0|9" and
          sorted(x[1]["revision"] for x in rs) == list(range(2, 10)), acct(A))
    r = order(A["id"], f"sell-{tag}-all1", side="sell", amount=1, price=1.0, all_=True)
    held = 49.5 + 8 * 19.8
    total = round(held * 100); fee = round(total * 0.01); net = total - fee; basis = 2500 + 8 * 1000
    check("sell all at $1.00: proceeds, fee and realised P&L exact, position closed", r[0] == 200 and r[1]["fill"]["notional_cents"] == total and
          r[1]["fill"]["fee_cents"] == fee and r[1]["fill"]["realized_cents"] == net - basis and
          acct(A) == f"{989500 + net}|{105 + fee}|{net - basis}|10" and count_rows("practice_positions",f"user_id=eq.{A['id']}") == 0, (r, acct(A)))

    print("-- two accounts stay separate")
    mine = call("GET", "/rest/v1/practice_fills?select=user_id", token=A["token"])[1]
    check("member sees only their own fills", len(mine) == 10 and all(x["user_id"] == A["id"] for x in mine), len(mine))
    for t in ("practice_fills", "practice_accounts", "practice_positions", "memberships", "paper_accounts"):
        projection = "user_id,mode,status,currency,current_period_end,cancel_at_period_end,synced_at" if t == "memberships" else "*"
        other = call("GET", f"/rest/v1/{t}?select={projection}&user_id=eq.{A['id']}", token=B["token"])
        check(f"another signed-in user reads none of the member's {t}", other[0] == 200 and other[1] == [])
    own_m = call("GET", f"/rest/v1/memberships?select=mode,status,currency&user_id=eq.{A['id']}",token=A["token"])
    check("member can read only own allowed membership fields",own_m[0]==200 and len(own_m[1])==1 and own_m[1][0]["mode"]=="test")
    check("Stripe customer/subscription IDs not exposed to member",denied(call("GET","/rest/v1/memberships?select=stripe_customer_id,stripe_subscription_id",token=A["token"])))
    check("visitor reads no practice data", call("GET", "/rest/v1/practice_fills?select=id")[1] in ([],) or denied(call("GET", "/rest/v1/practice_fills?select=id")))
    check("stripe event log is unreadable to users", denied(call("GET", "/rest/v1/stripe_events?select=id", token=A["token"])) or
          call("GET", "/rest/v1/stripe_events?select=id", token=A["token"])[1] == [])

    print("-- membership sync ordering")
    t1, t0 = now(), now(-60)
    q = lambda iso: f"/rest/v1/memberships?mode=eq.test&user_id=eq.{A['id']}&or=" + urllib.parse.quote(f'(synced_at.is.null,synced_at.lte."{iso}")', safe="(),.")
    r1 = call("PATCH", q(t1), key=SERVICE, body={"synced_at": t1, "status": "active"}, prefer="return=representation")
    r0 = call("PATCH", q(t0), key=SERVICE, body={"synced_at": t0, "status": "canceled"}, prefer="return=representation")
    check("a newer Stripe reading is stored", r1[0] == 200 and len(r1[1]) == 1, r1)
    check("an older reading arriving late cannot overwrite it", r0[0] == 200 and r0[1] == [] and ok_rows(f"/rest/v1/memberships?select=status&mode=eq.test&user_id=eq.{A['id']}")[0]["status"] == "active", r0)

    print("-- checkout concurrency")
    tokens = [str(uuid.uuid4()) for _ in range(8)]
    def acquire(t): return call("POST", "/rest/v1/rpc/acquire_membership_checkout", key=SERVICE, body={"p_user_id": A["id"], "p_token": t})
    with ThreadPoolExecutor(8) as pool: locks = list(pool.map(acquire, tokens))
    check("only one of eight concurrent checkout attempts acquires the account lock", sum(r[1] is True for r in locks) == 1, locks)
    winner = tokens[next(i for i,r in enumerate(locks) if r[1] is True)]
    call("POST", "/rest/v1/rpc/release_membership_checkout", key=SERVICE, body={"p_user_id": A["id"], "p_token": str(uuid.uuid4())})
    check("wrong token cannot release another request's checkout lock", acquire(str(uuid.uuid4()))[1] is False)
    call("POST", "/rest/v1/rpc/release_membership_checkout", key=SERVICE, body={"p_user_id": A["id"], "p_token": winner})
    check("owner token releases checkout lock", acquire(str(uuid.uuid4()))[1] is True)
    check("member cannot acquire checkout locks directly", denied(call("POST", "/rest/v1/rpc/acquire_membership_checkout", token=A["token"], body={"p_user_id": A["id"], "p_token": str(uuid.uuid4())})))
    set_membership(A, synced_at=now(-301))
    check("stale confirmation refuses access even while status is active", call("GET", "/rest/v1/markets?select=id", token=A["token"])[1] == [] and "membership required" in msg(order(A["id"], f"stale-{tag}-0001")))
    set_membership(A, synced_at=now())

    print("-- membership ends")
    set_membership(A, status="canceled")
    check("cancelled member reads no markets", call("GET", "/rest/v1/markets?select=id", token=A["token"])[1] == [])
    check("cancelled member's server order is refused", "membership required" in msg(order(A["id"], f"late-{tag}-0001")))
    check("cancelled member keeps their own history and balance, unchanged",
          len(call("GET", "/rest/v1/practice_fills?select=id", token=A["token"])[1]) == 10 and acct(A).endswith("|10"))
    set_membership(A, status="past_due", current_period_end=now(20 * 86400))
    check("failed payment (past due) is refused even inside the period", "membership required" in msg(order(A["id"], f"late-{tag}-0002")))

    print("-- staged switch (A is past due here, B never subscribed)")
    legacy = lambda u: call("POST", "/rest/v1/rpc/place_market_order", token=u["token"], body={"p_market_id": "no-such-market", "p_side": "buy", "p_amount": 10,
        "p_slippage_bps": 100, "p_expected_price_usd": 1, "p_idempotency_key": f"gate-{secrets.token_hex(6)}"})
    for who, tok in (("visitor", None), ("non-member", B["token"])):
        r = call("GET", "/rest/v1/access_gate?select=members_only", token=tok)
        check(f"{who} cannot read the switch", denied(r) or r[1] == [], r)
        r = call("PATCH", "/rest/v1/access_gate?id=eq.true", token=tok, body={"members_only": False}, prefer="return=representation")
        check(f"{who} cannot change the switch", (denied(r) or r[1] == []) and gate() is True, r)
        check(f"{who} cannot call the switch's internal checks", denied(call("POST", "/rest/v1/rpc/members_only_enforced", token=tok, body={})) and
              denied(call("POST", "/rest/v1/rpc/legacy_order_allowed", token=tok, body={"_uid": A["id"]})))
    check("switch on: non-member's legacy order is refused for membership", "membership required" in msg(legacy(B)))
    gate(False)
    check("switch off: visitor reads the market list as the published site does", len(call("GET", "/rest/v1/markets?select=id")[1]) == seeded)
    r = call("POST", "/rest/v1/rpc/worker_service_status", body={})
    check("switch off: visitor can ask for the market service address", r[0] == 200 and isinstance(r[1], list), r)
    r = legacy(B)
    check("switch off: legacy order is no longer refused for membership", "membership required" not in msg(r) and not denied(r), r)
    check("switch off: account practice order still needs membership", "membership required" in msg(order(B["id"], f"gate-{tag}-0001")) and
          "membership required" in msg(order(A["id"], f"gate-{tag}-0002")))
    check("switch off: visitor still cannot call the account order function", denied(order(A["id"], f"gate-{tag}-0003", key=ANON)))
    check("switch off: visitor still reads no practice or membership rows",
          all(call("GET", f"/rest/v1/{t}?select=user_id")[1] == [] or denied(call("GET", f"/rest/v1/{t}?select=user_id")) for t in ("practice_accounts", "practice_fills", "memberships")))
    gate(True)
    check("switch back on: visitor reads no markets or service address again", call("GET", "/rest/v1/markets?select=id")[1] == [] and
          call("POST", "/rest/v1/rpc/worker_service_status", body={})[1] == [])
    check("switch back on: non-member's legacy order is refused again", "membership required" in msg(legacy(B)))
finally:
    # Always try to restore switches before removing only this run's disposable test rows.
    cleanup_ok = True
    try:
        billing_mode(mode_before)
        gate(gate_before)
    except Exception:
        cleanup_ok = False
        print("FAIL restore QA switches", flush=True)
    ids = ",".join(u["id"] for u in users.values())
    if ids:
        tables = ("practice_fills", "practice_positions", "practice_accounts", "practice_ledgers", "memberships", "paper_ledger", "paper_fills",
                  "paper_orders", "paper_positions", "paper_accounts", "user_settings", "watchlist")
        for t in tables:
            try:
                r=call("DELETE",f"/rest/v1/{t}?user_id=in.({ids})",key=SERVICE)
                cleanup_ok &= 200<=r[0]<300
            except Exception: cleanup_ok=False
        for u in users.values():
            try:
                r=call("DELETE",f"/auth/v1/admin/users/{u['id']}",key=SERVICE)
                cleanup_ok &= 200<=r[0]<300
            except Exception: cleanup_ok=False
        try:
            check("all synthetic user rows removed", all(count_rows(t,f"user_id=in.({ids})")==0 for t in tables))
            check("all synthetic Auth accounts removed", not any(str(u.get("id")) in ids.split(",") for u in admin_users()))
        except Exception: cleanup_ok=False
    if fixture_seeded:
        try:
            r=call("DELETE",f"/rest/v1/markets?id=eq.{MARKET}",key=SERVICE)
            cleanup_ok &= 200<=r[0]<300
            check("only this run's test market removed", not ok_rows(f"/rest/v1/markets?select=id&id=eq.{MARKET}"))
        except Exception: cleanup_ok=False
    check("cleanup and switch restore successful", cleanup_ok)
    if not cleanup_ok: print("QA cleanup incomplete: review isolated project only before proceeding.", flush=True)

print(f"\n{sum(results)}/{len(results)} checks passed", flush=True)
sys.exit(0 if results and all(results) else 1)
