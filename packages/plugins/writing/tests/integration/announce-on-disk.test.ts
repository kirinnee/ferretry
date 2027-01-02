/**
 * Telling the running ferrets, driven by the REAL config service: the FILE decides, so a hand edit, a Settings or `fy`
 * save, a held edit and its confirm all behave as the prompt in effect does. A held edit tells nobody, its confirm
 * tells everybody once, and a rewrite that leaves the prompt as it was tells nobody.
 */
import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { Clock, ConfigFileDef, Log } from '@ferretry/kernel/contract';
import { fakeConversation, fakeConversationFor } from '@ferretry/plugin-conversation/contract/testing';
import { createConfigFiles } from '../../../../core/kernel/host/config/service.ts';
import { createMemoryHostFs } from '../../../../core/kernel/host/state/memory-fs.ts';
import { WRITING_CONFIG, writingChangedMessage } from '../../contract/index.ts';
import { RunningFerrets } from '../../daemon/adapters/running-ferrets.ts';
import { PromptAnnouncer } from '../../daemon/lib/announcer.ts';
import { PromptStore } from '../../daemon/lib/prompt-store.ts';
import { announceOnChange } from '../../daemon/lib/watcher.ts';

const clock: Pick<Clock, 'nowMs' | 'after' | 'every'> = {
  nowMs: () => 1_000_000,
  after: () => () => undefined,
  every: () => () => undefined,
};
const warned: string[] = [];
const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: line => void warned.push(line),
  error: () => undefined,
  child: () => quiet,
};
const HOME = '/home/fy-writing-announce';
const FILE = `${HOME}/config/writing.yaml`;

async function world(initial: string) {
  const fs = createMemoryHostFs();
  fs.seed(FILE, initial);
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock,
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'writing', def: WRITING_CONFIG as ConfigFileDef<unknown> }],
  });
  await files.reload();
  const config = files.port('writing');
  const store = new PromptStore(config);
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('lead'), state: 'working' });
  ferrets.add({ id: ferretId('helper'), state: 'idle' });
  ferrets.add({ id: ferretId('gone'), state: 'stopped' });
  const conversation = fakeConversation();
  let instants = 0;
  const instant = (): string => {
    instants += 1;
    return `t${String(instants)}`;
  };
  const announcer = new PromptAnnouncer(
    // The view Conversation gives the Writing plugin itself, so the note is sent through the gate it really meets.
    new RunningFerrets(ferrets, fakeConversationFor('writing', conversation), instant),
    () => store.text(),
    writingChangedMessage('fy'),
  );
  announceOnChange(config, announcer, quiet);
  /** Waits for every telling the watcher has started: tellings run one at a time, so this one is last in line. */
  const settled = async () => void (await announcer.announce());
  const told = async (id: string) => (await conversation.sends(ferretId(id))).sends.length;
  return { fs, files, store, conversation, settled, told };
}

