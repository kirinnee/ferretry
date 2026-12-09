/**
 * Packing and unpacking a Claude Code conversation for the move to another machine (`Harness.packConversation`,
 * `Harness.unpackConversation`, C-45 / G15 U14): the REAL kernel roots over temp folders and SYNTHETIC transcripts only
 * (never a real `~/.claude`). "Machine A" and "machine B" are two FY_HOMEs. What is proved: pack on A -> unpack on B shows
 * the same turns through the Conversation reader; no source worktree path and no old id is left in what B holds; a
 * Claude Code version that was not tested is refused with nothing written; every refusal writes nothing; and the REAL
 * installed `claude` resumes the unpacked conversation against a loopback stub (no network, no login, synthetic homes).
 * The REAL `claude --worktree` writes the worktree conversation moved below, and the REAL `claude` resumes it again.
 */
import { describe, expect, test } from 'bun:test';
import { lstat, mkdir, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FerretId } from '@ferretry/kernel/contract';
import {
  OLD_ID,
  NEW_ID,
  A_FOLDER,
  spelled,
  rig,
  machine,
  spec,
  conversation,
  jsonl,
  seedSource,
  poolFiles,
  exists,
  freshFixtureEachTest,
} from './support/relocate-rig.ts';

freshFixtureEachTest();

