-- PROPOSED, NOT APPLIED. Review separately; apply only after explicit approval.
-- Read-only chart archive for recovered, finalized PumpSwap swaps. Additive: no existing table is changed.
-- Public users can only SELECT (public on-chain data). No INSERT/UPDATE/DELETE grant or policy exists for
-- anon/authenticated; rows are loaded only by an admin-applied seed migration. Nothing here is read by
-- quotes, reserves, reference prices, paper orders or fills.

CREATE TABLE public.recovered_history_ranges (
  id text PRIMARY KEY,
  chain text NOT NULL CHECK (chain = 'solana'),
  venue text NOT NULL CHECK (venue = 'pumpswap'),
  pool text NOT NULL,
  mint text NOT NULL,
  quote_ccy text NOT NULL CHECK (quote_ccy = 'SOL'),
  start_ts bigint NOT NULL,
  end_ts bigint NOT NULL,
  complete boolean NOT NULL,
  swap_count integer NOT NULL CHECK (swap_count BETWEEN 0 AND 20000),
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  parser_revision text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_ts >= start_ts AND end_ts - start_ts < 86400)
);
CREATE INDEX recovered_history_ranges_pool_idx ON public.recovered_history_ranges (pool, mint, start_ts);

CREATE TABLE public.recovered_pumpswap_swaps (
  pool text NOT NULL,
  signature text NOT NULL,
  instruction_pos text NOT NULL CHECK (instruction_pos ~ '^[0-9]+\.[0-9]+$'),
  range_id text NOT NULL REFERENCES public.recovered_history_ranges(id) ON DELETE CASCADE,
  mint text NOT NULL,
  slot bigint NOT NULL CHECK (slot >= 0),
  tx_index integer NOT NULL CHECK (tx_index >= 0),
  event_index integer NOT NULL CHECK (event_index >= 0),
  block_time bigint NOT NULL,
  side text NOT NULL CHECK (side IN ('buy', 'sell')),
  base_qty numeric NOT NULL CHECK (base_qty > 0),
  quote_qty numeric NOT NULL CHECK (quote_qty > 0),
  price numeric NOT NULL CHECK (price > 0),
  PRIMARY KEY (pool, signature, instruction_pos)
);
CREATE INDEX recovered_pumpswap_swaps_order_idx ON public.recovered_pumpswap_swaps (pool, mint, slot, tx_index, event_index);
CREATE INDEX recovered_pumpswap_swaps_range_idx ON public.recovered_pumpswap_swaps (range_id);

-- Each swap must belong to a range of the same exact pool+mint, inside its time bounds.
CREATE OR REPLACE FUNCTION public.recovered_swap_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE r public.recovered_history_ranges;
BEGIN
  SELECT * INTO r FROM public.recovered_history_ranges WHERE id = NEW.range_id;
  IF r.id IS NULL OR r.pool <> NEW.pool OR r.mint <> NEW.mint THEN RAISE EXCEPTION 'swap pool/mint does not match its range'; END IF;
  IF NEW.block_time < r.start_ts OR NEW.block_time > r.end_ts THEN RAISE EXCEPTION 'swap block_time outside its range'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER recovered_swap_guard BEFORE INSERT OR UPDATE ON public.recovered_pumpswap_swaps
  FOR EACH ROW EXECUTE FUNCTION public.recovered_swap_guard();

GRANT SELECT ON public.recovered_history_ranges TO anon, authenticated;
GRANT SELECT ON public.recovered_pumpswap_swaps TO anon, authenticated;
GRANT ALL ON public.recovered_history_ranges TO service_role;
GRANT ALL ON public.recovered_pumpswap_swaps TO service_role;

ALTER TABLE public.recovered_history_ranges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recovered_pumpswap_swaps ENABLE ROW LEVEL SECURITY;

CREATE POLICY "complete solana ranges readable" ON public.recovered_history_ranges
  FOR SELECT TO anon, authenticated USING (chain = 'solana' AND complete);
CREATE POLICY "recovered swaps readable" ON public.recovered_pumpswap_swaps
  FOR SELECT TO anon, authenticated USING (true);
