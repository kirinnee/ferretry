import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { device, ferret, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { DEFAULT_WRITING_PROMPT, MAX_WRITING_PROMPT_CHARS, type WritingDocument } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';

/** The ports Writing needs: the running ferrets, and the conversation that queues them a message. */
const fakes = () => ({ ferrets: new FakeFerrets(), conversation: fakeConversation() });
const doc = (response: { json<T>(): T }) => response.json<WritingDocument>();
/** The watcher tells in the background, so a count is read after the tellings have had time to run. */
const quiesce = async () => await Bun.sleep(25);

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

  test('a save tells every RUNNING ferret to read the new prompt, before its next write; a stopped one is not woken', async () => {
    const world = fakes();
    world.ferrets.add({ id: ferretId('lead'), state: 'working' });
    world.ferrets.add({ id: ferretId('helper'), state: 'idle', parent: ferretId('lead') });
    world.ferrets.add({ id: ferretId('gone'), state: 'stopped' });
    const host = await testHost({ plugins: [daemon], fakes: world });
    const before = doc(await host.request('GET', '/v1/writing'));
    const saved = await host.request('PUT', '/v1/writing', {
      body: { text: 'Use six words for titles.', etag: before.etag },
    });
    expect(saved.json<{ inEffect: boolean }>().inEffect).toBe(true);
    await quiesce();
    for (const id of ['lead', 'helper']) {
      const sent = (await world.conversation.sends(ferretId(id))).sends;
      expect(sent).toHaveLength(1);
      expect(sent[0]?.message).toContain('Ferretry changed the writing prompt');
      expect(sent[0]?.message).toContain('writing');
      // One paragraph, and no prompt text: Conversation's owner-words reader drops it as Ferretry's notice.
      expect(sent[0]?.message).not.toContain('\n\n');
      expect(sent[0]?.message).not.toContain('Use six words for titles.');
    }
    expect((await world.conversation.sends(ferretId('gone'))).sends).toEqual([]);
    // It is a note of Ferretry's under the next message, never a turn and never said in the owner's name.
    for (const id of ['lead', 'helper']) {
      const words = await world.conversation.ownerWords(ferretId(id));
      expect(words.ok && words.value.words).toEqual([]);
      expect((await world.conversation.sends(ferretId(id))).sends.map(entry => entry.senderKind)).toEqual(['daemon']);
    }
    // A second, different save is a second message: each change in effect reaches the ferret before its next write.
    const again = doc(await host.request('GET', '/v1/writing'));
    await host.request('PUT', '/v1/writing', { body: { text: 'Use two words for titles.', etag: again.etag } });
    await quiesce();
    expect((await world.conversation.sends(ferretId('lead'))).sends).toHaveLength(2);
    await host.stop();
  });

  test('a hand edit of the file tells every running ferret once; a rewrite of the same prompt tells nobody', async () => {
    const world = fakes();
    world.ferrets.add({ id: ferretId('lead'), state: 'working' });
    world.ferrets.add({ id: ferretId('helper'), state: 'idle' });
    const host = await testHost({
      plugins: [daemon],
      fakes: world,
      config: { 'writing.yaml': { prompt: 'Two words.' } },
    });
    const told = async (id: string) => (await world.conversation.sends(ferretId(id))).sends.length;
    // Nothing is said at start: the prompt in effect is the one every ferret was launched with.
    expect([await told('lead'), await told('helper')]).toEqual([0, 0]);
    host.setConfig('writing.yaml', { prompt: 'Six words.' });
    await quiesce();
    expect(doc(await host.request('GET', '/v1/writing')).text).toBe('Six words.');
    expect([await told('lead'), await told('helper')]).toEqual([1, 1]);
    // The file rewritten with the same prompt (a touch, a comment, a reformat): no message.
    host.setConfig('writing.yaml', { prompt: 'Six words.' });
    host.setConfig('writing.yaml', { prompt: 'Six words.' });
    await quiesce();
    expect([await told('lead'), await told('helper')]).toEqual([1, 1]);
    // Blank means the built-in prompt: a change in effect, told once.
    host.setConfig('writing.yaml', { prompt: '' });
    await quiesce();
    expect([await told('lead'), await told('helper')]).toEqual([2, 2]);
    await host.stop();
  });

  test('a repeat of a save whose words are already in effect tells nobody', async () => {
    const world = fakes();
    world.ferrets.add({ id: ferretId('lead'), state: 'working' });
    const host = await testHost({ plugins: [daemon], fakes: world });
    const first = doc(await host.request('GET', '/v1/writing'));
    const saved = doc(
      await host.request('PUT', '/v1/writing', { body: { text: 'Use short titles.', etag: first.etag } }),
    );
    for (let again = 0; again < 2; again += 1)
      await host.request('PUT', '/v1/writing', { body: { text: 'Use short titles.', etag: saved.etag } });
    await quiesce();
    expect((await world.conversation.sends(ferretId('lead'))).sends).toHaveLength(1);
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
    await quiesce();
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
