import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import {
  AGENT_ORIGIN,
  PERSON_ORIGIN,
  type FerretId,
  type LaunchOrigin,
  type StartRequest,
} from '../../../../contract/index.ts';
import {
  FakeHarness,
  FakeRunner,
  ferretId,
  fenced,
  T0,
  emptyChildEnvironment,
} from '../../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';

/**
 * Secure browsing is decided in `FerretsService.start`, the one admission every `FerretsApi.start` caller passes, so these
 * start through the SERVICE (as a loop's round, a board Start, the Warden or a pack build do) and read what the record persists.
 */
const SECURE_PROJECT = '/work/secure-project';

function fixture(
  projectSecure: (folder: string) => Promise<boolean> = async folder => folder.startsWith(SECURE_PROJECT),
) {
  let next = 0;
  const registry = new FerretRegistry([]);
  const ports = {
    now: () => T0,
    newId: () => ferretId(`ferret${++next}`),
    newName: () => `fern${next}`,
    save: async () => {},
    saveTokens: async () => {},
    harness: () => new FakeHarness(),
    harnessKeys: () => ['claude-code'],
    runner: () => new FakeRunner(),
    decide: async () => ({ allow: true }),
    launchParts: () => [],
    sitrepSources: () => [],
    instructions: () => [],
    folder: (path: string) => ok(fenced(path)),
    stateHomeHolding: async () => undefined,
    changed: () => {},
    vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
    asks: NO_ASKS,
    projectSecureBrowser: projectSecure,
  } as unknown as FerretsPorts;
  const service = new FerretsService(registry, new FerretTokenDirectory(), ports);
  const secureOf = (id: FerretId) => registry.detailsOf(id)?.options?.secureBrowser;
  const start = async (request: StartRequest, origin: LaunchOrigin): Promise<FerretId> => {
    const answer = await service.start(request, origin);
    if (!answer.ok) throw new Error(`start refused: ${answer.error.reason}`);
    return answer.value;
  };
  return { registry, service, secureOf, start };
}

describe('every start resolves secure browsing at admission', () => {
  test('a loop round helper (agent origin, parent = a secure lead, no secureBrowser) is secure', async () => {
    const f = fixture();
    const lead = await f.start({ folder: '/work/other', by: 'owner', options: { secureBrowser: true } }, PERSON_ORIGIN);
    // The loops adapter: `parent: lead`, an agent origin, `options: { mode, title }` and nothing else.
    const round = await f.start(
      { folder: '/work/other', by: 'ferret', parent: lead, options: { mode: 'auto', title: 'round 1' } },
      { kind: 'agent', ferret: lead },
    );
    expect(f.secureOf(round)).toBe(true);
    // The agent's own `false` cannot take it off, and an agent origin without the parent field still inherits.
    const weak = await f.start(
      { folder: '/work/other', by: 'ferret', options: { secureBrowser: false } },
      { kind: 'agent', ferret: lead },
    );
    expect(f.secureOf(weak)).toBe(true);
  });

  test('a helper of an ordinary ferret is not made secure', async () => {
    const f = fixture();
    const lead = await f.start({ folder: '/work/other', by: 'owner' }, PERSON_ORIGIN);
    const helper = await f.start(
      { folder: '/work/other', by: 'ferret', parent: lead },
      { kind: 'agent', ferret: lead },
    );
    expect(f.secureOf(helper)).toBeUndefined();
  });

  test('a board Start (by board, the owner) in a project whose default is secure is secure; elsewhere it says nothing', async () => {
    const f = fixture();
    const inProject = await f.start({ folder: `${SECURE_PROJECT}/packages/a`, by: 'board' }, PERSON_ORIGIN);
    expect(f.secureOf(inProject)).toBe(true);
    const outside = await f.start({ folder: '/work/other', by: 'board' }, PERSON_ORIGIN);
    expect(f.secureOf(outside)).toBeUndefined();
  });

  test('the work folder is judged too: a start that works inside a secure project is secure', async () => {
    const f = fixture();
    const id = await f.start({ folder: '/work/other', workFolder: `${SECURE_PROJECT}/x`, by: 'owner' }, PERSON_ORIGIN);
    expect(f.secureOf(id)).toBe(true);
  });

  test('an agent-origin start (the Warden, a miner, a pack build) cannot weaken the project default', async () => {
    const f = fixture();
    for (const by of ['warden', 'pack', 'ferret'] as const)
      for (const secureBrowser of [undefined, false]) {
        const id = await f.start(
          {
            folder: SECURE_PROJECT,
            by,
            ...(secureBrowser === undefined ? {} : { options: { secureBrowser } }),
          },
          AGENT_ORIGIN,
        );
        expect(f.secureOf(id)).toBe(true);
      }
  });

  test('the owner can start below a default or a secure parent by naming false, and that is what is persisted', async () => {
    const f = fixture();
    const inProject = await f.start(
      { folder: SECURE_PROJECT, by: 'owner', options: { secureBrowser: false } },
      PERSON_ORIGIN,
    );
    expect(f.secureOf(inProject)).toBe(false);
    const lead = await f.start({ folder: '/work/other', by: 'owner', options: { secureBrowser: true } }, PERSON_ORIGIN);
    const child = await f.start(
      { folder: '/work/other', by: 'owner', parent: lead, options: { secureBrowser: false } },
      PERSON_ORIGIN,
    );
    expect(f.secureOf(child)).toBe(false);
  });

  test('a project read that fails refuses the start and starts nothing', async () => {
    const f = fixture(async () => {
      throw new Error('settings unreadable');
    });
    const answer = await f.service.start({ folder: '/work/other', by: 'board' }, PERSON_ORIGIN);
    expect(answer).toMatchObject({ ok: false, error: { code: 'refused' } });
    expect(f.registry.list()).toEqual([]);
  });

  test('a start the project cannot change is not asked of it', async () => {
    const asked: string[] = [];
    const f = fixture(async folder => {
      asked.push(folder);
      return false;
    });
    await f.start({ folder: '/work/a', by: 'owner', options: { secureBrowser: true } }, PERSON_ORIGIN);
    await f.start({ folder: '/work/a', by: 'owner', options: { secureBrowser: false } }, PERSON_ORIGIN);
    expect(asked).toEqual([]);
  });
});
