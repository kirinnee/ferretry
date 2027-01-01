import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  FerretConfigFile,
  FerretFiles,
  type FerretChangedPayload,
  type FerretId,
  FerretsPort,
  FerretStateFile,
  type FerretSummary,
  type HarnessRuntimeSwitch,
  PERSON_ORIGIN,
  type RuntimeSwitchPane,
} from '../../../../contract/index.ts';
import {
  archiveWorld,
  archived,
  finishFerret,
  HOUR_MS,
  pass,
  settle,
  startFerret,
  tickArchive,
} from '../../../support/daemon/archive-world.ts';

/**
 * The session archive mounted in Ferrets (U6, docs/session-archive.md). Archiving hides sessions, so what these prove is
 * mostly what it must NOT do: archive without an answer from Board and Agenda, archive what a person drives, what still
 * runs or what something keeps, lose a document, or bring one back on a read.
 */

const archivedIds = async (h: Parameters<typeof archived>[0]): Promise<string[]> =>
  (await archived(h)).sessions.map(view => view.config.id).sort();

describe('the session archive: what it archives', () => {
  test('R-0047 GET /v1/archived-sessions answers how many and the newest first, and asking for none costs only the count', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const older = await startFerret(h, 'aniya');
    await finishFerret(h, older);
    await pass(h, 2 * HOUR_MS);
    const newer = await startFerret(h, 'bodhi');
    await finishFerret(h, newer);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);

    const all = await archived(h);
    expect(all.count).toBe(2);
    // Newest first, by the instant each last changed.
    expect(all.sessions.map(view => view.config.id)).toEqual([newer, older]);
    expect((await archived(h, 1)).sessions.map(view => view.config.id)).toEqual([newer]);
    expect(await archived(h, 0)).toEqual({ count: 2, sessions: [] });
    expect((await h.request('GET', '/v1/archived-sessions', { query: { limit: '501' } })).status).toBe(400);
    await h.stop();
  });

  test('an autonomous ferret that ended a day ago leaves the live set once Board and Agenda have both answered', async () => {
    const { h, board, agenda } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([id]);
    expect(board.asked).toBeGreaterThan(0);
    expect([...new Set(agenda.asked)]).toEqual([id]);
    await h.stop();
  });

  test('a ferret that ended less than the age ago stays live', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    await pass(h, 23 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    expect(id).toBeDefined();
    await h.stop();
  });
});

