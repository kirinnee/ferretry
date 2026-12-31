import { afterEach, describe, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import {
  assignedTaskDocument,
  messageWithAttachments,
  queuedMessageInstruction,
  turnFileInstruction,
} from '../../../../core/mailbox/contract/index.ts';
import { openHandoff, withNote, withoutPictures } from '../../agent/core/handoff.ts';
import { type ErrorKind, type ModeDriver, type ModelMessage, ProviderError } from '../../contract/index.ts';
import { cleanup, fakeModel, fakeTools, plainDriver, say, world, type World } from '../support/agent-world.ts';

const made: string[] = [];
const worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await w.finish().catch(() => undefined);
    cleanup(w.home);
  }
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
/** One ferret's session folder, as Ferrets lays it out, with its three hand-off folders (`channel` not made yet). */
function session() {
  const root = mkdtempSync(join(tmpdir(), 'fyh-handoff-'));
  made.push(root);
  const own = join(root, 'own');
  for (const folder of ['turns', 'attachments/abc']) mkdirSync(join(own, folder), { recursive: true });
  const put = (path: string, contents: string | Buffer): string => {
    writeFileSync(join(own, path), contents);
    return join(own, path);
  };
  return { root, own, put, folders: ['turns', 'channel', 'attachments'].map(folder => join(own, folder)) };
}

describe('a word beside the prompt, for the model alone', () => {
  const note = { type: 'text', text: 'Triage it first.', annotations: { audience: ['assistant'] } };
  const heard = async (prompt: readonly unknown[], handoffs: readonly string[]) => {
    const model = fakeModel([say('ok')]);
    const w = world({ model, tools: fakeTools([], async () => ({ ok: true, text: '' })), handoffs });
    worlds.push(w);
    await w.call('initialize', {});
    const made = await w.call('session/new', { cwd: w.home, mcpServers: [] });
    const answer = await w.call('session/prompt', { sessionId: made.result.sessionId, prompt });
    const shown = w.updates().filter(update => update.sessionUpdate === 'user_message_chunk');
    return { answer, model: model.requests[0]?.messages.at(-1), shown: shown.map(update => update.content.text) };
  };

  it('is read by the model behind the person’s words, and the chat shows those words only', async () => {
    const { model, shown } = await heard([{ type: 'text', text: 'Add a search box.' }, note], []);
    should(model).eql({ role: 'user', content: 'Add a search box.\n\nTriage it first.' });
    should(shown).eql(['Add a search box.']);
  });

  it('does not hide the file a prompt points at, nor its pictures', async () => {
    const s = session();
    const turn = s.put('turns/turn-001.md', 'Plant beans.');
    const opened = await heard([{ type: 'text', text: turnFileInstruction(turn) }, note], s.folders);
    should(opened.model).eql({ role: 'user', content: 'Plant beans.\n\nTriage it first.' });
    const picture: ModelMessage = { role: 'user', content: [{ type: 'text', text: 'see' }] };
    should(withNote('see', picture, 'w')).eql({
      role: 'user',
      content: [
        { type: 'text', text: 'see' },
        { type: 'text', text: 'w' },
      ],
    });
    should(withNote('see', undefined, '')).equal(undefined);
  });

  it('alone is no prompt, and a block for the person too is the person’s', async () => {
    should((await heard([note], [])).answer.error.message).equal('the prompt has no text');
    const both = { ...note, annotations: { audience: ['user', 'assistant'] } };
    should((await heard([both], [])).shown).eql(['Triage it first.']);
  });
});

