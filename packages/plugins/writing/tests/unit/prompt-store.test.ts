import { describe, expect, test } from 'bun:test';
import type { ConfigEdit, ConfigPort, ConfigWriteOutcome } from '@ferretry/kernel/contract';
import { DEFAULT_WRITING_PROMPT } from '../../contract/index.ts';
import { PromptStore } from '../../daemon/lib/prompt-store.ts';

interface World {
  file?: { prompt?: string };
  state?: 'absent' | 'valid' | 'invalid' | 'held';
  sentences?: string[];
  outcome?: ConfigWriteOutcome;
}

function rig(world: World = {}) {
  const writes: { edit: ConfigEdit; ifMatch: string | undefined }[] = [];
  const port = {
    file: () => world.file,
    fileState: () => ({ state: world.state ?? 'valid', inEffect: true, sentences: world.sentences ?? [] }),
    etag: async () => 'etag-1',
    writeAsOwner: async (_def: unknown, _name: unknown, edit: ConfigEdit, options?: { ifMatch?: string }) => {
      writes.push({ edit, ifMatch: options?.ifMatch });
      return world.outcome ?? { kind: 'written', etag: 'etag-2', loosened: [] };
    },
  } as unknown as ConfigPort;
  return { store: new PromptStore(port), writes };
}

describe('the prompt store over writing.yaml', () => {
  test('with no file the default is in effect, flagged as the default', async () => {
    const { store } = rig();
    expect(store.text()).toBe(DEFAULT_WRITING_PROMPT);
    expect(await store.document()).toEqual({
      text: DEFAULT_WRITING_PROMPT,
      isDefault: true,
      etag: 'etag-1',
      problems: [],
      held: [],
    });
  });

  test('the owner’s prompt is read live, and a broken file reports its problems while the last good text stays', async () => {
    const { store } = rig({ file: { prompt: 'Be brief.' }, state: 'invalid', sentences: ['line 2: not a mapping'] });
    expect(store.text()).toBe('Be brief.');
    expect(await store.document()).toEqual({
      text: 'Be brief.',
      isDefault: false,
      etag: 'etag-1',
      problems: ['line 2: not a mapping'],
      held: [],
    });
  });

  test('a held file reports what is held, not problems (a held edit is not a broken file)', async () => {
    const { store } = rig({ file: { prompt: 'a' }, state: 'held', sentences: ['something widened'] });
    const document = await store.document();
    expect(document.problems).toEqual([]);
    expect(document.held).toEqual(['something widened']);
  });

  test('the etag is asked BEFORE the text and state are read, so they are never older than it', async () => {
    const order: string[] = [];
    const port = {
      file: () => (order.push('file'), { prompt: 'x' }),
      fileState: () => (order.push('state'), { state: 'valid', inEffect: true, sentences: [] }),
      etag: async () => (order.push('etag'), 'e'),
    } as unknown as ConfigPort;
    await new PromptStore(port).document();
    expect(order).toEqual(['etag', 'file', 'state']);
  });

  test('a save patches only the prompt key against the etag, as the owner', async () => {
    const { store, writes } = rig({ file: { prompt: 'new' } });
    const result = await store.write('new', 'etag-0');
    expect(writes).toEqual([{ edit: { patch: { prompt: 'new' } }, ifMatch: 'etag-0' }]);
    expect(result.kind).toBe('written');
  });

  test('a blank save writes a blank prompt (which means the default) instead of removing the key', async () => {
    const { store, writes } = rig();
    await store.write('  \n', 'etag-0');
    expect(writes[0]?.edit).toEqual({ patch: { prompt: '' } });
  });

  test('a lost race is a conflict; a refusal carries the kernel’s sentences, or its reason', async () => {
    expect((await rig({ outcome: { kind: 'conflict' } }).store.write('x', 'e')).kind).toBe('conflict');
    const said = await rig({
      outcome: { kind: 'refused', reason: 'schema', issues: [{ path: 'prompt', message: 'too long' }] },
    }).store.write('x', 'e');
    expect(said).toEqual({ kind: 'refused', why: 'too long' });
    const bare = await rig({ outcome: { kind: 'refused', reason: 'raw_secret', issues: [] } }).store.write('x', 'e');
    expect(bare).toEqual({ kind: 'refused', why: 'raw_secret' });
  });

  test('a held outcome is HELD, never written, and answers the document with what waits', async () => {
    const { store } = rig({
      file: { prompt: 'old' },
      state: 'held',
      sentences: ['adds a secret reference'],
      outcome: { kind: 'held', etag: 'h', id: 'writing.yaml@h', sentences: ['x'] },
    });
    const result = await store.write('new ${secret:X}', 'e');
    expect(result.kind).toBe('held');
    expect(result.kind === 'held' && result.document).toMatchObject({ text: 'old', held: ['adds a secret reference'] });
  });
});
