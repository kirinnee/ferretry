/**
 * Browser entry for the card a refused move shows: the REAL `MovePage` (form, refusal card, Move now, done) over a daemon that
 * answers from memory. The first move is refused the way the daemon refuses (`409 move_refused` with the inventory, in the daemon's
 * own words; `tests/unit/app/move/refusal-contract.test.ts` holds those words to the real `describeInflight`), the forced one is
 * accepted. Every call lands on `window.__calls`. All names are made up. No network.
 *
 *   ?theme=<family>-<mode>   or   ?style=<pack>&palette=<palette>&mode=light|dark
 *   ?items=one|jobs|many|none|long    what the refusal lists (default one)
 *   ?name=<ferret name>
 *   ?models=none|one|many|long    the models the other login offers (default many)
 *   ?long=1    long names: the ferret, the logins and the models
 */
import type { ChosenFerretAccount } from '../../../../contract/index.ts';
import { createRoot } from 'react-dom/client';
import type { FerretsClient } from '../../../../app/lib/client.ts';
import type { AccountSlotField } from '../../../../app/features/move/account-slot.tsx';
import { MovePage } from '../../../../app/features/move/move-page.tsx';

const params = new URLSearchParams(window.location.search);
const dataset = document.documentElement.dataset;
if (params.has('style')) {
  const mode = params.get('mode') ?? 'light';
  dataset.style = params.get('style') ?? 'studio';
  dataset.palette = params.get('palette') ?? 'studio';
  dataset.mode = mode;
  dataset.theme = `${dataset.palette}-${mode}`;
} else dataset.theme = params.get('theme') ?? 'studio-light';

const LONG = params.get('long') === '1';
const NAME = params.get('name') ?? (LONG ? 'Willow-the-very-patient-ferret-of-the-north-orchard' : 'Willow');
const ITEMS = params.get('items') ?? 'one';

const plain = (label: string, age: string) => ({
  kind: 'process',
  verdict: 'unknown',
  title: `${label} — a command the agent is running; it stops when the ferret moves.`,
  age,
  blocks: true,
  backgroundJob: true,
  pid: 4101,
});
const KEPT = {
  kind: 'process',
  verdict: 'safe_to_kill',
  title: 'attachment to job nightly-build (kept; re-attach after the move)',
  detail: 'fy job attach 0123456789ab',
  age: '3m',
  blocks: false,
};
const LISTS: Record<string, readonly object[]> = {
  one: [plain('nix develop --command bash -c "bun install && bun run build"', '48s')],
  jobs: [
    plain('git clone https://example.test/org/a-very-long-repository-name-for-checking-wrapping.git', '30s'),
    KEPT,
  ],
  many: ['bun test packages/example', 'cargo build --release', 'make all', 'rg -n thing src', 'sleep 600'].map(label =>
    plain(label, '2m'),
  ),
  none: [],
  long: [plain(`${'a-very-long-program-name-without-any-break/'.repeat(4)}run`, '1h')],
};
const REFUSAL = {
  error: 'refused',
  code: 'move_refused',
  inflight: { status: 'running', turn: 4, blockedBy: 'unknown', restartsWithCli: 2, items: LISTS[ITEMS] ?? LISTS.one },
};

const SUMMARY = {
  id: 'willow-1',
  name: NAME,
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  runtime: LONG ? 'claude-main-with-a-long-login-name-1' : 'claude-main',
  model: 'claude-opus-5',
  folder: '/work/example',
  state: 'working',
  createdAt: '2026-11-01T08:00:00.000Z',
  stateAt: '2026-11-01T09:30:00.000Z',
};

interface Recorded {
  route: string;
  body: unknown;
}
const calls: Recorded[] = [];
(window as unknown as { __calls: Recorded[] }).__calls = calls;

const client = {
  call: async <Answer,>(route: string, init?: { body?: { forceInflight?: boolean } }): Promise<Answer> => {
    calls.push({ route, body: init?.body });
    if (route === 'GET /v1/ferrets/:ferretId') return SUMMARY as Answer;
    if (route === 'POST /v1/ferrets/:ferretId/move') {
      if (init?.body?.forceInflight === true) return { ...SUMMARY, runtime: 'claude-other' } as Answer;
      throw Object.assign(new Error('a command is running'), { status: 409, code: 'move_refused', body: REFUSAL });
    }
    throw new Error(`no route ${route}`);
  },
} as FerretsClient;

const MODELS_OF: Record<string, ChosenFerretAccount['models']> = {
  none: [],
  one: [{ id: 'claude-opus-5', label: 'Opus 5.6', available: true }],
  many: [
    { id: 'claude-opus-5', label: 'Opus 5.6', available: true },
    { id: 'claude-sonnet-5', label: 'Sonnet 5.5', available: true },
    { id: 'claude-haiku-5', label: 'Haiku 5.5', available: true },
    { id: 'claude-opus-5-legacy', label: 'Opus 5.2', available: false },
  ],
  long: [
    {
      id: 'claude-opus-5',
      label: 'Opus 5.6 (preview of the very long named model, for checking wrapping)',
      available: true,
    },
    { id: 'claude-sonnet-5', label: 'Sonnet 5.5', available: true },
  ],
};
const MODELS = params.get('models') ?? 'many';
const OTHER: ChosenFerretAccount = {
  wrapper: LONG ? 'claude-other-with-a-long-login-name-2' : 'claude-other',
  displayName: LONG ? 'Other login with a very long display name for checking wrapping' : 'Other login',
  kind: 'claude-code',
  defaultModel: MODELS === 'none' ? null : 'claude-opus-5',
  models: MODELS_OF[MODELS] ?? [],
};
const slot = (field: AccountSlotField) => (
  <div className="fy-slot" data-slot="ferrets.move-account">
    {/* biome-ignore lint/a11y/useSemanticElements: a stand-in for the contributed picker */}
    <div className="fy-panel" role="group" aria-labelledby={field.labelId}>
      <button
        aria-pressed={field.value === OTHER.wrapper}
        className="kt-btn min-h-[44px]"
        data-account={OTHER.wrapper}
        style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        onClick={() => {
          field.onValueChange(OTHER.wrapper);
          field.onChosen(OTHER);
        }}
        type="button"
      >
        {OTHER.displayName}
      </button>
    </div>
  </div>
);

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <MovePage client={client} ferret="willow-1" onClose={() => undefined} slot={slot} />
    </div>,
  );
