[Meld home page](https://meld-finance.github.io/meld/) · [Docs](https://meld-finance.github.io/meld/docs/) · [Features](../features.md)

# Tax

Get a simple ballpark estimate of this year's (or last year's) US federal and state income tax across all 50 US states and DC, see where your income and capital gains land in federal and state brackets, test extra gains before you sell, and review common year-end planning checks.

![Tax overview with headline rates, projected balance due, capital gains simulator, and federal and state bracket maps](../images/features/tax.png)

## Where to find it

- **Plan → Tax**
- Baseline W-2 cash pay and self-employment profit under **Cash Flow → Income**, and filing status and optional US state under **Plan → Profile**
- Per-year overrides and deductions in **Tax inputs** on the Tax page

## The estimate

**Plan → Tax** gives a simple ballpark estimate of this year's (or last year's) US federal and state income tax: effective and marginal rates, proportional federal and state bracket maps, an interactive capital-gains capture preview, and what you're on track to owe or get back. It is built for straightforward US W-2 and investment situations. It is a simple estimate, not tax advice and not a return.

If you set your US state under **Plan → Profile**, Meld estimates state tax for all 50 states and DC using built-in 2025/2026 state rules (no-income-tax states, flat-rate states, or progressive brackets). State is optional; leave it unset for federal only.

Once an estimate is available, **Plan → Tax** splits into three tabs so key numbers stay at the top:

- **Overview:** Headline tax KPIs, an unverified-sales warning banner when any realized sales still rely on Plaid average-cost estimates, the interactive **Tax brackets & capital gains** explorer, side-by-side **Income** (grouped into ordinary vs. preferential long-term/qualified dividend streams) and **How it adds up** cards, a **Realized sales** breakdown showing **Verified** (broker CSV) vs. **Estimated** (average cost) sales, a compact **Action plan** preview card, and collapsible assumptions/notes.
- **Action plan:** Urgent **Needs attention** items when present, your dated year-end checklist (with progress bar, a **To do / All** filter once items are checked off, and an expandable tax-loss harvesting breakdown showing losses already harvested YTD, remaining room to offset gains and the $3,000/$1,500 ordinary-income deduction cap or carryforward, open **Ready to harvest** vs. **Wash-sale risk** holdings, and **Already harvested** taxable loss sales with 30-day rebuy lockout dates), and non-deadline **Good to know** context notes.
- **Tax inputs:** Per-year overrides for W-2 pay, self-employment profit, pre-tax deferrals, withholding, estimated payments, itemized deductions, broker realized-gains CSV uploads or manual realized-gain totals, and custom state/local tax rates.

## Tax brackets & capital gains

The **Tax brackets & capital gains** explorer shows how income stacks across federal and state brackets:

- **Proportional federal bracket map:** Ordinary income (wages, RSU vesting, self-employment, interest, ordinary dividends, and short-term capital gains) fills the 10%–37% brackets from left to right. Long-term capital gains and qualified dividends stack on top and are taxed on the aligned **0% / 15% / 20%** federal tiers (plus the **3.8% NIIT** surtax above $250K MAGI joint / $200K single, shown as **18.8%** / **23.8%**). When NIIT applies or is within range on the chart, the breakdown table below displays the statutory **0% / 15% / 20%** LTCG tiers alongside a stacked **+3.8%** NIIT row showing the exact investment income taxed and how the surtax combines with the LTCG tiers. Hover or tap any bar segment, vertical bracket boundary pin, or track label to inspect exact cutoffs and rules.
- **State bracket map:** Shows your state taxable income (including HSA add-backs in nonconforming states like CA and NJ and state deductions/exemptions) across state brackets, noting when your state taxes capital gains as ordinary income, at a flat rate, or not at all.
- **Test capturing more gains:** Add simulated **Long-term (>1 yr)** and **Short-term (≤1 yr)** gains simultaneously (or use presets like **Absorb carryforward**, **Fill 0% Fed**, **Before 3.8% NIIT**, or your current state bracket ceiling) to preview the live dollar/rate effect, plain-English explanations, and side-by-side **Current** vs. **With test** bracket comparison columns without changing your saved inputs. When you have excess net capital losses, the explorer shows your short-term/long-term loss breakdown, shares the **Absorb carryforward** buffer across both sliders, and includes hoverable explanations for Schedule D netting and carryforwards.

## Income and gains

![Tax income breakdown and How it adds up calculation showing ordinary vs. preferential income, deductions, NIIT, and state tax](../images/features/tax-breakdown.png)

**Income** is strictly additive across your sources:

