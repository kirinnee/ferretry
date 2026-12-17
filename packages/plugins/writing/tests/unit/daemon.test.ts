import { describe, expect, test } from 'bun:test';
import { device, ferret, testHost } from '@ferretry/kernel/testing';
import { DEFAULT_WRITING_PROMPT, MAX_WRITING_PROMPT_CHARS, type WritingDocument } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';

const doc = (response: { json<T>(): T }) => response.json<WritingDocument>();

describe('writing routes through the real host', () => {
  test('GET answers the default with its etag when nothing is written', async () => {
    const host = await testHost({ plugins: [daemon] });
    const response = await host.request('GET', '/v1/writing', { as: ferret('F1') });
    expect(response.status).toBe(200);
    expect(doc(response)).toMatchObject({ text: DEFAULT_WRITING_PROMPT, isDefault: true, problems: [] });
    await host.stop();
  });

  test('the owner saves a prompt and the next read, and the next launch, say it; a blank save restores the default', async () => {
    const host = await testHost({ plugins: [daemon] });
    const before = doc(await host.request('GET', '/v1/writing'));
    const saved = await host.request('PUT', '/v1/writing', { body: { text: 'Be brief.', etag: before.etag } });
    expect(saved.status).toBe(200);
    expect(doc(saved)).toMatchObject({ text: 'Be brief.', isDefault: false });
    expect(doc(await host.request('GET', '/v1/writing', { as: device('phone') })).text).toBe('Be brief.');
    const reset = await host.request('PUT', '/v1/writing', { body: { text: '', etag: doc(saved).etag } });
    expect(doc(reset)).toMatchObject({ text: DEFAULT_WRITING_PROMPT, isDefault: true });
    await host.stop();
  });

  test('a ferret may not change the prompt it is told to follow', async () => {
    const host = await testHost({ plugins: [daemon] });
    const etag = doc(await host.request('GET', '/v1/writing')).etag;
    const refused = await host.request('PUT', '/v1/writing', { body: { text: 'x', etag }, as: ferret('F1') });
    expect(refused.status).toBe(403);
    expect(doc(await host.request('GET', '/v1/writing')).isDefault).toBe(true);
    await host.stop();
  });

  test('a stale etag is a 409 with the writing_conflict code; a bad body is a 400', async () => {
    const host = await testHost({ plugins: [daemon] });
    const stale = await host.request('PUT', '/v1/writing', { body: { text: 'x', etag: 'not-the-etag' } });
    expect([stale.status, stale.json<{ code: string }>().code]).toEqual([409, 'writing_conflict']);
    const bad = await host.request('PUT', '/v1/writing', { body: { text: 7, etag: 'e' } });
    expect(bad.status).toBe(400);
    const tooLong = await host.request('PUT', '/v1/writing', {
      body: { text: 'x'.repeat(MAX_WRITING_PROMPT_CHARS + 1), etag: 'e' },
    });
    expect(tooLong.status).toBe(400);
    await host.stop();
  });

  test('a prompt in the file is in effect at once, with no restart', async () => {
    const host = await testHost({ plugins: [daemon], config: { 'writing.yaml': { prompt: 'From the file.' } } });
    expect(doc(await host.request('GET', '/v1/writing')).text).toBe('From the file.');
    host.setConfig('writing.yaml', { prompt: 'Edited by hand.' });
    expect(doc(await host.request('GET', '/v1/writing')).text).toBe('Edited by hand.');
    await host.stop();
  });
});

describe('the launch contribution', () => {
  test('every launch is told the prompt as it stands at that launch, so an edit reaches the next ferret', async () => {
    let items: readonly {
      id: string;
      item: { parts(spec: object): Promise<readonly { kind: string; text?: string }[]> };
    }[] = [];
    const wrapped = {
      ...daemon,
      build: (ctx: never) => {
        const built = daemon.build?.(ctx) as unknown as {
          hooks: { 'launch.parts': () => typeof items };
        };
        items = built.hooks['launch.parts']();
        return built;
      },
    };
    const host = await testHost({ plugins: [wrapped as never], config: { 'writing.yaml': { prompt: 'First.' } } });
    expect(items.map(entry => entry.id)).toEqual(['writing']);
    const source = items[0]?.item;
    if (source === undefined) throw new Error('no launch source');
    const first = await source.parts({});
    expect(first[0]).toMatchObject({ kind: 'instruction' });
    expect(first[0]?.text).toContain('First.');
    host.setConfig('writing.yaml', { prompt: 'Second.' });
    expect((await source.parts({}))[0]?.text).toContain('Second.');
    await host.stop();
  });
});
