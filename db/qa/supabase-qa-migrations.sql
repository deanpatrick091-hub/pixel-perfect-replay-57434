-- Bondfire disposable new Supabase QA only. Remote GitHub tree c0635c8a75a215c1cb2aaab3246716822ce103b5.
-- Intended project: bondfire-membership-qa, ref kjzmiuhukwbnehpkazfj. Verify this project in dashboard BEFORE running.
-- No production, no secret, no account data or market fixture. One transaction; fails closed on pre-existing app schema.
BEGIN;
DO $qa_preflight$
BEGIN
 IF to_regclass('auth.users') IS NULL OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
   RAISE EXCEPTION 'Not a Supabase Auth database; stop';
 END IF;
 IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
   AND c.relname = ANY(ARRAY['app_config','worker_status','reference_prices','markets','paper_accounts','paper_positions','paper_orders','paper_fills','paper_ledger','watchlist','user_settings','memberships','stripe_events','practice_ledgers','practice_accounts','practice_positions','practice_fills','access_gate'])) THEN
   RAISE EXCEPTION 'Bondfire tables already exist. Refusing to migrate over any existing project.';
 END IF;
 IF EXISTS (SELECT 1 FROM auth.users) THEN RAISE EXCEPTION 'Auth accounts exist; this file is for a new empty QA database only.'; END IF;
END $qa_preflight$;

-- BEGIN EXACT drizzle/migrations/0000_paper_trading_core.sql; SHA256 7955ccecb0ccb7c1c655143b27a3a6faf0d0004683910321e72b9064b07bf626

-- ===== Config (public read) =====
CREATE TABLE public.app_config (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  starting_balance_usd numeric NOT NULL DEFAULT 10000,
  fee_bps int NOT NULL DEFAULT 100,
  quote_stale_seconds int NOT NULL DEFAULT 30,
  final_stretch_threshold numeric NOT NULL DEFAULT 0.7,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.app_config TO anon, authenticated;
GRANT ALL ON public.app_config TO service_role;
ALTER TABLE public.app_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY "config readable" ON public.app_config FOR SELECT TO anon, authenticated USING (true);
INSERT INTO public.app_config (id) VALUES (1);

-- ===== Worker status (public read, written via server ingest) =====
CREATE TABLE public.worker_status (
  id text PRIMARY KEY,
  public_url text,
  status text NOT NULL DEFAULT 'unknown',
  coverage jsonb NOT NULL DEFAULT '{}'::jsonb,
  stats jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_heartbeat_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.worker_status TO anon, authenticated;
GRANT ALL ON public.worker_status TO service_role;
ALTER TABLE public.worker_status ENABLE ROW LEVEL SECURITY;
CREATE POLICY "worker status readable" ON public.worker_status FOR SELECT TO anon, authenticated USING (true);

-- ===== Reference prices =====
CREATE TABLE public.reference_prices (
  pair text PRIMARY KEY,
  price numeric NOT NULL,
  source text NOT NULL,
  updated_at timestamptz NOT NULL
);
GRANT SELECT ON public.reference_prices TO anon, authenticated;
GRANT ALL ON public.reference_prices TO service_role;
ALTER TABLE public.reference_prices ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ref prices readable" ON public.reference_prices FOR SELECT TO anon, authenticated USING (true);

-- ===== Markets (latest executable state, written by worker ingest) =====
CREATE TABLE public.markets (
  id text PRIMARY KEY,                 -- e.g. solana:curve:<address> or solana:pool:<address>
  chain text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('curve','amm')),
  address text NOT NULL,
  mint text NOT NULL,
  venue text NOT NULL,
  quote_ccy text NOT NULL,
  name text,
  symbol text,
  image_uri text,
  launched_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','migrated','retired')),
  stage text NOT NULL DEFAULT 'new' CHECK (stage IN ('new','final_stretch','migrated')),
  curve_progress numeric,
  reserve_quote numeric,               -- quote units (e.g. SOL), virtual for curves
  reserve_base numeric,                -- token units (human, decimals applied)
  price_quote numeric,                 -- quote per token
  total_supply numeric,
  circulating_supply numeric,
  liquidity_usd numeric,
  trade_feed text NOT NULL DEFAULT 'unavailable' CHECK (trade_feed IN ('live','unavailable','unverified')),
  quote_model text,                    -- e.g. pump_curve_v1, cpmm_reserves
  state_source text,
  state_updated_at timestamptz,
  migrated_to text,
  migrated_from text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chain, address)
);
CREATE INDEX markets_mint_idx ON public.markets (chain, mint);
GRANT SELECT ON public.markets TO anon, authenticated;
GRANT ALL ON public.markets TO service_role;
ALTER TABLE public.markets ENABLE ROW LEVEL SECURITY;
CREATE POLICY "markets readable" ON public.markets FOR SELECT TO anon, authenticated USING (true);

