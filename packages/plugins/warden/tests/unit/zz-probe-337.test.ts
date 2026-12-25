import { it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parsePermissionPrompt } from '../../../claude-code/daemon/lib/pane/permission-prompt.ts';
const d = '../../../claude-code/tests/fixtures/permission-prompts/';
it('probe', () => {
  for (const n of ['claude-2.1.337-bash-git-status', 'claude-2.1.337-bash-rm'])
    console.log('PROBE', n, JSON.stringify({ ...parsePermissionPrompt(readFileSync(new URL(`${d}${n}.txt`, import.meta.url), 'utf8')), id: undefined }));
});
