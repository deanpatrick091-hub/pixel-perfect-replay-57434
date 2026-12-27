-- Retire the arbitrary-JSON ledger save: no client may call it.
REVOKE ALL ON FUNCTION public.save_practice_ledger(jsonb, integer) FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.save_practice_ledger(jsonb, integer) IS 'DEPRECATED: replaced by apply_practice_order';
COMMENT ON TABLE public.practice_ledgers IS 'DEPRECATED: replaced by practice_accounts, practice_positions and practice_fills';

-- Account-scoped practice ledger. Amounts are integer cents; owners read, only apply_practice_order writes.
CREATE TABLE public.practice_accounts (
  user_id uuid PRIMARY KEY,
  cash_cents bigint NOT NULL DEFAULT 1000000 CHECK (cash_cents >= 0),
  realized_cents bigint NOT NULL DEFAULT 0,
  fees_cents bigint NOT NULL DEFAULT 0 CHECK (fees_cents >= 0),
  revision integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.practice_accounts TO authenticated;
GRANT ALL ON public.practice_accounts TO service_role;
ALTER TABLE public.practice_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own practice account" ON public.practice_accounts FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE TABLE public.practice_positions (
  user_id uuid NOT NULL,
  mint text NOT NULL,
  symbol text,
  market_id text NOT NULL,
  qty numeric NOT NULL CHECK (qty > 0),
  cost_cents bigint NOT NULL CHECK (cost_cents >= 0),
  last_fill_usd numeric NOT NULL CHECK (last_fill_usd > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, mint)
);
GRANT SELECT ON public.practice_positions TO authenticated;
GRANT ALL ON public.practice_positions TO service_role;
ALTER TABLE public.practice_positions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own practice positions" ON public.practice_positions FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE TABLE public.practice_fills (
  user_id uuid NOT NULL,
  id text NOT NULL,
  market_id text NOT NULL,
  mint text NOT NULL,
  symbol text,
  side text NOT NULL CHECK (side IN ('buy','sell')),
  filled_at timestamptz NOT NULL DEFAULT now(),
  quote_at timestamptz NOT NULL,
  qty numeric NOT NULL CHECK (qty > 0),
  price_usd numeric NOT NULL CHECK (price_usd > 0),
  price_sol numeric,
  notional_cents bigint NOT NULL,
  fee_cents bigint NOT NULL,
  realized_cents bigint,
  revision integer NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX practice_fills_user_time ON public.practice_fills (user_id, filled_at DESC);
GRANT SELECT ON public.practice_fills TO authenticated;
GRANT ALL ON public.practice_fills TO service_role;
ALTER TABLE public.practice_fills ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own practice fills" ON public.practice_fills FOR SELECT TO authenticated USING (auth.uid() = user_id);

