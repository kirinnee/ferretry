/**
 * The browser entry for the code card (one one-time code: the number pad under one line), over FAKE data: the REAL
 * `InputCard`, embedded as the Requests modal draws it, over a recording client.
 *
 *   ?theme=<family>-<mode>   ?style=<style id>
 */
import { createRoot } from 'react-dom/client';
import { InputCard } from '../../../../app/features/input/input-card.tsx';
import { pageRequest, recordingClient } from '../../../support/app/input-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';

const NOW = Date.parse('2026-11-10T00:00:00.000Z');
const request = pageRequest({
  sensitivity: 'code',
  prompt: 'Enter the code we sent you',
  fields: [{ id: 'value', label: 'Code', sensitivity: 'code' }],
  pictured: true,
  risk: { level: 'green', reason: 'One-time code: the ferret can see it.' },
  saved: {
    offers: [{ id: 'gh', label: 'GitHub work', fills: 'totp', matched: true, primary: true, signIn: 'si1' }],
  },
  expiresAt: new Date(NOW + 252_000).toISOString(),
});
const { client } = recordingClient(async () => ({}));

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-xl p-4" data-scene-ready="">
      <InputCard
        agentName="deploy"
        client={client as never}
        embedded
        now={NOW}
        onDone={() => undefined}
        request={request}
      />
    </div>,
  );
