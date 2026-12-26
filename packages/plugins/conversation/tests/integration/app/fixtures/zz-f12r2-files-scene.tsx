/** THROWAWAY (never merged): the REAL Files tab showing the git diff of src/login/form.ts (the file the chat scene above it edits), over a fake
 *  daemon and made-up files. Short names, so no line reaches the right edge of a phone. The hunk header counts what is shown: 6 old, 6 new lines. */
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

/** The file as it is now (six lines): the NEW side of the diff. */
const FORM = ['import { post } from \'./api\';', 'import { fail } from \'./err\';', 'export function go(mail) {', '  if (!mail) return fail();', '  post(mail);', '}', ''].join('\n');

/** A whole, honest hunk of a six-line file: lines 1 to 3 stay, 4 and 5 change, line 6 stays. */
const DIFF = [
  `diff --git a/${FILE} b/${FILE}`,
  'index 4f2a1c9..b81d0e3 100644',
  `--- a/${FILE}`,
  `+++ b/${FILE}`,
  '@@ -1,6 +1,6 @@',
  " import { post } from './api';",
  " import { fail } from './err';",
  ' export function go(mail) {',
  '-  post(mail);',
  '-  if (!mail) fail();',
  '+  if (!mail) return fail();',
  '+  post(mail);',
  ' }',
].join('\n');

const client = fsClient(() => ({
  changes: {
    repo: true,
    branch: 'fix-empty-email',
    changes: [{ path: FILE, status: ' M', additions: 2, deletions: 2 }],
  },
  listings: {
    '': {
      entries: [
        { name: 'src', type: 'dir' },
        { name: 'README.md', type: 'file', size: 940 },
      ],
    },
    src: {
      entries: [
        { name: 'export', type: 'dir' },
        { name: 'login', type: 'dir' },
      ],
    },
    'src/login': {
      entries: [
        { name: 'api.ts', type: 'file', size: 1180 },
        { name: 'err.ts', type: 'file', size: 640 },
        { name: 'form.ts', type: 'file', size: 190 },
      ],
    },
  },
  files: { [FILE]: { path: FILE, content: FORM } },
  diffs: { [FILE]: DIFF },
}));

const width = Number(params.get('w') ?? '390');
createRoot(document.getElementById('root') as HTMLElement).render(
  <div id="shot" style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', height: Number(params.get('h') ?? '560'), margin: '16px auto', width }}>
    <FilesTab cwd="/work/login-fix" scope={scopeOf(client, 'kai-login')} />
  </div>,
);
