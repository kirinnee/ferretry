/** THROWAWAY: the REAL ChoiceList (mode one) as the sign-in page draws it, before and after the proposed tick for a Ready row. ?fix=1 adds the proposal. Made-up names. */
import { ChoiceList, type ChoiceListOption } from '@ferretry/app';
import { LivingBackground } from '@ferretry/app/ui';
import { createRoot } from 'react-dom/client';
import { Page } from '../../../../app/features/express/pages.tsx';
import '../../../../app/features/express/express.css';
import '../../../../app/features/setup-flow/flow.css';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
if (params.get('fix') === '1') {
  const style = document.createElement('style');
  style.textContent = `
.fy-spf__body .fy-cl[data-mode='one'] .fy-cl__row[data-status='ready'] .fy-cl__tick {
  background: var(--ok-bg);
  border-color: var(--ok-border);
  color: var(--ok);
}`;
  document.head.appendChild(style);
}
const options: ChoiceListOption[] = [
  { id: 'claude-code', title: 'Claude Code', value: 'Signed in as anna@example.com', status: 'ready', statusLabel: 'Ready' },
  { id: 'codex', title: 'Codex', status: 'needs-sign-in' as never },
  { id: 'kiro', title: 'Kiro', value: 'Signed in as anna@example.com', status: 'ready', statusLabel: 'Ready' },
];
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      <Page title="Sign in to your AI tools" line="One ready tool is enough." page="tick" pose="sit" back={{ onClick: () => undefined }} next={{ label: 'Next' }}>
        <ChoiceList
          mode="one"
          label="Sign in to your AI tools"
          groups={[{ id: 'tools', label: 'AI tools', options }]}
          value="codex"
          onChange={() => undefined}
        />
      </Page>
    </div>,
  );
