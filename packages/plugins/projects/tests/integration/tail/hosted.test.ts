/** The list program itself (`fyd work`), with the reading half a hosted process gets, over real Git and a temp disk. */
import { afterEach, describe, expect, test } from 'bun:test';
import type { BusPayload, HostedProgramContext } from '@ferretry/kernel/contract/bus';
import { type ListsAsk, LISTS_METHOD, ListsAnswerSchema } from '../../../daemon/features/files/wire.ts';
import program from '../../../tail/hosted.ts';
import { cleanUp, git, put, world } from '../daemon/files-support.ts';

afterEach(cleanUp);

async function running() {
  const w = await world();
  const clock = { ...w.kernel.clock, nowMs: () => Date.now() };
  const reading = { roots: w.kernel.roots, spawn: w.kernel.spawn, home: () => w.user };
  const built = await program.build({ reading, clock } as unknown as HostedProgramContext);
  if ('refused' in built) throw new Error(built.refused);
  const send = async (body: unknown) => await built.handlers[LISTS_METHOD]?.(body as BusPayload, {} as never);
  const ask = async (over: Partial<ListsAsk> = {}) => {
    const answer = await send({
      act: 'read',
      key: 'p#0',
      path: w.project,
      changes: 0,
      forget: [],
      showHidden: false,
      ...over,
    });
    if (answer?.ok !== true) throw new Error('refused');
    // As it crosses the bus: JSON, read back by the daemon's own schema.
    return ListsAnswerSchema.parse(JSON.parse(JSON.stringify(answer.value)));
  };
  return { ...w, built, send, ask };
}

describe('the list program', () => {
  test('without the daemon’s places it refuses to start, in a sentence', async () => {
    expect(program.word).toBe('work');
    expect(await program.build({} as unknown as HostedProgramContext)).toEqual({
      refused: 'the daemon named no places, so this program may read no folder',
    });
  });

  test('lists and searches what Git does not ignore, without the private folders, in the agreed shape', async () => {
    const w = await running();
    git(w.project, w.user, 'init', '-q');
    await put(w.project, {
      '.gitignore': 'out.txt\n',
      'out.txt': '',
      'README.md': '',
      'src/readme.ts': '',
      'store/auth.json': '{}',
      'store/readme.txt': '',
    });
    expect(await w.ask({ query: 'readme' })).toMatchObject({
      kind: 'held',
      paths: ['README.md', 'src/readme.ts'],
      total: 2,
    });
    expect(await w.ask()).toMatchObject({ kind: 'held', paths: ['.gitignore', 'README.md', 'src/readme.ts'] });
    expect(await w.ask({ act: 'status' })).toMatchObject({
      kind: 'held',
      paths: [],
      summary: { coverage: 'complete' },
    });
    await w.built.stop();
  });

  test('a folder it may not read is an answer; a body that is no question is refused', async () => {
    const w = await running();
    await put(w.project, { 'auth.json': '{}' });
    expect(await w.ask()).toEqual({ kind: 'refused', reason: 'private' });
    for (const body of [
      null,
      'x',
      {},
      { act: 'write', key: 'p', path: '/x', changes: 0, forget: [], showHidden: false },
    ])
      expect(await w.send(body)).toMatchObject({ ok: false, error: { code: 'refused', reason: 'invalid' } });
  });
});
