import { createHash } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import { EMPTY_FILTER } from '../../../../app/features/find/find-model.ts';
import { mergeFind, readLive, readSaved } from '../../../../app/features/find/find-live.ts';
import type { FindPageProps } from '../../../../app/features/find/find-page.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { click, settle, typeInto } from '../support/dom-form.ts';
import { type AddressChange, AddressedFind } from '../support/find-addressed.tsx';
import { findClient, item, list, page } from '../support/find-fake.ts';
import {
  deferred,
  failedAttempt,
  fakeMembers,
  okAttempt,
  type SharedItemFixture,
  sharedItemFixture,
} from '../support/shared-screens.ts';

let fixture: SharedItemFixture;
beforeAll(async () => {
  fixture = await sharedItemFixture();
});
beforeEach(() => {
  document.body.replaceChildren();
});

const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const all = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)];
const names = (): string[] => all('[data-find-row] h2').map(heading => heading.firstChild?.textContent?.trim() ?? '');
/**
 * Waits for the exact state a test needs, never for a number of milliseconds: each turn is one real timer tick
 * inside `act` (the component's own deadlines are real timers here), and the wait fails naming `what` if the
 * state never arrives.
 */
const until = async (ready: () => boolean, what: string): Promise<void> => {
  let turns = 0;
  while (!ready()) {
    if (turns >= 5_000) throw new Error(`waited ${turns} turns for ${what}, which never became true`);
    await interact(async () => {
      await new Promise(resolve => setTimeout(resolve, 1));
    });
    turns += 1;
  }
};
const machines = [{ connection: daemonConnection({ daemonId: 'alpha' }), name: 'Studio' }];
const NOW = Date.parse('2026-12-20T12:00:00Z');
const sub = (daemonId: string, ownLabel: string, status = 'active') => ({ daemonId, ownLabel, status }) as never;

async function open(
  script: Parameters<typeof findClient>[0],
  members: unknown,
  extra: Partial<Omit<FindPageProps, 'address'>> & { start?: typeof EMPTY_FILTER } = {},
  opened?: Parameters<typeof findClient>[1],
) {
  const fake = findClient(script, opened);
  const changes: AddressChange[] = [];
  const view = await mount(
    <AddressedFind
      log={changes}
      client={fake.client}
      members={members as never}
      machines={machines}
      onAddRegistry={() => undefined}
      now={() => NOW}
      debounceMs={0}
      pollMs={5}
      liveTimeoutMs={40}
      {...extra}
    />,
  );
  await settle();
  return { ...fake, view, changes };
}

const joined = (browse = fixture.browse) =>
  fakeMembers({ list: async () => [sub('pub1', 'Studio')], browse: async () => okAttempt(browse) });

