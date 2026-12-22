import { afterEach, describe, expect, test } from 'bun:test';
import { ACP_TRANSCRIPTS } from '../../contract/index.ts';
import { FERRET, until, world, type World } from '../support/world.ts';

/** `AcpApi.recordFile`: the file the Tail's roster reads for a ferret on this runner. */
const worlds: World[] = [];
afterEach(async () => {
  for (const made of worlds.splice(0)) await made.done();
});

describe('which record file the Tail reads', () => {
  test('the session open now, never the one written last; with none open, the newest; with none at all, none', async () => {
    const w = await world();
    worlds.push(w);
    expect(await w.runner.recordFile(FERRET)).toBeUndefined();

    const started = await w.runner.start(await w.spec({ prompts: [[]] }));
    if (!started.ok) throw new Error(w.logLines());
    const open = w.transcripts.nameOf(FERRET, 'sess-1');
    expect(await w.runner.recordFile(FERRET)).toBe(w.state.pathOf(ACP_TRANSCRIPTS, open));
    await w.runner.deliver(started.value.handle, { text: 'hello' });
    await until(async () => (await w.records()).some(record => record.kind === 'turn' && record.state === 'completed'));

    // A late write into an older session's file makes it the newest by time: the Tail must not move there and back.
    const old = w.transcripts.nameOf(FERRET, 'sess-0');
    for (const message of ['late', 'later'])
      await w.transcripts.append(old, [{ v: 1, at: '2026-05-01T10:00:00.000Z', kind: 'error', message }]);
    expect(await w.runner.recordFile(FERRET)).toBe(w.state.pathOf(ACP_TRANSCRIPTS, open));

    await w.runner.stop(started.value.handle, 'now');
    expect(await w.runner.recordFile(FERRET)).toBe(w.state.pathOf(ACP_TRANSCRIPTS, old));
  });
});
