/** THROWAWAY (never merged): the REAL Files tab (file list with git change marks, file view, git diff) over a fake daemon, made-up files. */
import { createRoot } from 'react-dom/client';
import { FilesTab } from '../../../../../../core/ferrets/app/features/files/files-tab.tsx';
import { fsClient, scopeOf } from '../../../../../../core/ferrets/tests/unit/app/files/support/fs-client.ts';
import '../../../../../../core/ferrets/app/features/files/files.css';
import { params } from './zz-site-common.tsx';

const FORM = [
  "import { send } from './api';",
  "import { showError } from './errors';",
  '',
  'export async function submitLogin(email: string, password: string) {',
  '  if (!email) return showError("Email is required");',
  '  await send(email, password);',
  '}',
  '',
].join('\n');

const DIFF = [
  'diff --git a/login-form.ts b/login-form.ts',
  'index 4f2a1c9..b81d0e3 100644',
  '--- a/login-form.ts',
  '+++ b/login-form.ts',
  '@@ -1,7 +1,7 @@',
  " import { send } from './api';",
  " import { showError } from './errors';",
  ' ',
  ' export async function submitLogin(email: string, password: string) {',
  '-  await send(email, password);',
  '-  if (!email) showError("Email is required");',
  '+  if (!email) return showError("Email is required");',
  '+  await send(email, password);',
  ' }',
].join('\n');

const client = fsClient(() => ({
  changes: {
    repo: true,
    branch: 'fix-empty-email',
    changes: [
      { path: 'login-form.ts', status: ' M', additions: 2, deletions: 2 },
      { path: 'login-form.test.ts', status: 'A ', additions: 18, deletions: 0 },
    ],
  },
  listings: {
    '': {
      entries: [
        { name: 'docs', type: 'dir' },
        { name: 'api.ts', type: 'file', size: 1180 },
        { name: 'errors.ts', type: 'file', size: 640 },
        { name: 'login-form.test.ts', type: 'file', size: 1530 },
        { name: 'login-form.ts', type: 'file', size: 262 },
        { name: 'README.md', type: 'file', size: 940 },
      ],
    },
  },
  files: { 'login-form.ts': { path: 'login-form.ts', content: FORM } },
  diffs: { 'login-form.ts': DIFF },
}));

const width = Number(params.get('w') ?? '390');
createRoot(document.getElementById('root') as HTMLElement).render(
  <div id="shot" style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', height: Number(params.get('h') ?? '560'), margin: '16px auto', width }}>
    <FilesTab cwd="/work/login-fix" scope={scopeOf(client, 'kai-login')} />
  </div>,
);