describe('the registries this browser has joined, in Find', () => {
  it('finds an item the machine never downloaded, and names the registry as a list', async () => {
    const { members } = joined();
    await open(() => page([item(1, { name: 'on-the-machine' })]), members);
    expect(names()).toContain('on-the-machine');
    for (const entry of fixture.entries) expect(names()).toContain(entry.name);
    expect(q('[data-find-status]')?.textContent).toBe('3 results');
    expect(q(`[data-find-chip="${fixture.view.registryId}"]`)).not.toBeNull();
    expect(q('[data-find-lines]')).toBeNull();
  });

  it('searches and filters them with the index’s rules: exact, then starts-with, then text', async () => {
    const { members } = joined();
    const skill = fixture.entries.find(entry => entry.kind === 'skill');
    expect(skill).toBeDefined();
    const word = (skill?.name ?? '').toLowerCase();
    const { calls } = await open(() => page([]), members, {});
    await typeInto(q('[data-find-search]'), word);
    await settle();
    expect(names()).toEqual([skill?.name ?? '']);
    await typeInto(q('[data-find-search]'), 'zzzz-nothing');
    await settle();
    expect(names()).toEqual([]);
    await typeInto(q('[data-find-search]'), '');
    await settle();
    await click(q('[data-find-chip="mcp"]'));
    await settle();
    expect(all('[data-find-row]').every(row => row.textContent?.includes('MCP server'))).toBe(true);
    // the live rows are never part of what the machine is asked
    expect(
      calls.every(
        call => call.query.get('q') === null || call.query.get('q') === word || call.query.get('q') === 'zzzz-nothing',
      ),
    ).toBe(true);
  });

  it('shows the same item once when the machine has it too', async () => {
    const skill = fixture.entries.find(entry => entry.kind === 'skill');
    const { members } = joined();
    // The id the machine's index gives it: the live read computes it the same way, so the row is one row.
    const read = await readLive(members as never, { now: () => NOW });
    const id = read.rows.find(row => row.item.name === skill?.name)?.item.id ?? '';
    // ... and it is the id daemon/adapters/find/index-store.ts gives that list and key: `fit_` + sha256(list NUL key).
    const expected = createHash('sha256')
      .update(`${fixture.view.registryId}\0${skill?.itemId ?? ''}`)
      .digest('base64url');
    expect(id).toBe(`fit_${expected.slice(0, 22)}`);
    await open(
      () =>
        page([
          item(1, {
            id,
            name: skill?.name ?? '',
            installed: true,
            list: { id: fixture.view.registryId, name: fixture.view.name, type: 'joined' },
          }),
        ]),
      members,
    );
    expect(names().filter(name => name === skill?.name)).toHaveLength(1);
    expect(all('[data-find-row]')[0]?.textContent).toContain('Downloaded');
  });

  it('never sends a registry only this browser joined to the machine, even when the address names it', async () => {
    const { members } = joined();
    const { calls, changes } = await open(() => page([item(1)], { lists: [list('mine'), list('mcp')] }), members, {
      start: { ...EMPTY_FILTER, list: fixture.view.registryId },
    });
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call.query.get('list')).toBeNull();
    expect(names().sort()).toEqual(fixture.entries.map(entry => entry.name).sort());
    // nothing was dropped from the address: the list is a real one
    expect(changes.filter(change => change.filter.list === 'all')).toEqual([]);
  });

  it('names a late and an unreachable registry in the quiet line and never holds the page or the others', async () => {
    const hang = deferred<never>();
    const { members } = fakeMembers({
      list: async () => [sub('slow', 'Slow lab'), sub('down', 'Down lab'), sub('pub1', 'Studio')],
      browse: async given => {
        const label = (given as unknown as { daemonId: string }).daemonId;
        if (label === 'slow') return await hang.promise;
        if (label === 'down') return failedAttempt('unreachable', 'It did not answer.');
        return okAttempt(fixture.browse);
      },
    });
    await open(() => page([item(1, { name: 'machine-row' })]), members, { liveTimeoutMs: 20 });
    expect(names()).toContain('machine-row');
    await until(
      () => (q('[data-find-lines]')?.textContent ?? '').includes('Slow lab is late'),
      'the slow registry named late',
    );
    for (const entry of fixture.entries) expect(names()).toContain(entry.name);
    const lines = q('[data-find-lines]')?.textContent ?? '';
    expect(lines).toContain('Slow lab is late: it has not been read yet.');
    expect(lines).toContain('Down lab could not be read. It did not answer.');
    hang.resolve(undefined as never);
  });

  it('does not wait for a registry that is slow: rows and "still indexing" show at once, beside the rows', async () => {
    const hang = deferred<never>();
    const { members } = fakeMembers({
      list: async () => [sub('slow', 'Slow lab')],
      browse: async () => await hang.promise,
    });
    await open(() => page([item(1, { name: 'machine-row' })]), members, { liveTimeoutMs: 100_000 });
    expect(names()).toEqual(['machine-row']);
    expect(q('[data-find-indexing]')?.textContent).toContain('Still indexing');
    expect(q('[data-find-status]')?.textContent).toBe('1 found so far');
    hang.resolve(undefined as never);
  });

  it('opens a live row over this browser’s own membership, asking the machine nothing about it', async () => {
    const skill = fixture.entries.find(entry => entry.kind === 'skill');
    const opened: unknown[] = [];
    const { members } = fakeMembers({
      list: async () => [sub('pub1', 'Studio')],
      browse: async () => okAttempt(fixture.browse),
      openItem: async (_sub, view, entry) => {
        opened.push([view.registryId, entry.itemId]);
        return okAttempt({ item: fixture.skill, opened: fixture.opened, entry: fixture.entries[0]! });
      },
    });
    const { calls } = await open(
      () => page([]),
      members,
      {},
      () => {
        throw new Error('the machine must not be asked about a live row');
      },
    );
    const row = all('[data-find-row]').find(candidate => candidate.textContent?.includes(skill?.name ?? '#'));
    await click(row?.querySelector('[data-find-download]') ?? null);
    await settle();
    expect(opened).toEqual([[fixture.view.registryId, skill?.itemId]]);
    expect(q('[data-registry-sheet="shared-item"]')).not.toBeNull();
    expect(calls.every(call => !call.path.includes('/registry-find/fit_'))).toBe(true);
  });
});

