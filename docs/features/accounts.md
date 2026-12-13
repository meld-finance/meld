[Meld home page](https://meld-finance.github.io/meld/) · [Docs](https://meld-finance.github.io/meld/docs/) · [Features](../features.md) · [Legacy Plaid setup](../plaid.md)

# Connecting accounts (Meld Direct)

Meld connects to your banks, credit cards, brokerages, and 401(k)s directly from your own computer and phone through **Meld Direct**—with **no third-party cloud aggregator required, no developer account sign-up, and no 10-institution limit**. Optional legacy [Plaid](../plaid.md) keys remain supported if you prefer them.

![Accounts tab with linked balances and net worth](../images/features/accounts.png)

## Where to find it

- **Accounts → Connect account** in the app (opens **Add an account**, where you search for your bank and follow a guided sign-in or upload flow)
- **Settings → Bank connections (Meld Direct)**
- **Other ways to import** (at the bottom of **Add an account**): statement uploads, Browser Companion extension, Apple Pay & email alerts, Direct OFX / SimpleFIN / personal APIs, or optional legacy Plaid keys

## Five ways to connect (mix and match freely)

Meld Direct is powered by the standalone open-source `@meld/connect` SDK and reconciles multiple channels onto the same account automatically:

1. **Meld Vault & 2-Year Autopilot (Desktop app)** — Opens an isolated, sandboxed browser partition (`persist:meld-vault-*`) inside Meld Desktop. Sign in once on your bank's real website with Passkeys, Touch ID, or 2FA—Meld never sees or stores your password. After login, **Autopilot** automatically gathers all your accounts, widens API and activity ranges up to 24 months (730 days), follows pagination cursors in an off-screen worker view, captures investment positions, cost basis, CUSIPs, dividends, trades, and card/loan APRs, backfills 24 months of historical Net Worth snapshots on Day 1, and closes automatically when finished.
2. **Meld Browser Companion (Manifest V3 Extension)** — Load `apps/extension/extension` unpacked in Chrome, Brave, Arc, or Edge and pair it with your local `127.0.0.1` token. Syncs any bank tab you are already signed into, or runs a 1-click **Morning Sync** across your saved bank tabs.
3. **Statements & Watched Dropzone** — Upload or drag `.qfx`, `.ofx`, `.csv`, `.fdx`, or `.pdf` statements (or drop them into your watched local `dropzone` folder). Offline parsers use `<FITID>` and deterministic hashing so overlapping exports never duplicate, and verify `opening + Δ = closing` to the penny.
4. **Instant Push & Wallet (Apple Pay, Bank Email Alerts & FinanceKit)** — Receive pending card swipes in under 5 seconds via an iOS **Shortcuts → Transaction** webhook over Tailscale or forwarded bank transaction alert emails, and sync Apple Card, Apple Cash, and Apple Savings on-device via **Apple FinanceKit**. When your statement or Vault/QFX sync arrives days later, Meld's fuzzy reconciler promotes the pending swipe (including restaurant tip adjustments) while keeping your custom category and notes.
5. **Direct Personal APIs & Protocols (24/7 Unattended)** — Refresh automatically every 6 hours using first-party personal credentials encrypted locally with AES-256-GCM:
   - **Interactive Brokers** (official Flex Web Service token + Query ID for positions, exact cost basis, trades, and dividends)
   - **Charles Schwab** (official Individual Developer OAuth2 API at `developer.schwab.com`)
   - **Direct OFX 1.x/2.x** (presets for Fidelity, Vanguard, Amex, and custom credit unions)
   - **SimpleFIN Bridge** (optional $15/yr open-protocol bridge token)

## Account labels, types & overrides

Across balances, transactions, investments, cash, bills, and planning views, Meld displays the institution name alongside the account name and last 4 digits.

For investment accounts, open any account's page and pick the exact tax-advantaged subtype under **Account type** (such as 401(k), 403(b), 457(b), Roth 401(k), Traditional/Roth IRA, HSA, 529, or brokerage). Saved overrides stay put across syncs.

## Environments and databases

- Real data lives in `PRODUCTION_DATABASE_URL` (`meld`), strictly isolated from demo data (`meld_demo`) and Plaid Sandbox (`meld_sandbox`).
- Switch between demo data and your real accounts anytime without restarting from **Account menu → Demo mode…** or **Settings → Demo mode**.

## Related

- [Demo data & tour](demo.md) — explore with the sample household first
- [Home, spending & budgets](home-and-spending.md) — what connected data feeds
- [Investments & loans](investments.md) — holdings, lots, and liabilities sync
- [Legacy Plaid setup](../plaid.md) — optional BYO Plaid developer keys
