/** THROWAWAY (website pictures, round 6, PART 1 SCENE 1): "The same chat for Claude Code and Codex".
 *  The REAL session terminal pane (`TerminalSnapshotView`, fed a harness capture) and the REAL chat (the real `Transcript`) for each harness.
 *  The same story and the same words as rounds 1 and 3 (the login form, Thursday Oct 29, 24-hour clock). Made-up data only.
 *
 *  A PICTURE IS CUT BY ITS DATA, never by CSS: `cut=` picks which lines of the capture are on the terminal's screen, `rows=` picks which rows of
 *  the conversation exist. What is drawn is always the real component with its real styles. The test then clips at row borders.
 *
 *  URL: piece=term|chat  who=claude|codex  w=<picture width>  z=<enlargement of the terminal pane, as in round 3>
 *       cut=full|b|c   (terminal: which lines)      rows=0-8 (chat: which conversation rows)      zz=<enlargement of the chat, spare only>      theme=watercolour-light|dark */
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
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const piece = params.get('piece') === 'term' ? 'term' : 'chat';
const who = params.get('who') === 'codex' ? 'codex' : 'claude';
const cut = params.get('cut') ?? 'full';
/** The picture's width (css px). */
const width = Number(params.get('w') ?? '400');
/** 14 css px of the Paint ground all round the piece. */
const AIR = 14;
const DAEMON = 'daemon-site';
const E = '\x1b';
const dim = (s: string) => `${E}[2m${s}${E}[22m`;
const bold = (s: string) => `${E}[1m${s}${E}[22m`;
const red = (s: string) => `${E}[31m${s}${E}[39m`;
const green = (s: string) => `${E}[32m${s}${E}[39m`;
const yellow = (s: string) => `${E}[33m${s}${E}[39m`;

// ---- THE TERMINAL: the capture of each harness, the words of rounds 1 and 3, no line over 32 columns ----
/** Claude Code's way: a dot before each step, `Update(...)` and `Bash(...)` lines, a `└` line under each. */
const CLAUDE_CAPTURE: Readonly<Record<string, readonly string[]>> = {
  // the whole point, 13 rows
  full: [
    `${green('●')} ${bold('Update')}(src/login/form.ts)`,
    `  ${dim('└  2 added, 2 removed')}`,
    `     ${red('14 - send(email, pass);')}`,
    `     ${red('15 - if (!email) fail();')}`,
    `     ${green('14 + if (!email)')}`,
    `     ${green('     return fail();')}`,
    `     ${green('15 + send(email, pass);')}`,
    `${green('●')} ${bold('Bash')}(bun test src/login)`,
    `  ${dim('└  14 pass, 0 fail')}`,
    ``,
    `${yellow('●')} Done. An empty email now shows`,
    `  the error and sends nothing.`,
    `  The login tests pass.`,
  ],
  // the header stays: the step lines and the Done line, no `└` lines (5 rows)
  b: [
    `${green('●')} ${bold('Update')}(src/login/form.ts)`,
    `${green('●')} ${bold('Bash')}(bun test src/login)`,
    ``,
    `${yellow('●')} Done. An empty email now shows`,
    `  the error and sends nothing.`,
    `  The login tests pass.`,
  ],
  // the header is cut off: both steps with their result lines, then the Done line (7 rows)
  c: [
    `${green('●')} ${bold('Update')}(src/login/form.ts)`,
    `  ${dim('└  2 added, 2 removed')}`,
    `${green('●')} ${bold('Bash')}(bun test src/login)`,
    `  ${dim('└  14 pass, 0 fail')}`,
    `${yellow('●')} Done. An empty email now shows`,
    `  the error and sends nothing.`,
    `  The login tests pass.`,
  ],
};
/** Codex's way: a small dot, `Edited ...` and `Ran ...` lines. */
const CODEX_CAPTURE: Readonly<Record<string, readonly string[]>> = {
  full: [
    `${dim('•')} ${bold('Edited')} src/login/form.ts`,
    `  ${green('(+2')} ${red('-2)')}`,
    `    ${red('14 - send(email, pass);')}`,
    `    ${red('15 - if (!email) fail();')}`,
    `    ${green('14 + if (!email)')}`,
    `    ${green('     return fail();')}`,
    `    ${green('15 + send(email, pass);')}`,
    `${dim('•')} ${bold('Ran')} bun test src/login`,
    `  ${dim('└')} 14 pass, 0 fail`,
    ``,
    `${dim('•')} Done. An empty email now shows`,
    `  the error and sends nothing.`,
    `  The login tests pass.`,
  ],
  b: [
    `${dim('•')} ${bold('Edited')} src/login/form.ts`,
    `${dim('•')} ${bold('Ran')} bun test src/login`,
    ``,
    `${dim('•')} Done. An empty email now shows`,
    `  the error and sends nothing.`,
    `  The login tests pass.`,
  ],
  c: [
    `${dim('•')} ${bold('Edited')} src/login/form.ts`,
    `  ${green('(+2')} ${red('-2)')}`,
    `${dim('•')} ${bold('Ran')} bun test src/login`,
    `  ${dim('└')} 14 pass, 0 fail`,
    `${dim('•')} Done. An empty email now shows`,
    `  the error and sends nothing.`,
    `  The login tests pass.`,
  ],
};