describe('the session archive: it is on at 72 hours, and off only when the owner says off', () => {
  test('afterHours: off: nothing more is archived, however old', async () => {
    const { h } = await archiveWorld({ afterHours: 'off' });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    await pass(h, 400 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    // It is still there, live.
    expect((await h.request('GET', `/v1/ferrets/${id}`)).status).toBe(200);
    await h.stop();
  });

  test('no retention.yaml: an autonomous ferret that ended 72 hours ago is archived, one that ended 71 hours ago is not', async () => {
    const { h } = await archiveWorld({});
    const old = await startFerret(h, 'aniya');
    await finishFerret(h, old);
    await pass(h, 1 * HOUR_MS);
    const young = await startFerret(h, 'bodhi');
    await finishFerret(h, young);
    await pass(h, 71 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([old]);
    // Archived, yet still read by id from its own record.
    expect((await h.request('GET', `/v1/ferrets/${old}`)).status).toBe(200);
    await h.stop();
  });
});

describe('the session archive: an absent answer is "keep live"', () => {
  test.each([
    ['Board has not contributed', { noBoard: true }],
    ['Agenda has not contributed', { noAgenda: true }],
    ['neither has', { noBoard: true, noAgenda: true }],
  ])('%s: no pass runs, and nothing is archived', async (_name, absent) => {
    const { h, agenda } = await archiveWorld({ afterHours: 24, ...absent });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    await pass(h, 100 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    // Not even a read of the half that is there: the pass did not start.
    expect(agenda.asked).toEqual([]);
    expect(id).toBeDefined();
    await h.stop();
  });

  test('Board throws: every ferret stays live; and once it answers, the next pass archives', async () => {
    const { h, board } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    await pass(h, 25 * HOUR_MS);
    board.broken = true;
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    board.broken = false;
    // The pass that kept everything is not tried again for an hour; then it is.
    await pass(h, 2 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([id]);
    await h.stop();
  });

  test('Agenda throws: that ferret stays live', async () => {
    const { h, agenda } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    await pass(h, 25 * HOUR_MS);
    agenda.broken = true;
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    expect([...new Set(agenda.asked)]).toEqual([id]);
    await h.stop();
  });
});

describe('the session archive: what keeps a finished ferret live', () => {
  async function aged() {
    const world = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(world.h, 'aniya');
    await finishFerret(world.h, id);
    await pass(world.h, 25 * HOUR_MS);
    return { ...world, id };
  }

  test('a card still in flight keeps it, and a card that is closed does not', async () => {
    const { h, board, id } = await aged();
    board.cards = [{ owner: id, assignee: null, dropped: false, category: 'active' }];
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    board.cards = [{ owner: id, assignee: null, dropped: false, category: 'closed' }];
    await pass(h, 2 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([id]);
    await h.stop();
  });

  test('a card whose lane Board could not name reads as in flight', async () => {
    const { h, board, id } = await aged();
    board.cards = [{ owner: 'someone-else' as FerretId, assignee: id, dropped: false, category: undefined }];
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    board.cards = [{ owner: 'someone-else' as FerretId, assignee: id, dropped: false, category: 'no-such-lane' }];
    await pass(h, 2 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    await h.stop();
  });

  test('an open agenda item keeps it', async () => {
    const { h, agenda, id } = await aged();
    agenda.open.add(id);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    await h.stop();
  });

  test('a ferret the owner pinned stays live', async () => {
    const { h, id } = await aged();
    expect((await h.request('POST', `/v1/ferrets/${id}/pin`, { body: {} })).status).toBeLessThan(300);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    await h.stop();
  });

  test('a ferret a person drives is never archived, however old', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya', { mode: 'interactive' });
    await finishFerret(h, id);
    await pass(h, 1_000 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    await h.stop();
  });

  test('a ferret that is still running is never archived', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya');
    await pass(h, 1_000 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    expect((await h.request('GET', `/v1/ferrets/${id}`)).json<FerretSummary>().state).not.toBe('stopped');
    await h.stop();
  });
});

describe('the session archive: nothing is lost, and only a write brings a session back', () => {
  test('archiving moves nothing: the documents are the same bytes, and the ferret still answers', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    await pass(h, 25 * HOUR_MS);
    const before = {
      config: h.state('ferrets').raw(FerretConfigFile, id),
      state: h.state('ferrets').raw(FerretStateFile, id),
    };
    expect(before.config).toBeDefined();
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([id]);
    expect({
      config: h.state('ferrets').raw(FerretConfigFile, id),
      state: h.state('ferrets').raw(FerretStateFile, id),
    }).toEqual(before);
    expect((await h.request('GET', `/v1/ferrets/${id}`)).status).toBe(200);
    await h.stop();
  });

  test('reading an archived ferret, or the archive list, never brings it back', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);
    for (let read = 0; read < 3; read += 1) {
      expect((await h.request('GET', `/v1/ferrets/${id}`)).status).toBe(200);
      expect(await archivedIds(h)).toEqual([id]);
    }
    const registry = h.state('ferrets').raw(FerretStateFile, id);
    expect((await h.request('GET', '/v1/ferrets')).status).toBe(200);
    expect(h.state('ferrets').raw(FerretStateFile, id)).toBe(registry);
    expect(await archivedIds(h)).toEqual([id]);
    await h.stop();
  });

  test('its model list, which an open chat asks by itself, is read from its record on disk; changing the model brings it back', async () => {
    const asked: string[] = [];
    const { h, harness } = await archiveWorld({
      afterHours: 24,
      runtimes: {
        login: async () => ({ ok: true }),
        resolve: async runtime => ({ ok: true, harness: 'claude-code', runtime }),
        catalog: async runtime => {
          asked.push(runtime);
          const choices = [{ value: 'sonnet', label: 'Sonnet', reasoningEfforts: [] }];
          return { harness: 'claude', source: 'wrapper-inventory', choices };
        },
      },
    });
    const id = await startFerret(h, 'aniya', { runtime: 'quick' });
    await finishFerret(h, id);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([id]);
    asked.length = 0;
    const panes: RuntimeSwitchPane[] = [];
    Object.assign(harness, {
      runtimeSwitch: (pane: RuntimeSwitchPane): HarnessRuntimeSwitch => {
        panes.push(pane);
        return {
          quirks: {
            planSwitch: () => ({ kind: 'refused', reason: 'no such model' }),
            recoverFromFailedDrive: async () => ({ kind: 'recovered' }),
            report: () => '',
          },
          catalogs: {
            claudeRuntimeCatalog: account => ({
              harness: 'claude',
              source: 'wrapper-inventory',
              choices: account.models.map(model => ({ value: model.id, label: model.id, reasoningEfforts: [] })),
            }),
          },
        };
      },
    });
    const control = h.provided(FerretsPort).runtimeControl!;
    const listed = await control.models(undefined, id);
    await settle(h);
    expect(await archivedIds(h)).toEqual([id]);
    // By the harness and the runtime its record names, over a pane nothing can be read from or typed into.
    expect(listed.choices.map(choice => choice.value)).toEqual(['sonnet']);
    expect(asked).toEqual(['quick']);
    expect(panes).toHaveLength(1);
    await expect(panes[0]!.observe()).rejects.toThrow('terminal is off');
    await expect(panes[0]!.command('/model')).rejects.toThrow('no_pane');

    await control.control(undefined, id, { action: 'model', model: 'opus' }, randomUUID()).catch(() => undefined);
    await settle(h);
    expect(await archivedIds(h)).toEqual([]);
    await h.stop();
  });

  test('a write brings it back: resuming an archived ferret makes it live again, and it is not archived twice', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([id]);
    const resumed = await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} });
    expect(resumed.status).toBeLessThan(300);
    await settle(h);
    expect(await archivedIds(h)).toEqual([]);
    expect(h.state('ferrets').files.has('archive.json')).toBe(false);
    await h.stop();
  });

  test("archive announces exactly one 'archived'; the write that brings it back announces exactly one 'revived', and never 'started'", async () => {
    const heard: FerretChangedPayload[] = [];
    const { h } = await archiveWorld({ afterHours: 24, heard });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([id]);
    const mine = () => heard.filter(each => each.ferret === id).map(each => each.change);
    expect(mine().filter(change => change === 'archived')).toHaveLength(1);
    expect(heard.find(each => each.change === 'archived')).toEqual({
      ferret: id,
      state: 'stopped',
      change: 'archived',
    });
    const before = heard.length;
    const resumed = await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} });
    expect(resumed.status).toBeLessThan(300);
    await settle(h);
    const after = heard.slice(before).filter(each => each.ferret === id);
    expect(after.filter(each => each.change === 'revived')).toHaveLength(1);
    expect(after.some(each => each.change === 'started')).toBe(false);
    expect(after.find(each => each.change === 'revived')).toMatchObject({ ferret: id, change: 'revived' });
    await h.stop();
  });

  test('a restart right after the pass leaves the session archived (the lineage index is read back) and readable, never half moved, and the next pass does not archive it twice', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    await pass(h, 25 * HOUR_MS);
    const before = {
      config: h.state('ferrets').raw(FerretConfigFile, id),
      state: h.state('ferrets').raw(FerretStateFile, id),
    };
    await tickArchive(h);
    const again = await h.restart();
    // The archived row is committed to the lineage database before the record leaves memory, and it is what the boot reads
    // back: the ferret is archived, answers, and lost nothing.
    expect((await again.request('GET', `/v1/ferrets/${id}`)).status).toBe(200);
    expect({
      config: again.state('ferrets').raw(FerretConfigFile, id),
      state: again.state('ferrets').raw(FerretStateFile, id),
    }).toEqual(before);
    expect(await archivedIds(again)).toEqual([id]);
    // A pass after the restart finds it archived already: once, never twice.
    await pass(again, 2 * HOUR_MS);
    await tickArchive(again);
    expect(await archivedIds(again)).toEqual([id]);
    await again.stop();
  });
});