/** The registry as this phone's saved copy shows it: the list, with only the skill's body saved. */
const savedBrowse = (checkedAt = '2026-12-20T09:00:00.000Z', itemIds?: readonly string[]) => {
  const saved = {
    signed: fixture.view.signed!,
    checkedAt,
    savedAt: checkedAt,
    size: 10,
    itemIds: itemIds ?? [fixture.entries.find(entry => entry.kind === 'skill')!.itemId],
  };
  return okAttempt({ registries: [{ ...fixture.view, saved, offline: true }] });
};

describe('a publisher that cannot be reached: the copies saved on this phone', () => {
  const unreachable = () => failedAttempt<never>('unreachable', 'It did not answer.');

  it('keeps the friend’s items, says how old the list is, marks what is not saved, and Download uses the saved copy', async () => {
    const skill = fixture.entries.find(entry => entry.kind === 'skill')!;
    const mcp = fixture.entries.find(entry => entry.kind === 'mcp')!;
    const opened: unknown[] = [];
    const { members } = fakeMembers({
      list: async () => [sub('pub1', 'Studio')],
      // The real controller answers an unreachable publisher with the saved copy itself; open reads it the same way.
      browse: async () => savedBrowse(),
      savedBrowse: async () => savedBrowse(),
      openItem: async (_sub, view, entry) => {
        opened.push([view.offline, entry.itemId]);
        return okAttempt({ item: fixture.skill, opened: fixture.opened, entry: fixture.entries[0]! });
      },
    });
    await open(() => page([]), members);
    expect(names().sort()).toEqual(fixture.entries.map(entry => entry.name).sort());
    const rowOf = (name: string) => all('[data-find-row]').find(row => row.textContent?.includes(name))!;
    expect(rowOf(mcp.name).textContent).toContain('Not saved on this device');
    expect(rowOf(skill.name).textContent).not.toContain('Not saved on this device');
    expect(q('[data-find-lines]')?.textContent).toContain(
      `${fixture.view.name}: From the copies on this device, checked 3 hours ago.`,
    );
    expect(q(`[data-find-chip="${fixture.view.registryId}"]`)).not.toBeNull();
    await click(rowOf(skill.name).querySelector('[data-find-download]'));
    await settle();
    expect(opened).toEqual([[true, skill.itemId]]);
    expect(q('[data-registry-sheet="shared-item"]')).not.toBeNull();
  });

  it('uses the saved copy when the publisher did not answer in time, and a list with no copy stays late', async () => {
    const hang = deferred<never>();
    const { members } = fakeMembers({
      list: async () => [sub('slow', 'Slow lab'), sub('none', 'No copy')],
      browse: async given =>
        (given as unknown as { daemonId: string }).daemonId === 'slow' ? await hang.promise : await hang.promise,
      savedBrowse: async given =>
        (given as unknown as { daemonId: string }).daemonId === 'slow' ? savedBrowse() : undefined,
    });
    const read = await readLive(members as never, { now: () => NOW, timeoutMs: 10 });
    expect(read.rows.map(row => row.item.name).sort()).toEqual(fixture.entries.map(entry => entry.name).sort());
    expect(read.lists.map(list => [list.name, list.state])).toEqual([
      [fixture.view.name, 'ready'],
      ['No copy', 'late'],
    ]);
    hang.resolve(undefined as never);
  });

  it('shows the phone’s rows first, then the live answer replaces them with the same ids and no badge', async () => {
    const live = deferred<ReturnType<typeof okAttempt<typeof fixture.browse>>>();
    const { members } = fakeMembers({
      list: async () => [sub('pub1', 'Studio')],
      browse: async () => await live.promise,
      savedBrowse: async () => savedBrowse(),
    });
    const first = await readSaved(members as never, { now: () => NOW });
    expect(first.lists).toEqual([]);
    expect(first.rows.map(row => row.phone).sort()).toEqual(['list-only', 'saved']);
    await open(() => page([]), members, { liveTimeoutMs: 100_000 });
    expect(names().sort()).toEqual(fixture.entries.map(entry => entry.name).sort());
    expect(q('[data-find-indexing]')).not.toBeNull();
    expect(q('[data-find-lines]')).toBeNull();
    // the friend may still answer a second later, so nothing is marked "not saved" while the live read is out
    expect(document.body.textContent).not.toContain('Not saved on this device');
    const before = all('[data-find-row]').map(row => row.dataset.findRow);
    live.resolve(okAttempt(fixture.browse));
    await until(() => q('[data-find-indexing]') === null, 'the live read to finish');
    expect(all('[data-find-row]').map(row => row.dataset.findRow)).toEqual(before);
    expect(document.body.textContent).not.toContain('Not saved on this device');
    expect(q('[data-find-indexing]')).toBeNull();
  });

  it('shows one row when the machine has the same item too, the machine’s row winning', async () => {
    const skill = fixture.entries.find(entry => entry.kind === 'skill')!;
    const { members } = fakeMembers({
      list: async () => [sub('pub1', 'Studio')],
      browse: async () => unreachable(),
      savedBrowse: async () => savedBrowse(),
    });
    const read = await readSaved(members as never, { now: () => NOW });
    const id = read.rows.find(row => row.item.name === skill.name)!.item.id;
    await open(
      () =>
        page([
          item(1, {
            id,
            name: skill.name,
            installed: true,
            list: { id: fixture.view.registryId, name: fixture.view.name, type: 'joined' },
          }),
        ]),
      members,
    );
    expect(names().filter(name => name === skill.name)).toHaveLength(1);
    expect(all('[data-find-row]').find(row => row.textContent?.includes(skill.name))?.textContent).toContain(
      'Downloaded',
    );
  });

  it('keeps the phone’s rows, and says why, when your own machine cannot be reached either', async () => {
    const { members } = fakeMembers({
      list: async () => [sub('pub1', 'Studio')],
      browse: async () => unreachable(),
      savedBrowse: async () => savedBrowse(),
    });
    await open(() => new DaemonCallError(0, 'carrier', 'closed', undefined, true), members);
    expect(names().sort()).toEqual(fixture.entries.map(entry => entry.name).sort());
    expect(q('[data-find-lines]')?.textContent).toContain('From the copies on this device');
  });

  it('shows no saved rows for a registry that was left, a locked one, or a copy that is no longer allowed', async () => {
    const { members } = fakeMembers({
      list: async () => [sub('gone', 'Left lab', 'refused'), sub('pub1', 'Studio')],
      browse: async () => unreachable(),
      savedBrowse: async given =>
        (given as unknown as { daemonId: string }).daemonId === 'gone'
          ? ({ kind: 'refused' } as never)
          : (undefined as never),
    });
    const first = await readSaved(members as never, { now: () => NOW });
    expect(first.rows).toEqual([]);
    const read = await readLive(members as never, { now: () => NOW });
    expect(read.rows).toEqual([]);
  });

  it('shows no saved rows when the saved read refuses or throws', async () => {
    const { members } = fakeMembers({
      list: async () => [sub('pub1', 'Studio')],
      savedBrowse: async () => ({ kind: 'refused' }) as never,
    });
    expect((await readSaved(members as never, { now: () => NOW })).rows).toEqual([]);
    expect(
      (
        await readSaved(
          fakeMembers({
            list: async () => {
              throw new Error('x');
            },
          }).members as never,
          { now: () => NOW },
        )
      ).rows,
    ).toEqual([]);
  });
});

