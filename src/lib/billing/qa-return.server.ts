/** QA-only branch helper. DO NOT MERGE this sandbox localhost exception into production.
 * The trusted server DB mode, exact new QA backend and explicit test runner state all have to match.
 */
export const QA_PROJECT = "https://kjzmiuhukwbnehpkazfj.supabase.co";
export const QA_LOCAL_ORIGIN = "http://127.0.0.1:18182";
export function qaLocalReturnAllowed(mode: string|null, origin: string, env: Record<string,string|undefined>): boolean {
 return mode==="test" && origin===QA_LOCAL_ORIGIN && env["SUPABASE_URL"]===QA_PROJECT &&
  env["BONDFIRE_QA_CONFIRM"]==="kjzmiuhukwbnehpkazfj" && env["RUN_STRIPE_COMPLETED_QA"]==="1" &&
  /^(?:rk|sk)_test_[A-Za-z0-9]+$/.test(env["STRIPE_TEST_SECRET_KEY"]??"") &&
  !env["STRIPE_LIVE_SECRET_KEY"] && !env["STRIPE_LIVE_WEBHOOK_SECRET"] && !env["MARKET_ACCESS_TOKEN_SECRET"];
}
