import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { placeAccountOrder } from "@/lib/practice/account.server";
import { PracticeOrderInput } from "@/lib/practice/order-input";


export const placePracticeOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => PracticeOrderInput.parse(d))
  .handler(async ({ data, context }) => {
    const verified = await context.supabase.auth.getUser();
    if (verified.error || verified.data.user?.id !== context.userId || !verified.data.user.email_confirmed_at) throw new Error("A verified signed-in account is required.");
    return placeAccountOrder(context.userId, data);
  });
