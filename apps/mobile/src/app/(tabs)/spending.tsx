import { BudgetsTab } from '@/components/spending/budgets-tab';
import { IncomeTab } from '@/components/spending/income-tab';
import { OverviewTab } from '@/components/spending/overview-tab';
import { RecurringTab } from '@/components/spending/recurring-tab';
import { TransactionsTab } from '@/components/spending/transactions-tab';
import { TabbedHeader } from '@/components/tabbed-header';
import { useTabParam } from '@/hooks/use-tab-param';

const TABS = [
  { value: 'overview', label: 'Overview' },
  { value: 'income', label: 'Income' },
  { value: 'transactions', label: 'Transactions' },
  { value: 'recurring', label: 'Recurring' },
  { value: 'budgets', label: 'Budgets' },
] as const;

export default function SpendingScreen() {
  const [tab, setTab] = useTabParam(TABS);
  // Each tab owns its Screen, since they scroll differently (Transactions is a list). All are wide so the header stays put.
  const header = (
    <TabbedHeader
      title="Cash Flow"
      description="Income, spending, recurring bills, and budgets — all in one place."
      options={[...TABS]}
      value={tab}
      onChange={setTab}
    />
  );
  if (tab === 'income') return <IncomeTab header={header} />;
  if (tab === 'transactions') return <TransactionsTab header={header} />;
  if (tab === 'recurring') return <RecurringTab header={header} />;
  if (tab === 'budgets') return <BudgetsTab header={header} onOpenIncome={() => setTab('income')} />;
  return <OverviewTab header={header} onOpenIncome={() => setTab('income')} onOpenBudgets={() => setTab('budgets')} />;
}