describe('the session archive: a lead outlives its helpers', () => {
  test('a lead with a helper still running is kept, and the pass archives both once the helper has ended', async () => {
    const { h } = await archiveWorld({ afterHours: 24, packs: true });
    const lead = await startFerret(h, 'aniya');
    const helperStart = await h.request('POST', '/v1/ferrets', {
      body: { name: 'bodhi', folder: '/work/bodhi', parent: lead },
      headers: { 'x-fy-request-id': 'helper-1' },
    });
    expect(helperStart.status).toBeLessThan(300);
    const helper = helperStart.json<{ id: FerretId }>().id;
    await finishFerret(h, lead);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    await finishFerret(h, helper);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([helper, lead].sort());
    await h.stop();
  });
});

describe('archived callsigns (U6): a name an archived session answers to is not handed out for five days', () => {
  test('archive keeps archived callsigns held for the window', async () => {
    // A real archive: the ferret ends, the pass archives it (the lineage index records its name and configuration times),
    // and the name stays held across a restart because the index is read back at boot.
    const { h } = await archiveWorld({ afterHours: 24 });
    const wren = await startFerret(h, 'wren');
    await finishFerret(h, wren);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([wren]);
    const again = await h.restart();
    const start = async (name: string) =>
      await again.request('POST', '/v1/ferrets', {
        body: { name, folder: `/work/${name}` },
        headers: { 'x-fy-request-id': `start-${name}-${String(again.clock.nowMs())}` },
      });
    // Held while the window runs: the archived session left the live list, not its callsign.
    const taken = await start('wren');
    expect(taken.status).toBe(409);
    expect(taken.body).toContain('wren');
    // The suggestions do not offer it either.
    const names = (await again.request('GET', '/v1/names', { query: { count: '200' } })).json<string[]>();
    expect(names).not.toContain('wren');
    // The window ends, and the name is free again.
    await pass(again, 5 * 24 * HOUR_MS + HOUR_MS);
    expect((await start('wren')).status).toBe(201);
    await again.stop();
  });
});

