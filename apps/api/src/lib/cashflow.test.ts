import { describe, expect, it } from 'vitest';
import { buildCashflowPeriodBreakdown, type CashflowPeriodRow } from './cashflow';

describe('buildCashflowPeriodBreakdown', () => {
  it('aggregates spending categories, subcategories, counts, and sorting', () => {
    const rows: CashflowPeriodRow[] = [
      { category: 'FOOD_AND_DRINK', subcategory: 'FOOD_AND_DRINK_GROCERIES', merchant: 'Safeway', amount: 320.4, previous: 280, count: 4 },
      { category: 'FOOD_AND_DRINK', subcategory: 'FOOD_AND_DRINK_RESTAURANT', merchant: 'Taqueria', amount: 85.6, previous: 40, count: 2 },
      { category: 'FOOD_AND_DRINK', subcategory: 'FOOD_AND_DRINK_GROCERIES', merchant: 'Trader Joes', amount: 150, previous: 150, count: 3 },
      { category: 'RENT_AND_UTILITIES', subcategory: 'RENT_AND_UTILITIES_GAS_AND_ELECTRICITY', merchant: 'PG&E', amount: 190, previous: 160, count: 1 },
    ];

    const result = buildCashflowPeriodBreakdown(rows);
    expect(result.spending).toBe(746);
    expect(result.previousSpending).toBe(630);
    expect(result.categories).toEqual([
      {
        category: 'FOOD_AND_DRINK',
        amount: 556,
        previous: 470,
        count: 9,
        driver: { merchant: 'Taqueria', amount: 85.6, previous: 40 },
        subcategories: [
          { subcategory: 'FOOD_AND_DRINK_GROCERIES', amount: 470.4, previous: 430, count: 7 },
          { subcategory: 'FOOD_AND_DRINK_RESTAURANT', amount: 85.6, previous: 40, count: 2 },
        ],
      },
      {
        category: 'RENT_AND_UTILITIES',
        amount: 190,
        previous: 160,
        count: 1,
        driver: { merchant: 'PG&E', amount: 190, previous: 160 },
        subcategories: [
          { subcategory: 'RENT_AND_UTILITIES_GAS_AND_ELECTRICITY', amount: 190, previous: 160, count: 1 },
        ],
      },
    ]);
  });

  it('combines a merchant spanning multiple subcategories before choosing driver', () => {
    const rows: CashflowPeriodRow[] = [
      // Costco spans Groceries (+250) and Dining (+200) -> net +450 change vs prior.
      { category: 'FOOD_AND_DRINK', subcategory: 'FOOD_AND_DRINK_GROCERIES', merchant: 'Costco', amount: 250, previous: 0, count: 1 },
      { category: 'FOOD_AND_DRINK', subcategory: 'FOOD_AND_DRINK_RESTAURANT', merchant: 'Costco', amount: 200, previous: 0, count: 1 },
      // Single-subcategory merchant has +300 change, which beats each individual Costco slice but loses to combined Costco.
      { category: 'FOOD_AND_DRINK', subcategory: 'FOOD_AND_DRINK_GROCERIES', merchant: 'Safeway', amount: 300, previous: 0, count: 2 },
    ];

    const [food] = buildCashflowPeriodBreakdown(rows).categories;
    expect(food?.driver).toEqual({ merchant: 'Costco', amount: 450, previous: 0 });
  });

  it('nets refunds out of subcategories and drops zeroed categories', () => {
    const rows: CashflowPeriodRow[] = [
      { category: 'GENERAL_MERCHANDISE', subcategory: 'GENERAL_MERCHANDISE_CLOTHING', merchant: 'Nordstrom', amount: 100, previous: 0, count: 1 },
      { category: 'GENERAL_MERCHANDISE', subcategory: 'GENERAL_MERCHANDISE_CLOTHING', merchant: 'Nordstrom', amount: -100, previous: 0, count: 1 },
      { category: 'FOOD_AND_DRINK', subcategory: 'FOOD_AND_DRINK_GROCERIES', merchant: 'Safeway', amount: 120, previous: 50, count: 2 },
      { category: 'FOOD_AND_DRINK', subcategory: 'FOOD_AND_DRINK_COFFEE', merchant: 'Cafe', amount: -20, previous: 10, count: 1 },
    ];

    const result = buildCashflowPeriodBreakdown(rows);
    expect(result.categories.map((c) => c.category)).toEqual(['FOOD_AND_DRINK']);
    expect(result.categories[0]).toEqual({
      category: 'FOOD_AND_DRINK',
      amount: 100,
      previous: 60,
      count: 3,
      driver: { merchant: 'Safeway', amount: 120, previous: 50 },
      subcategories: [
        { subcategory: 'FOOD_AND_DRINK_GROCERIES', amount: 120, previous: 50, count: 2 },
        { subcategory: 'FOOD_AND_DRINK_COFFEE', amount: 0, previous: 10, count: 1 },
      ],
    });
  });

  it('supports custom categories, null subcategories, and prior-period-only categories', () => {
    const rows: CashflowPeriodRow[] = [
      { category: 'Hobbies', subcategory: 'Woodworking', merchant: 'Rockler', amount: 240, previous: 0, count: 2 },
      { category: 'Hobbies', subcategory: null, merchant: 'Local Shop', amount: 45, previous: 0, count: 1 },
      { category: 'TRAVEL', subcategory: 'TRAVEL_FLIGHTS', merchant: 'United', amount: 0, previous: 650, count: 0 },
    ];

    const result = buildCashflowPeriodBreakdown(rows);
    expect(result.categories).toEqual([
      {
        category: 'Hobbies',
        amount: 285,
        previous: 0,
        count: 3,
        driver: { merchant: 'Rockler', amount: 240, previous: 0 },
        subcategories: [
          { subcategory: 'Woodworking', amount: 240, previous: 0, count: 2 },
          { subcategory: null, amount: 45, previous: 0, count: 1 },
        ],
      },
      {
        category: 'TRAVEL',
        amount: 0,
        previous: 650,
        count: 0,
        driver: { merchant: 'United', amount: 0, previous: 650 },
        subcategories: [{ subcategory: 'TRAVEL_FLIGHTS', amount: 0, previous: 650, count: 0 }],
      },
    ]);
  });

  it('groups cash-flow income by subcategory and sources', () => {
    const rows: CashflowPeriodRow[] = [
      { category: 'INCOME', subcategory: 'INCOME_WAGES', merchant: 'Acme Corp', amount: -5000, previous: -4800, count: 2 },
      { category: 'INCOME', subcategory: 'INCOME_WAGES', merchant: 'Partner Co', amount: -3200, previous: -3000, count: 2 },
      { category: 'INCOME', subcategory: 'INCOME_INTEREST_EARNED', merchant: 'Ally Bank', amount: -45.25, previous: -30, count: 1 },
      { category: 'INCOME', subcategory: null, merchant: 'Rebate', amount: -25, previous: 0, count: 1 },
      { category: 'INCOME', subcategory: 'INCOME_OTHER', merchant: 'Old Bonus', amount: 0, previous: -500, count: 0 },
    ];

    const result = buildCashflowPeriodBreakdown(rows);
    expect(result.income).toBe(8270.25);
    expect(result.previousIncome).toBe(8330);
    expect(result.incomeCategories).toEqual([
      {
        subcategory: 'INCOME_WAGES',
        amount: 8200,
        previous: 7800,
        count: 4,
        sources: [
          { source: 'Acme Corp', amount: 5000, previous: 4800, count: 2 },
          { source: 'Partner Co', amount: 3200, previous: 3000, count: 2 },
        ],
      },
      {
        subcategory: 'INCOME_INTEREST_EARNED',
        amount: 45.25,
        previous: 30,
        count: 1,
        sources: [{ source: 'Ally Bank', amount: 45.25, previous: 30, count: 1 }],
      },
      {
        subcategory: null,
        amount: 25,
        previous: 0,
        count: 1,
        sources: [{ source: 'Rebate', amount: 25, previous: 0, count: 1 }],
      },
      {
        subcategory: 'INCOME_OTHER',
        amount: 0,
        previous: 500,
        count: 0,
        sources: [{ source: 'Old Bonus', amount: 0, previous: 500, count: 0 }],
      },
    ]);
  });
});