describe('what a registry sends that cannot be shown', () => {
  it('names a registry whose list did not verify, and cuts an item whose id is too long to keep', async () => {
    const entry = fixture.entries[0]!;
    const { members } = fakeMembers({
      list: async () => [sub('pub1', 'Studio')],
      browse: async () =>
        okAttempt({
          ...fixture.browse,
          registries: [
            { registryId: 'bad_registry', name: 'Bad list', revision: 1, problem: 'Its signature did not match.' },
            {
              ...fixture.view,
              manifest: { ...fixture.view.manifest!, items: [{ ...entry, itemId: 'i'.repeat(600) }] },
            },
          ] as never,
        }),
    });
    const read = await readLive(members as never, { now: () => NOW });
    expect(read.rows).toEqual([]);
    expect(read.lists.map(list => [list.name, list.state])).toEqual([
      ['Bad list', 'failed'],
      [fixture.view.name, 'ready'],
    ]);
    expect(read.lists[1]?.note).toBe('Only the first part of it is searched here.');
  });
});

describe('the bounds on what is read', () => {
  it('says what was cut on every registry that lost rows, and on no other', async () => {
    const entry = fixture.entries[0]!;
    const views = Array.from({ length: 26 }, (_, registry) => ({
      ...fixture.view,
      registryId: `cat_${String(registry).padStart(22, 'r')}`,
      name: `Registry ${String(registry)}`,
      manifest: {
        ...fixture.view.manifest!,
        items: Array.from({ length: 200 }, (_, n) => ({
          ...entry,
          itemId: `itm_${String(registry * 200 + n).padStart(22, 'i')}`,
          name: `item-${String(registry)}-${String(n)}`,
        })),
      },
    }));
    const { members } = fakeMembers({
      list: async () => [sub('pub1', 'Studio')],
      browse: async () => okAttempt({ ...fixture.browse, registries: views as never }),
    });
    const read = await readLive(members as never, { now: () => NOW });
    expect(read.rows).toHaveLength(5_000);
    const noted = read.lists.filter(list => list.note !== undefined).map(list => list.name);
    expect(noted).toEqual(['Registry 25']);
  });
});