- **W-2 cash pay:** Uses your per-year **W-2 cash pay** override in **Tax inputs** if set, else your **Cash Flow → Income** gross baseline. When you have a partner on your profile and file jointly, you can override **You** and your **Partner** independently (leaving either blank keeps that person's Income baseline). Entering `$0` explicitly overrides W-2 pay to `$0`; leave the field blank to use your Income baseline or auto-estimated gross. If both are blank and paycheck deposits are synced, Meld automatically estimates your annual gross W-2 pay from your net take-home paychecks (grossing up for estimated federal/state/FICA taxes plus detected 401(k), pre-tax benefits, and HSA deferrals). When paychecks are detected, a 1-click button to apply the detected gross estimate is available directly in **Tax inputs** (as well as on **Overview** if your entered W-2 gross is lower than detected take-home paychecks).
- **RSU vesting:** Tracked RSU vests for the year from **Accounts → Investments → Equity** (vested YTD plus remaining scheduled tranches, including already-vested tranches on forfeited grants) are added as their own `RSU vesting` line item, alongside any **Other vested RSUs (not in Equity)** you enter in **Tax inputs** (for example, shares that vested at a former employer before you left). Meld also matches synced brokerage deliveries to past-due vests and flags unrecorded vest-like activity in Equity for confirmation before counting it as income.
- **Self-employment profit:** Uses your per-year **Self-employment profit** override in **Tax inputs** (per partner when filing jointly) if set, else your **Cash Flow → Income** self-employment baseline, added on top of W-2 pay (never subtracted). When contractor deposits (`INCOME_CONTRACTOR`) are detected in synced bank accounts, Meld does not add them automatically (since business expenses aren't visible) and shows a 1-click **Use detected** button to apply the annualized total or pre-fill it for editing.
- **Pre-tax savings & investment income:** Pre-tax 401(k) deferrals and HSA contributions are projected from what your 401(k) and HSA accounts report, and you can also enter annual Section 125 **Pre-tax benefits (medical, FSA)** in **Tax inputs** (excluded from taxable wages and Medicare wages). Dividends, interest and fund distributions come from taxable accounts and bank interest. Account classification uses Plaid's reported subtype or any **Account type** override set on the account's page, and Meld flags imported investment accounts whose plan type isn't clear. The year is projected as this year so far plus whatever came in over the rest of last year, so December distributions count. A dividend's qualified share comes from what the fund holds: its stocks, apart from REITs.

**Realized gains** combine broker CSV verification with a Plaid average-cost fallback:

- **Broker realized-gains CSV upload:** Plaid only reports one aggregate cost basis per holding and no individual tax lots, so specific-lot (Specific ID), FIFO, or wash-sale-adjusted sales can swing your estimated tax substantially. Click **Upload CSV** / **Upload broker CSV** in **Plan → Tax** to upload a YTD realized-gains CSV at any point in the year from **Fidelity** (*Accounts & Trade → Tax Forms & Information → Tax Info YTD → Net long-term / Net short-term → select all accounts & both Short-term and Long-term → Download CSV*), **Vanguard** (*Portfolio → Cost Basis → Realized gains/losses → expand each account → click Download above that account's table* — not the top Download center / Activity OFX `OfxDownload.csv` export, which lacks cost basis), **Charles Schwab** (*Accounts → History → Realized Gain/Loss → Export Details*), E*TRADE, or a generic realized-gains CSV. If your broker exports one CSV per account (such as Vanguard, or Fidelity when a single account is selected), click **Import & add another** to upload multiple account CSVs back-to-back; standalone wash-sale adjustment rows (such as Vanguard's Cost Basis Realized Summary) are folded into the corresponding sale.
- **Sale-level Plaid matching:** Meld strips full account numbers (both inside the CSV and from single-account filenames when no `Account` column is present) to their last 4 digits (`••••1234`), maps each CSV account to your linked taxable account (or counts unlinked accounts separately), and matches CSV sale groups against Plaid sells across settlement-date windows. Matched sales use the broker's exact proceeds, cost basis, and short-term/long-term classification, and subsequent unverified sales in the same ticker build from the updated remaining basis. Re-uploading a newer YTD CSV later in the year replaces prior imported lots for the same year and account without duplicating sales.
- **Unverified sales & basis-mismatch warnings:** Any remaining sales across any taxable account (such as from another broker like Vanguard after uploading Fidelity, or trades after your last CSV upload) fall back to average cost with FIFO holding periods. When unverified sales exist—or when Plaid's current holding cost basis diverges from the average-cost replay—Meld shows a prominent warning banner, names which accounts still have estimated sales in the banner, **Realized sales** card, and upload modal, and lets you filter **All / Estimated / Verified** rows in the **Realized sales** card. You can also enter manual short-term and long-term totals in **Tax inputs** to override all realized-gain figures at once.

- **Net capital losses & carryforwards:** Short-term and long-term gains/losses net against each other first across all taxable accounts (including any prior-year short-term or long-term capital loss carryforwards you enter in **Tax inputs**), and the **Income** card spells out cross-term offsets (for example, `Net long-term gains` showing realized gains less short-term losses). Up to **$3,000** per year (**$1,500** for married filing separately) of any remaining net loss deducts against ordinary income (consuming short-term losses before long-term losses), and the excess carries forward to the next year and is shown on the **Income** card.

## Tax inputs

**Tax inputs** (per year, in `tax_settings`) let you override Profile baselines for one year and enter what Meld can't see:

- W-2 cash pay override for that year (split per partner when filing jointly, with independent fallback to each person's Income baseline, a 1-click **Use detected gross** button when paychecks are detected, and a warning when `$0` or an amount below detected net paychecks is entered)
- self-employment profit for that year (per partner when filing jointly, with a **Fill detected** button when contractor deposits are seen)
- other vested RSUs not tracked in Equity (for example, from a former employer's paystub or W-2)
- other income
- pre-tax 401(k), Section 125 pre-tax benefits (medical, dental, vision, FSA), and HSA contribution overrides
- federal and state withholding—with a **Withholding basis** toggle between **YTD pace** (projected to year-end) and **Full-year / final** (used as entered, e.g. after leaving a job mid-year)—plus estimated payments
- property tax and other itemized deductions
- broker realized-gains CSV uploads (per-sale verification) or manual broker realized-gain totals (top-level override) and prior-year short-term and long-term capital loss carryforwards
- HSA coverage
- whether you have a workplace plan
- a custom state & local rate (%) override (for example, to include NYC, county, or municipal income taxes on top of your state rate)

## Tables

- **Federal:** Brackets, standard deductions, capital gains rates, NIIT, additional Medicare and self-employment tax, the SALT cap and the child tax credit for 2025 and 2026, plus contribution limits and Roth/IRA phase-outs (2025 figures include One Big Beautiful Bill changes).
- **All 50 US states + DC (2025 & 2026):** 9 no-income-tax states, 15 flat-rate states, and 27 progressive jurisdictions (26 states + DC), with state standard deductions, personal/dependent exemptions or credits, CA and NJ HSA add-backs, PA and NJ capital-loss non-conformity (no ordinary-income offset or capital loss carryforward), and CA/MA high-earner surtaxes.
- Tables live in `packages/shared/src/tax-tables.ts`; add future years there when published.

## What's not covered

Treat Meld's figures as rough estimates rather than tax advice. Meld does **not** model complex tax situations, including:

- **Pass-through & business filings:** K-1s (partnerships, S-corps, trusts), Schedule C business expenses, QBI (§199A), and rental depreciation or passive loss rules.
- **Complex investments & equity:** REIT §199A or return-of-capital splits, AMT, ISOs / ESPP dispositions, and unverified specific broker tax lots (upload a broker realized-gains CSV to verify sales; otherwise Meld estimates average cost).
- **Local & specialized state rules:** City and county income taxes (NYC, Maryland counties, PA/OH/IN locals—use **Custom state & local rate (%)** to approximate them), multi-state returns, state-specific credits/deductions, and Washington's capital gains tax.
- **Non-US tax systems:** US federal and state income taxes only.

If any of these apply to your return, use dedicated tax software or a CPA.

## Common planning checks

![Tax Action plan with dated year-end checklist, estimated savings, and expandable holdings with losses](../images/features/tax-actions.png)

**Common planning checks** are simple rules for common W-2 and investment situations, each with an approximate tax impact—not personalized tax advice. They cover:

- tax-loss harvesting progress and candidates (excluding closed `$0`/zero-share settlement rows), with wash-sale warnings for purchases or RSU vests within 30 days in any account and 30-day rebuy lockout dates on already-harvested loss sales
- RSU supplemental withholding gaps and $0 cost-basis checks on vested RSU holdings
- gain harvesting at 0%
- 401(k)/403(b)/TSP room (counting both pre-tax and Roth workplace deferrals toward the shared employee cap), separate governmental 457(b) room (which stacks on top of your 401(k)/403(b) limit), HSA, and IRA room
- a backdoor Roth, with a pro-rata warning when pre-tax IRAs have money in them
- a SEP IRA or solo 401(k) for self-employment income
- Roth conversion room in low brackets
- Required Minimum Distribution (RMD) reminders using SECURE 2.0 start ages (73 for birth years 1951–1959, 75 for 1960+) and the IRS Uniform Lifetime Table across both IRAs and workplace pre-tax accounts
- an underpayment warning

Tap one to ask Ask Meld about it.
