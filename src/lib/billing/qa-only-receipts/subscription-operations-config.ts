import { TERMS_VERSION } from "./subscription-terms";
import type { BillingMode } from "./core";
type Env=Record<string,string|undefined>;
export function noticeTransportConfigured(mode: BillingMode, env: Env): boolean {
  const flag=mode==="live"?env["BILLING_NOTICE_TRANSPORT_VERSION"]:env["BILLING_TEST_NOTICE_TRANSPORT_VERSION"];
  return flag===TERMS_VERSION && !!env["LOVABLE_API_KEY"] && (mode==="live" || !!env["BILLING_TEST_NOTICE_RECIPIENT"]?.includes("@"));
}
