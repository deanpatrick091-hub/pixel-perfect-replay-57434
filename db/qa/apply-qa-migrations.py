#!/usr/bin/env python3
"""Perform one exact reviewed migration request to the one disposable QA project.
No remote config override, no retry or response logging, no other permissions needed.
"""
import hashlib,json,os,sys,urllib.error,urllib.request
from pathlib import Path
REF="kjzmiuhukwbnehpkazfj"
SHA="03c8da2a76f84d2686952a1fffef9492b887d6bda4f4a2e4cc2c495b351761c5"
if os.environ.get("BONDFIRE_QA_CONFIRM")!=REF or os.environ.get("SUPABASE_URL")!="https://"+REF+".supabase.co":
    sys.exit("Refusing: exact isolated project URL + confirmation required")
if os.environ.get("BONDFIRE_QA_EXPECTED_SHA")!=os.environ.get("GITHUB_SHA") or not os.environ.get("GITHUB_SHA"):
    sys.exit("Refusing: protected environment must authorize exact immutable GitHub SHA")
pat=os.environ.get("BONDFIRE_QA_MIGRATION_PAT","")
if not pat.startswith("sbp_fc"):
    sys.exit("Refusing: missing fine-grained project-scoped PAT. No legacy token.")
if any(os.environ.get(k) for k in ("STRIPE_LIVE_SECRET_KEY","STRIPE_LIVE_WEBHOOK_SECRET","MARKET_ACCESS_TOKEN_SECRET","SUPABASE_SERVICE_ROLE_KEY")):
    sys.exit("Refusing: migration step must not receive other runtime/production secrets.")
path=Path(__file__).with_name("supabase-qa-migrations.sql")
sql=path.read_bytes()
if hashlib.sha256(sql).hexdigest()!=SHA:
    sys.exit("Refusing: migration hash differs from independently tested input")
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None
opener=urllib.request.build_opener(NoRedirect)
req=urllib.request.Request("https://api.supabase.com/v1/projects/"+REF+"/database/query",method="POST",
    headers={"Authorization":"Bearer "+pat,"Content-Type":"application/json","Accept":"application/json"},
    data=json.dumps({"query":sql.decode("utf8"),"read_only":False}).encode())
try:
    with opener.open(req,timeout=120) as r:
        status=r.status
        # No body printed; follow-up test validates all postconditions through actual REST.
        if status!=201: sys.exit("Unexpected migration status "+str(status)+"; review QA DB, do not retry.")
        print("PASS exact guarded migration POST HTTP 201",flush=True)
except urllib.error.HTTPError as e:
    print("Migration request failed HTTP "+str(e.code)+"; review isolated project schema and permissions. No automatic retry.",file=sys.stderr)
    sys.exit(1)
except (urllib.error.URLError,TimeoutError,OSError):
    sys.exit("Migration result uncertain; review QA project before retrying. No automatic retry.")
