[Meld home page](https://meld-finance.github.io/meld/) · [Docs](https://meld-finance.github.io/meld/docs/) · [Features](../features.md)

# Investments & loans

Holdings with cost basis, performance and exposure views, investment income, and loan/card payoff estimates.

![Investments overview with allocation](../images/features/investments.png)

## Where to find it

- **Accounts → Investments** — Overview, Performance, Exposure, Income, Holdings, Activity, Equity
- Tap any account for details; loans and cards show payoff estimates, and investment accounts link directly to filtered trades & activity
- **Hide from totals** on an account's page

## What syncs

Holdings (with cost basis and gain/loss), investment transactions (up to 2 years on initial link, retained locally going forward), and loan/card details (rate, payment, due date, escrow) sync with every refresh when the institution supports Plaid's Investments and Liabilities products.

## Investment views

**Accounts → Investments** has seven views:

- **Overview**: totals, asset allocation and accounts.
- **Performance**: gains over 1M/3M/YTD/1Y/all and each calendar year, kept separate from deposits and withdrawals, with time-weighted growth rates (annualized past a year), in total and by account. History before Meld's first daily snapshot is estimated by replaying investment transactions backward from today's holdings against daily closes from Yahoo Finance (only tickers are sent; cached in `price_history`). Holdings without a public ticker (e.g. 401(k) pooled funds) are priced from their own transactions instead, and accounts with little transaction history are flagged.
- **Exposure**: sector, region and bond-type breakdowns plus your largest positions, with an **Include unvested RSUs** toggle on Concentration to see combined single-stock risk.
- **Income**: dividends, brokerage/bond interest, and reinvestment from investment transactions across investment accounts only, grouped by **Taxable** vs. **Retirement & tax-advantaged** with portfolio yield and yield on cost. Money-market and settlement fund payouts (such as `SPAXX` or `VMFXX`) report as dividends, while bank checking/savings interest lives under **Cash Flow → Income**. (By contrast, **Plan → Tax** counts taxable-account dividends and interest only.)
- **Holdings**: every open position, filterable by account or search.
- **Activity**: stock, ETF, and fund trades (defaulting to **Trades** — buys and sells, excluding cash/money-market sweeps and dividend reinvestments) plus filterable **Buys**, **Sells**, **Dividends & interest**, **Transfers**, and **All** views across all synced investment transactions (**All time** or any calendar year in stored history), filterable by account and ticker or description.
- **Equity**: track RSU grants and vesting schedules (with standard schedule presets, AI PDF/table extraction, and historical vest-date pricing from Yahoo Finance or manual prices for private companies). Unvested RSUs are excluded from net worth and portfolio totals until vested (including Plaid stock-plan holdings reporting unvested shares). Marking a grant **Forfeited** removes unvested tranches while keeping already-vested tranches in YTD and Tax history. After each Plaid sync, Meld matches synced brokerage share deliveries and sell-to-cover / tax-withheld entries to past-due scheduled vests (pre-filling vest price and tax withheld for confirmation), and flags unrecorded vest-like deliveries or vested-quantity increases (`holding_vested_snapshots`) so you can confirm gross shares as RSU income or dismiss them.

All count only your ownership share of joint accounts.

## Look-through exposure

**Look-through exposure** (what's inside your funds) is an AI estimate from each fund's published allocation, looked up once per security when you open Investments and refreshed every 90 days. It needs an Anthropic or OpenRouter key; only tickers and fund names are sent.

## Loans, cards, and hiding accounts

Tap any account for details. Investment accounts let you set or override the **Account type** (e.g. 401(k), 403(b), 457(b), Roth, IRA, brokerage) when Plaid doesn't report a specific plan type, and loans and cards show a payoff estimate at the current payment.

### Manual loans & mortgages

When a mortgage servicer or lender can't be connected through Plaid, add it by hand from **Accounts → Add account → Mortgage or loan (manual)** (or **Loans & mortgages → Add → Track manually**, which also offers connecting via Plaid first). Supported types are **Mortgage**, **Auto**, **Student**, **Personal**, **HELOC**, and **Other**, with plain-language hovercards explaining every loan term.

- **Terms & payoff**: track current principal balance, fixed or variable APR, monthly principal & interest separately from optional monthly escrow, origination date and term (or maturity date), original amount, and your ownership share. Payoff estimates and retirement planning use the P&I portion rather than escrow.
- **Linked property & equity**: link a mortgage, HELOC, or auto loan to a manually added home or vehicle to see combined equity and loan-to-value (LTV) on both the Accounts list and the loan's detail page. Linked mortgages are pre-selected for their home under **Plan → Retirement → Properties**.
- **Auto-amortize & balance reminders**: optionally auto-amortize principal each month from your rate and P&I payment, with one-tap manual balance overrides anytime, plus optional monthly or quarterly reminders to confirm the balance against your statement.
- **Linked bank payments**: mark outgoing payments from a linked checking account as payments on a manual loan (from the loan's detail page or from any bank transaction in **Cash Flow → Transactions**), optionally reducing the principal balance by the estimated principal share without double-counting with auto-amortization.
- **Net worth, estate & Ask Meld**: manual loans count in net worth, historical snapshots, autopay tracking, the estate family packet (under **Debts**, where you can also save the full encrypted loan number), and Ask Meld / MCP tools.

**Hide from totals** on an account's page excludes it from net worth, cash flow, budgets and lists (e.g. a closed or duplicate account). Hidden accounts are listed at the bottom of the Accounts tab.

Full account numbers that Plaid returns for loans are dropped before storage.
