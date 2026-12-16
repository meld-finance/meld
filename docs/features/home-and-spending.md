[Meld home page](https://meld-finance.github.io/meld/) · [Docs](https://meld-finance.github.io/meld/docs/) · [Features](../features.md)

# Home, cash flow & budgets

Net worth on Home, cash flow, Money Flow Sankey diagram, income and category breakdowns on Cash Flow, and monthly budget targets.

![Home with net worth and tasks](../images/features/home.png)

![Cash Flow overview with spending and income totals, monthly chart, interactive category breakdown, and top movers](../images/features/spending.png)

## Where to find it

- **Home** — net worth trend, Worth your attention, Coming up
- **Cash Flow → Overview** — cash flow, Money Flow Sankey diagram, side-by-side spending and income category breakdown, interactive charts, and category drill-downs
- **Cash Flow → Income** — bank deposit income, taxable vs. retirement interest and dividends, and your annual gross earned baseline
- **Cash Flow → Transactions** — search, searchable account/category/subcategory pickers, date/amount/type filters, sorting, credit card payment breakdown, recategorize, and rules
- **Cash Flow → Budgets** — Money Flow Sankey diagram and monthly targets per category

## Net worth

**Net worth** = linked balances + manual assets (home, vehicles; add them on the Accounts tab) + life insurance cash surrender value − credit, loan and mortgage balances. Meld records one snapshot per day (after each sync and every 6 hours), so the trend line starts after the second day.

## Cash flow

**Cash flow** counts cash and credit card accounts only. Transfers between your accounts and credit card payments are excluded, so card purchases aren't double counted. **Income (Net)** reflects money hitting your accounts categorized `INCOME` (net take-home pay after taxes and payroll deductions); spending is everything else, net of refunds. Recategorize a transaction (or edit its subcategory, such as `INCOME_CONTRACTOR` vs. `INCOME_SALARY`) to change where it counts.

## Income

**Cash Flow → Income** brings together all sources of income over the selected period without blending spendable cash flow with retirement-account compounding:

- **Cash flow deposits:** Net `INCOME` deposits hitting checking and savings accounts, broken down by type (`Salary`, `Contractor`, `Interest earned`, etc.), by source, and as a filterable transaction list you can tap to recategorize (for example, moving a brokerage cash transfer tagged as `Contractor` to `Transfer in`).
- **Interest & investment income (Taxable vs. Retirement):** Groups bank interest, brokerage cash-sweep and money-market settlement fund payouts (such as `SPAXX` or `VMFXX`), bond interest, and stock or fund dividends by account and tax treatment (**Taxable** vs. **Retirement & tax-advantaged**), showing paid-out cash vs. reinvested payouts. Bank interest is counted in **Cash flow income (Net)** and itemized here alongside brokerage interest so all interest is visible in one place.
- **Annual gross earned income (baseline):** Compares your pre-tax W-2 and self-employment baseline (for you and your partner) alongside detected net paychecks and explains why bank take-home deposits differ from pre-tax pay used by **Plan → Tax**, **Plan → Retirement** (Social Security and bridge pay), and **Ask Meld**.
- **Stock sales & realized capital gains:** Proceeds from selling stock are not counted as Cash Flow or dividend income; taxable realized gains are estimated from trade history in **Plan → Tax** and included in **Accounts → Investments → Performance**.

## Category drill-down

**Cash Flow → Overview** includes an **All categories & income** button at the top (and on the Total Spending tile) that jumps straight to **Spending & Income by Category**, showing all spending categories alongside cash-flow income types for the selected period. Expand any spending category to see its subcategories, or expand any income type to see its deposit sources, and use **Expand all** / **Collapse all** to scan everything at once. Hovering over any slice or legend row in **Spending Breakdown** also opens a hovercard previewing that category's subcategories.

**Drill into a category or subcategory** by tapping a row in **Spending & Income by Category** (or in Spending Breakdown, Top Movers, or Where You Spend the Most): spending by subcategory and merchant against a year earlier, and the transactions behind it. Tapping an expanded subcategory opens the drill-down already filtered to that subcategory. Subcategories are Plaid's detailed categories (e.g. Groceries vs. Restaurants under Food and drink) unless you set your own.

![Spending & Income by Category with expandable spending subcategories alongside income sources](../images/features/spending-categories.png)

## Credit card payment breakdown

**Inspect what went into a credit card payment** directly from **Cash Flow → Transactions** without losing your place in your checking account. Payments matched to a linked credit card show a badge (`Paid <card> · View charges`). Tap the payment row to expand an inline peek showing the billing cycle dates, whether the card's net activity matches the payment amount, top spending categories, and the biggest charges. Tap **View all charges** to open a dedicated sheet sorted largest-first—with instant search, category filters, date-window adjustments (`−1 wk` / `+1 wk` or custom dates), and inline recategorization—then close it to return right where you were in checking.

## Recategorize and rules

![Transactions tab with Recategorize & rules banner, searchable filters, sorting, inline verification badges, and matched credit card payment](../images/features/transactions.png)

**Filter and find transactions** on **Cash Flow → Transactions** using merchant/description search, searchable **Account**, **Category**, and contextual **Subcategory** pickers, **Date** presets (`Last 30 days`, `Last 90 days`, `This month`, `Last month`, `YTD`, prior year, or custom `YYYY-MM-DD` ranges), **Outflows / Inflows** type filtering, **Amount** presets (`Under $25`, `$25 – $100`, `$100 – $500`, `$500+`) or custom dollar bounds, **Clear filters**, live filtered counts and outflow/inflow totals, verification status chips (`All`, `Unverified`, `Verified`), and sorting by date or amount. Each row shows an inline verification badge (`Unverified` for default Plaid categories, `✓ Verified`, or `✓ By rule`).

**Recategorize** any transaction into Plaid's categories or your own custom categories and subcategories: tap a transaction, pick from existing options or type a **New category…** / **New subcategory…**, and save. Turn on **Always categorize matching transactions this way** to create a rule: new transactions whose merchant or description contains the text you give are categorized automatically as they sync, and with **Also update past matches…** on, matching past transactions you haven't edited or verified by hand are updated in the same step. The longest matching pattern wins, and a hand edit always overrides a rule. The **Recategorize & rules** banner at the top of **Cash Flow → Transactions** gives quick access to **Category rules**, where you can edit or delete rules anytime; deleting a rule puts its transactions back to their original category.

## Budgets

![Monthly Money Flow Sankey diagram tracing income into budgeted spending, unbudgeted spending, net savings, and categories, alongside monthly budget targets](../images/features/budgets.png)

**Budgets** are monthly targets per category, set under **Cash Flow → Budgets**.

Both **Cash Flow → Overview** and **Cash Flow → Budgets** include an interactive **Money Flow** Sankey diagram tracing how net cash-flow income splits across **Budgeted** spending, **Unbudgeted** spending, and **Net savings**, then into spending categories (and adds a **From savings** inflow when spending exceeds income). Hover (or tap on mobile) any node or flow to inspect subcategories, deposit sources, and budget progress, click any category to drill into its merchants and transactions, or expand **Other** categories inline to review or edit targets. On multi-month **Overview** views (such as YTD or prior year), monthly budget targets scale across the selected period to show cumulative pace.

## Related

- [Recurring, autopay & alerts](recurring-and-alerts.md)
- [Cash & emergency fund](cash.md) — spending feeds the emergency-fund target
