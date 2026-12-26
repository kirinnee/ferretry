/** THROWAWAY (never merged): real app piece for the website, segment 2, over MADE-UP data. */
import { revealFold } from '@ferretry/app/ui';
import { createRoot } from 'react-dom/client';
import { SystemPage } from '../../../../../usage/app/features/system/system-page.tsx';
import { insightsTimeZonePreference } from '../../../../../usage/app/lib/insights-time-zone.ts';
import { fakeClient } from '../../../../../usage/tests/unit/app/support/client.ts';
import { daemonConnection } from '../../../../../usage/tests/unit/app/support/shell.ts';
import { strainedView } from '../../../../../usage/tests/unit/app/support/system-view.ts';
const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "studio-light";
const piece = params.get("piece") ?? "";
function Box({ name, children }: { readonly name: string; readonly children: React.ReactNode }) {
  return (
    <div data-shot={name} style={{ background: "var(--bg)", color: "var(--fg)", boxSizing: "border-box", width: "min(100%, 724px)", padding: "12px" }}>
      {children}
    </div>
await insightsTimeZonePreference.write('America/Los_Angeles');
for (const id of ['system-ferrets', 'system-waiting']) revealFold('system', id);
createRoot(document.getElementById('root') as HTMLElement).render(
  <Box name="limits-system">
    <SystemPage
      client={fakeClient({ 'GET /v1/usage/system': () => strainedView() })}
      connection={daemonConnection({ daemonId: 'laptop' })}
      onNavigate={() => undefined}
      pollMs={3_600_000}
    />
  </Box>,
);
