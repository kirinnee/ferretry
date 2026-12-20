import { describe, it } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import should from 'should';
import { instantFromEpochMs } from '@ferretry/std';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { AttemptStateStore } from '../../../daemon/adapters/attempt-store.ts';
import { moveAttempt, newEntry, startAttempt, type SendEntry } from '../../../daemon/lib/attempts/index.ts';

const at = instantFromEpochMs(1_000);
const open = (sendId: string, text = 'words'): SendEntry => {
  const started = startAttempt(newEntry(sendId, text, ['mcp-channel', 'typed']), at);
  if (!started.ok) throw new Error(started.error);
  return started.value;
};
const proven = (sendId: string): SendEntry => {
  let entry = open(sendId);
  for (const to of ['handed', 'acked', 'proven'] as const) {
    const moved = moveAttempt(entry, 1, to, at, {
      key: `k-${sendId}`,
      ...(to === 'proven' ? { recordId: `r-${sendId}` } : {}),
    });
    if (!moved.ok) throw new Error(moved.error);
    entry = moved.value;
  }
  return entry;
};
const world = () => {
  const folder = new MemoryStateFolder();
  return { folder, state: folder.port([AttemptsFile]) };
};
const lineCount = (folder: MemoryStateFolder): number =>
  (folder.raw(AttemptsFile) ?? '').split('\n').filter(line => line.length > 0).length;