describe('the end of a ferret is stamped on its state document, and a start again drops it', () => {
  test('a stop writes finishedAt (what the archive measures its age from) and a resume removes it', async () => {
    const { h } = await archiveWorld();
    const id = await startFerret(h, 'aniya');
    const document = () => JSON.parse(h.state('ferrets').raw(FerretStateFile, id) as string) as Record<string, unknown>;
    expect(document().finishedAt).toBeUndefined();
    await finishFerret(h, id);
    expect(document().status).toBe('stopped');
    expect(document().finishedAt).toBe(h.clock.now());
    await pass(h, 60_000);
    expect((await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} })).status).toBeLessThan(300);
    await settle(h);
    expect(document().status).toBe('running');
    expect(document().finishedAt).toBeUndefined();
    await h.stop();
  });
});

describe('the archive across a daemon restart', () => {
  test('a ferret that finished before the daemon restarted is archived by a pass after it', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    // The lineage database's write ids start from the host's clock reading, which a test clock does not move by itself.
    await pass(h, HOUR_MS);
    const again = await h.restart();
    await pass(again, 25 * HOUR_MS);
    await tickArchive(again, 24); // a restarted host is a new host: say what retention.yaml says
    expect(await archivedIds(again)).toEqual([id]);
    await again.stop();
  });
});

