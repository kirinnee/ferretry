/** THROWAWAY (never merged): the REAL Files tab showing the git diff of src/login/form.ts, the file the chat scene above it edits.
 *  ROUND 6 (cut from final12/r3): the story's code is unchanged: lines 14 and 15,
 *    - send(email, pass);   - if (!email) fail();      become      + if (!email) return fail();   + send(email, pass);
 *  over a fake daemon and made-up files. The hunk header counts what is shown: lines 12 to 16, 5 old and 5 new.
 *  `short=1` (the PHONE picture, 312 css px for the whole tab): the SAME change in a shorter spelling, because the story's longest
 *  line (`+  if (!email) return fail();`) is drawn 232 css px wide and the tab's code starts 127 px from its left edge: it cannot
 *  fit a phone picture of 340. There the check is a call, `+  check(email);`, and the hunk is lines 14 to 16 (3 old, 3 new). */
import { swatchAttributes } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { FilesTab } from '../../../../../../core/ferrets/app/features/files/files-tab.tsx';
import { fsClient, scopeOf } from '../../../../../../core/ferrets/tests/unit/app/files/support/fs-client.ts';
import '../../../../../../core/ferrets/app/features/files/files.css';

const params = new URLSearchParams(window.location.search);
{
  const name = params.get('theme') ?? 'studio-light';
  const root = document.documentElement;
  const { 'data-style': style, 'data-palette': palette, 'data-mode': mode } = swatchAttributes(name);
  root.setAttribute('data-style', style);
  root.setAttribute('data-palette', palette);
  root.setAttribute('data-mode', mode);
  root.setAttribute('data-theme', name);
}

const FILE = 'src/login/form.ts';
const SHORT = params.get('short') === '1';

/** The file as it is now (16 lines): the NEW side of the diff. The check comes first, then the send. */
const FORM = [
  "import { post } from './api';",
  "import { fail } from './err';",
  '',
  "const email = read('#email');",
  '',
  '/** Send the login form. */',
  'function read(selector) {',
  '  return document.querySelector(selector).value;',
  '}',
  '',
  '// The send itself.',
  'function submit() {',
  "  const pass = read('#pass');",
  '  if (!email) return fail();',
  '  send(email, pass);',
  '}',
  '',
].join('\n');

/** A whole, honest hunk: lines 12, 13 and 16 stay; 14 and 15 change. */
const DIFF = [
  `diff --git a/${FILE} b/${FILE}`,
  'index 4f2a1c9..b81d0e3 100644',
  `--- a/${FILE}`,
  `+++ b/${FILE}`,
  '@@ -12,5 +12,5 @@',
  ' function submit() {',
  "   const pass = read('#pass');",
  '-  send(email, pass);',
  '-  if (!email) fail();',
  '+  if (!email) return fail();',
  '+  send(email, pass);',
  ' }',
].join('\n');

/** The phone's spelling: the same 16 lines, the check is a call to a helper. */
const FORM_SHORT = FORM.replace("import { fail } from './err';", "import { check } from './err';").replace(
  '  if (!email) return fail();\n',
  '  check(email);\n',
);
/** Lines 14 and 15 change; 16 stays. 3 old, 3 new. */
const DIFF_SHORT = [
  `diff --git a/${FILE} b/${FILE}`,
  'index 4f2a1c9..b81d0e3 100644',
  `--- a/${FILE}`,
  `+++ b/${FILE}`,
  '@@ -14,3 +14,3 @@',
  '-  send(email, pass);',
  '-  if (!email) fail();',
  '+  check(email);',
  '+  send(email, pass);',
  ' }',
].join('\n');

const client = fsClient(() => ({
  changes: {
    repo: true,
    branch: 'fix-empty-email',
    changes: [{ path: FILE, status: ' M', additions: 2, deletions: 2 }],
  },
  listings: {
    '': { entries: [{ name: 'src', type: 'dir' }] },
    src: { entries: [{ name: 'login', type: 'dir' }] },
    'src/login': {
      entries: [
        { name: 'api.ts', type: 'file', size: 1180 },
        { name: 'err.ts', type: 'file', size: 640 },
        { name: 'form.ts', type: 'file', size: 330 },
      ],
    },
  },
  files: { [FILE]: { path: FILE, content: SHORT ? FORM_SHORT : FORM } },
  diffs: { [FILE]: SHORT ? DIFF_SHORT : DIFF },
}));

const width = Number(params.get('w') ?? '390');
createRoot(document.getElementById('root') as HTMLElement).render(
  <div id="shot" style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', height: Number(params.get('h') ?? '560'), margin: '16px auto', width }}>
    <FilesTab cwd="/work/login-fix" scope={scopeOf(client, 'kai-login')} />
  </div>,
);