describe('the file a prompt points at', () => {
  it('is opened from the ferret’s own folders, for both of the daemon’s own sentences', () => {
    const s = session();
    const turn = s.put('turns/turn-001.md', assignedTaskDocument('Plant beans.\n\nWater them.'));
    should(openHandoff(turnFileInstruction(turn), s.folders)).eql({
      role: 'user',
      content: '# Assigned task\n\nPlant beans.\n\nWater them.',
    });
    mkdirSync(join(s.own, 'channel'));
    const queued = s.put('channel/queued-ab_1.md', 'A long message.\n');
    should(openHandoff(queuedMessageInstruction(queued), s.folders)).eql({ role: 'user', content: 'A long message.' });
    // And for the two that call a letter an answer.
    should(openHandoff(queuedMessageInstruction(queued, true), s.folders)).eql({
      role: 'user',
      content: 'A long message.',
    });
    should(openHandoff(turnFileInstruction(turn, true), s.folders)).eql(
      openHandoff(turnFileInstruction(turn), s.folders),
    );
  });

  it('is left as it was typed when it is anywhere else, not there, empty, too long, or not the whole message', () => {
    const s = session();
    const turn = s.put('turns/turn-001.md', 'task');
    const secret = s.put('environment.json', '{"KEY":"v"}');
    mkdirSync(join(s.root, 'other/turns'), { recursive: true });
    writeFileSync(join(s.root, 'other/turns/turn-001.md'), 'not yours');
    symlinkSync(secret, join(s.own, 'turns/turn-002.md'));
    s.put('turns/turn-003.md', ' \n');
    s.put('turns/turn-004.md', 'x'.repeat(100 * 1024 + 1));
    s.put('turns/notes.md', 'no turn');
    mkdirSync(join(s.own, 'turns/turn-005.md'));
    for (const path of [
      join(s.root, 'other/turns/turn-001.md'),
      join(s.own, 'turns/../../other/turns/turn-001.md'),
      join(s.own, 'turns/turn-002.md'),
      join(s.own, 'turns/turn-003.md'),
      join(s.own, 'turns/turn-004.md'),
      join(s.own, 'turns/turn-005.md'),
      join(s.own, 'turns/turn-009.md'),
      join(s.own, 'turns/notes.md'),
      secret,
    ])
      should(openHandoff(turnFileInstruction(path), s.folders)).equal(undefined, path);
    should(openHandoff(`He said: ${turnFileInstruction(turn)}`, s.folders)).equal(undefined);
    should(openHandoff(turnFileInstruction(turn), [])).equal(undefined);
    should(openHandoff('hello', s.folders)).equal(undefined);
  });
});

describe('the pictures a message names', () => {
  const picture = { type: 'image', mediaType: 'image/png', data: PNG.toString('base64') };

  it('go with it, from a start’s list and from a send’s, once each', () => {
    const s = session();
    const path = s.put('attachments/abc/garden.png', PNG);
    const send = messageWithAttachments('Look.', [
      { path, mime: 'image/png' },
      { path, mime: 'image/png' },
    ]);
    should(openHandoff(send, s.folders)).eql({ role: 'user', content: [{ type: 'text', text: send }, picture] });
    const start = `Look.\n\n## Attachments\n\n- \`garden.png\` — image/png, 7 bytes — ${path}`;
    const turn = s.put('turns/turn-001.md', start);
    should(openHandoff(turnFileInstruction(turn), s.folders)).eql({
      role: 'user',
      content: [{ type: 'text', text: start }, picture],
    });
  });

  it('are left out when the file is not the ferret’s, not a picture, or too big; the words still go', () => {
    const s = session();
    writeFileSync(join(s.root, 'private.png'), PNG);
    symlinkSync(join(s.root, 'private.png'), join(s.own, 'attachments/link.png'));
    const words = messageWithAttachments('Look.', [
      { path: join(s.root, 'private.png'), mime: 'image/png' },
      { path: join(s.own, 'attachments/link.png'), mime: 'image/png' },
      { path: s.put('attachments/words.png', 'not a picture'), mime: 'image/png' },
      { path: s.put('attachments/big.png', Buffer.concat([PNG, Buffer.alloc(3_750_000)])), mime: 'image/png' },
      { path: s.put('attachments/notes.txt', 'notes'), mime: 'text/plain' },
    ]);
    should(openHandoff(words, s.folders)).equal(undefined);
  });

  it('leave the history as sentences for a provider that takes none', () => {
    const plain: ModelMessage = { role: 'user', content: 'hi' };
    should(withoutPictures([plain])).equal(undefined);
    const cut = withoutPictures([
      plain,
      { role: 'user', content: [{ type: 'text', text: 'Look.' }, picture as never] },
    ]) as readonly ModelMessage[];
    should(cut[0]).equal(plain);
    should(JSON.stringify(cut[1]))
      .containEql('Look.')
      .and.containEql('it was taken out')
      .and.not.containEql('image/png');
  });
});