describe('the session archive: a garbage answer from Board or Agenda is "keep live" (u6-r1 MAJOR 1)', () => {
  async function aged() {
    const world = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(world.h, 'aniya');
    await finishFerret(world.h, id);
    await pass(world.h, 25 * HOUR_MS);
    return { ...world, id };
  }

  test.each([
    ['undefined', undefined],
    ['null', null],
    ['0', 0],
    ['the string "false"', 'false'],
  ])('Agenda answering %s instead of a boolean keeps the ferret live', async (_name, raw) => {
    const { h, agenda } = await aged();
    (agenda as unknown as { open: { has(ferret: string): unknown } }).open = { has: () => raw };
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    await h.stop();
  });

  test('Board answering an object instead of a list keeps the ferret on its in-flight card live', async () => {
    const { h, board, id } = await aged();
    board.cards = {
      cards: [{ owner: id, assignee: null, dropped: false, category: 'active' }],
    } as unknown as typeof board.cards;
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    await h.stop();
  });

  test('Board answering a dropped that is the string "false" does not drop the card: the ferret stays live', async () => {
    const { h, board, id } = await aged();
    board.cards = [
      { owner: id, assignee: null, dropped: 'false', category: 'active' },
    ] as unknown as typeof board.cards;
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    await h.stop();
  });

  test('a Board that contributes something that is not a keep source counts as no Board: no pass runs', async () => {
    const { h, id } = await (async () => {
      const world = await archiveWorld({ afterHours: 24, boardItem: { kind: 'board', cards: [] } });
      const ferret = await startFerret(world.h, 'aniya');
      await finishFerret(world.h, ferret);
      await pass(world.h, 25 * HOUR_MS);
      return { ...world, id: ferret };
    })();
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    expect((await h.request('GET', `/v1/ferrets/${id}`)).status).toBe(200);
    await h.stop();
  });
});

describe('the session archive: an archived ferret leaves the live list, and nothing is deleted (u6-r1 MAJOR 2)', () => {
  const liveIds = async (h: Parameters<typeof archived>[0]): Promise<string[]> =>
    (await h.request('GET', '/v1/ferrets')).json<FerretSummary[]>().map(summary => summary.id);

  async function archivedOne() {
    const world = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(world.h, 'aniya');
    const kept = await startFerret(world.h, 'bodhi');
    await finishFerret(world.h, id);
    await pass(world.h, 25 * HOUR_MS);
    world.agenda.open.add(kept);
    await tickArchive(world.h);
    expect(await archivedIds(world.h)).toEqual([id]);
    return { ...world, id, kept };
  }

  test('GET /v1/ferrets leaves out an archived ferret, and only it; its record and its view stay', async () => {
    const { h, id, kept } = await archivedOne();
    expect(await liveIds(h)).toEqual([kept]);
    // Nothing deleted: the record is on disk, the view answers, and the name still resolves to it.
    expect(h.state('ferrets').raw(FerretFiles, id)).toBeDefined();
    expect((await h.request('GET', `/v1/ferrets/${id}`)).json<FerretSummary>().id).toBe(id);
    expect((await h.request('GET', '/v1/ferrets/aniya')).json<FerretSummary>().id).toBe(id);
    // A read of the list revives nothing.
    expect(await archivedIds(h)).toEqual([id]);
    await h.stop();
  });

  test('a ferret is in exactly one of the two lists: live, or archived', async () => {
    const { h, id, kept } = await archivedOne();
    const live = await liveIds(h);
    const gone = await archivedIds(h);
    expect(live.filter(ferret => gone.includes(ferret))).toEqual([]);
    expect([...live, ...gone].sort()).toEqual([id, kept].sort());
    await h.stop();
  });

  test('resuming an archived ferret brings it back into the live list', async () => {
    const { h, id } = await archivedOne();
    expect((await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} })).status).toBeLessThan(300);
    await settle(h);
    expect(await liveIds(h)).toContain(id);
    expect(await archivedIds(h)).toEqual([]);
    await h.stop();
  });

  test('pinning an archived ferret brings it back into the live list, and it is then kept by its pin', async () => {
    const { h, id } = await archivedOne();
    const pinned = await h.request('POST', `/v1/ferrets/${id}/pin`, { body: {} });
    expect(pinned.status).toBe(200);
    expect(pinned.json<FerretSummary>().pinnedAt).toBeDefined();
    expect(await archivedIds(h)).toEqual([]);
    expect(await liveIds(h)).toContain(id);
    await pass(h, 2 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([]);
    await h.stop();
  });

  test('unpinning a live ferret does not archive or revive anything', async () => {
    const { h, id, kept } = await archivedOne();
    await h.request('POST', `/v1/ferrets/${kept}/unpin`, { body: {} });
    expect(await archivedIds(h)).toEqual([id]);
    await h.stop();
  });
});

