import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { device, ferret, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { DEFAULT_WRITING_PROMPT, MAX_WRITING_PROMPT_CHARS, type WritingDocument } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';

/** The ports Writing needs: the running ferrets, and the conversation that queues them a message. */
const fakes = () => ({ ferrets: new FakeFerrets(), conversation: fakeConversation() });
const doc = (response: { json<T>(): T }) => response.json<WritingDocument>();

describe('writing routes through the real host', () => {
  test('GET answers the default with its etag when nothing is written', async () => {
    const host = await testHost({ plugins: [daemon], fakes: fakes() });
    const response = await host.request('GET', '/v1/writing', { as: ferret('F1') });
    expect(response.status).toBe(200);
    expect(doc(response)).toMatchObject({ text: DEFAULT_WRITING_PROMPT, isDefault: true, problems: [] });
    await host.stop();
  });

  test('the owner saves a prompt and the next read, and the next launch, say it; a blank save restores the default', async () => {
    const host = await testHost({ plugins: [daemon], fakes: fakes() });
    const before = doc(await host.request('GET', '/v1/writing'));
    const saved = await host.request('PUT', '/v1/writing', { body: { text: 'Be brief.', etag: before.etag } });
    expect(saved.status).toBe(200);
    expect(doc(saved)).toMatchObject({ text: 'Be brief.', isDefault: false });
    expect(doc(await host.request('GET', '/v1/writing', { as: device('phone') })).text).toBe('Be brief.');
    const reset = await host.request('PUT', '/v1/writing', { body: { text: '', etag: doc(saved).etag } });
    expect(doc(reset)).toMatchObject({ text: DEFAULT_WRITING_PROMPT, isDefault: true });
    await host.stop();
  });

  test('a save tells every RUNNING ferret the new words, before its next write; a stopped one is not woken', async () => {
    const world = fakes();
    world.ferrets.add({ id: ferretId('lead'), state: 'working' });
    world.ferrets.add({ id: ferretId('helper'), state: 'idle', parent: ferretId('lead') });
    world.ferrets.add({ id: ferretId('gone'), state: 'stopped' });
    const host = await testHost({ plugins: [daemon], fakes: world });
    const before = doc(await host.request('GET', '/v1/writing'));
    await host.request('PUT', '/v1/writing', { body: { text: 'Use six words for titles.', etag: before.etag } });
    for (const id of ['lead', 'helper']) {
      const sent = (await world.conversation.sends(ferretId(id))).sends;
      expect(sent).toHaveLength(1);
      expect(sent[0]?.message).toContain('The owner changed the writing prompt');
      expect(sent[0]?.message).toContain('Use six words for titles.');
      expect(sent[0]?.message).toContain('writing');
    }
    expect((await world.conversation.sends(ferretId('gone'))).sends).toEqual([]);
    // A second save is a second message: each edit reaches the ferret before its next write.
    const again = doc(await host.request('GET', '/v1/writing'));
    await host.request('PUT', '/v1/writing', { body: { text: 'Use two words for titles.', etag: again.etag } });
    const later = (await world.conversation.sends(ferretId('lead'))).sends;
    expect(later.map(entry => entry.message.split('\n').at(-1))).toEqual([
      'Use six words for titles.',
      'Use two words for titles.',
    ]);
    await host.stop();
  });

  test('a ferret that cannot be told is logged and the save still stands', async () => {
    const world = fakes();
    world.ferrets.add({ id: ferretId('lead'), state: 'working' });
    const broken = {
      ...world.conversation,
      send: async () => {
        throw new Error('mailbox down');
      },
    };
    const host = await testHost({ plugins: [daemon], fakes: { ferrets: world.ferrets, conversation: broken } });
    const before = doc(await host.request('GET', '/v1/writing'));
    const saved = await host.request('PUT', '/v1/writing', { body: { text: 'Kept.', etag: before.etag } });
    expect(saved.status).toBe(200);
    expect(doc(await host.request('GET', '/v1/writing')).text).toBe('Kept.');
    expect(host.logs.some(entry => entry.level === 'warn' && entry.message.includes('mailbox down'))).toBe(true);
    await host.stop();
  });

  test('a ferret may not change the prompt it is told to follow', async () => {
    const host = await testHost({ plugins: [daemon], fakes: fakes() });
    const etag = doc(await host.request('GET', '/v1/writing')).etag;
    const refused = await host.request('PUT', '/v1/writing', { body: { text: 'x', etag }, as: ferret('F1') });
    expect(refused.status).toBe(403);
    expect(doc(await host.request('GET', '/v1/writing')).isDefault).toBe(true);
    await host.stop();
  });

  test('a stale etag is a 409 with the writing_conflict code; a bad body is a 400', async () => {
    const host = await testHost({ plugins: [daemon], fakes: fakes() });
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
    const host = await testHost({
      plugins: [daemon],
      fakes: fakes(),
      config: { 'writing.yaml': { prompt: 'From the file.' } },
    });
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
    const host = await testHost({
      plugins: [wrapped as never],
      fakes: fakes(),
      config: { 'writing.yaml': { prompt: 'First.' } },
    });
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
