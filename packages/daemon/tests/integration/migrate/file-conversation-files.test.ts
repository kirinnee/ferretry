import { afterEach, describe, it } from 'bun:test';
import { chmod, mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import should from 'should';
import { FileConversationFiles } from '../../../src/adapters/migrate/file-conversation-files.ts';
import { NodeCodexRolloutIndex } from '../../../src/adapters/session/transcript/node-codex-rollout-index.ts';
import { cleanupTempDirectories, tempDirectory } from '../support/repository.ts';

/**
 * The transcripts a migration carries between logins, on a real filesystem inside a throwaway tree.
 */

const SESSION = '/state/sessions/mvd5yjxz-c22a4a22';

async function put(file: string, body: string, modifiedSeconds: number): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, body);
  await utimes(file, modifiedSeconds, modifiedSeconds);
}

describe('FileConversationFiles', () => {
  afterEach(async () => await cleanupTempDirectories());

  it('should copy a conversation into another home, replacing a stale copy and leaving no temporary', async () => {
    // Arrange
    const home = await tempDirectory('conversation-copy');
    const from = join(home, 'origin', 'projects', '-work', 'a.jsonl');
    const to = join(home, 'target', 'projects', '-work', 'a.jsonl');
    await put(from, 'first\nsecond\n', 1_800_000_000);
    await put(to, 'first\n', 1_700_000_000);
    const subject = new FileConversationFiles(new NodeCodexRolloutIndex(), () => 'fixed');

    // Act
    await subject.copy(from, to);

    // Assert
    should(await readFile(to, 'utf8')).equal('first\nsecond\n');
    should((await stat(to)).mode & 0o777).equal(0o600);
    should(await readdir(dirname(to))).deepEqual(['a.jsonl']);
    should(await subject.written(to)).be.true();
    should(await subject.written(dirname(to))).be.false();
    should(await subject.written(join(home, 'absent.jsonl'))).be.false();
  });

  it('should read Claude’s marks at the start, across a chunk’s edge and in a last row with no end, and no quoted one', async () => {
    // Arrange
    const home = await tempDirectory('conversation-marks');
    const file = join(home, 'a.jsonl');
    const mark = (n: number) =>
      JSON.stringify({ type: 'session-owner', accountUuid: `a-${n}`, organizationUuid: 'o', sessionId: 's' });
    const quoted = JSON.stringify({ type: 'user', message: { content: `it says ${mark(9)}` } });
    const long = JSON.stringify({ type: 'user', message: { content: `"session-owner" ${'x'.repeat(200_000)}` } });
    const first = `${mark(1)}\n${quoted}\n{"type":"session-owner"}\n{"type":"session-owner"\n${long}\n`;
    // The second mark begins just before the end of the first megabyte read.
    const pad = JSON.stringify({ pad: 'y'.repeat(1024 * 1024 - first.length - 40) });
    await put(file, `${first}${pad}\n${mark(2)}\n${long}\n${mark(3)}`, 1_800_000_000);
    const subject = new FileConversationFiles(new NodeCodexRolloutIndex());

    // Act / Assert
    should((await subject.marks(file)).map(found => found.accountUuid)).deepEqual(['a-1', 'a-2', 'a-3']);
    should(await subject.marks(join(home, 'absent.jsonl'))).deepEqual([]);
    should(await subject.marks(home)).deepEqual([]);
  });

  it('should read the account of a login from its home, and none from a missing, broken or keyless file', async () => {
    // Arrange
    const home = await tempDirectory('conversation-account');
    const subject = new FileConversationFiles(new NodeCodexRolloutIndex());
    const account = { accountUuid: 'a-1', organizationUuid: 'o-1' };

    // Act / Assert
    should(await subject.account(home)).be.undefined();
    for (const text of ['{', '{}', '{"oauthAccount":{"accountUuid":"a-1"}}']) {
      await put(join(home, '.claude.json'), text, 1_800_000_000);
      should(await subject.account(home)).be.undefined();
    }
    await put(join(home, '.claude.json'), JSON.stringify({ oauthAccount: { ...account, name: 'x' } }), 1_800_000_000);
    should(await subject.account(home)).deepEqual(account);
  });

  it('should find a message where Claude went on from this conversation, reading only the first megabyte of the others', async () => {
    // Arrange
    const home = await tempDirectory('conversation-beside');
    const id = 'cc4c82a7-0000-4000-8000-000000000001';
    const ours = join(home, `${id}.jsonl`);
    const said = 'Plant the "beans"\nand water them';
    const row = (text: string) => `${JSON.stringify({ type: 'user', message: { content: text } })}\n`;
    const derived = (from: string) =>
      `${JSON.stringify({ type: 'derived-from', v: 1, sessionId: 'new', sessions: [{ type: 'claude_code_session', id: from, via: 'branch' }] })}\n`;
    const subject = new FileConversationFiles(new NodeCodexRolloutIndex());
    const beside = async (since = 1_800_000_000_000) => await subject.arrivedBeside(ours, said, since);
    await put(ours, derived(id) + row(said), 1_800_000_100);
    await put(
      join(home, 'another-ferret.jsonl'),
      derived('someone-else') + row(`see ${ours}`) + row(said),
      1_800_000_100,
    );
    await put(join(home, 'copy.txt'), derived(id) + row(said), 1_800_000_100);
    await put(join(home, 'early.jsonl'), derived(id) + row(said), 1_700_000_000);
    // Twenty big ones of other ferrets that name it only behind their first megabyte: they are not read that far.
    for (let n = 0; n < 20; n += 1)
      await put(join(home, `big-${n}.jsonl`), row('z'.repeat(1024 * 1024)) + derived(id) + row(said), 1_800_000_100);

    // Act / Assert
    should(await beside()).be.false();
    for (const from of [derived(id), `${JSON.stringify({ type: 'user', forkedFrom: { sessionId: id } })}\n`]) {
      await put(join(home, 'copy.jsonl'), from + row('w'.repeat(1024 * 1024)) + row(said), 1_800_000_100);
      should(await beside()).be.true();
      should(await beside(1_800_000_200_000)).be.false();
    }
    await put(join(home, 'copy.jsonl'), derived(id) + row('something else'), 1_800_000_100);
    should(await beside()).be.false();
    should(await subject.arrivedBeside(ours, ' \n ', 0)).be.false();
    should(await subject.arrivedBeside(join(home, 'absent', 'x.jsonl'), said, 0)).be.false();
  });

  it('should leave nothing behind when the copy fails', async () => {
    // Arrange
    const home = await tempDirectory('conversation-copy-fails');
    const subject = new FileConversationFiles(new NodeCodexRolloutIndex(), () => 'fixed');
    const to = join(home, 'target', 'b.jsonl');

    // Act
    const failure = await subject.copy(join(home, 'missing.jsonl'), to).catch((error: unknown) => error);

    // Assert
    should(failure).be.instanceOf(Error);
    should(await readdir(dirname(to))).deepEqual([]);
  });

  it("should list a Claude folder's conversations newest first with whether each names the session", async () => {
    // Arrange
    const home = await tempDirectory('conversation-prior-claude');
    const folder = join(home, 'projects', '-work-repo');
    await put(join(folder, 'real.jsonl'), `{"content":"read ${SESSION}/turns/turn-001.md"}\n`, 1_800_000_000);
    await put(join(folder, 'stranger.jsonl'), '{"content":"hello"}\n', 1_800_000_600);
    await mkdir(join(folder, 'real'), { recursive: true });
    await put(join(folder, 'notes.txt'), SESSION, 1_800_001_000);
    const subject = new FileConversationFiles(new NodeCodexRolloutIndex());

    // Act
    const found = await subject.prior('claude', home, '/work/repo', SESSION);
    const none = await subject.prior('claude', home, '/elsewhere', SESSION);

    // Assert
    should(found.map(entry => [entry.id, entry.mentionsSession])).deepEqual([
      ['stranger', false],
      ['real', true],
    ]);
    should(found[1]).have.property('file', join(folder, 'real.jsonl'));
    should(found[1]?.modifiedMs).equal(1_800_000_000_000);
    should(none).deepEqual([]);
  });

  it('should find a mention in a transcript larger than one search chunk, split across two chunks or not', async () => {
    // Arrange: the session's name straddles the first 1 MiB boundary in one file, and is absent from
    // another of the same size, so both are searched a chunk at a time rather than read whole.
    const home = await tempDirectory('conversation-prior-large');
    const folder = join(home, 'projects', '-work-repo');
    const cut = 1024 * 1024 - Math.floor(SESSION.length / 2);
    await put(join(folder, 'split.jsonl'), `${'a'.repeat(cut)}${SESSION}${'b'.repeat(2 * 1024 * 1024)}`, 1_800_000_000);
    await put(join(folder, 'absent.jsonl'), 'c'.repeat(3 * 1024 * 1024), 1_800_000_100);
    await put(join(folder, 'sealed.jsonl'), SESSION, 1_800_000_200);
    await chmod(join(folder, 'sealed.jsonl'), 0o000);
    const subject = new FileConversationFiles(new NodeCodexRolloutIndex());

    // Act
    const found = await subject.prior('claude', home, '/work/repo', SESSION);
    await chmod(join(folder, 'sealed.jsonl'), 0o600);

    // Assert: a file it cannot open names nothing.
    should(found.map(entry => [entry.id, entry.mentionsSession])).deepEqual([
      ['sealed', false],
      ['absent', false],
      ['split', true],
    ]);
  });

  it('should list Codex rollouts with whether each was correlated to the session', async () => {
    // Arrange
    const home = await tempDirectory('conversation-prior-codex');
    const rollout = join(home, 'sessions', '2026', '10', '20', 'rollout-2026-10-20T06-00-00-thread-a.jsonl');
    await put(
      rollout,
      `${JSON.stringify({ type: 'session_meta', payload: { id: 'thread-a' } })}\n{"workspace_roots":["${SESSION}"]}\n`,
      1_800_000_000,
    );
    const subject = new FileConversationFiles(new NodeCodexRolloutIndex());

    // Act
    const found = await subject.prior('codex', home, '/work/repo', SESSION);

    // Assert
    should(found).deepEqual([{ id: 'thread-a', file: rollout, modifiedMs: 1_800_000_000_000, mentionsSession: true }]);
  });

  it('should read a whole file, and nothing at all when it is missing, a folder or over the limit', async () => {
    // Arrange
    const home = await tempDirectory('conversation-read');
    const file = join(home, 'a.jsonl');
    await put(file, 'twelve bytes', 1_800_000_000);
    const subject = new FileConversationFiles(new NodeCodexRolloutIndex());

    // Act
    const whole = await subject.read(file, 12);
    const over = await subject.read(file, 11);
    const missing = await subject.read(join(home, 'gone.jsonl'), 100);
    const folder = await subject.read(home, 1_000_000);

    // Assert
    should(whole).equal('twelve bytes');
    should(over).be.undefined();
    should(missing).be.undefined();
    should(folder).be.undefined();
  });

  it('should write a converted file privately and whole, and leave no temporary when it cannot', async () => {
    // Arrange
    const home = await tempDirectory('conversation-write');
    const file = join(home, 'codex', 'sessions', '2026', '10', '20', 'rollout.jsonl');
    const blocked = join(home, 'blocked');
    await mkdir(join(blocked, 'occupied'), { recursive: true });
    const subject = new FileConversationFiles(new NodeCodexRolloutIndex(), () => 'fixed');

    // Act
    await subject.write(file, 'converted\n');
    await subject.write(join(home, 'image.png'), new Uint8Array([1, 2, 3]));
    // Settled where it is made: a bare promise rejects while the reads below are still awaited, and a
    // rejection nobody has caught yet is an unhandled one that fails the run on a slow machine.
    const refusal = await subject.write(blocked, 'cannot replace a folder').then(
      () => undefined,
      (failure: unknown) => failure,
    );

    // Assert
    should(await readFile(file, 'utf8')).equal('converted\n');
    should((await stat(file)).mode & 0o777).equal(0o600);
    should([...(await readFile(join(home, 'image.png')))]).deepEqual([1, 2, 3]);
    should(refusal).be.an.Error();
    should(await readdir(home)).not.containEql('.blocked.fixed.tmp');
  });
});