-- ===== Paper accounts =====
CREATE TABLE public.paper_accounts (
  user_id uuid PRIMARY KEY,
  cash_usd numeric NOT NULL DEFAULT 0 CHECK (cash_usd >= 0),
  reserved_cash_usd numeric NOT NULL DEFAULT 0 CHECK (reserved_cash_usd >= 0),
  starting_balance_usd numeric NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reset_at timestamptz
);
GRANT SELECT ON public.paper_accounts TO authenticated;
GRANT ALL ON public.paper_accounts TO service_role;
ALTER TABLE public.paper_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own account" ON public.paper_accounts FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE TABLE public.paper_positions (
  user_id uuid NOT NULL,
  chain text NOT NULL,
  mint text NOT NULL,
  symbol text,
  qty numeric NOT NULL DEFAULT 0 CHECK (qty >= 0),
  reserved_qty numeric NOT NULL DEFAULT 0 CHECK (reserved_qty >= 0),
  cost_basis_usd numeric NOT NULL DEFAULT 0,
  realized_pnl_usd numeric NOT NULL DEFAULT 0,
  fees_usd numeric NOT NULL DEFAULT 0,
  last_market_id text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, chain, mint)
);
GRANT SELECT ON public.paper_positions TO authenticated;
GRANT ALL ON public.paper_positions TO service_role;
ALTER TABLE public.paper_positions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own positions" ON public.paper_positions FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE TABLE public.paper_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  market_id text NOT NULL,
  chain text NOT NULL,
  mint text NOT NULL,
  symbol text,
  side text NOT NULL CHECK (side IN ('buy','sell')),
  order_type text NOT NULL CHECK (order_type IN ('market','limit')),
  status text NOT NULL CHECK (status IN ('pending','open','filled','rejected','cancelled')),
  amount numeric NOT NULL,             -- buy: USD to spend; sell: tokens
  limit_price_usd numeric,
  expected_price_usd numeric,
  slippage_bps int NOT NULL,
  reject_reason text,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX paper_orders_user_idx ON public.paper_orders (user_id, created_at DESC);
GRANT SELECT ON public.paper_orders TO authenticated;
GRANT ALL ON public.paper_orders TO service_role;
ALTER TABLE public.paper_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own orders" ON public.paper_orders FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE TABLE public.paper_fills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.paper_orders(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  market_id text NOT NULL,
  mint text NOT NULL,
  symbol text,
  side text NOT NULL,
  qty numeric NOT NULL,
  price_usd numeric NOT NULL,
  price_quote numeric NOT NULL,
  quote_ccy text NOT NULL,
  quote_usd_rate numeric NOT NULL,
  notional_usd numeric NOT NULL,
  fee_usd numeric NOT NULL,
  price_impact_bps numeric NOT NULL,
  realized_pnl_usd numeric,
  market_state_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX paper_fills_user_idx ON public.paper_fills (user_id, created_at DESC);
GRANT SELECT ON public.paper_fills TO authenticated;
GRANT ALL ON public.paper_fills TO service_role;
ALTER TABLE public.paper_fills ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own fills" ON public.paper_fills FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE TABLE public.paper_ledger (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL,
  order_id uuid,
  kind text NOT NULL,
  cash_delta_usd numeric NOT NULL DEFAULT 0,
  mint text,
  qty_delta numeric NOT NULL DEFAULT 0,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX paper_ledger_user_idx ON public.paper_ledger (user_id, created_at DESC);
GRANT SELECT ON public.paper_ledger TO authenticated;
GRANT ALL ON public.paper_ledger TO service_role;
ALTER TABLE public.paper_ledger ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own ledger" ON public.paper_ledger FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE TABLE public.watchlist (
  user_id uuid NOT NULL,
  market_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, market_id)
);
GRANT SELECT, INSERT, DELETE ON public.watchlist TO authenticated;
GRANT ALL ON public.watchlist TO service_role;
ALTER TABLE public.watchlist ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own watchlist read" ON public.watchlist FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "own watchlist add" ON public.watchlist FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own watchlist remove" ON public.watchlist FOR DELETE TO authenticated USING (auth.uid() = user_id);

