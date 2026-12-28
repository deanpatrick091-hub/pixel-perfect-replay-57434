export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      access_gate: {
        Row: {
          billing_mode: string
          id: boolean
          members_only: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          billing_mode?: string
          id?: boolean
          members_only?: boolean
          updated_at?: string
        }
        Update: {
          billing_mode?: string
          id?: boolean
          members_only?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      app_config: {
        Row: {
          fee_bps: number
          final_stretch_threshold: number
          id: number
          quote_stale_seconds: number
          starting_balance_usd: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          fee_bps?: number
          final_stretch_threshold?: number
          id?: number
          quote_stale_seconds?: number
          starting_balance_usd?: number
          updated_at?: string
        }
        Update: {
          fee_bps?: number
          final_stretch_threshold?: number
          id?: number
          quote_stale_seconds?: number
          starting_balance_usd?: number
          updated_at?: string
        }
        Relationships: []
      }
      markets: {
        Row: {
          address: string
          chain: string
          circulating_supply: number | null
          curve_progress: number | null
          id: string
          image_uri: string | null
          kind: string
          launched_at: string | null
          liquidity_usd: number | null
          migrated_from: string | null
          migrated_to: string | null
          mint: string
          name: string | null
          price_quote: number | null
          quote_ccy: string
          quote_model: string | null
          reserve_base: number | null
          reserve_quote: number | null
          stage: string
          state_source: string | null
          state_updated_at: string | null
          status: string
          symbol: string | null
          total_supply: number | null
          trade_feed: string
          updated_at: string
          venue: string
        }
        ComputedFields: never
        Insert: {
          address: string
          chain: string
          circulating_supply?: number | null
          curve_progress?: number | null
          id: string
          image_uri?: string | null
          kind: string
          launched_at?: string | null
          liquidity_usd?: number | null
          migrated_from?: string | null
          migrated_to?: string | null
          mint: string
          name?: string | null
          price_quote?: number | null
          quote_ccy: string
          quote_model?: string | null
          reserve_base?: number | null
          reserve_quote?: number | null
          stage?: string
          state_source?: string | null
          state_updated_at?: string | null
          status?: string
          symbol?: string | null
          total_supply?: number | null
          trade_feed?: string
          updated_at?: string
          venue: string
        }
        Update: {
          address?: string
          chain?: string
          circulating_supply?: number | null
          curve_progress?: number | null
          id?: string
          image_uri?: string | null
          kind?: string
          launched_at?: string | null
          liquidity_usd?: number | null
          migrated_from?: string | null
          migrated_to?: string | null
          mint?: string
          name?: string | null
          price_quote?: number | null
          quote_ccy?: string
          quote_model?: string | null
          reserve_base?: number | null
          reserve_quote?: number | null
          stage?: string
          state_source?: string | null
          state_updated_at?: string | null
          status?: string
          symbol?: string | null
          total_supply?: number | null
          trade_feed?: string
          updated_at?: string
          venue?: string
        }
        Relationships: []
      }
      memberships: {
        Row: {
          cancel_at_period_end: boolean
          checkout_lock_token: string | null
          checkout_lock_until: string | null
          created_at: string
          currency: string | null
          current_period_end: string | null
          mode: string
          status: string | null
          stripe_customer_id: string
          stripe_subscription_id: string | null
          synced_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          cancel_at_period_end?: boolean
          checkout_lock_token?: string | null
          checkout_lock_until?: string | null
          created_at?: string
          currency?: string | null
          current_period_end?: string | null
          mode: string
          status?: string | null
          stripe_customer_id: string
          stripe_subscription_id?: string | null
          synced_at?: string | null
          user_id: string
        }
        Update: {
          cancel_at_period_end?: boolean
          checkout_lock_token?: string | null
          checkout_lock_until?: string | null
          created_at?: string
          currency?: string | null
          current_period_end?: string | null
          mode?: string
          status?: string | null
          stripe_customer_id?: string
          stripe_subscription_id?: string | null
          synced_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      paper_accounts: {
        Row: {
          cash_usd: number
          created_at: string
          reserved_cash_usd: number
          reset_at: string | null
          starting_balance_usd: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          cash_usd?: number
          created_at?: string
          reserved_cash_usd?: number
          reset_at?: string | null
          starting_balance_usd: number
          user_id: string
        }
        Update: {
          cash_usd?: number
          created_at?: string
          reserved_cash_usd?: number
          reset_at?: string | null
          starting_balance_usd?: number
          user_id?: string
        }
        Relationships: []
      }
      paper_fills: {
        Row: {
          created_at: string
          fee_usd: number
          id: string
          market_id: string
          market_state_at: string
          mint: string
          notional_usd: number
          order_id: string
          price_impact_bps: number
          price_quote: number
          price_usd: number
          qty: number
          quote_ccy: string
          quote_usd_rate: number
          realized_pnl_usd: number | null
          side: string
          symbol: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          fee_usd: number
          id?: string
          market_id: string
          market_state_at: string
          mint: string
          notional_usd: number
          order_id: string
          price_impact_bps: number
          price_quote: number
          price_usd: number
          qty: number
          quote_ccy: string
          quote_usd_rate: number
          realized_pnl_usd?: number | null
          side: string
          symbol?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          fee_usd?: number
          id?: string
          market_id?: string
          market_state_at?: string
          mint?: string
          notional_usd?: number
          order_id?: string
          price_impact_bps?: number
          price_quote?: number
          price_usd?: number
          qty?: number
          quote_ccy?: string
          quote_usd_rate?: number
          realized_pnl_usd?: number | null
          side?: string
          symbol?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "paper_fills_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "paper_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      paper_ledger: {
        Row: {
          cash_delta_usd: number
          created_at: string
          id: number
          kind: string
          mint: string | null
          note: string | null
          order_id: string | null
          qty_delta: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          cash_delta_usd?: number
          created_at?: string
          id?: number
          kind: string
          mint?: string | null
          note?: string | null
          order_id?: string | null
          qty_delta?: number
          user_id: string
        }
        Update: {
          cash_delta_usd?: number
          created_at?: string
          id?: number
          kind?: string
          mint?: string | null
          note?: string | null
          order_id?: string | null
          qty_delta?: number
          user_id?: string
        }
        Relationships: []
      }
      paper_orders: {
        Row: {
          amount: number
          chain: string
          created_at: string
          expected_price_usd: number | null
          id: string
          idempotency_key: string
          limit_price_usd: number | null
          market_id: string
          mint: string
          order_type: string
          reject_reason: string | null
          side: string
          slippage_bps: number
          status: string
          symbol: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          chain: string
          created_at?: string
          expected_price_usd?: number | null
          id?: string
          idempotency_key: string
          limit_price_usd?: number | null
          market_id: string
          mint: string
          order_type: string
          reject_reason?: string | null
          side: string
          slippage_bps: number
          status: string
          symbol?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          amount?: number
          chain?: string
          created_at?: string
          expected_price_usd?: number | null
          id?: string
          idempotency_key?: string
          limit_price_usd?: number | null
          market_id?: string
          mint?: string
          order_type?: string
          reject_reason?: string | null
          side?: string
          slippage_bps?: number
          status?: string
          symbol?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      paper_positions: {
        Row: {
          chain: string
          cost_basis_usd: number
          fees_usd: number
          last_market_id: string | null
          mint: string
          qty: number
          realized_pnl_usd: number
          reserved_qty: number
          symbol: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          chain: string
          cost_basis_usd?: number
          fees_usd?: number
          last_market_id?: string | null
          mint: string
          qty?: number
          realized_pnl_usd?: number
          reserved_qty?: number
          symbol?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          chain?: string
          cost_basis_usd?: number
          fees_usd?: number
          last_market_id?: string | null
          mint?: string
          qty?: number
          realized_pnl_usd?: number
          reserved_qty?: number
          symbol?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      practice_accounts: {
        Row: {
          cash_cents: number
          created_at: string
          fees_cents: number
          realized_cents: number
          revision: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          cash_cents?: number
          created_at?: string
          fees_cents?: number
          realized_cents?: number
          revision?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          cash_cents?: number
          created_at?: string
          fees_cents?: number
          realized_cents?: number
          revision?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      practice_fills: {
        Row: {
          fee_cents: number
          filled_at: string
          id: string
          market_id: string
          mint: string
          notional_cents: number
          price_sol: number | null
          price_usd: number
          qty: number
          quote_at: string
          realized_cents: number | null
          revision: number
          side: string
          symbol: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          fee_cents: number
          filled_at?: string
          id: string
          market_id: string
          mint: string
          notional_cents: number
          price_sol?: number | null
          price_usd: number
          qty: number
          quote_at: string
          realized_cents?: number | null
          revision: number
          side: string
          symbol?: string | null
          user_id: string
        }
        Update: {
          fee_cents?: number
          filled_at?: string
          id?: string
          market_id?: string
          mint?: string
          notional_cents?: number
          price_sol?: number | null
          price_usd?: number
          qty?: number
          quote_at?: string
          realized_cents?: number | null
          revision?: number
          side?: string
          symbol?: string | null
          user_id?: string
        }
        Relationships: []
      }
      practice_ledgers: {
        Row: {
          account: NonNullable<Json>
          created_at: string
          revision: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account: NonNullable<Json>
          created_at?: string
          revision?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          account?: NonNullable<Json>
          created_at?: string
          revision?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      practice_positions: {
        Row: {
          cost_cents: number
          last_fill_usd: number
          market_id: string
          mint: string
          qty: number
          symbol: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          cost_cents: number
          last_fill_usd: number
          market_id: string
          mint: string
          qty: number
          symbol?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          cost_cents?: number
          last_fill_usd?: number
          market_id?: string
          mint?: string
          qty?: number
          symbol?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      reference_prices: {
        Row: {
          pair: string
          price: number
          source: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          pair: string
          price: number
          source: string
          updated_at: string
        }
        Update: {
          pair?: string
          price?: number
          source?: string
          updated_at?: string
        }
        Relationships: []
      }
      stripe_events: {
        Row: {
          id: string
          last_error: string | null
          mode: string
          processed_at: string | null
          received_at: string
          type: string
        }
        ComputedFields: never
        Insert: {
          id: string
          last_error?: string | null
          mode: string
          processed_at?: string | null
          received_at?: string
          type: string
        }
        Update: {
          id?: string
          last_error?: string | null
          mode?: string
          processed_at?: string | null
          received_at?: string
          type?: string
        }
        Relationships: []
      }
      user_settings: {
        Row: {
          buy_presets_usd: number[]
          default_slippage_bps: number
          prefs: NonNullable<Json>
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          buy_presets_usd?: number[]
          default_slippage_bps?: number
          prefs?: NonNullable<Json>
          updated_at?: string
          user_id: string
        }
        Update: {
          buy_presets_usd?: number[]
          default_slippage_bps?: number
          prefs?: NonNullable<Json>
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      watchlist: {
        Row: {
          created_at: string
          market_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          market_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          market_id?: string
          user_id?: string
        }
        Relationships: []
      }
      worker_status: {
        Row: {
          coverage: NonNullable<Json>
          id: string
          last_heartbeat_at: string
          public_url: string | null
          stats: NonNullable<Json>
          status: string
        }
        ComputedFields: never
        Insert: {
          coverage?: NonNullable<Json>
          id: string
          last_heartbeat_at?: string
          public_url?: string | null
          stats?: NonNullable<Json>
          status?: string
        }
        Update: {
          coverage?: NonNullable<Json>
          id?: string
          last_heartbeat_at?: string
          public_url?: string | null
          stats?: NonNullable<Json>
          status?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      acquire_membership_checkout: {
        Args: { p_token: string; p_user_id: string }
        Returns: boolean
      }
      apply_practice_order: {
        Args: {
          p_all: boolean
          p_amount: number
          p_market_id: string
          p_mint: string
          p_order_id: string
          p_price_sol: number
          p_price_usd: number
          p_quote_at: string
          p_side: string
          p_symbol: string
          p_user_id: string
        }
        Returns: Json
      }
      billing_mode: { Args: Record<PropertyKey, never>; Returns: string }
      ensure_paper_account: { Args: { _uid: string }; Returns: undefined }
      has_active_membership: { Args: { _uid: string }; Returns: boolean }
      is_active_member: { Args: Record<PropertyKey, never>; Returns: boolean }
      legacy_order_allowed: { Args: { _uid: string }; Returns: boolean }
      market_read_allowed: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      members_only_enforced: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      my_paper_account: {
        Args: Record<PropertyKey, never>
        Returns: {
          cash_usd: number
          created_at: string
          reserved_cash_usd: number
          reset_at: string | null
          starting_balance_usd: number
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "paper_accounts"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      place_market_order: {
        Args: {
          p_amount: number
          p_expected_price_usd: number
          p_idempotency_key: string
          p_market_id: string
          p_side: string
          p_slippage_bps: number
        }
        Returns: Json
      }
      release_membership_checkout: {
        Args: { p_token: string; p_user_id: string }
        Returns: undefined
      }
      reset_paper_account: { Args: Record<PropertyKey, never>; Returns: Json }
      save_practice_ledger: {
        Args: { p_account: Json; p_expected_revision: number }
        Returns: number
      }
      worker_service_status: {
        Args: Record<PropertyKey, never>
        Returns: {
          id: string
          last_heartbeat_at: string
          public_url: string
          status: string
        }[]
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