describe('the session archive: a record that does not say it is autonomous is kept (u6-r1 minor 10)', () => {
  test('a stopped ferret whose record carries no mode is never archived, even when its document says auto', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    const record = JSON.parse(h.state('ferrets').raw(FerretFiles, id) as string) as Record<string, unknown>;
    expect(record.mode).toBe('auto');
    delete record.mode;
    h.state('ferrets').plant(FerretFiles, JSON.stringify(record), id);
    const again = await h.restart();
    await pass(again, 25 * HOUR_MS);
    await tickArchive(again);
    expect(await archivedIds(again)).toEqual([]);
    await again.stop();
  });
});

describe('the session archive: a running ferret is never hidden from the live list (u6-r2 MAJOR)', () => {
  const liveIds = async (h: Parameters<typeof archived>[0]): Promise<string[]> =>
    (await h.request('GET', '/v1/ferrets')).json<FerretSummary[]>().map(summary => summary.id);

  test.each([['healthy'], ['config'], ['state']] as const)(
    'a ferret adopted back to working through attach stays in GET /v1/ferrets with its %s document, archived or not',
    async damage => {
      const { h } = await archiveWorld({ afterHours: 24 });
      const id = await startFerret(h, 'aniya');
      await finishFerret(h, id);
      await pass(h, 25 * HOUR_MS);
      await tickArchive(h);
      expect(await archivedIds(h)).toEqual([id]);
      const other = await startFerret(h, 'bodhi');
      await settle(h);
      const handle = (JSON.parse(h.state('ferrets').raw(FerretFiles, other) as string) as { handle: never }).handle;
      // An adopted live pane writes only the record: with a document the revival cannot read, the archive flag stays.
      if (damage === 'config') h.state('ferrets').plant(FerretConfigFile, '{damaged', id);
      if (damage === 'state') h.state('ferrets').plant(FerretStateFile, '{damaged', id);
      const attached = await h.provided(FerretsPort, 'board').attach(id, handle, PERSON_ORIGIN);
      expect(attached.ok).toBe(true);
      await settle(h);
      const record = JSON.parse(h.state('ferrets').raw(FerretFiles, id) as string) as { state: string };
      expect(record.state).toBe('working');
      expect(await liveIds(h)).toContain(id);
      await h.stop();
    },
  );
});

describe('the session archive: one unreadable archived document does not fail the whole list (u6-r2 minor 3)', () => {
  test('GET /v1/archived-sessions answers the readable ones, leaves the damaged one out, and says how many it left out', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const good = await startFerret(h, 'aniya');
    const bad = await startFerret(h, 'bodhi');
    await finishFerret(h, good);
    await finishFerret(h, bad);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);
    expect(await archivedIds(h)).toEqual([bad, good].sort());
    h.state('ferrets').plant(FerretStateFile, '{damaged', bad);
    const answer = await h.request('GET', '/v1/archived-sessions', { query: { limit: '100' } });
    expect(answer.status).toBe(200);
    expect(answer.json<{ sessions: { config: { id: string } }[] }>().sessions.map(view => view.config.id)).toEqual([
      good,
    ]);
    expect(
      h.logs.filter(line => line.message === 'archived sessions with unreadable documents were left out of the list'),
    ).toEqual([expect.objectContaining({ level: 'warn', fields: { skipped: 1 } })]);
    await h.stop();
  });
});
