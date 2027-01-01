/**
 * The Requests window of the app over one made-up question: may a ferret use a worker computer? `?minutes=<asked for>`; every text on the
 * card is as long as it may be. The window, its row of answers and the card are the real ones; the machine behind them is made up.
 */
import { openRequest, useRegisterRequestKind } from '@ferretry/app';
import { REACHES_MAX, WHY_MAX } from '@ferretry/plugin-remotes/contract';
import { useEffect, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { RequestsHost } from '../../../../../../core/asks/app/features/requests/requests-host.tsx';
import { workerAskKind } from '../../../../app/request/ask-kind.tsx';
import type { OpenAsk } from '../../../../contract/index.ts';

const MACHINE = 'garden';
const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'paint-light';
document.documentElement.dataset.style = params.get('style') ?? 'paint';

const longest = (sentence: string, most: number): string => `${sentence.repeat(most).slice(0, most - 1)}.`;
const ask = {
  ask: 'A1',
  ferret: 'mfern000-0000000a',
  ferretName: 'fern',
  worker: {
    id: `fy_device_id_${'w'.repeat(22)}`,
    name: 'office-box',
    itself: 'build-07',
    user: 'deploy',
    reaches: longest('The office network and the database for trying things. ', REACHES_MAX),
    can: ['run', 'terminal'],
  },
  connected: true,
  minutes: Number(params.get('minutes') ?? '1440'),
  why: longest('The reports of last night came late, and the log of that computer says why. ', WHY_MAX),
  askedAt: Date.now() - 5_000,
} as OpenAsk;

const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/worker-access') return { workers: [], asks: [ask], grants: [] };
    throw new Error(`the picture asks nothing of ${route}`);
  },
};

function AskWindow() {
  const kind = useMemo(() => workerAskKind(client as never), []);
  useRegisterRequestKind(MACHINE, 'worker-access.ask', kind);
  useEffect(() => openRequest({ daemon: MACHINE, ask: 'A1' }), []);
  return <RequestsHost client={{} as never} daemon={MACHINE} />;
}

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<AskWindow />);