describe('a turn on a pointer', () => {
  const open = async (
    model: ReturnType<typeof fakeModel>,
    s: ReturnType<typeof session>,
    driver?: Partial<ModeDriver>,
  ) => {
    const tools = fakeTools([], async () => ({ ok: true, text: '' }));
    const w = world({ model, tools, handoffs: s.folders, driver: { ...plainDriver, ...driver } });
    worlds.push(w);
    const sessionId = (await w.call('session/new', { cwd: '/work', mcpServers: [] })).result.sessionId as string;
    const say = (text: string) => w.call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
    return { w, say };
  };
  const refuse = (kind: ErrorKind) => () => {
    throw new ProviderError('The provider refused the request.', kind);
  };
  const look = (s: ReturnType<typeof session>): string =>
    messageWithAttachments('Look.', [{ path: s.put('attachments/abc/garden.png', PNG), mime: 'image/png' }]);
  const pictured = (model: ReturnType<typeof fakeModel>): boolean[] =>
    model.requests.map(request => JSON.stringify(request.messages).includes('"image"'));

  it('gives the model the words in its first call, while the chat keeps the prompt as it was sent', async () => {
    const s = session();
    const pointer = turnFileInstruction(s.put('turns/turn-001.md', 'Plant beans.'));
    const model = fakeModel([say('Done.')]);
    const { w, say: send } = await open(model, s);
    await send(pointer);
    should(model.requests.length).equal(1);
    should(model.requests[0]?.messages).eql([{ role: 'user', content: 'Plant beans.' }]);
    should(w.updates()[0]?.content.text).equal(pointer);
    // A resume rebuilds the model's view from the journal: the words are in it.
    should(readFileSync(join(w.home, 'sessions/sess-1/journal.jsonl'), 'utf8')).containEql('Plant beans.');
  });

  it('asks once more without the pictures when the provider refuses them or they are too large, and then leaves them out', async () => {
    for (const kind of ['bad-request', 'context-length'] as const) {
      const s = session();
      const model = fakeModel([refuse(kind), say('I cannot see it.'), say('Still here.')]);
      const { say: send } = await open(model, s);
      should((await send(look(s))).result.stopReason).equal('end_turn');
      await send('And now?');
      should(pictured(model)).eql([true, false, false], kind);
      should(JSON.stringify(model.requests[2]?.messages)).containEql('it was taken out');
    }
  });

  it('keeps the pictures when the call without them is refused too: they were not the reason', async () => {
    const s = session();
    const model = fakeModel([refuse('not-found'), refuse('not-found'), say('A garden.')]);
    const { say: send } = await open(model, s);
    should((await send(look(s))).error).not.equal(undefined);
    await send('The model name is right now.');
    should(pictured(model)).eql([true, false, true]);
  });

  it('asks the mode first: what it repairs is sent with the pictures', async () => {
    const s = session();
    const model = fakeModel([refuse('bad-request'), say('A garden.')]);
    const { say: send } = await open(model, s, { onProviderError: async () => 'retry' });
    await send(look(s));
    should(pictured(model)).eql([true, true]);
  });

  it('a refused request without a picture is not asked again', async () => {
    const model = fakeModel([refuse('bad-request'), say('never asked')]);
    const { say: send } = await open(model, session());
    should((await send('no picture')).error).not.equal(undefined);
    should(model.requests.length).equal(1);
  });
});