describe('AttemptStateStore', () => {
  it('should keep what was put and read it back after a reopen', async () => {
    const { state } = world();
    const store = await AttemptStateStore.open(state);

    await store.put(open('s1'));
    await store.put(proven('s2'));
    const reopened = await AttemptStateStore.open(state);

    should((await reopened.get('s1'))?.attempts[0]?.phase).equal('prepared');
    should((await reopened.get('s2'))?.attempts[0]).containEql({ phase: 'proven', key: 'k-s2' });
    should((await reopened.snapshot()).entries.find(entry => entry.sendId === 's2')?.attempts[0]?.recordId).equal(
      'r-s2',
    );
    should(await reopened.get('nope')).equal(undefined);
  });

  it('should list only the sends that are not finished', async () => {
    const { state } = world();
    const store = await AttemptStateStore.open(state);

    await store.put(open('s1'));
    await store.put(proven('s2'));

    should((await store.pending()).map(entry => entry.sendId)).eql(['s1']);
  });

  it('should retain record identities through compaction and reopen, while accepting older entries without one', async () => {
    const { state } = world();
    const store = await AttemptStateStore.open(state, { keepFinished: 2, slackLines: 0 });
    const legacy = proven('legacy');
    await store.put({ ...legacy, attempts: legacy.attempts.map(({ recordId: _recordId, ...attempt }) => attempt) });
    await store.put(proven('recent'));
    await store.put(proven('recent'));
    const reopened = await AttemptStateStore.open(state);
    should(
      (await reopened.snapshot()).entries.flatMap(entry =>
        entry.attempts.flatMap(attempt => (attempt.recordId === undefined ? [] : [attempt.recordId])),
      ),
    ).eql(['r-recent']);
  });

  it('should restore pending sends in the order of their latest durable move', async () => {
    const { state } = world();
    const store = await AttemptStateStore.open(state);
    await store.put(open('handed-first'));
    await store.put(open('acked-first'));
    for (const sendId of ['acked-first', 'handed-first']) {
      let entry = open(sendId);
      for (const phase of ['handed', 'acked'] as const) {
        const moved = moveAttempt(entry, 1, phase, at);
        if (!moved.ok) throw new Error(moved.error);
        entry = moved.value;
      }
      await store.put(entry);
    }
    const reopened = await AttemptStateStore.open(state);
    should((await reopened.pending()).map(entry => entry.sendId)).eql(['acked-first', 'handed-first']);
  });

  it('should append a whole proven cohort as one line and ignore a torn group entirely', async () => {
    const { folder, state } = world();
    const store = await AttemptStateStore.open(state);
    await store.put(open('a'));
    await store.put(open('b'));
    const before = folder.raw(AttemptsFile) ?? '';
    await store.putGroup([proven('a'), proven('b')]);
    should(lineCount(folder)).equal(3);
    const group = (folder.raw(AttemptsFile) ?? '').slice(before.length).trim();
    should(JSON.parse(group).entries.length).equal(2);
    folder.plant(AttemptsFile, before + group.slice(0, group.length - 4));
    const torn = await AttemptStateStore.open(state);
    should((await torn.pending()).map(entry => entry.sendId)).eql(['a', 'b']);
    await torn.putGroup([proven('a'), proven('b')]);
    const reopened = await AttemptStateStore.open(state);
    should((await reopened.snapshot()).entries.map(entry => entry.attempts[0]?.phase)).eql(['proven', 'proven']);
  });

  it('should preserve unresolved candidates, proof buffers and the trust barrier through compaction and reopen', async () => {
    const { state } = world();
    const store = await AttemptStateStore.open(state, { keepFinished: 0, slackLines: 1 });
    const unresolved = {
      ...proven('pending'),
      words: 'a-fingerprint',
      attempts: proven('pending').attempts.map(attempt => ({ ...attempt, phase: 'unconfirmed' as const })),
    };
    await store.put(unresolved);
    await store.putGroup([], 19);
    const proofs = [{ key: 'key-1', recordId: 'record-1', via: 'transcript' as const }];
    await store.putProofs(proofs);
    await store.put(proven('finished'));
    await store.put(proven('finished'));
    let reopened = await AttemptStateStore.open(state);
    should((await reopened.pending()).map(entry => entry.sendId)).eql(['pending']);
    should((await reopened.snapshot()).wordsUntrusted).equal(19);
    should((await reopened.snapshot()).proofs).eql(proofs);
    await reopened.putGroup([], null);
    reopened = await AttemptStateStore.open(state);
    should((await reopened.snapshot()).wordsUntrusted).equal(null);
  });

  it('should let the last line of a send win', async () => {
    const { state } = world();
    const store = await AttemptStateStore.open(state);
    const first = open('s1');
    const handed = moveAttempt(first, 1, 'handed', at);
    if (!handed.ok) throw new Error(handed.error);

    await store.put(first);
    await store.put(handed.value);

    should((await (await AttemptStateStore.open(state)).get('s1'))?.attempts[0]?.phase).equal('handed');
  });

  it('should skip a line a crash tore and a line of another shape, and keep the rest', async () => {
    const { folder, state } = world();
    await (await AttemptStateStore.open(state)).put(open('s1'));
    const good = folder.raw(AttemptsFile) ?? '';

    folder.plant(AttemptsFile, `not json\n{"sendId":"x"}\n${good}{"sendId":"s9","order":["typed"],"attempts":[{"n":1`);
    const reopened = await AttemptStateStore.open(state);

    should((await reopened.pending()).map(entry => entry.sendId)).eql(['s1']);
  });

  it('should open with nothing when there is no file yet', async () => {
    const { state } = world();

    should(await (await AttemptStateStore.open(state)).pending()).eql([]);
  });

  it('should refuse a write the state could not make, believe nothing of it, and take the next one', async () => {
    const { state } = world();
    let broken = true;
    const flaky = {
      ...state,
      append: ((...args: Parameters<typeof state.append>) =>
        broken ? Promise.reject(new Error('disk full')) : state.append(...args)) as typeof state.append,
    };
    const store = await AttemptStateStore.open(flaky);

    await store.put(open('s1')).then(
      () => should.fail(true, false, 'it wrote'),
      (error: unknown) => should((error as Error).message).equal('disk full'),
    );
    should(await store.get('s1')).equal(undefined);
    broken = false;
    await store.put(open('s2'));

    should((await (await AttemptStateStore.open(state)).pending()).map(entry => entry.sendId)).eql(['s2']);
  });

  it('should rewrite the file from the live sends once it has grown far past them, keeping every unfinished send', async () => {
    const { folder, state } = world();
    const store = await AttemptStateStore.open(state, { keepFinished: 2, slackLines: 20 });
    await store.put(open('live'));
    for (let at = 0; at < 5; at += 1) await store.put(proven(`done-${at}`));
    const before = lineCount(folder);
    for (let round = 0; round < 40; round += 1) await store.put(proven('done-0'));

    const reopened = await AttemptStateStore.open(state);

    should(before).equal(6);
    should(lineCount(folder)).be.below(40);
    should((await reopened.pending()).map(entry => entry.sendId)).eql(['live']);
    should(await reopened.get('done-0')).not.equal(undefined);
    should(await reopened.get('done-1')).equal(undefined);
  });

  it('should keep its sends when the rewrite fails, and try again on the next move', async () => {
    const { state } = world();
    let broken = true;
    const flaky = {
      ...state,
      write: ((...args: Parameters<typeof state.write>) =>
        broken ? Promise.reject(new Error('disk full')) : state.write(...args)) as typeof state.write,
    };
    const store = await AttemptStateStore.open(flaky, { keepFinished: 1, slackLines: 2 });
    await store.put(proven('a'));
    await store.put(proven('b'));

    await store.put(proven('b')); // 3 lines for 2 sends: no rewrite yet
    await store.put(proven('b')); // 4 lines: still within the slack
    should(await store.get('a')).not.equal(undefined);
    await store.put(proven('b')).catch(() => undefined); // 5 lines: the rewrite is tried and fails
    should(await store.get('a')).not.equal(undefined);
    broken = false;
    await store.put(proven('b')); // and is tried again

    should(await store.get('a')).equal(undefined);
    should(await store.get('b')).not.equal(undefined);
  });

  it('should serialise writes that overlap, so every one reaches the file whole', async () => {
    const { state } = world();
    const store = await AttemptStateStore.open(state);

    await Promise.all(Array.from({ length: 20 }, (_, at) => store.put(open(`s${at}`))));

    should((await (await AttemptStateStore.open(state)).pending()).length).equal(20);
  });
});
