# `@meld/connect`

Zero-aggregator financial connectivity SDK for local-first and developer-owned finance apps.

`@meld/connect` eliminates third-party cloud aggregator lock-in by combining five direct, local-first ingestion paradigms behind one canonical schema and multi-source reconciliation engine:

1. **Browser & Electron Vault 3-Tier Session Extraction** (`executeSessionCapture`, `INSTITUTION_RECIPES`, `resolveRecipeForUrl`)
   - **Tier 1:** Capture authenticated `.qfx`, `.ofx`, `.csv`, and `.fdx` exports inside the user's real browser session.
   - **Tier 2:** Tap internal SPA REST/GraphQL JSON responses using declarative `networkTaps` or automatic zero-PII structure-only synthesis (`redactJsonToStructure`, `synthesizeNetworkTapsFromStructure`).
   - **Tier 3:** Semantic accessibility/HTML table extraction (`synthesizeTableExtractorFromStructure`) with zero brittle CSS class selectors.
2. **Real-Time Push Streams** (`parseBankAlertEmail`, `parseApplePayTap`)
   - Sub-5-second pending transaction and balance ingestion from bank alert emails and iOS Shortcuts Apple Pay webhooks—requiring zero bank credentials.
3. **Statement Ground-Truth Parsers** (`parseOfx`, `parseCsv`, `parseFdxPayload`, `verifyStatementBalance`)
   - Full OFX 1.x SGML & OFX 2.x XML/QFX (bank, credit card, and brokerage holdings/trades), universal auto-detecting CSV (transaction & brokerage positions), FDX Open Banking JSON, and penny-exact `opening + Δ = closing` verification.
4. **On-Device OS Bridges** (`parseFinanceKitPayload`)
   - Native Apple FinanceKit normalizer for Apple Card, Apple Cash, Apple Savings, and Open Banking accounts.
5. **Direct Personal APIs & Protocols** (`syncDirectOfx`, `syncIbkrFlex`, `syncSchwab`, `syncSimpleFin`)
   - Direct OFX 1.x/2.x HTTPS client, Interactive Brokers Flex Web Service, Charles Schwab Individual Developer OAuth2 API, and SimpleFIN Bridge.

## Multi-Source Reconciliation

`reconcileTransactions(existing, incoming)` seamlessly merges instant pending swipes (e.g. from Apple Pay or bank alert emails) into posted QFX/statement/vault transactions days later—handling `<FITID>` matching, `±6 day` posting lag, merchant stem normalization, and restaurant/hospitality tip adjustments while preserving user category edits and notes.

## Strict Zero-PII Structure Synthesis

`redactJsonToStructure` and `redactTableToStructure` strip 100% of dollar amounts, account masks, dates, and names before synthesizing deterministic extractors, enforced at runtime by `assertZeroPiiInStructure`.
