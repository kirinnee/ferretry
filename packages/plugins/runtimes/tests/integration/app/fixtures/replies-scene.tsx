/**
 * Browser entry for "the Replies control looks right": the REAL Runtimes tab, opened on one runtime's own page, over a
 * scripted machine (fake data only, no daemon). A pick is sent as the real `runtime.channel` change and the scene answers it,
 * so the page shows the result of the click.
 *
 *   ?runtime=<name>   the runtime page to open: codex-live | codex-off | codex-normal | kiro-trust | claude-work | kiro-work | dsh-work | ferretry-work
 *   ?theme=<family>-<mode>
 */
import { createRoot } from 'react-dom/client';
import { RuntimesTab } from '../../../../app/features/fleet/runtimes/runtimes-tab.tsx';
import { machineDetailHash } from '../../../../app/features/fleet/runtimes/machine-data.ts';
import type { LiveRuntimesClient } from '../../../../app/lib/client.ts';
import type { ChannelView, RuntimeView } from '../../../../contract/index.ts';
import { APPLIED, machine, READS, runtime, stagedFrom } from '../../../unit/app/features/fleet/account-support.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const opened = params.get('runtime') ?? 'codex-live';

const choice = (
  asked: ChannelView['asked'],
  defaultsTo: 'typed' | 'protocol',
  liveRepliesOn: boolean,
): ChannelView => ({
  asked,
  resolved: asked === 'default' ? defaultsTo : asked === 'typed' ? 'typed' : 'protocol',
  replies: { control: 'choice', protocol: 'app-server', defaultsTo, liveRepliesOn },
});
/** Kiro: Live is the default only when its workspace is trusted, so the daemon words the default as conditional. */
const KIRO_CONDITION =
  'Kiro starts Live by default only when its workspace is trusted (trustWorkspace); otherwise it stays Normal.';
const conditional: ChannelView = {
  asked: 'default',
  resolved: 'protocol',
  replies: {
    control: 'choice',
    protocol: 'acp',
    defaultsTo: 'protocol',
    liveRepliesOn: true,
    defaultCondition: KIRO_CONDITION,
  },
};
/** Copilot (A703): the default stays Normal, which keeps Copilot's own folder approval; Live skips it. */
const copilotDefault: ChannelView = {
  asked: 'default',
  resolved: 'typed',
  replies: {
    control: 'choice',
    protocol: 'acp',
    defaultsTo: 'typed',
    liveRepliesOn: true,
    choiceNotes: {
      protocol: "No folder approval prompt: Copilot's native one is skipped.",
      typed: "Keeps Copilot's native folder approval.",
    },
    newAgentsOnly: true,
  },
};
const line = (text: string): ChannelView => ({
  asked: 'default',
  resolved: 'typed',
  replies: { control: 'line', line: text },
});

let runtimes: RuntimeView[] = [
  runtime({
    name: 'codex-live',
    harness: 'codex',
    credential: { id: 'codex-personal', store: 'host', label: 'personal', status: 'ready' },
    channel: choice('default', 'protocol', true),
  }),
  runtime({
    name: 'codex-off',
    harness: 'codex',
    credential: { id: 'codex-personal', store: 'host', label: 'personal', status: 'ready' },
    channel: choice('default', 'typed', false),
  }),
  runtime({
    name: 'codex-normal',
    harness: 'codex',
    credential: { id: 'codex-personal', store: 'host', label: 'personal', status: 'ready' },
    channel: choice('typed', 'protocol', true),
  }),
  runtime({ name: 'kiro-trust', harness: 'kiro', channel: conditional }),
  runtime({ name: 'copilot-default', harness: 'copilot', channel: copilotDefault }),
  runtime({
    name: 'claude-work',
    channel: line('Claude Code shows live text from its screen; there is no protocol to switch.'),
  }),
  runtime({
    name: 'kiro-work',
    harness: 'kiro',
    channel: line('Kiro has no live route in Ferretry yet, so it runs normally.'),
  }),
  runtime({ name: 'dsh-work', harness: 'dsh', channel: line('dsh sends its reply when it is finished.') }),
  runtime({
    name: 'ferretry-work',
    harness: 'ferretry-free',
    channel: line('Replies always stream live for this harness.'),
  }),
];

const tools = (['claude-code', 'codex', 'kiro', 'copilot', 'dsh', 'ferretry-free'] as const).map(harness => ({
  harness,
  label: harness,
  installed: true,
  command: `/usr/local/bin/${harness}`,
}));
const world = machine({ tools } as never);
const reads = READS();
const answers: Record<string, () => unknown> = {
  'GET /v1/runtimes': () => ({ format: 'present', runtimes }),
  'GET /v1/runtimes/machine': () => world,
};

// The change that was staged is the one applied: the scene keeps the runtime's `channel` as the daemon would.
let staged: { name: string; channel: ChannelView['asked'] } | undefined;
const client = {
  call: async (route: string, request?: { body?: unknown }) => {
    if (route === 'POST /v1/runtimes/proposals') {
      const body = request?.body ?? {};
      const change = (body as { change: { name: string; channel: ChannelView['asked'] } }).change;
      staged = { name: change.name, channel: change.channel };
      return stagedFrom({ body });
    }
    if (route === 'POST /v1/runtimes/proposals/:proposalId/apply') {
      const picked = staged;
      runtimes = runtimes.map(item => {
        if (picked === undefined || item.name !== picked.name || item.channel?.replies.control !== 'choice')
          return item;
        const { defaultsTo, liveRepliesOn } = item.channel.replies;
        return { ...item, channel: choice(picked.channel, defaultsTo, liveRepliesOn) };
      });
      return APPLIED;
    }
    const answer = answers[route];
    if (answer !== undefined) return answer();
    if (route in reads) return reads[route];
    throw new Error(`no route ${route}`);
  },
  subscribe: () => () => undefined,
} as unknown as LiveRuntimesClient;

// The app draws a machine's pages under `/d/<daemon>`; the held Live card links to that machine's Settings from there.
window.history.replaceState({}, '', `/d/studio/settings${window.location.search}`);
window.location.hash = machineDetailHash('studio-mac', 'runtimes', opened);

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" className="mx-auto max-w-2xl p-4">
      <RuntimesTab
        client={client}
        machineName="studio-mac"
        machine={world}
        online
        checking={false}
        onRetry={() => undefined}
      />
    </div>,
  );
