-- Membership checks used by the order functions and read rules.
CREATE OR REPLACE FUNCTION public.has_active_membership(_uid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $fn$
  SELECT _uid IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.user_id = _uid AND m.status = 'active' AND m.stripe_subscription_id IS NOT NULL AND m.current_period_end > now());
$fn$;
REVOKE ALL ON FUNCTION public.has_active_membership(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.has_active_membership(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.is_active_member() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $fn$
  SELECT public.has_active_membership(auth.uid());
$fn$;
REVOKE ALL ON FUNCTION public.is_active_member() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_member() TO anon, authenticated, service_role;

-- Market data is readable by active members only (added on top of the existing read rules).
CREATE POLICY "members only markets" ON public.markets AS RESTRICTIVE FOR SELECT TO anon, authenticated USING (public.is_active_member());
CREATE POLICY "members only reference prices" ON public.reference_prices AS RESTRICTIVE FOR SELECT TO anon, authenticated USING (public.is_active_member());
CREATE POLICY "members only config" ON public.app_config AS RESTRICTIVE FOR SELECT TO anon, authenticated USING (public.is_active_member());
CREATE POLICY "members only worker status" ON public.worker_status AS RESTRICTIVE FOR SELECT TO anon, authenticated USING (public.is_active_member());

-- Account-scoped practice ledger. Owners read their own row; writes go through save_practice_ledger only.
CREATE TABLE public.practice_ledgers (
  user_id uuid PRIMARY KEY,
  account jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT practice_ledgers_shape CHECK (jsonb_typeof(account) = 'object' AND account->>'version' = '1'),
  CONSTRAINT practice_ledgers_size CHECK (pg_column_size(account) <= 3000000)
);
GRANT SELECT ON public.practice_ledgers TO authenticated;
GRANT ALL ON public.practice_ledgers TO service_role;
ALTER TABLE public.practice_ledgers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own practice ledger" ON public.practice_ledgers FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.save_practice_ledger(p_account jsonb, p_expected_revision integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE v_uid uuid := auth.uid(); v_rev integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  IF NOT public.has_active_membership(v_uid) THEN RAISE EXCEPTION 'membership required' USING ERRCODE = '42501'; END IF;
  IF p_account IS NULL OR jsonb_typeof(p_account) <> 'object' OR p_account->>'version' <> '1' OR length(p_account::text) > 3000000 THEN
    RAISE EXCEPTION 'invalid ledger' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(p_expected_revision, 0) = 0 THEN
    INSERT INTO practice_ledgers (user_id, account) VALUES (v_uid, p_account)
    ON CONFLICT (user_id) DO NOTHING RETURNING revision INTO v_rev;
  ELSE
    UPDATE practice_ledgers SET account = p_account, revision = revision + 1, updated_at = now()
    WHERE user_id = v_uid AND revision = p_expected_revision RETURNING revision INTO v_rev;
  END IF;
  IF v_rev IS NULL THEN RAISE EXCEPTION 'ledger_conflict' USING ERRCODE = '40001'; END IF;
  RETURN v_rev;
END $fn$;
REVOKE ALL ON FUNCTION public.save_practice_ledger(jsonb, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_practice_ledger(jsonb, integer) TO authenticated, service_role;

-- Legacy order functions: same bodies, with a membership check added before anything is read or written.
CREATE OR REPLACE FUNCTION public.place_market_order(p_market_id text, p_side text, p_amount numeric, p_slippage_bps integer, p_expected_price_usd numeric, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_existing paper_orders%ROWTYPE;
  v_acct paper_accounts%ROWTYPE;
  v_mkt markets%ROWTYPE;
  v_pos paper_positions%ROWTYPE;
  v_cfg app_config%ROWTYPE;
  v_sol numeric; v_sol_at timestamptz;
  v_order_id uuid;
  v_reason text;
  v_fee numeric; v_in numeric; v_out numeric; v_k numeric;
  v_qty numeric; v_gross numeric; v_net numeric;
  v_exec numeric; v_spot numeric; v_impact numeric;
  v_avg numeric; v_realized numeric := null;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in'; END IF;
  IF NOT public.has_active_membership(v_uid) THEN RAISE EXCEPTION 'membership required' USING ERRCODE = '42501'; END IF;
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) < 8 OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'invalid idempotency key';
  END IF;
  IF p_side NOT IN ('buy','sell') THEN RAISE EXCEPTION 'invalid side'; END IF;
  IF p_slippage_bps IS NULL OR p_slippage_bps < 1 OR p_slippage_bps > 5000 THEN RAISE EXCEPTION 'slippage must be 0.01%%–50%%'; END IF;

  PERFORM ensure_paper_account(v_uid);
  -- Serialise all of this user's financial actions.
  SELECT * INTO v_acct FROM paper_accounts WHERE user_id = v_uid FOR UPDATE;

  SELECT * INTO v_existing FROM paper_orders WHERE user_id = v_uid AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object('order_id', v_existing.id, 'status', v_existing.status, 'reason', v_existing.reject_reason, 'duplicate', true);
  END IF;

  SELECT * INTO v_cfg FROM app_config WHERE id = 1;
  SELECT * INTO v_mkt FROM markets WHERE id = p_market_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown market'; END IF;

  SELECT price, updated_at INTO v_sol, v_sol_at FROM reference_prices WHERE pair = v_mkt.quote_ccy || '/USD';

  -- Validation → readable rejection
  IF p_amount IS NULL OR p_amount <= 0 THEN v_reason := 'Order size must be greater than zero.';
  ELSIF v_mkt.status <> 'active' THEN v_reason := 'This market has migrated or is retired. Open the destination market.';
  ELSIF v_mkt.trade_feed <> 'live' THEN v_reason := 'Live swaps unavailable for this market, so paper execution is disabled.';
  ELSIF v_mkt.reserve_quote IS NULL OR v_mkt.reserve_base IS NULL OR v_mkt.reserve_quote <= 0 OR v_mkt.reserve_base <= 0 THEN v_reason := 'Pool state unavailable; cannot quote.';
  ELSIF v_mkt.state_updated_at IS NULL OR v_mkt.state_updated_at < now() - make_interval(secs => v_cfg.quote_stale_seconds) THEN v_reason := 'Quote is stale: no fresh market state in the last ' || v_cfg.quote_stale_seconds || 's.';
  ELSIF v_sol IS NULL OR v_sol_at < now() - interval '5 minutes' THEN v_reason := v_mkt.quote_ccy || '/USD reference price is unavailable or stale.';
  ELSIF p_expected_price_usd IS NULL OR p_expected_price_usd <= 0 THEN v_reason := 'Missing quote preview price.';
  END IF;

  IF v_reason IS NULL THEN
    v_k := v_mkt.reserve_quote * v_mkt.reserve_base;
    v_spot := (v_mkt.reserve_quote / v_mkt.reserve_base) * v_sol;
    IF p_side = 'buy' THEN
      IF p_amount > v_acct.cash_usd - v_acct.reserved_cash_usd THEN
        v_reason := 'Insufficient virtual cash.';
      ELSE
        v_fee := round(p_amount * v_cfg.fee_bps / 10000.0, 10);
        v_in := (p_amount - v_fee) / v_sol;
        v_qty := v_mkt.reserve_base - v_k / (v_mkt.reserve_quote + v_in);
        IF v_qty <= 0 THEN v_reason := 'Order too small to receive tokens.';
        ELSE
          v_exec := (p_amount - v_fee) / v_qty;
          IF v_exec > p_expected_price_usd * (1 + p_slippage_bps / 10000.0) THEN
            v_reason := 'Price moved beyond your slippage limit.';
          END IF;
        END IF;
      END IF;
    ELSE
      SELECT * INTO v_pos FROM paper_positions WHERE user_id = v_uid AND chain = v_mkt.chain AND mint = v_mkt.mint FOR UPDATE;
      IF NOT FOUND OR p_amount > v_pos.qty - v_pos.reserved_qty THEN
        v_reason := 'Insufficient token holdings.';
      ELSE
        v_out := v_mkt.reserve_quote - v_k / (v_mkt.reserve_base + p_amount);
        v_gross := v_out * v_sol;
        v_fee := round(v_gross * v_cfg.fee_bps / 10000.0, 10);
        v_net := v_gross - v_fee;
        v_exec := v_gross / p_amount;
        v_qty := p_amount;
        IF v_exec < p_expected_price_usd * (1 - p_slippage_bps / 10000.0) THEN
          v_reason := 'Price moved beyond your slippage limit.';
        END IF;
      END IF;
    END IF;
  END IF;

  INSERT INTO paper_orders (user_id, market_id, chain, mint, symbol, side, order_type, status, amount,
    expected_price_usd, slippage_bps, reject_reason, idempotency_key)
  VALUES (v_uid, v_mkt.id, v_mkt.chain, v_mkt.mint, v_mkt.symbol, p_side, 'market',
    CASE WHEN v_reason IS NULL THEN 'filled' ELSE 'rejected' END, p_amount,
    p_expected_price_usd, p_slippage_bps, v_reason, p_idempotency_key)
  RETURNING id INTO v_order_id;

  IF v_reason IS NOT NULL THEN
    RETURN jsonb_build_object('order_id', v_order_id, 'status', 'rejected', 'reason', v_reason);
  END IF;

  v_impact := (v_exec / v_spot - 1) * 10000;

  IF p_side = 'buy' THEN
    UPDATE paper_accounts SET cash_usd = cash_usd - p_amount WHERE user_id = v_uid;
    INSERT INTO paper_positions (user_id, chain, mint, symbol, qty, cost_basis_usd, fees_usd, last_market_id)
    VALUES (v_uid, v_mkt.chain, v_mkt.mint, v_mkt.symbol, v_qty, p_amount - v_fee, v_fee, v_mkt.id)
    ON CONFLICT (user_id, chain, mint) DO UPDATE SET
      qty = paper_positions.qty + EXCLUDED.qty,
      cost_basis_usd = paper_positions.cost_basis_usd + EXCLUDED.cost_basis_usd,
      fees_usd = paper_positions.fees_usd + EXCLUDED.fees_usd,
      last_market_id = EXCLUDED.last_market_id, updated_at = now();
    INSERT INTO paper_ledger (user_id, order_id, kind, cash_delta_usd, mint, qty_delta, note) VALUES
      (v_uid, v_order_id, 'trade', -(p_amount - v_fee), v_mkt.mint, v_qty, 'Paper buy'),
      (v_uid, v_order_id, 'fee', -v_fee, v_mkt.mint, 0, 'Simulated fee');
    INSERT INTO paper_fills (order_id, user_id, market_id, mint, symbol, side, qty, price_usd, price_quote, quote_ccy,
      quote_usd_rate, notional_usd, fee_usd, price_impact_bps, market_state_at)
    VALUES (v_order_id, v_uid, v_mkt.id, v_mkt.mint, v_mkt.symbol, 'buy', v_qty, v_exec, v_exec / v_sol, v_mkt.quote_ccy,
      v_sol, p_amount - v_fee, v_fee, v_impact, v_mkt.state_updated_at);
  ELSE
    v_avg := CASE WHEN v_pos.qty > 0 THEN v_pos.cost_basis_usd / v_pos.qty ELSE 0 END;
    v_realized := v_net - v_avg * v_qty;
    UPDATE paper_accounts SET cash_usd = cash_usd + v_net WHERE user_id = v_uid;
    UPDATE paper_positions SET
      qty = qty - v_qty,
      cost_basis_usd = CASE WHEN qty - v_qty <= 0 THEN 0 ELSE cost_basis_usd - v_avg * v_qty END,
      realized_pnl_usd = realized_pnl_usd + v_realized,
      fees_usd = fees_usd + v_fee, last_market_id = v_mkt.id, updated_at = now()
    WHERE user_id = v_uid AND chain = v_mkt.chain AND mint = v_mkt.mint;
    INSERT INTO paper_ledger (user_id, order_id, kind, cash_delta_usd, mint, qty_delta, note) VALUES
      (v_uid, v_order_id, 'trade', v_gross, v_mkt.mint, -v_qty, 'Paper sell'),
      (v_uid, v_order_id, 'fee', -v_fee, v_mkt.mint, 0, 'Simulated fee');
    INSERT INTO paper_fills (order_id, user_id, market_id, mint, symbol, side, qty, price_usd, price_quote, quote_ccy,
      quote_usd_rate, notional_usd, fee_usd, price_impact_bps, realized_pnl_usd, market_state_at)
    VALUES (v_order_id, v_uid, v_mkt.id, v_mkt.mint, v_mkt.symbol, 'sell', v_qty, v_exec, v_exec / v_sol, v_mkt.quote_ccy,
      v_sol, v_gross, v_fee, v_impact, v_realized, v_mkt.state_updated_at);
  END IF;

  RETURN jsonb_build_object('order_id', v_order_id, 'status', 'filled', 'qty', v_qty, 'price_usd', v_exec,
    'fee_usd', v_fee, 'price_impact_bps', v_impact, 'realized_pnl_usd', v_realized);
END $function$

;
CREATE OR REPLACE FUNCTION public.reset_paper_account()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_start numeric; v_acct paper_accounts%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in'; END IF;
  IF NOT public.has_active_membership(v_uid) THEN RAISE EXCEPTION 'membership required' USING ERRCODE = '42501'; END IF;
  PERFORM ensure_paper_account(v_uid);
  SELECT * INTO v_acct FROM paper_accounts WHERE user_id = v_uid FOR UPDATE;
  SELECT starting_balance_usd INTO v_start FROM app_config WHERE id = 1;
  UPDATE paper_orders SET status = 'cancelled', reject_reason = 'Cancelled by account reset', updated_at = now()
    WHERE user_id = v_uid AND status IN ('open','pending');
  DELETE FROM paper_positions WHERE user_id = v_uid;
  UPDATE paper_accounts SET cash_usd = v_start, reserved_cash_usd = 0, starting_balance_usd = v_start, reset_at = now()
    WHERE user_id = v_uid;
  INSERT INTO paper_ledger (user_id, kind, cash_delta_usd, note)
    VALUES (v_uid, 'reset', v_start - v_acct.cash_usd, 'Account reset to starting balance');
  RETURN jsonb_build_object('cash_usd', v_start);
END $function$

;
