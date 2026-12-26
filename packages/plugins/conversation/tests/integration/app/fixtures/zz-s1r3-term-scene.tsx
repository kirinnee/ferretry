/** THROWAWAY (website pictures): segment 1 terminal, ROUND 3. The REAL session terminal pane (two harness captures) with the SAME story and the
 *  SAME words as round 1, wrapped by hand to 30 columns. Made-up data.
 *
 *  The real pane never draws its text larger than 12 px (terminal-snapshot-model.ts: FIT_MAX_FONT_PX = 12; it is at that cap here), so a narrower
 *  pane alone makes nothing bigger. The pane is therefore laid out NARROWER than the picture and the picture enlarges it: ?z= is that enlargement
 *  (the test sets it so the picture stays at most 520 css px tall). What is drawn is the real component, at the font size it computes itself. */
import { daemonConnection, daemonSessionScope } from '../../../../../terminals/app/shell.ts';
import { TerminalSnapshotView } from '../../../../../terminals/app/components/terminal-snapshot.tsx';
import { createRoot } from 'react-dom/client';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const piece = params.get('piece') ?? 'term-claude';
const zoom = Number(params.get('z') ?? '1.2');
/** The picture's width. */
const PICTURE = 390;
const DAEMON = 'daemon-site';
const E = '\x1b';
const dim = (s: string) => `${E}[2m${s}${E}[22m`;
const bold = (s: string) => `${E}[1m${s}${E}[22m`;
const red = (s: string) => `${E}[31m${s}${E}[39m`;
const green = (s: string) => `${E}[32m${s}${E}[39m`;
const yellow = (s: string) => `${E}[33m${s}${E}[39m`;

const PROMPT = (mark: string) => [
  `${mark} The login form lets people`,
  `  submit an empty email.`,
  `  Can you fix it?`,
  ``,
];

/** Claude Code's way: a dot before each step, Update(...) and Bash(...) lines, a `└` line under each. 21 rows, no row over 30 columns. */
const CLAUDE = [
  ...PROMPT(dim('>')),
  `${yellow('●')} Found it: the check runs`,
  `  after the send. I'll move`,
  `  it before.`,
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
  `${yellow('●')} Done. An empty email now`,
  `  shows the error and`,
  `  sends nothing. The login`,
  `  tests pass.`,
].join('\n');

/** Codex's way: a small dot, `Edited ...` and `Ran ...` lines. The same 21 rows. */
const CODEX = [
  ...PROMPT(dim('›')),
  `${dim('•')} Found it: the check runs`,
  `  after the send. I'll move`,
  `  it before.`,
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
  `${dim('•')} Done. An empty email now`,
  `  shows the error and`,
  `  sends nothing. The login`,
  `  tests pass.`,
].join('\n');

const reader = (capture: string) => async () => capture;
const term = (capture: string, tmux: string) => (
  <div data-piece data-zoom={zoom} style={{ display: 'flex', flexDirection: 'column', width: PICTURE / zoom, zoom: `${zoom}` }}>
    <TerminalSnapshotView
      daemon={daemonConnection(DAEMON)}
      scope={daemonSessionScope(daemonConnection(DAEMON), tmux)}
      tmuxSession={tmux}
      readSnapshot={reader(capture)}
      live
    />
  </div>
);

const view = piece === 'term-codex' ? term(CODEX, 'mika-codex') : term(CLAUDE, 'kai-claude');
createRoot(document.getElementById('root') as HTMLElement).render(view);
