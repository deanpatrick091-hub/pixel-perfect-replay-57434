ALTER TABLE public.access_gate ADD COLUMN billing_mode text NOT NULL DEFAULT 'disabled' CHECK (billing_mode IN ('disabled','test','live'));

-- Existing rows were all created with test keys: they are explicitly test. New rows must name their mode.
ALTER TABLE public.memberships ADD COLUMN mode text NOT NULL DEFAULT 'test' CHECK (mode IN ('test','live'));
UPDATE public.memberships SET mode = 'test' WHERE mode IS DISTINCT FROM 'test';
ALTER TABLE public.memberships ALTER COLUMN mode DROP DEFAULT;
ALTER TABLE public.memberships DROP CONSTRAINT memberships_pkey, ADD PRIMARY KEY (mode, user_id);
CREATE INDEX memberships_user_id_idx ON public.memberships (user_id);
GRANT SELECT (mode) ON public.memberships TO authenticated;

ALTER TABLE public.stripe_events ADD COLUMN mode text NOT NULL DEFAULT 'test' CHECK (mode IN ('test','live'));
UPDATE public.stripe_events SET mode = 'test' WHERE mode IS DISTINCT FROM 'test';
ALTER TABLE public.stripe_events ALTER COLUMN mode DROP DEFAULT;
ALTER TABLE public.stripe_events DROP CONSTRAINT stripe_events_pkey, ADD PRIMARY KEY (mode, id);

-- The trusted billing mode. A missing row counts as disabled. Only the service role may read it.
CREATE FUNCTION public.billing_mode() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $fn$
  SELECT COALESCE((SELECT g.billing_mode FROM public.access_gate g WHERE g.id), 'disabled');
$fn$;
REVOKE ALL ON FUNCTION public.billing_mode() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.billing_mode() TO service_role;

-- 0008's rule, plus: the row's mode must be the trusted mode. Disabled matches no row.
CREATE OR REPLACE FUNCTION public.has_active_membership(_uid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT _uid IS NOT NULL AND EXISTS(SELECT 1 FROM public.memberships m WHERE m.user_id=_uid AND m.mode=public.billing_mode() AND m.status='active' AND m.stripe_subscription_id IS NOT NULL AND m.current_period_end>now() AND m.synced_at>now()-interval '5 minutes');
$$;

CREATE OR REPLACE FUNCTION public.acquire_membership_checkout(p_user_id uuid, p_token uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 UPDATE public.memberships SET checkout_lock_token=p_token, checkout_lock_until=now()+interval '90 seconds'
 WHERE user_id=p_user_id AND mode=public.billing_mode() AND (checkout_lock_until IS NULL OR checkout_lock_until<now());
 RETURN FOUND;
END $$;
CREATE OR REPLACE FUNCTION public.release_membership_checkout(p_user_id uuid, p_token uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=public AS $$
 UPDATE public.memberships SET checkout_lock_token=NULL, checkout_lock_until=NULL WHERE user_id=p_user_id AND mode=public.billing_mode() AND checkout_lock_token=p_token;
$$;