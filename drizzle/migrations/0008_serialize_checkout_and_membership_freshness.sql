ALTER TABLE public.memberships ADD COLUMN checkout_lock_token uuid, ADD COLUMN checkout_lock_until timestamptz;
CREATE OR REPLACE FUNCTION public.acquire_membership_checkout(p_user_id uuid, p_token uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 UPDATE public.memberships SET checkout_lock_token=p_token, checkout_lock_until=now()+interval '90 seconds'
 WHERE user_id=p_user_id AND (checkout_lock_until IS NULL OR checkout_lock_until<now());
 RETURN FOUND;
END $$;
CREATE OR REPLACE FUNCTION public.release_membership_checkout(p_user_id uuid, p_token uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=public AS $$
 UPDATE public.memberships SET checkout_lock_token=NULL, checkout_lock_until=NULL WHERE user_id=p_user_id AND checkout_lock_token=p_token;
$$;
REVOKE ALL ON FUNCTION public.acquire_membership_checkout(uuid,uuid),public.release_membership_checkout(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_membership_checkout(uuid,uuid),public.release_membership_checkout(uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.has_active_membership(_uid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT _uid IS NOT NULL AND EXISTS(SELECT 1 FROM public.memberships m WHERE m.user_id=_uid AND m.status='active' AND m.stripe_subscription_id IS NOT NULL AND m.current_period_end>now() AND m.synced_at>now()-interval '5 minutes');
$$;
REVOKE ALL ON FUNCTION public.save_practice_ledger(jsonb,integer) FROM service_role;