// ---- THE CHAT: the same conversation, row by row (round 1's rows, unchanged) ----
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

const REQUEST = 'The login form lets people submit an empty email. Can you fix it?';
const FOUND = "Found it: the check runs after the send. I'll move it before.";
const DONE = 'Done. An empty email now shows the error and sends nothing. The login tests pass.';
/** 0 the request · 1 Kai's / Mika's answer · 2 to 7 three tools (call, result) · 8 the Done line. */
const CLAUDE_ROWS: readonly ChatLogRow[] = [
  text(1, 'user', REQUEST),
  text(2, 'assistant', FOUND),
  call(3, 'Read', JSON.stringify({ file_path: 'src/login/form.ts' })),
  result(4, 3, 'ok'),
  call(5, 'Edit', JSON.stringify({ file_path: 'src/login/form.ts', old_string: OLD, new_string: NEW })),
  result(6, 5, 'The file src/login/form.ts has been updated.'),
  call(7, 'Bash', JSON.stringify({ command: 'bun test src/login' })),
  result(8, 7, '14 pass\n0 fail'),
  text(9, 'assistant', DONE),
];
const CODEX_ROWS: readonly ChatLogRow[] = [
  text(1, 'user', REQUEST),
  text(2, 'assistant', FOUND),
  call(3, 'exec', 'cmd: "cat src/login/form.ts"'),
  result(4, 3, 'ok'),
  call(5, 'apply_patch', PATCH),
  result(6, 5, 'Success. Updated the following files:\nM src/login/form.ts'),
  call(7, 'exec', 'cmd: "bun test src/login"'),
  result(8, 7, '14 pass\n0 fail'),
  text(9, 'assistant', DONE),
];

/** `rows=0-8` or `rows=1,2-7`: which conversation rows exist. */
const parseRows = (spec: string): number[] => {
  const out = new Set<number>();
  for (const part of spec.split(',')) {
    const [from, to] = part.split('-').map(Number);
    for (let i = from ?? 0; i <= (to ?? from ?? 0); i += 1) out.add(i);
  }
  return [...out].sort((a, b) => a - b);
};

const reader = (capture: string) => async () => capture;

const term = () => {
  const zoom = Number(params.get('z') ?? '1.2');
  const lines = (who === 'codex' ? CODEX_CAPTURE : CLAUDE_CAPTURE)[cut] ?? CLAUDE_CAPTURE.full ?? [];
  const capture = lines.join('\n');
  return (
    <div data-piece data-lines={lines.length} style={{ width, padding: AIR }}>
      <div
        data-pane
        style={{ display: 'flex', flexDirection: 'column', width: (width - 2 * AIR) / zoom, zoom: `${zoom}` }}
      >
        <TerminalSnapshotView
          daemon={daemonConnection(DAEMON)}
          scope={daemonSessionScope(daemonConnection(DAEMON), who === 'codex' ? 'mika-login-fix' : 'kai-login-fix')}
          tmuxSession={who === 'codex' ? 'mika-login-fix' : 'kai-login-fix'}
          readSnapshot={reader(capture)}
          live
        />
      </div>
    </div>
  );
};

const chat = () => {
  const zoom = Number(params.get('zz') ?? '1');
  const keep = new Set(parseRows(params.get('rows') ?? '0-8'));
  const rows = (who === 'codex' ? CODEX_ROWS : CLAUDE_ROWS).filter((_, index) => keep.has(index));
  const entries = conversationEntries(rows);
  const surface = chatReferenceSurface({ daemonId: DAEMON, ferretId: 'mvsite00-5e7d0b1e' });
  const body = (
    <ReferenceSurfaceProvider surface={surface}>
      <Transcript agentName={who === 'codex' ? 'Mika' : 'Kai'} daemonId={DAEMON} entries={entries} sessionId="mvsite00-5e7d0b1e" />
    </ReferenceSurfaceProvider>
  );
  return (
    <div data-piece style={{ width: width + 4, display: 'flex', flexDirection: 'column' }}>
      {zoom === 1 ? (
        body
      ) : (
        <div data-zoom style={{ display: 'flex', flexDirection: 'column', width: (width + 4) / zoom, zoom: `${zoom}` }}>
          {body}
        </div>
      )}
    </div>
  );
};

createRoot(document.getElementById('root') as HTMLElement).render(piece === 'term' ? term() : chat());
