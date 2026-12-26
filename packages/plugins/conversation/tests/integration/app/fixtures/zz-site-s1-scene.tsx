/** THROWAWAY (website pictures): segment 1 main. The REAL session terminal pane (two harness captures) and the REAL chat for each. Made-up data. */
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { daemonConnection, daemonSessionScope } from '../../../../../terminals/app/shell.ts';
import { TerminalSnapshotView } from '../../../../../terminals/app/components/terminal-snapshot.tsx';
import { createRoot } from 'react-dom/client';
import { conversationEntries, type ChatLogRow } from '../../../../app/chat/conversation-rows.ts';
import { logRow } from '../../../support/chat-log-rows.ts';
import { InstantSchema } from '@ferretry/std';
import { chatReferenceSurface } from '../../../../app/chat/reference-surface.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const piece = params.get('piece') ?? 'chat-claude';
const width = Number(params.get('w') ?? '560');
const DAEMON = 'daemon-site';
const E = '\x1b';
const dim = (s: string) => `${E}[2m${s}${E}[22m`;
const bold = (s: string) => `${E}[1m${s}${E}[22m`;
const red = (s: string) => `${E}[31m${s}${E}[39m`;
const green = (s: string) => `${E}[32m${s}${E}[39m`;
const cyan = (s: string) => `${E}[36m${s}${E}[39m`;
const yellow = (s: string) => `${E}[33m${s}${E}[39m`;

const PROMPT = (mark: string) => [
  `${mark} The login form lets people submit`,
  `  an empty email. Can you fix it?`,
  ``,
];
const CLAUDE = [
  ...PROMPT(dim('>')),
  `${yellow('●')} Found it: the check runs after`,
  `  the send. I'll move it before.`,
  ``,
  `${green('●')} ${bold('Update')}(src/login/form.ts)`,
  `  ${dim('└  2 added, 2 removed')}`,
  `     ${red('14 - send(email, pass);')}`,
  `     ${red('15 - if (!email) fail();')}`,
  `     ${green('14 + if (!email) return fail();')}`,
  `     ${green('15 + send(email, pass);')}`,
  ``,
  `${green('●')} ${bold('Bash')}(bun test src/login)`,
  `  ${dim('└  14 pass, 0 fail')}`,
  ``,
  `${yellow('●')} Done. An empty email now shows`,
  `  the error and sends nothing.`,
  `  The login tests pass.`,
].join('\n');

const CODEX = [
  ...PROMPT(dim('›')),
  `${dim('•')} Found it: the check runs after`,
  `  the send. I'll move it before.`,
  ``,
  `${dim('•')} ${bold('Edited')} src/login/form.ts ${green('(+2')} ${red('-2)')}`,
  `    ${red('14 - send(email, pass);')}`,
  `    ${red('15 - if (!email) fail();')}`,
  `    ${green('14 + if (!email) return fail();')}`,
  `    ${green('15 + send(email, pass);')}`,
  ``,
  `${dim('•')} ${bold('Ran')} bun test src/login`,
  `  ${dim('└')} 14 pass, 0 fail`,
  ``,
  `${dim('•')} Done. An empty email now shows`,
  `  the error and sends nothing.`,
  `  The login tests pass.`,
].join('\n');

const at = (s: number) => InstantSchema.parse(`2026-10-29T10:00:${String(s).padStart(2, '0')}.000Z`);
const text = (n: number, role: 'user' | 'assistant', t: string): ChatLogRow =>
  logRow(n, role === 'user' ? 'user' : 'assistant-text', t, { at: at(n) });
const call = (n: number, name: string, input: string): ChatLogRow =>
  logRow(n, 'tool-call', input, { at: at(n), tool: { name, id: `call:${n}` } });
const result = (n: number, id: number, t: string): ChatLogRow =>
  logRow(n, 'tool-result', t, { at: at(n), tool: { name: '', id: `call:${id}` } });

const OLD = 'send(email, pass);\nif (!email) fail();';
const NEW = 'if (!email) return fail();\nsend(email, pass);';
const PATCH = [
  '*** Begin Patch',
  '*** Update File: src/login/form.ts',
  '@@',
  '-  send(email, pass);',
  '-  if (!email) fail();',
  '+  if (!email) return fail();',
  '+  send(email, pass);',
  '*** End Patch',
].join('\n');

const CLAUDE_ROWS: readonly ChatLogRow[] = [
  text(1, 'user', 'The login form lets people submit an empty email. Can you fix it?'),
  text(2, 'assistant', "Found it: the check runs after the send. I'll move it before."),
  call(3, 'Read', JSON.stringify({ file_path: 'src/login/form.ts' })),
  result(4, 3, 'ok'),
  call(5, 'Edit', JSON.stringify({ file_path: 'src/login/form.ts', old_string: OLD, new_string: NEW })),
  result(6, 5, 'The file src/login/form.ts has been updated.'),
  call(7, 'Bash', JSON.stringify({ command: 'bun test src/login' })),
  result(8, 7, '14 pass\n0 fail'),
  text(9, 'assistant', 'Done. An empty email now shows the error and sends nothing. The login tests pass.'),
];
const CODEX_ROWS: readonly ChatLogRow[] = [
  text(1, 'user', 'The login form lets people submit an empty email. Can you fix it?'),
  text(2, 'assistant', "Found it: the check runs after the send. I'll move it before."),
  call(3, 'exec', 'cmd: "cat src/login/form.ts"'),
  result(4, 3, 'ok'),
  call(5, 'apply_patch', PATCH),
  result(6, 5, 'Success. Updated the following files:\nM src/login/form.ts'),
  call(7, 'exec', 'cmd: "bun test src/login"'),
  result(8, 7, '14 pass\n0 fail'),
  text(9, 'assistant', 'Done. An empty email now shows the error and sends nothing. The login tests pass.'),
];

const reader = (capture: string) => async () => capture;
const term = (capture: string, tmux: string) => (
  <div data-piece className="site-term" style={{ width, height: Number(params.get('h') ?? '430'), display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
    <TerminalSnapshotView
      daemon={daemonConnection(DAEMON)}
      scope={daemonSessionScope(daemonConnection(DAEMON), tmux)}
      tmuxSession={tmux}
      readSnapshot={reader(capture)}
      live
    />
  </div>
);
const chat = (rows: readonly ChatLogRow[], who: string) => {
  const entries = conversationEntries(rows);
  const surface = chatReferenceSurface({ daemonId: DAEMON, ferretId: 'mvsite00-5e7d0b1e' });
  return (
    <div data-piece className="site-chat" style={{ width, height: params.get('h') ? Number(params.get('h')) : 520, display: 'flex', flexDirection: 'column' }}>
      <ReferenceSurfaceProvider surface={surface}>
        <Transcript agentName={who} daemonId={DAEMON} entries={entries} sessionId="mvsite00-5e7d0b1e" />
      </ReferenceSurfaceProvider>
    </div>
  );
};

const view =
  piece === 'term-claude' ? term(CLAUDE, 'kai-claude')
  : piece === 'term-codex' ? term(CODEX, 'mika-codex')
  : piece === 'chat-codex' ? chat(CODEX_ROWS, 'Mika')
  : chat(CLAUDE_ROWS, 'Kai');
createRoot(document.getElementById('root') as HTMLElement).render(view);
