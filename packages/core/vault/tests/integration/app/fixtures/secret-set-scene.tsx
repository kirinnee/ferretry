/**
 * The browser entry for the card of many secrets (docs/input-requests.md, "Typed secrets and ordinary rows on one
 * card"), over FAKE data: the REAL `InputCard` over a recording client. Every name here is made up.
 *
 *   ?theme=<family>-<mode>   ?style=<style id>   ?style=paint&palette=watercolour&mode=light (the Paint look)   ?form=1 (two secret rows beside two ordinary ones)   ?half=1 (a half-done press)
 */
import { createRoot } from 'react-dom/client';
import { InputCard } from '../../../../app/features/input/input-card.tsx';
import { InputRequestSchema } from '../../../../contract/index.ts';
import { recordingClient, terminalRequest } from '../../../support/app/input-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';
if (params.has('palette')) {
  document.documentElement.setAttribute('data-palette', params.get('palette') ?? 'studio');
  document.documentElement.setAttribute('data-mode', params.get('mode') ?? 'light');
}

const NOW = Date.parse('2026-12-19T00:00:00.000Z');
const form = params.get('form') === '1';
const half = params.get('half') === '1';

const SECRETS = [
  { id: 'a', kind: 'secret', name: 'DEMO_PHONE_KEY', scope: 'project', why: 'signs the demo phone page in' },
  { id: 'b', kind: 'secret', name: 'DEMO_SMS_TOKEN', why: 'already stored: the new one replaces it' },
  { id: 'c', kind: 'secret', name: 'DEMO_SPARE_KEY', why: 'left empty on purpose' },
  { id: 'd', kind: 'secret', name: 'DEMO_ONLY_ME', scope: 'ferret', why: 'used by this ferret alone' },
  { id: 'e', kind: 'secret', name: 'DEMO_ANY_SITE', why: 'any demo site may use this one' },
] as const;
const FORM_ROWS = [
  SECRETS[0],
  SECRETS[1],
  { id: 'region', kind: 'one', label: 'Which demo region?', options: ['EU', 'US'] },
  { id: 'note', kind: 'text', label: 'Anything the ferret should know?' },
] as const;
const rows = form ? FORM_ROWS : SECRETS;
const facts = {
  a: { name: 'DEMO_PHONE_KEY', exists: false, scope: 'project', scopeId: 'demo' },
  b: { name: 'DEMO_SMS_TOKEN', exists: true },
  c: { name: 'DEMO_SPARE_KEY', exists: false },
  d: { name: 'DEMO_ONLY_ME', exists: false, scope: 'ferret', scopeId: 'hadi' },
  e: { name: 'DEMO_ANY_SITE', exists: false },
} as const;

const request = InputRequestSchema.parse({
  ...terminalRequest(),
  target: { kind: 'secrets', key: 'set', rows },
  prompt: 'I need these to run the demo phone page',
  fields: rows.map(row => ({
    id: row.id,
    label: 'name' in row ? row.name : row.label,
    sensitivity: row.kind === 'secret' ? 'secret' : 'plain',
  })),
  observed: {
    kind: 'secrets',
    rows: rows
      .filter(row => row.kind === 'secret')
      .map(row => ({ id: row.id, ...facts[row.id as keyof typeof facts] })),
  },
  expiresAt: new Date(NOW + 10 * 60_000).toISOString(),
  ...(half
    ? {
        results: [
          { id: 'a', status: 'saved' },
          {
            id: 'b',
            status: 'refused',
            sentence: 'A value with this name exists and "Replace it" was not ticked, so nothing was saved for it.',
          },
        ],
      }
    : {}),
});
const { client, calls } = recordingClient(async () => ({}));
// The test reads what the press sent.
(window as unknown as { __calls: unknown[] }).__calls = calls;

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-xl p-4" data-scene-ready="">
      <InputCard client={client as never} now={NOW} onDone={() => undefined} request={request} />
    </div>,
  );
