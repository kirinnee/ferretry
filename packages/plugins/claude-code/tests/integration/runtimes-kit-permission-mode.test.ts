/**
 * The permission mode Runtimes shows and gates autonomous starts on is the one the harness's own file says — what a
 * launch reads — through the real daemon half and the test host's config service. A file that says nothing is skip.
 */
import { describe, expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import type { ProfileComponentSource } from '@ferretry/plugin-runtimes/contract';
import daemon from '../../daemon/index.ts';
import manifest from '../../manifest.ts';

const HOOK = 'runtimes.components.settings.claude:components';
const NOTHING = { exitCode: 1, signal: null, stdout: '', stderr: '' };

async function kitWith(config: Readonly<Record<string, unknown>>) {
  let source: ProfileComponentSource | undefined;
  const spy = implementDaemon(manifest, {
    build(ctx) {
      const half = daemon.build?.(ctx);
      if (half === undefined) throw new Error('the Claude half did not build');
      source = (half.hooks as Record<string, unknown>)[HOOK] as ProfileComponentSource;
      return half;
    },
  });
  await testHost({ fakes: { ferrets: new FakeFerrets() }, plugins: [spy], spawn: async () => NOTHING, config });
  const kit = source?.kit;
  if (kit?.permissionMode === undefined) throw new Error('the Claude kit gives no permission mode');
  return kit.permissionMode;
}

describe('the Claude kit permission mode', () => {
  test('is auto when harness-claude-code.yaml says auto', async () => {
    expect((await kitWith({ 'harness-claude-code.yaml': { permissionMode: 'auto' } }))()).toBe('auto');
  });

  test('is skip when the file says skip or says nothing', async () => {
    expect((await kitWith({ 'harness-claude-code.yaml': { permissionMode: 'skip' } }))()).toBe('skip');
    expect((await kitWith({}))()).toBe('skip');
  });
});