describe('mergeFind keeps the index’s order', () => {
  it('holds back a live row that sorts after the last page shown until more pages arrive', async () => {
    const read = await readLive(joined().members as never, { now: () => NOW });
    const first = item(1, { name: 'aaa' });
    const held = mergeFind([first], true, read.rows, EMPTY_FILTER);
    expect(held.map(row => row.item.name)).toEqual(['aaa']);
    const done = mergeFind([first], false, read.rows, EMPTY_FILTER);
    expect(done.length).toBe(1 + read.rows.length);
    expect(done.map(row => row.item.name)).toEqual(['aaa', ...read.rows.map(row => row.item.name).sort()]);
  });

  it('shows no live row when only what is downloaded was asked for', async () => {
    const read = await readLive(joined().members as never, { now: () => NOW });
    expect(mergeFind([], false, read.rows, { ...EMPTY_FILTER, downloaded: true })).toEqual([]);
  });
});

describe('an item of a registry this machine publishes', () => {
  const own = (extra: Partial<FindPageProps> = {}) => {
    const { members } = fakeMembers({ list: async () => [] });
    const skill = fixture.entries.find(entry => entry.kind === 'skill');
    const exported: unknown[] = [];
    return {
      members,
      exported,
      props: {
        exportOwn: async (registryId: string, itemId: string) => {
          exported.push([registryId, itemId]);
          return fixture.opened.file;
        },
        ...extra,
      },
      skill,
    };
  };
  const target = () => ({
    sheet: 'shared-item' as const,
    publisher: fixture.identity.daemonId,
    registryId: fixture.view.registryId,
    itemId: fixture.entries.find(entry => entry.kind === 'skill')?.itemId ?? '',
  });

  it('opens in the review sheet through the owner’s own export, with no membership', async () => {
    const { members, exported, props, skill } = own();
    await open(
      () => page([item(1, { name: skill?.name ?? '' })]),
      members,
      props,
      () => ({ item: item(1), open: target() }),
    );
    await click(q('[data-find-download]'));
    await until(() => q('[data-registry-sheet="shared-item"]') !== null, 'the review sheet to open');
    expect(exported).toEqual([[fixture.view.registryId, skill?.itemId]]);
    expect(q('[data-registry-sheet="shared-item"]')).not.toBeNull();
    expect(q('[data-find-sentence]')).toBeNull();
  });

  it('says so, and opens nothing, when the registry no longer lists it or the file does not verify', async () => {
    const { members, skill } = own();
    await open(
      () => page([item(1, { name: skill?.name ?? '' })]),
      members,
      { exportOwn: async () => ({ ...fixture.opened.file, items: [] }) },
      () => ({ item: item(1), open: target() }),
    );
    await click(q('[data-find-download]'));
    await until(() => q('[data-find-sentence]') !== null, 'the refusal sentence');
    expect(q('[data-registry-sheet]')).toBeNull();
    expect(q('[data-find-sentence]')?.textContent).toContain('no longer lists');
    document.body.replaceChildren();
    await open(
      () => page([item(1)]),
      members,
      { exportOwn: async () => ({ ...fixture.opened.file, items: [{ ...fixture.skill, summary: 'changed' }] }) },
      () => ({ item: item(1), open: target() }),
    );
    await click(q('[data-find-download]'));
    // The real signature check finishes after an unknown number of ticks: wait for the refusal the person sees.
    await until(() => q('[data-find-sentence]') !== null, 'the refusal sentence');
    expect(q('[data-registry-sheet]')).toBeNull();
  });
});

