/** THE PAGE "GitHub": the rows as a ferret would meet them, and what one press sends to the one config writer. */
import { describe, expect, it } from 'bun:test';
import type { ConfigFileStatus, ConfigWriteOutcome } from '@ferretry/kernel/contract';
import {
  ASKING_ROWS,
  choicesOf,
  GH_GROUPS,
  GH_ROWS,
  GhActSaveSchema,
  type GhRow,
  SETTABLE_ROWS,
  standingOf,
} from '../../contract/index.ts';
import { type GhActsConfig, ghActsSave, readGhActs } from '../../daemon/lib/gh-acts-page.ts';

const ALL = Object.keys(GH_ROWS) as GhRow[];
const OK: ConfigFileStatus = { state: 'valid', inEffect: true, sentences: [] };

interface Sent {
  readonly change: unknown;
  readonly options: unknown;
}

const port = (input: {
  readonly acts?: Record<string, string>;
  readonly status?: ConfigFileStatus;
  readonly outcome?: ConfigWriteOutcome;
  readonly sent?: Sent[];
}): GhActsConfig =>
  ({
    etag: async () => 'e1',
    file: (() => (input.acts === undefined ? undefined : { acts: input.acts })) as never,
    fileState: () => input.status ?? OK,
    writeAsOwner: (async (_def: unknown, _name: unknown, change: unknown, options: unknown) => {
      input.sent?.push({ change, options });
      return input.outcome ?? { kind: 'written', etag: 'e2', loosened: [] };
    }) as never,
  }) as GhActsConfig;

describe('the groups and the words', () => {
  it('draws every row of the table once, in four groups, and never a row the file cannot hold twice', () => {
    expect(GH_GROUPS.flatMap(group => group.rows).sort()).toEqual([...ALL].sort());
    expect(GH_GROUPS.map(group => group.title)).toEqual([
      'Changes others can see',
      'Cannot be undone',
      'Everyday',
      'Only looking',
    ]);
    expect(SETTABLE_ROWS).not.toContain('merge');
    expect(SETTABLE_ROWS).toHaveLength(ALL.length - 1);
  });

  it('offers the words a row has: three, deleting no On, a look no Ask me, merge none', () => {
    expect(choicesOf('release')).toEqual(['off', 'ask', 'on']);
    expect(choicesOf('workflow')).toEqual(['off', 'ask', 'on']);
    expect(choicesOf('variable')).toEqual(['off', 'ask', 'on']);
    expect(choicesOf('delete')).toEqual(['off', 'ask']);
    for (const row of ['read', 'lists', 'settings', 'variables', 'secrets'] as const)
      expect(choicesOf(row)).toEqual(['off', 'on']);
    expect(choicesOf('merge')).toEqual([]);
    for (const row of ['repository', 'gist', 'project'] as const) expect(choicesOf(row)).toEqual([]);
  });

  it('the page says which rows can ask: exactly the eight the question is built for', () => {
    expect([...ASKING_ROWS].sort()).toEqual([
      'branch',
      'delete',
      'draft',
      'label',
      'release',
      'variable',
      'work',
      'workflow',
    ]);
  });

  it('starts seven rows on Ask me, two Off and nine On', () => {
    const start = ALL.map(row => standingOf(row, { rows: {}, damaged: false }));
    expect(start.filter(word => word === 'ask')).toHaveLength(7);
    expect(start.filter(word => word === 'off')).toHaveLength(2);
    expect(start.filter(word => word === 'on')).toHaveLength(9);
  });

  it('refuses On for deleting and any row the file cannot hold, and takes no other key', () => {
    const body = { row: 'delete', setting: 'on', etag: 'e', from: 'ask' };
    expect(GhActSaveSchema.safeParse(body).success).toBe(false);
    expect(GhActSaveSchema.safeParse({ ...body, setting: 'ask', from: 'off' }).success).toBe(true);
    expect(GhActSaveSchema.safeParse({ ...body, row: 'merge', setting: 'off' }).success).toBe(false);
    expect(GhActSaveSchema.safeParse({ ...body, row: 'nothing', setting: 'off' }).success).toBe(false);
    expect(GhActSaveSchema.safeParse({ ...body, setting: 'off', extra: 1 }).success).toBe(false);
  });
});

