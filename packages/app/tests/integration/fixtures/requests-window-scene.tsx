/** The Requests window that comes by itself, over a page being typed in. Made-up data only. ?many=3 ?own=1 ?theme=studio-dark */
import { type RequestCard, type RequestKind, useRegisterRequestKind } from '@ferretry/app';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { POPUP } from '../../../../core/asks/app/features/requests/popup-guards.ts';
import { RequestsHost } from '../../../../core/asks/app/features/requests/requests-host.tsx';
import { heldChangeCard } from '../../../../core/kernel/app/config-files/held-change-request.tsx';

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
POPUP.pauseMs = 0;
POPUP.liveAfterMs = 500;

const many = Number(params.get('many') ?? '1');
const words = [
  'lets agents change Ferretry settings on their own',
  'lets agents install tools without asking',
  'lets agents merge pull requests when you say “ask me”',
];
const cards: RequestCard[] = Array.from({ length: many }, (_, index) =>
  heldChangeCard({ call: () => new Promise(() => undefined) } as never, {
    path: ['harness-ferretry.yaml', 'tools.yaml', 'pulls.yaml'][index % 3] ?? 'tools.yaml',
    etag: `e${index}`,
    changes: [words[index % 3] ?? words[0] ?? ''],
    madeByLine: params.has('own')
      ? 'Made by your own save.'
      : 'Made by the ferret :wren (named by its session credential).',
    ...(params.has('own') ? { ownSave: true } : { ferretName: 'wren' }),
    ...(params.has('also') ? { alsoOwnSave: true } : {}),
  }),
);
// A person's own change shows up AFTER their press (the daemon holds it when the save comes back).
let released = !params.has('own');
let wake: (() => void) | undefined;
addEventListener(
  'pointerdown',
  () => {
    released = true;
    setTimeout(() => wake?.(), 50);
  },
  true,
);
const kind: RequestKind = {
  list: async () => (released ? cards : []),
  subscribe: listener => {
    wake = listener;
    return () => {
      wake = undefined;
    };
  },
};

function Page() {
  useRegisterRequestKind('scene', 'held', kind);
  return (
    <main style={{ minHeight: '100dvh', padding: 16 }}>
      <h1 style={{ fontSize: 20, margin: 0 }}>Garden project</h1>
      <p>Pull requests: ask me</p>
      <label style={{ display: 'block', marginTop: 24 }}>
        Message
        <textarea data-box rows={3} style={{ display: 'block', width: '100%' }} />
      </label>
      <button data-save type="button" style={{ marginTop: 12 }}>
        Save settings
      </button>
      <RequestsHost client={{} as never} daemon="scene" />
    </main>
  );
}
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