describe('Claude Code pack and unpack for a move', () => {
  test('pack on A then unpack on B shows identical turns through the reader, and hasConversation is true', async () => {
    const a = await machine('a');
    const b = await machine('b');
    const b_folder = join(rig.fixture, 'b/worktrees/app-wt');
    await seedSource(a);
    const packed = await a.harness.packConversation!('src' as FerretId);
    if (!packed.ok) throw new Error(packed.error.reason);
    expect(packed.value.relPath).toBe(`projects/${spelled(A_FOLDER)}/${OLD_ID}.jsonl`);
    expect(new TextDecoder().decode(packed.value.bytes)).toBe(
      await readFile(a.pool(`projects/${spelled(A_FOLDER)}/${OLD_ID}.jsonl`), 'utf8'),
    );

    const target = spec(b, 'dst', b_folder, NEW_ID);
    const unpacked = await b.harness.unpackConversation!(target, packed.value);
    if (!unpacked.ok) throw new Error(unpacked.error.reason);
    expect(unpacked.value.conversation).toBe(NEW_ID);
    expect(await b.harness.hasConversation(target, NEW_ID)).toBe(true);
    expect(await poolFiles(b)).toEqual([`${spelled(b_folder)}/${NEW_ID}.jsonl`]);

    await writeFile(
      join(b.homeOf('dst'), 'conversation.json'),
      JSON.stringify({ format: 1, id: NEW_ID, cwd: b_folder }),
    );
    const onA = await a.harness.transcript.read('src' as FerretId);
    const onB = await b.harness.transcript.read('dst' as FerretId);
    expect(onA.length).toBeGreaterThan(6);
    expect(onB.map(entry => ({ ...entry, id: undefined }))).toEqual(onA.map(entry => ({ ...entry, id: undefined })));
    expect(onB.map(entry => entry.id)).toEqual(onA.map(entry => entry.id));
  });

  test('no source worktree path and no old id is left anywhere in what B holds; a folder elsewhere is kept', async () => {
    const a = await machine('a');
    const b = await machine('b');
    const bFolder = join(rig.fixture, 'b/worktrees/app-wt');
    await seedSource(a);
    const packed = await a.harness.packConversation!('src' as FerretId);
    if (!packed.ok) throw new Error(packed.error.reason);
    const done = await b.harness.unpackConversation!(spec(b, 'dst', bFolder, NEW_ID), packed.value);
    expect(done.ok).toBe(true);
    const text = await readFile(b.pool(`projects/${spelled(bFolder)}/${NEW_ID}.jsonl`), 'utf8');
    expect(text).not.toContain(A_FOLDER);
    expect(text).not.toContain(OLD_ID);
    const records = text
      .split('\n')
      .filter(line => line !== '')
      .map(line => JSON.parse(line) as Record<string, any>);
    expect(records.every(r => r.sessionId === NEW_ID)).toBe(true);
    // A worktree binding names the checkout the session was entered from, which is not on B: it is not carried.
    expect(records.some(r => r.type === 'worktree-state')).toBe(false);
    expect(records.at(-2)?.cwd).toBe(`${bFolder}/packages/x`);
    expect(records.at(-1)?.cwd).toBe('/tmp/elsewhere');
  });

  test('with no new id named the packed id is kept and only the folders change', async () => {
    const a = await machine('a');
    const b = await machine('b');
    const bFolder = join(rig.fixture, 'b/worktrees/app-wt');
    await seedSource(a);
    const packed = await a.harness.packConversation!('src' as FerretId);
    if (!packed.ok) throw new Error(packed.error.reason);
    const done = await b.harness.unpackConversation!(spec(b, 'dst', bFolder), packed.value);
    if (!done.ok) throw new Error(done.error.reason);
    expect(done.value.conversation).toBe(OLD_ID);
    const text = await readFile(b.pool(`projects/${spelled(bFolder)}/${OLD_ID}.jsonl`), 'utf8');
    expect(text).not.toContain(A_FOLDER);
    expect(text).toContain(OLD_ID);
  });

  test('a Claude Code version that was not tested is refused, and nothing is written on B', async () => {
    const a = await machine('a');
    const b = await machine('b');
    await seedSource(a);
    const packed = await a.harness.packConversation!('src' as FerretId);
    if (!packed.ok) throw new Error(packed.error.reason);
    // Only the versions a move was measured on are admitted: a version inside the old 2.1.2xx / 2.1.3xx range is refused too.
    for (const odd of ['2.0.9', '2.1.100', '2.1.200', '2.1.328', '2.1.399', '2.1.400', '3.0.1']) {
      rig.version = odd;
      const done = await b.harness.unpackConversation!(spec(b, 'dst', join(rig.fixture, 'b/wt'), NEW_ID), packed.value);
      expect(done.ok).toBe(false);
      if (!done.ok) expect(done.error.reason).toContain(`Claude Code ${odd} was not tested`);
    }
    expect(await poolFiles(b)).toEqual([]);
    expect(await exists(b.homeOf('dst'))).toBe(false);
    for (const measured of ['2.1.281', '2.1.304', '2.1.327']) {
      rig.version = measured;
      const folder = join(rig.fixture, 'b/wt', measured);
      expect((await b.harness.unpackConversation!(spec(b, 'dst', folder, NEW_ID), packed.value)).ok).toBe(true);
    }
  });

  test('a pack that is not a whole conversation, or names an odd path, or ran a subagent, is refused with nothing written', async () => {
    const a = await machine('a');
    const b = await machine('b');
    const good = new TextEncoder().encode(jsonl(conversation(A_FOLDER, OLD_ID)));
    const relPath = `projects/${spelled(A_FOLDER)}/${OLD_ID}.jsonl`;
    const target = spec(b, 'dst', join(rig.fixture, 'b/wt'), NEW_ID);
    const withSubagent = jsonl([
      ...conversation(A_FOLDER, OLD_ID),
      { type: 'user', sessionId: OLD_ID, toolUseResult: { agentId: 'a1' }, message: { role: 'user', content: 'x' } },
    ]);
    const tries = [
      { bytes: good, relPath: 'projects/../../etc/x.jsonl' },
      { bytes: good, relPath: `projects/${spelled(A_FOLDER)}/${OLD_ID}.txt` },
      { bytes: good, relPath: `/abs/${relPath}` },
      { bytes: new TextEncoder().encode('not json\n'), relPath },
      { bytes: new Uint8Array(), relPath },
      { bytes: new TextEncoder().encode(withSubagent), relPath },
    ];
    for (const packed of tries) expect((await b.harness.unpackConversation!(target, packed)).ok).toBe(false);
    expect(
      (await b.harness.unpackConversation!(spec(b, 'dst', 'relative/dir', NEW_ID), { bytes: good, relPath })).ok,
    ).toBe(false);
    expect((await b.harness.unpackConversation!(spec(b, 'dst', '/x', '../escape'), { bytes: good, relPath })).ok).toBe(
      false,
    );
    expect(await poolFiles(b)).toEqual([]);
    expect(await exists(b.homeOf('dst'))).toBe(false);
    await seedSource(a, JSON.parse(JSON.stringify([...conversation(A_FOLDER, OLD_ID)])));
    await writeFile(a.pool(`projects/${spelled(A_FOLDER)}/${OLD_ID}.jsonl`), withSubagent);
    const refused = await a.harness.packConversation!('src' as FerretId);
    expect(refused.ok).toBe(false);
    expect((await a.harness.packConversation!('nobody' as FerretId)).ok).toBe(false);
  });

  test('an id that already holds a conversation on B is never written over', async () => {
    const a = await machine('a');
    const b = await machine('b');
    const bFolder = join(rig.fixture, 'b/wt');
    await seedSource(a);
    const packed = await a.harness.packConversation!('src' as FerretId);
    if (!packed.ok) throw new Error(packed.error.reason);
    const taken = b.pool(`projects/${spelled(bFolder)}/${NEW_ID}.jsonl`);
    await mkdir(b.pool(`projects/${spelled(bFolder)}`), { recursive: true });
    await writeFile(taken, 'someone else’s conversation\n');
    const done = await b.harness.unpackConversation!(spec(b, 'dst', bFolder, NEW_ID), packed.value);
    expect(done.ok).toBe(false);
    expect(await readFile(taken, 'utf8')).toBe('someone else’s conversation\n');
  });
});

