import { describe, expect, test } from 'bun:test';
import type { HookInvoker } from '@ferretry/kernel/manifest';
import type { Harness } from '../../contract/index.ts';
import { AcpHarnessKeySchema, HarnessKeySchema, HarnessPluginKeySchema } from '../../contract/harness-key.ts';
import { AcpHarnesses, type AcpHarnessDirectory } from '../../contract/hooks/acp-harnesses.hook.ts';
import { Harnesses } from '../../contract/hooks/harnesses.hook.ts';
import { harnessFrom, harnessKeysFrom } from '../../daemon/lib/harnesses.ts';

const builtin = { key: 'codex' } as Harness;
const custom = { key: 'acp:example', runner: 'acp' } as Harness;
function hooks(source?: AcpHarnessDirectory) {
  const asked: string[] = [];
  const subject = {
    provider: (hook: { name: string }, key: string) => {
      asked.push(`${hook.name}:${key}`);
      return hook.name === AcpHarnesses.name ? (source ?? 'unavailable') : key === 'codex' ? builtin : 'unavailable';
    },
    providers: () => new Map([['codex', builtin]]),
  } as unknown as Pick<HookInvoker, 'provider' | 'providers'>;
  return { subject, asked };
}

describe('the ACP namespace is one restricted provider family', () => {
  test('keeps plugin keys unchanged while accepting only acp:<entry-id> in general harness records', () => {
    expect(HarnessKeySchema.parse('codex')).toBe('codex');
    expect(HarnessKeySchema.parse(`acp:${'x'.repeat(40)}`)).toBe(`acp:${'x'.repeat(40)}`);
    expect(HarnessPluginKeySchema.safeParse('acp:example').success).toBe(false);
    expect(Harnesses.key.safeParse('acp:example').success).toBe(false);
    expect(AcpHarnesses.takers).toEqual(['acp']);
    expect(AcpHarnesses.key.safeParse('acp').success).toBe(true);
    expect(AcpHarnesses.key.safeParse('other').success).toBe(false);
    for (const key of ['acp:', 'acp:Bad', 'acp:a:b', 'other:entry', `acp:${'x'.repeat(41)}`])
      expect(AcpHarnessKeySchema.safeParse(key).success).toBe(false);
  });

  test('built-in lookup retains its existing hook and never asks the ACP source', () => {
    const f = hooks();
    expect(harnessFrom(f.subject, 'codex')).toBe(builtin);
    expect(harnessFrom(f.subject, 'missing')).toBeUndefined();
    expect(f.asked).toEqual(['harnesses:codex', 'harnesses:missing']);
    expect(harnessKeysFrom(f.subject)).toEqual(['codex']);
  });

  test('re-resolves the ACP directory for each question and never caches a removed answer', () => {
    let approved = true;
    const f = hooks({
      keys: () => ['codex', 'acp:example', 'acp:Bad', 'acp:absent'],
      resolve: key => (approved && key === custom.key ? custom : undefined),
    });
    expect(harnessFrom(f.subject, custom.key)).toBe(custom);
    expect(harnessKeysFrom(f.subject)).toEqual(['codex', 'acp:example']);
    approved = false;
    expect(harnessFrom(f.subject, custom.key)).toBeUndefined();
    expect(harnessKeysFrom(f.subject)).toEqual(['codex']);
    expect(harnessFrom(f.subject, 'acp:Bad')).toBeUndefined();
    expect(harnessFrom(hooks().subject, custom.key)).toBeUndefined();
  });

  test('wrong keys, a pane runner, a throwing source or broken key list fail closed', () => {
    for (const value of [
      { ...custom, key: 'codex' },
      { ...custom, runner: 'tmux' },
    ])
      expect(
        harnessFrom(hooks({ keys: () => [], resolve: () => value as Harness }).subject, custom.key),
      ).toBeUndefined();
    const throwing = hooks({
      keys: () => {
        throw new Error('directory down');
      },
      resolve: () => {
        throw new Error('source down');
      },
    });
    expect(harnessFrom(throwing.subject, custom.key)).toBeUndefined();
    expect(harnessKeysFrom(throwing.subject)).toEqual(['codex']);
  });
});
