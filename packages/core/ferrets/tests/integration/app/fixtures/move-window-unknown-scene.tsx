/**
 * Browser entry for the move page's "Context window: unknown" note: the REAL ChangeAccount, one fake account slot, on the
 * real tokens. Fake data, no network.
 *
 *   ?style=<style id>&palette=<palette id>&mode=light|dark
 */
import { createRoot } from 'react-dom/client';
import { ChangeAccount } from '../../../../app/features/move/change-account.tsx';
import { chosenAccount, fakeSlot } from '../../../unit/app/move/slot.tsx';
import { summaryOf } from '../../../unit/app/move/support.ts';

const params = new URLSearchParams(window.location.search);
const root = document.documentElement;
root.setAttribute('data-style', params.get('style') ?? 'studio');
root.setAttribute('data-palette', params.get('palette') ?? 'studio');
root.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');

const ATOMI = chosenAccount('codex-auto-atomi', 'codex', {
  displayName: 'Fake Codex',
  defaultModel: 'gpt-5.6-terra',
  models: [{ id: 'gpt-5.6-terra', available: true }],
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="mx-auto max-w-[640px] p-4" data-case="move-window-unknown">
    <ChangeAccount
      askToStopJobs={async () => ({ messageId: 'm1', jobs: [], alreadyAsked: false })}
      move={async () => summaryOf({ id: 'wren', state: 'stopped' })}
      onCancel={() => undefined}
      onMoved={() => undefined}
      slot={fakeSlot([ATOMI])}
      summary={summaryOf({
        id: 'wren',
        harness: 'codex',
        runtime: 'codex-auto-loge',
        model: 'gpt-5.6-sol[1m]',
        state: 'stopped',
      })}
    />
  </main>,
);
