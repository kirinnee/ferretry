/**
 * The browser entry for the quiet line of a watch its ferret started for itself (`AloneCard`): the app's OWN style entry and the card's own stylesheet,
 * a fake client with made-up words, and nothing else. ?theme=<family>-<mode>  ?style=<pack>  ?long=1 draws a long command.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import '../../../../../app/src/styles/index.css';
import '../../../../../app/src/ui/design-system.css';
import { AloneCard } from '../../../app/features/ask-cards/alone-card.tsx';
import { aloneAskKey } from '../../../contract/ask-keys.ts';
import { watchRow } from '../../unit/app/ask-cards-rig.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';

const target =
  params.get('long') === '1'
    ? `./check-oak.sh ${'--flag-with-a-long-name '.repeat(8)}--last`
    : 'bun test packages/oak --bail';
let state = 'active';
const client: Pick<PluginClient, 'call'> = {
  call: async <T,>(route: string): Promise<T> => {
    if (route === 'POST /v1/watches/:task/stop') {
      state = 'stopped';
      return {} as T;
    }
    return watchRow({ approval: 'approved', startedAlone: true, state }, target) as T;
  },
};
void aloneAskKey;

createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ padding: 16 }} data-scene="alone">
    <AloneCard
      card={{ kind: 'alone', task: 'F12', generation: 1 }}
      client={client}
      name="the watch “Sort the pine ledger”"
    />
  </div>,
);
