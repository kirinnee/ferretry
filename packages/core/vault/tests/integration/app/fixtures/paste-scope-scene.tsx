/**
 * The browser entry for the secure-copy paste card that saves a key into a PROJECT (docs/secure-copy.md › Where a copy
 * can go), over FAKE data: the REAL `InputCard` over a recording client. The "Into" row names the secret, its scope and
 * that it is new; `?replace=1` draws the amber "replaces the value" case.
 *
 * With `?window=<kind>` it draws the Requests window over a card that takes a value instead (`value-window.tsx`).
 *
 *   ?theme=<family>-<mode>   ?style=<style id>   ?replace=1   ?scope=machine
 */
import { createRoot } from 'react-dom/client';
import { InputCard } from '../../../../app/features/input/input-card.tsx';
import { ValueWindow } from './value-window.tsx';
import { COPY_SOURCE, pasteRequest, recordingClient } from '../../../support/app/input-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';

const NOW = Date.parse('2026-12-19T00:00:00.000Z');
const exists = params.get('replace') === '1';
const machine = params.get('scope') === 'machine';
const request = pasteRequest({
  target: machine
    ? { kind: 'secret', key: 'OPENAI_API_KEY' }
    : { kind: 'secret', key: 'OPENAI_API_KEY', scope: 'project' },
  observed: machine
    ? { kind: 'secret', name: 'OPENAI_API_KEY', exists }
    : { kind: 'secret', name: 'OPENAI_API_KEY', exists, scope: 'project', scopeId: 'shop' },
  source: { ...COPY_SOURCE, from: { kind: 'browser', origin: 'https://platform.openai.com' }, length: 51 },
  risk: exists
    ? { level: 'amber', reason: 'This replaces the value the secret holds now; the old value is gone for good.' }
    : {
        level: 'green',
        reason: `Saved encrypted ${machine ? 'on this machine' : 'in project shop'}; ferrets can use it by name and never read it.`,
      },
  expiresAt: new Date(NOW + 10 * 60_000).toISOString(),
});
const { client, calls } = recordingClient(async () => ({}));
// The test reads what the press sent.
const record = (made: unknown[]): void => {
  (window as unknown as { __calls: unknown[] }).__calls = made;
};
record(calls);

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    params.has('window') ? (
      <ValueWindow onCalls={record} params={params} />
    ) : (
      <div className="mx-auto max-w-xl p-4" data-scene-ready="">
        <InputCard client={client as never} now={NOW} onDone={() => undefined} request={request} />
      </div>
    ),
  );
