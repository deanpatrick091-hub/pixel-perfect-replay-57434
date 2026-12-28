import { z } from "zod";

/** What the browser may say about an order. No price, balance, user or quote time: unknown keys are refused. */
export const PracticeOrderInput = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{8,120}$/),
  marketId: z.string().regex(/^solana:(?:curve|pool):[1-9A-HJ-NP-Za-km-z]{32,44}$/),
  mint: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),
  side: z.enum(["buy", "sell"]),
  amount: z.number().positive().finite().max(1e15),
  all: z.boolean(),
}).strict();
