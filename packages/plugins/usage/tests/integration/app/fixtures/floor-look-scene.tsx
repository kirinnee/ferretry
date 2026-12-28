/** THROWAWAY LOOK: the real ledger over an answer the test computed with the real daemon functions (invented prices). */
import { createRoot } from 'react-dom/client';
import { AnalyticsResultTable } from '../../../../app/features/analytics/analytics-result-table.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const response = (window as unknown as { __FLOOR__: never }).__FLOOR__;
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main style={{ maxWidth: 1_056, margin: '0 auto', padding: 12, background: 'var(--bg)', color: 'var(--fg)' }}>
      <AnalyticsResultTable response={response} today="2027-01-04" />
    </main>,
  );