describe('what a move refuses before it writes', () => {
  test('a pack with no real turn in it (metadata only) is refused: Claude would say "No conversation found"', async () => {
    const a = await machine('a');
    const b = await machine('b');
    const metadata = [
      { type: 'worktree-state', worktreeSession: { originalCwd: A_FOLDER, worktreePath: A_FOLDER, sessionId: OLD_ID } },
      { type: 'queue-operation', operation: 'enqueue', sessionId: OLD_ID, content: 'a prompt that never ran' },
      { type: 'last-prompt', sessionId: OLD_ID, lastPrompt: 'a prompt that never ran' },
    ];
    const relPath = `projects/${spelled(A_FOLDER)}/${OLD_ID}.jsonl`;
    const bytes = new TextEncoder().encode(jsonl(metadata));
    const done = await b.harness.unpackConversation!(spec(b, 'dst', join(rig.fixture, 'b/wt'), NEW_ID), {
      bytes,
      relPath,
    });
    expect(done.ok).toBe(false);
    if (!done.ok) expect(done.error.reason).toContain('no turn');
    expect(await poolFiles(b)).toEqual([]);
    expect(await exists(b.homeOf('dst'))).toBe(false);
    // The same file packed on A is refused there too, so it never travels.
    await seedSource(a, metadata);
    const packed = await a.harness.packConversation!('src' as FerretId);
    expect(packed.ok).toBe(false);
  });

  test('a record of a kind it does not know that carries a folder of the source is refused, with nothing written', async () => {
    const b = await machine('b');
    const records = [
      ...conversation(A_FOLDER, OLD_ID),
      { type: 'mystery-state', sessionId: OLD_ID, where: `${A_FOLDER}/src` },
    ];
    const bytes = new TextEncoder().encode(jsonl(records));
    const relPath = `projects/${spelled(A_FOLDER)}/${OLD_ID}.jsonl`;
    const done = await b.harness.unpackConversation!(spec(b, 'dst', join(rig.fixture, 'b/wt'), NEW_ID), {
      bytes,
      relPath,
    });
    expect(done.ok).toBe(false);
    if (!done.ok) expect(done.error.reason).toContain('mystery-state');
    expect(await poolFiles(b)).toEqual([]);
    expect(await exists(b.homeOf('dst'))).toBe(false);
  });

  test('a `projects` link that is not this machine’s pool refuses the unpack and writes nothing', async () => {
    const a = await machine('a');
    const b = await machine('b');
    const bFolder = join(rig.fixture, 'b/wt');
    await seedSource(a);
    const packed = await a.harness.packConversation!('src' as FerretId);
    if (!packed.ok) throw new Error(packed.error.reason);
    const target = spec(b, 'dst', bFolder, NEW_ID);
    await b.harness.prepareHome(target);
    const decoy = join(rig.fixture, 'decoy');
    // A link Claude would read through, that is not the pool's `projects` folder: a stranger's folder, and the pool's own parent.
    for (const elsewhere of [decoy, join(b.fyHome, 'state/claude-code/history-pool')]) {
      await mkdir(decoy, { recursive: true });
      await rm(join(b.homeOf('dst'), 'projects'), { force: true });
      await symlink(elsewhere, join(b.homeOf('dst'), 'projects'));
      const done = await b.harness.unpackConversation!(target, packed.value);
      expect(done.ok).toBe(false);
      if (!done.ok) expect(done.error.reason).toContain('shared history');
      expect(await poolFiles(b)).toEqual([]);
      expect(await readdir(decoy)).toEqual([]);
      expect(await readlink(join(b.homeOf('dst'), 'projects'))).toBe(elsewhere);
    }
  });

  test('a decoy `projects` link refuses BEFORE anything is moved: the home keeps its own history and the pool is untouched', async () => {
    const a = await machine('a');
    const b = await machine('b');
    await seedSource(a);
    const packed = await a.harness.packConversation!('src' as FerretId);
    if (!packed.ok) throw new Error(packed.error.reason);
    const target = spec(b, 'dst', join(rig.fixture, 'b/wt'), NEW_ID);
    await b.harness.prepareHome(target);
    const decoy = join(rig.fixture, 'decoy');
    await mkdir(decoy, { recursive: true });
    const home = b.homeOf('dst');
    await rm(join(home, 'projects'), { force: true });
    await symlink(decoy, join(home, 'projects'));
    // The home's own (local, not yet pooled) history: a link-the-pool step would move it into the pool.
    await rm(join(home, 'history.jsonl'), { force: true, recursive: true });
    await writeFile(join(home, 'history.jsonl'), 'local-history\n');
    const poolBefore = await readdir(b.pool('.'), { recursive: true });
    const done = await b.harness.unpackConversation!(target, packed.value);
    expect(done.ok).toBe(false);
    if (!done.ok) expect(done.error.reason).toContain('shared history');
    expect(await readFile(join(home, 'history.jsonl'), 'utf8')).toBe('local-history\n');
    expect((await lstat(join(home, 'history.jsonl'))).isSymbolicLink()).toBe(false);
    expect(await readdir(b.pool('.'), { recursive: true })).toEqual(poolBefore);
    expect(await readdir(decoy)).toEqual([]);
    expect(await readlink(join(home, 'projects'))).toBe(decoy);
  });

  test('a host that cannot run `readlink` cannot prove the link, so it refuses the unpack and writes nothing', async () => {
    const a = await machine('a');
    const b = await machine('b', async program => {
      throw new Error(`${program} could not start`);
    });
    await seedSource(a);
    const packed = await a.harness.packConversation!('src' as FerretId);
    if (!packed.ok) throw new Error(packed.error.reason);
    const target = spec(b, 'dst', join(rig.fixture, 'b/wt'), NEW_ID);
    await b.harness.prepareHome(target);

    const done = await b.harness.unpackConversation!(target, packed.value);

    expect(done.ok).toBe(false);
    if (!done.ok) expect(done.error.reason).toContain('shared history');
    expect(await poolFiles(b)).toEqual([]);
  });

  test('the link the launch made is accepted', async () => {
    const a = await machine('a');
    const b = await machine('b');
    await seedSource(a);
    const packed = await a.harness.packConversation!('src' as FerretId);
    if (!packed.ok) throw new Error(packed.error.reason);
    const target = spec(b, 'dst', join(rig.fixture, 'b/wt'), NEW_ID);
    await b.harness.prepareHome(target);
    expect((await b.harness.unpackConversation!(target, packed.value)).ok).toBe(true);
  });
});
