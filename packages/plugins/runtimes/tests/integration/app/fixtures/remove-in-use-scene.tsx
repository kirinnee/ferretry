/**
 * THROWAWAY scene (never committed): the REAL Logins list and login page, with the REAL Runtimes panel in `logins.remove-in-use`,
 * over a fake daemon. Made-up names only. ?theme=studio-light|studio-dark
 */
import { noteClientDaemon } from '../../../../../../app/src/connect/daemon-of.ts';
import { ShellContext } from '../../../../../../app/src/shell/context.tsx';
import { WithSlotPanels } from '../../../../../../app/src/testing/slot-panels.tsx';
import { LoginListSchema } from '@ferretry/plugin-logins/contract';
import { type ReactNode, useContext, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { SignInsTab } from '../../../../../logins/app/features/sign-ins-tab.tsx';
import { createRemoveInUsePanel } from '../../../../app/views/remove-in-use.tsx';
import { RuntimeCatalogSchema } from '../../../../contract/index.ts';
import { credential, DATA, machine, READS, runtime, scripted, stagedFrom, withStatus } from '../../../unit/app/features/fleet/account-support.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const onWork = (name: string, label: string) => ({
  ...runtime({ name, credential: { id: 'claude-work', store: 'ferretry', status: 'ready' } }),
  label,
});
const logins = LoginListSchema.parse({
  format: 1,
  machine: 'studio-mac',
  logins: [
    credential({ id: 'claude-work', label: 'Work account', email: 'ada@example.test', usedBy: ['claude-docs', 'claude-review'] }),
    credential({ id: 'claude-spare', label: 'Spare account', email: 'ben@example.test' }),
    credential({ id: 'claude-new', label: 'New account', email: 'cy@example.test', ...withStatus('needs_sign_in') }),
  ],
});
const runtimes = RuntimeCatalogSchema.parse({
  format: 'present',
  runtimes: [onWork('claude-docs', 'Docs helper'), onWork('claude-review', 'Reviewer')],
});

const asked: string[] = [];
(window as unknown as { __asked: string[] }).__asked = asked;
const client = scripted({
  ...READS({ ...DATA, credentials: logins, runtimes }),
  'GET /v1/runtimes/machine': machine({ defaultRuntime: 'claude-docs' }),
  'GET /v1/grants': { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] },
  'POST /v1/logins/changes': new Error('2 runtimes still use this login (Docs helper, Reviewer). Move them to another login first.'),
  'POST /v1/runtimes/proposals': (call: { body: unknown }) => {
    const change = (call.body as { change: { switchRuntimes?: Record<string, string>; removeRuntimes?: string[] } }).change;
    const moves = Object.keys(change.switchRuntimes ?? {});
    const gone = change.removeRuntimes ?? [];
    return {
      ...stagedFrom(call),
      summary: 'Remove login Work account',
      preview: { kind: 'apply', operations: [], documents: [], runtimes: moves.length > 0 ? [{ name: 'claude-docs', harness: 'claude-code', launch: { available: true } }] : [] },
      consequences: [
        ...(moves.length > 0 ? ['claude-docs moves to login claude-spare, starting with it the next time it launches.'] : []),
        ...(gone.length > 0 ? ['Removes 1 runtime: claude-review. Its past sessions stay in history.'] : []),
        ...(gone.length > 0 ? ["claude-docs becomes this machine's default runtime for new agents."] : []),
        ...(gone.length > 0 ? ['1 ferret is running on claude-review: Ed. It keeps running, but it cannot be restarted or resumed: move it to another runtime first.'] : []),
        '4 ferrets are running on claude-docs: Ada, Bo, Cy and 1 more. They keep running on the old login until you restart them; then they use login claude-spare.',
        gone.length > 0
          ? 'A ferret on a sign-in may stop answering within some days, when its old sign-in needs renewing: restart the ones on claude-docs, move the ones on claude-review soon.'
          : 'A ferret on a sign-in may stop answering within some days, when its old sign-in needs renewing: restart them soon.',
      ],
    };
  },
});
noteClientDaemon(client, 'studio-mac');
const panel = createRemoveInUsePanel(client as never);

const OPEN = { kind: 'open' } as const;
function Granted({ children }: { readonly children: ReactNode }) {
  const shell = useContext(ShellContext) as { runtime: object };
  const granted = useMemo(() => ({ ...shell, runtime: { ...shell.runtime, authority: () => OPEN } }), [shell]);
  return <ShellContext.Provider value={granted as never}>{children}</ShellContext.Provider>;
}

const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(
  <WithSlotPanels slots={{ 'logins.remove-in-use': [{ plugin: 'runtimes', id: 'remove-in-use', view: props => panel(props as never) }] }}>
    <Granted>
      <div className="mx-auto w-full max-w-3xl p-4">
        <SignInsTab client={client as never} now={() => Date.parse('2026-11-01T10:00:00.000Z')} />
      </div>
    </Granted>
  </WithSlotPanels>,
);
