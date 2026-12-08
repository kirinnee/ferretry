/**
 * The browser entry for the Codex segment's first-run pages (r11 O5): the REAL pages over a fixed fake daemon, inside the
 * app's own `StepPageFrame` (the frame the setup flow draws every page in). Nothing reads a network. Every name, path
 * and command below is made up.
 *
 *   ?page=installed|import-choice|conversations
 *         ?theme=<family>-<mode>   &held=1 (a write is held)   &pending=1 (the file read says a held
 *         edit waits until `window.__clearHeld()`)
 *
 * The footer's Next runs the page's registered `commit` the way the shell does; every write the pages make is counted on
 * `window.__puts` and what the footer would say about a refusal is on `window.__nextError`.
 */
import { StepPageFrame } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { ConversationsPage } from '../../../../app/features/onboarding/import/conversations-page.tsx';
import { ImportChoicePage } from '../../../../app/features/onboarding/import-choice-page.tsx';
import { InstalledPage } from '../../../../app/features/onboarding/installed-page.tsx';
import type { StepHost } from '../../../../app/features/onboarding/onboarding-api.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const page = params.get('page') ?? 'installed';

const COPY: Record<string, { title: string; line: string }> = {
  installed: { title: 'Install Codex', line: 'Codex runs your agents on this machine.' },
  'import-choice': { title: 'What to bring over', line: 'Copy your setup from the Codex on this computer.' },
  conversations: { title: 'Conversations', line: 'Your terminal’s Codex history.' },
};

declare global {
  interface Window {
    __puts: unknown[];
    __calls: { route: string; body: unknown }[];
    __nextError: string;
    __clearHeld: () => void;
  }
}
window.__puts = [];
window.__calls = [];
window.__nextError = '';
/** `?pending=1`: the file read says a held edit waits, until the test clears it the way Settings does. */
let heldEdit = params.get('pending') === '1';
window.__clearHeld = () => {
  heldEdit = false;
};

const FILE = 'binary: /fake/bin/codex\npermissionMode: skip\n';
const absent = {
  harness: 'codex',
  location: { state: 'absent', searched: ['/fake/bin'] },
  installed: null,
};
let fileText = FILE;
const table: Record<string, unknown> = {
  'GET /v1/codex/update': absent,
  'GET /v1/runtimes/setup/scan': {
    machine: 'studio-mac',
    format: 'none',
    tools: [
      {
        harness: 'codex',
        label: 'Codex',
        installed: false,
        install: { kind: 'runnable', command: 'npm install -g @fake/codex' },
      },
    ],
    harnesses: [],
    runtimes: [],
    updates: [],
    duplicates: [],
    notes: [],
    importing: { available: true },
  },
  'GET /v1/config/file': () => ({
    path: 'harness-codex.yaml',
    text: fileText,
    etag: 'e1',
    exists: true,
    absolutePath: '/fake/home/config/harness-codex.yaml',
    ...(heldEdit ? { state: 'pending' } : {}),
  }),
  'PUT /v1/config/file': {
    path: 'harness-codex.yaml',
    etag: 'e2',
    outcome: params.get('held') === '1' ? 'pending' : 'applied',
  },
};
const handlers = new Set<(event: unknown) => void>();
const client = {
  call: async (route: string, options?: { readonly body?: { readonly text?: string } }) => {
    window.__calls.push({ route, body: options?.body });
    if (!(route in table)) throw new Error(`no route ${route}`);
    // The fake file keeps what a write put in it, so a card pressed in the browser reads back as it would on a machine.
    if (route === 'PUT /v1/config/file' && options?.body?.text !== undefined) {
      window.__puts.push(options.body);
      fileText = options.body.text;
    }
    const answer = table[route];
    return typeof answer === 'function' ? await (answer as (body: unknown) => unknown)(options?.body) : answer;
  },
  subscribe: (_event: unknown, handler: (event: unknown) => void) => {
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
    };
  },
} as never;
noteClientDaemon(client, 'fy_daemon_fake');

let save: (() => Promise<void>) | null = null;
const step: StepHost = {
  phase: 'daemon',
  appliesTo: [],
  segment: {},
  remember: () => undefined,
  ready: () => undefined,
  skip: () => undefined,
  notNeeded: () => undefined,
  commit: next => {
    save = next;
  },
  done: () => undefined,
  busy: () => undefined,
  next: () => undefined,
  back: () => undefined,
};

const body =
  page === 'installed' ? (
    <InstalledPage client={client} step={step} />
  ) : page === 'conversations' ? (
    <ConversationsPage step={step} />
  ) : (
    <ImportChoicePage client={client} step={step} />
  );

const copy = COPY[page] ?? COPY.installed;
const STEP: Record<string, number> = {
  installed: 1,
  'import-choice': 2,
  conversations: 3,
};
const Scene = () => {
  return (
    <StepPageFrame
      title={copy?.title ?? 'Codex'}
      back={{}}
      later={{}}
      next={{
        label: 'Next',
        onClick: () => {
          window.__nextError = '';
          void (save?.() ?? Promise.resolve()).catch((cause: unknown) => {
            window.__nextError = cause instanceof Error ? cause.message : String(cause);
          });
        },
      }}
      progress={{
        segments: [
          { id: 'machine', label: 'Machine' },
          { id: 'codex', label: 'Codex' },
          { id: 'device', label: 'This device' },
        ],
        current: 'codex',
        step: STEP[page] ?? 1,
        of: 3,
      }}
    >
      {body}
    </StepPageFrame>
  );
};
createRoot(document.getElementById('root') as HTMLElement).render(<Scene />);
