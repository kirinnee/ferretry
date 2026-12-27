/** THROWAWAY (never committed to a branch): the real sign-in card over made-up data, for pictures. ?case=ask|wrong|phone|save  ?theme=studio-dark */
import { createRoot } from 'react-dom/client';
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
};

function build(kind: string) {
  const base = { ...terminalRequest(), target: { kind: 'sign-in', key: 'run' }, prompt: 'Sign in', observed: undefined };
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
        },
      },
    });
  const problem = kind === 'wrong' ? { problem: 'refused' } : {};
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
if (root !== null)
  createRoot(root).render(
    <div className="lg:mx-auto lg:max-w-xl" data-scene-ready="" style={{ padding: '16px 14px' }}>
      <InputCard agentName="Hadi" client={client as never} now={NOW} onDone={() => undefined} request={build(params.get('case') ?? 'ask')} />
    </div>,
  );
