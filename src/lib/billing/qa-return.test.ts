import { describe,it,expect } from "vitest";
import { QA_LOCAL_ORIGIN,QA_PROJECT,qaLocalReturnAllowed } from "./qa-return.server";
const env={SUPABASE_URL:QA_PROJECT,BONDFIRE_QA_CONFIRM:"kjzmiuhukwbnehpkazfj",RUN_STRIPE_COMPLETED_QA:"1",STRIPE_TEST_SECRET_KEY:"rk_test_fixture"};
describe("QA branch localhost sandbox return guard",()=>{
 it("allows only exact disposable test backend and loopback origin",()=>{
  expect(qaLocalReturnAllowed("test",QA_LOCAL_ORIGIN,env)).toBe(true);
  expect(qaLocalReturnAllowed("test",QA_LOCAL_ORIGIN,{...env,STRIPE_TEST_SECRET_KEY:"sk_test_fixture"})).toBe(true);
  for(const o of ["http://127.0.0.1:18182.evil.example","http://localhost:18182","http://127.0.0.1:18183","https://bondfirecrypto.com",QA_LOCAL_ORIGIN+"/"])
    expect(qaLocalReturnAllowed("test",o,env)).toBe(false);
  for(const m of [null,"live","disabled"])expect(qaLocalReturnAllowed(m,QA_LOCAL_ORIGIN,env)).toBe(false);
  for(const over of [{SUPABASE_URL:"https://example.invalid"},{BONDFIRE_QA_CONFIRM:""},{RUN_STRIPE_COMPLETED_QA:"0"},{STRIPE_TEST_SECRET_KEY:"rk_live_fixture"},{STRIPE_LIVE_SECRET_KEY:"present"},{MARKET_ACCESS_TOKEN_SECRET:"present"}])
    expect(qaLocalReturnAllowed("test",QA_LOCAL_ORIGIN,{...env,...over})).toBe(false);
 });
});
