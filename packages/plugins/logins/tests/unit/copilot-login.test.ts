import { expect, test } from 'bun:test';
import type { LoginFile } from '../../contract/index.ts';
import { sampleLogin } from '../../contract/testing/index.ts';
import { loginKinds } from '../../daemon/lib/kinds.ts';
import { credentialHarnessKeys } from '../../daemon/lib/shared/halves.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';

const files = new Map<string, LoginFile>([
  [
    'token',
    {
      harness: 'codex',
      store: 'environment',
      preset: 'github-copilot-api-key',
      env: { COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}' },
    } as LoginFile,
  ],
  [
    'deepseek',
    {
      harness: 'claude-code',
      store: 'environment',
      preset: 'deepseek',
      codex: { env: { DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' } },
    } as LoginFile,
  ],
]);
const kinds = loginKinds({
  files: () => files,
  clock: { sleep: async () => undefined },
  view: async id => sampleLogin(id),
  check: async id => sampleLogin(id),
  launchStore: async () => ({ kind: 'none' }),
  shareCredential: async () => undefined,
  credentialProblem: async () => undefined,
  startSignIn: async () => {
    throw new Error('must not sign in');
  },
  signInStatus: async () => {
    throw new Error('must not sign in');
  },
});

test('the GitHub Copilot token preset ships, names its catalog, and holds only a secret reference', () => {
  const preset = builtInPresets().find(item => item.id === 'github-copilot-api-key');
  expect(preset?.catalog).toBe('github-copilot');
  expect(JSON.stringify(preset)).toContain('COPILOT_GITHUB_TOKEN');
  expect(JSON.stringify(preset)).not.toMatch(/ghp_[A-Za-z0-9]|github_pat_[A-Za-z0-9]{10}/u);
});

test('a Copilot token login is spent by Copilot alone, and a DeepSeek key is never offered to Copilot', async () => {
  expect(kinds['api-key'].harnesses).toContain('copilot');
  expect(credentialHarnessKeys({ ...files.get('token'), harness: 'codex' } as never)).toEqual(['copilot']);
  expect(credentialHarnessKeys({ harness: 'claude', store: 'environment', claude: { env: {} } })).not.toContain(
    'copilot',
  );
  expect(await kinds['api-key'].env('token', 'copilot')).toEqual({
    COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}',
  });
});