CREATE TABLE public.user_settings (
  user_id uuid PRIMARY KEY,
  buy_presets_usd numeric[] NOT NULL DEFAULT ARRAY[25,50,100,250]::numeric[],
  default_slippage_bps int NOT NULL DEFAULT 500 CHECK (default_slippage_bps BETWEEN 1 AND 5000),
  prefs jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.user_settings TO authenticated;
GRANT ALL ON public.user_settings TO service_role;
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own settings read" ON public.user_settings FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "own settings insert" ON public.user_settings FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own settings update" ON public.user_settings FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- ===== Account bootstrap =====
CREATE OR REPLACE FUNCTION public.ensure_paper_account(_uid uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_start numeric;
BEGIN
  SELECT starting_balance_usd INTO v_start FROM app_config WHERE id = 1;
  INSERT INTO paper_accounts (user_id, cash_usd, starting_balance_usd)
  VALUES (_uid, v_start, v_start) ON CONFLICT (user_id) DO NOTHING;
  IF FOUND THEN
    INSERT INTO paper_ledger (user_id, kind, cash_delta_usd, note) VALUES (_uid, 'open', v_start, 'Paper account opened');
  END IF;
  INSERT INTO user_settings (user_id) VALUES (_uid) ON CONFLICT (user_id) DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION public.ensure_paper_account(uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.handle_new_user_paper()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.ensure_paper_account(NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER on_auth_user_created_paper AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.handle_new_user_paper();

CREATE OR REPLACE FUNCTION public.my_paper_account()
RETURNS SETOF public.paper_accounts LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not signed in'; END IF;
  PERFORM ensure_paper_account(auth.uid());
  RETURN QUERY SELECT * FROM paper_accounts WHERE user_id = auth.uid();
END $$;
REVOKE ALL ON FUNCTION public.my_paper_account() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_paper_account() TO authenticated;

-- ===== Market order execution (atomic) =====
CREATE OR REPLACE FUNCTION public.place_market_order(
  p_market_id text, p_side text, p_amount numeric, p_slippage_bps int,
  p_expected_price_usd numeric, p_idempotency_key text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
END $$;
REVOKE ALL ON FUNCTION public.place_market_order(text,text,numeric,int,numeric,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.place_market_order(text,text,numeric,int,numeric,text) TO authenticated;

-- ===== Reset =====
CREATE OR REPLACE FUNCTION public.reset_paper_account()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid(); v_start numeric; v_acct paper_accounts%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in'; END IF;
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
END $$;
REVOKE ALL ON FUNCTION public.reset_paper_account() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reset_paper_account() TO authenticated;

-- END EXACT drizzle/migrations/0000_paper_trading_core.sql

-- BEGIN EXACT drizzle/migrations/0001_paper_orders_null_amount_guard.sql; SHA256 03c7e4a27f500016ca8374eb2b357d9930c45dd70548d0f39ca3ea789db1bb4f
CREATE OR REPLACE FUNCTION public.paper_orders_amount_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.amount := COALESCE(NEW.amount, 0);
  RETURN NEW;
END $$;
CREATE TRIGGER paper_orders_amount_guard BEFORE INSERT ON public.paper_orders
FOR EACH ROW EXECUTE FUNCTION public.paper_orders_amount_guard();
-- END EXACT drizzle/migrations/0001_paper_orders_null_amount_guard.sql

-- BEGIN EXACT drizzle/migrations/0002_tighten_public_config_status_policies.sql; SHA256 f88b761ddf4e1b7145844474430b4c60e571a7e39be6ed3bcd95eb9313f29293
DROP POLICY IF EXISTS "config readable" ON public.app_config;
CREATE POLICY "config singleton readable" ON public.app_config FOR SELECT TO anon, authenticated USING (id = 1);

DROP POLICY IF EXISTS "worker status readable" ON public.worker_status;
CREATE POLICY "recent worker status readable" ON public.worker_status FOR SELECT TO anon, authenticated
  USING (last_heartbeat_at > now() - interval '1 day');
-- END EXACT drizzle/migrations/0002_tighten_public_config_status_policies.sql

-- BEGIN EXACT drizzle/migrations/0003_worker_service_heartbeat.sql; SHA256 742d1f5a79beb1a63c3bb76dad0bd4ddcfb954339a2d9c8fdca96cad6755df6f
CREATE OR REPLACE FUNCTION public.worker_service_status()
RETURNS TABLE(id text, public_url text, status text, last_heartbeat_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT w.id::text, w.public_url::text, w.status::text, w.last_heartbeat_at
  FROM public.worker_status w ORDER BY w.last_heartbeat_at DESC NULLS LAST LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.worker_service_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.worker_service_status() TO anon, authenticated, service_role;
-- END EXACT drizzle/migrations/0003_worker_service_heartbeat.sql

-- BEGIN EXACT drizzle/migrations/0004_migration.sql; SHA256 a13614755fed4eae0c2b0e09caf44f0ca2e62e9b628514288a2e3de26ad116e4
DROP POLICY IF EXISTS "markets readable" ON public.markets;
CREATE POLICY "solana markets readable" ON public.markets FOR SELECT TO anon, authenticated USING (chain = 'solana');
DROP POLICY IF EXISTS "ref prices readable" ON public.reference_prices;
CREATE POLICY "sol usd reference readable" ON public.reference_prices FOR SELECT TO anon, authenticated USING (pair = 'SOL/USD');
-- END EXACT drizzle/migrations/0004_migration.sql

-- BEGIN EXACT drizzle/migrations/0005_membership_billing.sql; SHA256 411f8636eacd948b5ae5c0f4489c1f29c67ccafa0913be3c9ec5237b639b1cab
CREATE TABLE public.memberships (
  user_id uuid PRIMARY KEY,
  stripe_customer_id text NOT NULL UNIQUE,
  stripe_subscription_id text UNIQUE,
  status text,
  currency text,
  current_period_end timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT (user_id, status, currency, current_period_end, cancel_at_period_end, synced_at) ON public.memberships TO authenticated;
GRANT ALL ON public.memberships TO service_role;
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members read their own membership" ON public.memberships FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE TABLE public.stripe_events (
  id text PRIMARY KEY,
  type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.stripe_events TO service_role;
ALTER TABLE public.stripe_events ENABLE ROW LEVEL SECURITY;
-- END EXACT drizzle/migrations/0005_membership_billing.sql

-- BEGIN EXACT drizzle/migrations/0006_membership_access_rules.sql; SHA256 d84db0d9cf08f61f230cec2c065b8c2a9312de98860c2642a5bfc14738759f7e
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

-- END EXACT drizzle/migrations/0006_membership_access_rules.sql

-- BEGIN EXACT drizzle/migrations/0007_membership_account_ledger_hardening.sql; SHA256 5ef475c3c3d3a588944dd293704712de42cdf5f38ffcaeb1b78bb880a851786f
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
-- END EXACT drizzle/migrations/0007_membership_account_ledger_hardening.sql

-- BEGIN EXACT drizzle/migrations/0008_serialize_checkout_and_membership_freshness.sql; SHA256 e75e39b9fddd9d8c78bf06b0b2ff2ec949c707dc34efcff86b2e723a94d01caa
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
-- END EXACT drizzle/migrations/0008_serialize_checkout_and_membership_freshness.sql

-- BEGIN EXACT drizzle/migrations/0009_staged_members_only_switch.sql; SHA256 8fd93949d86584b203f064e6922715a2c08d42e8ff29130ae011c057096a203f
-- Staged members-only switch.
-- OFF (the default): the market read rules and the two legacy paper-order functions behave as they did
-- before membership, so the currently published site keeps working after this is applied.
-- ON: exactly the members-only rules of 0006/0007. The account practice ledger, checkout and membership
-- functions never look at this switch: they always require an active membership.
-- Only the service role can read or change the switch. A missing row counts as ON.
CREATE TABLE public.access_gate (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  members_only boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.access_gate (id, members_only) VALUES (true, false);
ALTER TABLE public.access_gate ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.access_gate FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.access_gate TO service_role;

CREATE FUNCTION public.members_only_enforced() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $fn$
  SELECT COALESCE((SELECT g.members_only FROM public.access_gate g WHERE g.id), true);
$fn$;
REVOKE ALL ON FUNCTION public.members_only_enforced() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.members_only_enforced() TO service_role;

CREATE FUNCTION public.market_read_allowed() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $fn$
  SELECT NOT public.members_only_enforced() OR public.has_active_membership(auth.uid());
$fn$;
REVOKE ALL ON FUNCTION public.market_read_allowed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.market_read_allowed() TO anon, authenticated, service_role;

CREATE FUNCTION public.legacy_order_allowed(_uid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $fn$
  SELECT NOT public.members_only_enforced() OR public.has_active_membership(_uid);
$fn$;
REVOKE ALL ON FUNCTION public.legacy_order_allowed(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.legacy_order_allowed(uuid) TO service_role;

ALTER POLICY "members only markets" ON public.markets USING (public.market_read_allowed());
ALTER POLICY "members only reference prices" ON public.reference_prices USING (public.market_read_allowed());
ALTER POLICY "members only config" ON public.app_config USING (public.market_read_allowed());
ALTER POLICY "members only worker status" ON public.worker_status USING (public.market_read_allowed());

CREATE OR REPLACE FUNCTION public.worker_service_status()
 RETURNS TABLE(id text, public_url text, status text, last_heartbeat_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT w.id::text, w.public_url::text, w.status::text, w.last_heartbeat_at
  FROM public.worker_status w WHERE public.market_read_allowed() ORDER BY w.last_heartbeat_at DESC NULLS LAST LIMIT 1
$function$;

-- The two legacy paper-order functions, unchanged except that their membership check follows the switch.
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
  IF NOT public.legacy_order_allowed(v_uid) THEN RAISE EXCEPTION 'membership required' USING ERRCODE = '42501'; END IF;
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
  IF NOT public.legacy_order_allowed(v_uid) THEN RAISE EXCEPTION 'membership required' USING ERRCODE = '42501'; END IF;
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

-- END EXACT drizzle/migrations/0009_staged_members_only_switch.sql

-- BEGIN EXACT drizzle/migrations/0010_billing_mode_isolation.sql; SHA256 7979d81cdf551db6df4be4a6fa11219e60fed76ff5af465dfdb09605097c1685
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
-- END EXACT drizzle/migrations/0010_billing_mode_isolation.sql

-- QA schema/privilege postconditions. No auto-expose assumption: exact migrations explicitly GRANT.
DO $qa_postflight$
DECLARE t text; n integer;
BEGIN
 FOREACH t IN ARRAY ARRAY['app_config','worker_status','reference_prices','markets','paper_accounts','paper_positions','paper_orders','paper_fills','paper_ledger','watchlist','user_settings','memberships','stripe_events','practice_ledgers','practice_accounts','practice_positions','practice_fills','access_gate'] LOOP
   IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace ns ON ns.oid=c.relnamespace WHERE ns.nspname='public' AND c.relname=t AND c.relrowsecurity) THEN
     RAISE EXCEPTION 'Expected RLS enabled on %', t;
   END IF;
 END LOOP;
 IF NOT has_table_privilege('service_role','public.memberships','SELECT,INSERT,UPDATE,DELETE')
   OR NOT has_table_privilege('service_role','public.practice_fills','SELECT,INSERT')
   OR NOT has_column_privilege('authenticated','public.memberships','mode','SELECT')
   OR NOT has_column_privilege('authenticated','public.memberships','status','SELECT')
   OR has_column_privilege('authenticated','public.memberships','stripe_customer_id','SELECT')
   OR has_column_privilege('authenticated','public.memberships','stripe_subscription_id','SELECT')
   OR has_table_privilege('authenticated','public.memberships','INSERT,UPDATE,DELETE')
   OR has_table_privilege('anon','public.memberships','SELECT')
   OR has_table_privilege('authenticated','public.practice_accounts','INSERT,UPDATE,DELETE')
   OR has_table_privilege('authenticated','public.practice_fills','INSERT,UPDATE,DELETE')
   OR has_table_privilege('anon','public.practice_fills','SELECT')
   OR has_table_privilege('authenticated','public.access_gate','SELECT,UPDATE')
   OR has_table_privilege('anon','public.access_gate','SELECT,UPDATE')
   OR NOT has_function_privilege('service_role','public.apply_practice_order(uuid,text,text,text,text,text,numeric,boolean,numeric,numeric,timestamp with time zone)','EXECUTE')
   OR has_function_privilege('authenticated','public.apply_practice_order(uuid,text,text,text,text,text,numeric,boolean,numeric,numeric,timestamp with time zone)','EXECUTE')
   OR has_function_privilege('anon','public.apply_practice_order(uuid,text,text,text,text,text,numeric,boolean,numeric,numeric,timestamp with time zone)','EXECUTE')
   OR has_function_privilege('authenticated','public.billing_mode()','EXECUTE')
   OR has_function_privilege('anon','public.billing_mode()','EXECUTE') THEN
   RAISE EXCEPTION 'Unexpected role/table/RPC grants; rollback. Verify disabled auto-expose and defaults on fresh QA project.';
 END IF;
 SELECT count(*) INTO n FROM public.access_gate WHERE id=true AND members_only=false AND billing_mode='disabled';
 IF n<>1 THEN RAISE EXCEPTION 'Access switch defaults must remain disabled/staged-off'; END IF;
END $qa_postflight$;
NOTIFY pgrst, 'reload schema';
COMMIT;
-- Verification read (after commit); retain disabled until test harness scopes disposable rows.
SELECT id,members_only,billing_mode FROM public.access_gate;
