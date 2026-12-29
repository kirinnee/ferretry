/** THROWAWAY (never committed to a branch): the real sign-in card over made-up data, for pictures. ?case=ask|wrong|phone|save  ?theme=studio-dark */
import { createRoot } from 'react-dom/client';
import { Dialog } from '@ferretry/app/ui';
import { InputCard } from '../../../../app/features/input/input-card.tsx';
import { InputRequestSchema } from '../../../../contract/index.ts';
import { recordingClient, terminalRequest } from '../../../support/app/input-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';

const NOW = Date.parse('2026-12-27T00:00:00.000Z');
const LONG =
  params.get('addr') === 'long'
    ? 'https://sign-in.a-very-long-name-for-a-made-up-service-host.accounts.example.com'
    : params.get('addr') === 'xn'
      ? 'https://xn--bcher-kva.example.com'
      : 'https://login.example.com';
const OTHER = params.get('addr') === 'long' ? 'https://auth.example.com' : 'https://login.example.com';
const APP = 'https://app.example.com';
const FIELDS = {
  username: { id: 'username', label: 'Username', sensitivity: 'plain' },
  password: { id: 'password', label: 'Password', sensitivity: 'secret' },
  code: { id: 'code', label: 'Code', sensitivity: 'code' },
};
const ID = params.get('addr') === 'long' ? 'https://auth.example.com' : 'https://id.example.com';

function build(kind: string) {
  const base = { ...terminalRequest(), target: { kind: 'sign-in', key: 'run' }, prompt: 'Sign in', observed: undefined };
  if (kind.startsWith('all') || kind.startsWith('saved')) {
    const email = kind === 'all-email';
    return InputRequestSchema.parse({
      ...base,
      fields: kind.startsWith('saved') ? [FIELDS.username] : email ? [FIELDS.username, FIELDS.password] : [FIELDS.username, FIELDS.password, FIELDS.code],
      signIn: {
        start: LONG,
        mode: 'all',
        phase: 'ask',
        steps: [
          { origin: LONG, kind: 'username', state: 'now' },
          { origin: ID, kind: 'password', state: 'next' },
          { origin: ID, kind: 'code', state: 'next' },
        ],
        ...(kind.startsWith('saved')
          ? { saved: { entry: 'EXAMPLE', label: 'Example account', username: 'sam@example.com', makesCode: kind === 'saved-made' } }
          : {}),
      },
    });
  }
  if (kind === 'phone')
    return InputRequestSchema.parse({
      ...base,
      fields: [FIELDS.password],
      signIn: {
        start: LONG,
        mode: 'steps',
        phase: 'person',
        number: '47',
        steps: [
          { origin: LONG, kind: 'login', state: 'done' },
          { origin: LONG, kind: 'phone', state: 'now' },
        ],
      },
    });
  if (kind === 'save')
    return InputRequestSchema.parse({
      ...base,
      fields: [FIELDS.password],
      signIn: {
        start: LONG,
        mode: 'steps',
        phase: 'save',
        steps: [
          { origin: LONG, kind: 'username', state: 'done' },
          { origin: OTHER, kind: 'password', state: 'done' },
          { origin: OTHER, kind: 'code', state: 'done' },
        ],
        save: {
          uses: [
            { role: 'username', origin: LONG },
            { role: 'password', origin: OTHER },
          ],
          name: 'Example account',
          username: 'sam@example.com',
          askCodeFrom: true,
          pressed: 'Not now',
          landed: APP,
          until: new Date(NOW + 10 * 60_000).toISOString(),
          ...(params.get('failed') === '1' ? { failed: true, askCodeFrom: false } : {}),
        },
      },
    });
  const problem = kind === 'wrong' ? { problem: params.get('failed') === '1' ? 'saved_unusable' : 'refused' } : {};
  return InputRequestSchema.parse({
    ...base,
    fields: [FIELDS.password],
    signIn: {
      start: LONG,
      mode: 'steps',
      phase: 'ask',
      steps: [
        { origin: LONG, kind: 'username', state: 'done' },
        { origin: LONG, kind: 'password', state: 'now', ...problem },
        { origin: LONG, kind: 'code', state: 'next' },
      ],
    },
  });
}

const { client } = recordingClient(async () => ({}));
const root = document.getElementById('root');
const request = build(params.get('case') ?? 'ask');
const card = (
  <InputCard
    agentName="Hadi"
    client={client as never}
    embedded={params.get('dialog') === '1'}
    now={NOW}
    onDone={() => undefined}
    request={request}
  />
);
if (root !== null)
  createRoot(root).render(
    params.get('dialog') === '1' ? (
      <div data-scene-ready="">
        <Dialog ariaLabel="A ferret needs you" closeLabel="Not now" onClose={() => undefined} open title="A11 · Hadi signs in" width="34rem">
          {card}
        </Dialog>
      </div>
    ) : (
      <div className="lg:mx-auto lg:max-w-xl" data-scene-ready="" style={{ padding: '16px 14px' }}>
        {card}
      </div>
    ),
  );
