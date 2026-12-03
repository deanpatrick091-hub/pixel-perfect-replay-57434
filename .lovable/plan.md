# Finalize Shekel offline recovery

- Preserve all committed evidence; do not rerun the earlier 30-second recovery or touch live ingestion, routes, execution, database, deployment, feeds, or subscriptions.
- Add an offline-only verifier for the official `boost_buy_and_burn` instruction and `BoostBuyAndBurnEvent`, with exact program/discriminators, parent and self-CPI provenance, pool/mint/vault/PDA/account checks, signer checks, executed amounts, and token-balance movement.
- Fetch the three finalized transactions as public fixtures, audit them against the unchanged pool identity, and add negative tests for every trust boundary plus canonical transaction/instruction ordering tests.
- Integrate only fully verified seconds into the three preserved partial-range artifacts and combined manifest; retain any unresolved second if exact verification fails.
- Rebuild and independently audit hashes, counts, unique IDs, per-second OHLCV, coverage, and residual gaps. Run worker tests/typecheck, inspect build status, and commit on `backup-before-chart-fix` without releasing.