describe('the newest answer wins', () => {
  it('a refused read drops the list names, and a list chosen that is no longer allowed', async () => {
    const { members } = fakeMembers({ list: async () => [] });
    const lists = [list('mine'), list('mcp'), list('team', { name: 'Team tools', type: 'joined' })];
    const { changes } = await open(
      (_call, index) => (index <= 1 ? page([item(1)], { lists }) : new DaemonCallError(403, 'forbidden', 'no')),
      members,
      { start: { ...EMPTY_FILTER, list: 'team' } },
    );
    expect(q('[data-find-chip="team"]')?.textContent).toBe('Team tools');
    await typeInto(q('[data-find-search]'), 'x');
    await settle();
    expect(q('[data-find-empty]')?.dataset.findEmpty).toBe('failed');
    expect(q('[data-find-chip="team"]')?.textContent).not.toBe('Team tools');
    expect(changes.at(-1)?.filter.list).toBe('all');
    expect(changes.at(-1)?.how).toBe('replace');
  });

  it('a list the newest answer no longer has is dropped from the address', async () => {
    const { members } = fakeMembers({ list: async () => [] });
    const { changes } = await open(() => page([item(1)], { lists: [list('mine'), list('mcp')] }), members, {
      start: { ...EMPTY_FILTER, list: 'gone' },
    });
    await until(() => changes.at(-1)?.filter.list === 'all', 'the unknown list to be dropped from the address');
    expect(changes.at(-1)?.filter.list).toBe('all');
  });
});

describe('a nonempty partial index', () => {
  it('says it is still indexing beside the rows, and the count is only a count so far', async () => {
    const { members } = fakeMembers({ list: async () => [] });
    await open(() => page([item(1), item(2)], { indexing: true }), members);
    expect(all('[data-find-row]')).toHaveLength(2);
    expect(q('[data-find-indexing]')?.textContent).toContain('Still indexing');
    expect(q('[data-find-status]')?.textContent).toBe('2 found so far');
  });

  it('says nothing of indexing once the answer is whole', async () => {
    const { members } = fakeMembers({ list: async () => [] });
    await open(() => page([item(1), item(2)]), members);
    expect(q('[data-find-indexing]')).toBeNull();
    expect(q('[data-find-status]')?.textContent).toBe('2 results');
  });
});