-- The only way practice money moves. Called by the server with the verified user id and a price the
-- server fetched itself for the exact market; never callable by a signed-in user or visitor.
CREATE OR REPLACE FUNCTION public.apply_practice_order(
  p_user_id uuid, p_order_id text, p_market_id text, p_mint text, p_symbol text, p_side text,
  p_amount numeric, p_all boolean, p_price_usd numeric, p_price_sol numeric, p_quote_at timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE
  v_acct practice_accounts%ROWTYPE;
  v_prev practice_fills%ROWTYPE;
  v_pos practice_positions%ROWTYPE;
  v_has_pos boolean;
  v_total bigint; v_fee bigint; v_notional bigint; v_net bigint; v_basis bigint; v_realized bigint;
  v_qty numeric; v_rev integer; v_fill practice_fills%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  IF NOT public.has_active_membership(p_user_id) THEN RAISE EXCEPTION 'membership required' USING ERRCODE = '42501'; END IF;
  IF p_order_id IS NULL OR p_order_id !~ '^[A-Za-z0-9_-]{8,120}$' OR p_side IS NULL OR p_side NOT IN ('buy','sell')
     OR p_market_id IS NULL OR p_market_id !~ '^solana:(curve|pool):[1-9A-HJ-NP-Za-km-z]{32,44}$'
     OR p_mint IS NULL OR p_mint !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
     OR p_amount IS NULL OR p_amount = 'NaN'::numeric OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Enter a valid amount.';
  END IF;
  IF p_price_usd IS NULL OR p_price_usd = 'NaN'::numeric OR p_price_usd <= 0 OR p_price_usd > 1000000
     OR (p_price_sol IS NOT NULL AND (p_price_sol = 'NaN'::numeric OR p_price_sol <= 0))
     OR p_quote_at IS NULL OR p_quote_at > now() + interval '5 seconds' OR p_quote_at <= now() - interval '45 seconds' THEN
    RAISE EXCEPTION 'Waiting for a current practice price.';
  END IF;

  INSERT INTO practice_accounts (user_id) VALUES (p_user_id) ON CONFLICT (user_id) DO NOTHING;
  -- Serialise all of this user's practice orders.
  SELECT * INTO v_acct FROM practice_accounts WHERE user_id = p_user_id FOR UPDATE;

  SELECT * INTO v_prev FROM practice_fills WHERE user_id = p_user_id AND id = p_order_id;
  IF FOUND THEN
    IF v_prev.market_id <> p_market_id OR v_prev.side <> p_side OR v_prev.mint <> p_mint THEN
      RAISE EXCEPTION 'Duplicate trade identifier.';
    END IF;
    RETURN jsonb_build_object('duplicate', true, 'revision', v_acct.revision, 'fill', to_jsonb(v_prev));
  END IF;
  IF (SELECT count(*) FROM practice_fills WHERE user_id = p_user_id) >= 5000 THEN
    RAISE EXCEPTION 'This practice account has reached its trade-history limit.';
  END IF;

  SELECT * INTO v_pos FROM practice_positions WHERE user_id = p_user_id AND mint = p_mint FOR UPDATE;
  v_has_pos := FOUND;
  v_rev := v_acct.revision + 1;

  IF p_side = 'buy' THEN
    v_total := round(p_amount * 100);
    IF p_amount > 1000000 OR v_total < 100 THEN RAISE EXCEPTION 'Minimum practice buy is $1.'; END IF;
    IF v_total > v_acct.cash_cents THEN RAISE EXCEPTION 'Not enough virtual cash.'; END IF;
    v_fee := round(v_total * 0.01);
    v_notional := v_total - v_fee;
    v_qty := (v_notional / 100.0) / p_price_usd;
    IF v_qty <= 0 THEN RAISE EXCEPTION 'This quote can’t be used.'; END IF;
    UPDATE practice_accounts SET cash_cents = cash_cents - v_total, fees_cents = fees_cents + v_fee,
      revision = v_rev, updated_at = now() WHERE user_id = p_user_id;
    INSERT INTO practice_positions (user_id, mint, symbol, market_id, qty, cost_cents, last_fill_usd)
    VALUES (p_user_id, p_mint, p_symbol, p_market_id, v_qty, v_total, p_price_usd)
    ON CONFLICT (user_id, mint) DO UPDATE SET qty = practice_positions.qty + EXCLUDED.qty,
      cost_cents = practice_positions.cost_cents + EXCLUDED.cost_cents, symbol = EXCLUDED.symbol,
      market_id = EXCLUDED.market_id, last_fill_usd = EXCLUDED.last_fill_usd, updated_at = now();
  ELSE
    IF NOT v_has_pos THEN RAISE EXCEPTION 'No virtual tokens to sell.'; END IF;
    v_qty := CASE WHEN p_all THEN v_pos.qty ELSE p_amount END;
    IF v_qty > v_pos.qty THEN RAISE EXCEPTION 'Not enough virtual tokens.'; END IF;
    IF v_qty * p_price_usd * 100 > 100000000 THEN RAISE EXCEPTION 'This sale is outside the practice limits.'; END IF;
    v_total := round(v_qty * p_price_usd * 100);
    IF v_total < 1 THEN RAISE EXCEPTION 'This sale is outside the practice limits.'; END IF;
    v_notional := v_total;
    v_fee := round(v_total * 0.01);
    v_basis := CASE WHEN v_qty = v_pos.qty THEN v_pos.cost_cents ELSE round(v_pos.cost_cents * (v_qty / v_pos.qty)) END;
    v_net := v_total - v_fee;
    v_realized := v_net - v_basis;
    UPDATE practice_accounts SET cash_cents = cash_cents + v_net, fees_cents = fees_cents + v_fee,
      realized_cents = realized_cents + v_realized, revision = v_rev, updated_at = now() WHERE user_id = p_user_id;
    IF v_qty = v_pos.qty THEN
      DELETE FROM practice_positions WHERE user_id = p_user_id AND mint = p_mint;
    ELSE
      UPDATE practice_positions SET qty = qty - v_qty, cost_cents = greatest(0, cost_cents - v_basis), symbol = p_symbol,
        market_id = p_market_id, last_fill_usd = p_price_usd, updated_at = now() WHERE user_id = p_user_id AND mint = p_mint;
    END IF;
  END IF;

  INSERT INTO practice_fills (user_id, id, market_id, mint, symbol, side, quote_at, qty, price_usd, price_sol,
    notional_cents, fee_cents, realized_cents, revision)
  VALUES (p_user_id, p_order_id, p_market_id, p_mint, p_symbol, p_side, p_quote_at, v_qty, p_price_usd, p_price_sol,
    v_notional, v_fee, v_realized, v_rev)
  RETURNING * INTO v_fill;
  RETURN jsonb_build_object('duplicate', false, 'revision', v_rev, 'fill', to_jsonb(v_fill));
END $fn$;
REVOKE ALL ON FUNCTION public.apply_practice_order(uuid, text, text, text, text, text, numeric, boolean, numeric, numeric, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_practice_order(uuid, text, text, text, text, text, numeric, boolean, numeric, numeric, timestamptz) TO service_role;

-- Stripe notifications: an event counts as handled only once processed_at is set, so a failure after
-- it was first recorded is retried rather than lost.
ALTER TABLE public.stripe_events ADD COLUMN processed_at timestamptz, ADD COLUMN last_error text;
UPDATE public.stripe_events SET processed_at = received_at WHERE processed_at IS NULL;

-- The market service address is for active members only.
CREATE OR REPLACE FUNCTION public.worker_service_status()
 RETURNS TABLE(id text, public_url text, status text, last_heartbeat_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT w.id::text, w.public_url::text, w.status::text, w.last_heartbeat_at
  FROM public.worker_status w WHERE public.is_active_member() ORDER BY w.last_heartbeat_at DESC NULLS LAST LIMIT 1
$function$;