describe('the running ferrets are told from the file', () => {
  test('a hand edit of the file tells each running ferret once, and a stopped one nothing', async () => {
    const { fs, files, settled, told } = await world('prompt: Two words.\n');
    expect([await told('lead'), await told('helper'), await told('gone')]).toEqual([0, 0, 0]);
    fs.seed(FILE, 'prompt: Six words, please, for every title.\n');
    await files.reload();
    await settled();
    expect([await told('lead'), await told('helper'), await told('gone')]).toEqual([1, 1, 0]);
  });

  test('a save through the store tells once; a save of the same words again, and a comment-only rewrite, tell nobody', async () => {
    const { fs, files, store, settled, told } = await world('# mine\nprompt: Two words.\n');
    expect((await store.write('Six words.', (await store.document()).etag)).kind).toBe('written');
    await files.reload();
    await settled();
    expect(await told('lead')).toBe(1);
    // The identical save, twice more: the file and the prompt do not move.
    for (let again = 0; again < 2; again += 1) {
      await store.write('Six words.', (await store.document()).etag);
      await files.reload();
      await settled();
    }
    // A rewrite that only changes a comment.
    fs.seed(FILE, '# my words, edited\nprompt: Six words.\n');
    await files.reload();
    await settled();
    expect([await told('lead'), await told('helper')]).toEqual([1, 1]);
  });

  test('a HELD save tells nobody (the old prompt is still in effect); confirming it tells everybody once', async () => {
    const { files, store, settled, told } = await world('prompt: First\n');
    const held = await store.write('Use ${secret:REVIEW_PLACEHOLDER} in examples.', (await store.document()).etag);
    expect(held.kind).toBe('held');
    await files.reload();
    await settled();
    expect(store.text()).toBe('First');
    expect([await told('lead'), await told('helper')]).toEqual([0, 0]);
    const edit = files.held()[0];
    expect(await files.confirm(edit?.id ?? '')).toBe(true);
    await settled();
    expect(store.text()).toBe('Use ${secret:REVIEW_PLACEHOLDER} in examples.');
    expect([await told('lead'), await told('helper')]).toEqual([1, 1]);
    // Reloading again changes nothing, so nothing more is said.
    await files.reload();
    await settled();
    expect(await told('lead')).toBe(1);
  });

  test('a ferret that cannot be told is logged by the watcher and the others are still told', async () => {
    warned.length = 0;
    const fs = createMemoryHostFs();
    fs.seed(FILE, 'prompt: A\n');
    const files = createConfigFiles({
      home: HOME,
      fs,
      clock,
      log: quiet,
      binary: 'fy',
      defs: [{ plugin: 'writing', def: WRITING_CONFIG as ConfigFileDef<unknown> }],
    });
    await files.reload();
    const config = files.port('writing');
    const store = new PromptStore(config);
    const announcer = new PromptAnnouncer(
      {
        running: async () => ['bad', 'good'],
        tell: async id => {
          if (id === 'bad') throw new Error('mailbox down');
        },
      },
      () => store.text(),
      'N',
    );
    announceOnChange(config, announcer, quiet);
    fs.seed(FILE, 'prompt: B\n');
    await files.reload();
    await announcer.announce();
    expect(warned).toEqual(['could not tell ferret bad the new writing prompt: mailbox down']);
  });
});

describe('what a ferret is sent', () => {
  test('is the one-paragraph Ferretry notice with no prompt text, so a style change adds nothing to the owner’s words', async () => {
    const { fs, files, conversation, settled } = await world('prompt: Two words.\n');
    fs.seed(FILE, 'prompt: |\n  Favor short, descriptive titles.\n\n  Answer first.\n');
    await files.reload();
    await settled();
    const sent = (await conversation.sends(ferretId('lead'))).sends.map(entry => entry.message);
    expect(sent).toEqual([writingChangedMessage('fy')]);
    // Conversation's owner-words reader drops a paragraph that opens "Ferretry changed" (its own test pins this very
    // text), and the prompt's paragraphs would not have been dropped: none of them is in the message.
    expect(sent[0]).not.toContain('\n');
    expect(sent[0]).not.toContain('Favor short');
  });

  test('reaches no ferret as a turn of its own: nobody is told in the owner’s name, every send is Ferretry’s note, a stopped ferret gets none', async () => {
    const { fs, files, conversation, settled } = await world('prompt: Two words.\n');
    fs.seed(FILE, 'prompt: Six words, please, for every title.\n');
    await files.reload();
    await settled();
    for (const id of ['lead', 'helper', 'gone']) expect((await conversation.ownerWords(ferretId(id))).ok).toBe(true);
    for (const id of ['lead', 'helper']) {
      const words = await conversation.ownerWords(ferretId(id));
      expect(words.ok && words.value.words).toEqual([]);
      expect((await conversation.sends(ferretId(id))).sends.map(entry => entry.senderKind)).toEqual(['daemon']);
    }
    expect((await conversation.sends(ferretId('gone'))).sends).toEqual([]);
  });
});