describe('what the page reads', () => {
  it('shows what a ferret meets: the file over the start values, merge on Ask me', async () => {
    const view = await readGhActs(port({ acts: { work: 'off', release: 'on' } }));
    expect(view.rows.work).toBe('off');
    expect(view.rows.release).toBe('on');
    expect(view.rows.label).toBe('on');
    expect(view.rows.merge).toBe('ask');
    expect(view).toMatchObject({ etag: 'e1', damaged: false, problem: false, waiting: [] });
  });

  it('shows the TIGHTER of the last good version and the start value while the file does not check', async () => {
    const view = await readGhActs(
      port({
        acts: { work: 'off', gist: 'on', workflow: 'off' },
        status: { state: 'invalid', inEffect: true, sentences: [] },
      }),
    );
    expect(view.problem).toBe(true);
    expect(view.damaged).toBe(false);
    // gist On is looser than its start (Off): the run uses Off, and so does the page.
    expect(view.rows.gist).toBe('off');
    expect(view.rows.work).toBe('off');
    expect(view.rows.workflow).toBe('off');
    expect(view.rows.release).toBe('ask');
  });

  it('shows every row that writes closed, and the looks as they start, when nothing of the file is in effect', async () => {
    const view = await readGhActs(port({ status: { state: 'invalid', inEffect: false, sentences: [] } }));
    expect(view.damaged).toBe(true);
    expect(view.rows.work).toBe('off');
    expect(view.rows.label).toBe('off');
    expect(view.rows.read).toBe('on');
    expect(view.rows.secrets).toBe('on');
  });

  it('says what waits, in the file\u2019s own sentences', async () => {
    const view = await readGhActs(
      port({ status: { state: 'held', inEffect: true, sentences: ['"X" goes from Off to On'] } }),
    );
    expect(view.waiting).toEqual(['"X" goes from Off to On']);
  });

  it('reads the etag FIRST: sentences and rows are the ones that etag names, never old ones beside a new etag', async () => {
    let moved = false;
    const config = {
      etag: async () => {
        moved = true;
        return 'e-new';
      },
      file: () => ({ acts: {} }),
      fileState: () =>
        moved
          ? {
              state: 'held',
              inEffect: true,
              sentences: ['"Labels" goes from Off to On', '"Release" goes from Ask me to On'],
            }
          : { state: 'held', inEffect: true, sentences: ['"Labels" goes from Off to On'] },
      writeAsOwner: async () => ({ kind: 'written', etag: 'x', loosened: [] }),
    } as unknown as GhActsConfig;
    const view = await readGhActs(config);
    expect(view.etag).toBe('e-new');
    expect(view.waiting).toEqual(['"Labels" goes from Off to On', '"Release" goes from Ask me to On']);
  });

  it('shows a word the page does not offer, as it stands (a look on Ask me by hand)', async () => {
    expect((await readGhActs(port({ acts: { read: 'ask' } }))).rows.read).toBe('ask');
  });
});

describe('what one press sends', () => {
  it('names ONE row, merged one level into `acts`, against the etag that was read', async () => {
    const sent: Sent[] = [];
    const answer = await ghActsSave(port({ acts: { work: 'off', release: 'on' }, sent }))({
      row: 'label',
      setting: 'off',
      etag: 'e1',
      from: 'on',
    });
    expect(sent).toEqual([
      { change: { patch: { acts: { label: 'off' } }, within: ['acts'] }, options: { ifMatch: 'e1' } },
    ]);
    expect(answer.outcome).toBe('applied');
  });

  it('answers pending when the writer held it, and still shows what is in effect, never what was pressed', async () => {
    const answer = await ghActsSave(
      port({
        acts: {},
        outcome: { kind: 'held', etag: 'e2', id: 'h', sentences: ['"Release" goes from Ask me to On'] },
        status: { state: 'held', inEffect: true, sentences: ['"Release" goes from Ask me to On'] },
      }),
    )({ row: 'release', setting: 'on', etag: 'e1', from: 'ask' });
    expect(answer.outcome).toBe('pending');
    expect(answer.rows.release).toBe('ask');
    expect(answer.waiting).toEqual(['"Release" goes from Ask me to On']);
  });

  it('compares `from` with the word the page SHOWS: a row kept looser than its start in a broken file can be closed', async () => {
    const sent: Sent[] = [];
    // release On in the last good version, shown as Ask me (its start) while the file does not check.
    const config = port({ acts: { release: 'on' }, status: { state: 'invalid', inEffect: true, sentences: [] }, sent });
    await ghActsSave(config)({ row: 'release', setting: 'off', etag: 'e1', from: 'ask' });
    expect(sent).toHaveLength(1);
    await expect(ghActsSave(config)({ row: 'release', setting: 'off', etag: 'e1', from: 'on' })).rejects.toMatchObject({
      status: 409,
    });
  });

  it('refuses with a 409 and writes nothing when the row is not at the word the press began from', async () => {
    const sent: Sent[] = [];
    await expect(
      ghActsSave(port({ acts: { release: 'off' }, sent }))({ row: 'release', setting: 'on', etag: 'e1', from: 'ask' }),
    ).rejects.toMatchObject({ status: 409, code: 'config_conflict' });
    expect(sent).toEqual([]);
  });

  it('refuses with a 409 when the writer says the file moved, and with a 422 and only a count when it does not check', async () => {
    await expect(
      ghActsSave(port({ outcome: { kind: 'conflict' } }))({ row: 'work', setting: 'off', etag: 'e1', from: 'on' }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      ghActsSave(
        port({
          outcome: { kind: 'refused', reason: 'schema', issues: [{ path: 'acts', message: 'secret words here' }] },
        }),
      )({ row: 'work', setting: 'off', etag: 'e1', from: 'on' }),
    ).rejects.toMatchObject({
      status: 422,
      code: 'config_invalid',
      message: expect.not.stringContaining('secret words'),
    });
  });
});
