import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import {
  AGENT_ORIGIN,
  DAEMON_ORIGIN,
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
import { ferretProjects } from '../../../../daemon/modules/ferret-projects.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import type { StartAdmission } from '../../../../daemon/lib/ferrets/start-admission.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';

/**
 * A new ferret is STAMPED with its project once, in the write of its record (`FerretsService.projectStamp`), and the Vault's project
 * secrets and Accounts' project sign-in rules read that stamp. These start through the SERVICE (the one admission every start
 * passes) and read the persisted record: only the owner's own start asks the folder; every other start takes the stamp of the ferret
 * it belongs to and never the folder. Every project id and path here is made up.
 */
const SHOP = '11111111-1111-4111-8111-111111111111';
const BLOG = '22222222-2222-4222-8222-222222222222';
const FOLDERS: Record<string, string | { readonly homeOnly: true } | undefined> = {
  '/home/me/notes': { homeOnly: true },
  '/work/shop': SHOP,
  '/work/shop/app': SHOP,
  '/work/blog': BLOG,
  '/work/tied': undefined,
  '/work/nobody': undefined,
};
/** A link spelled inside the shop that really leads into the blog. */
const REAL: Record<string, string> = { '/work/shop/link-to-blog': '/work/blog' };

function fixture(
  options: { ask?: (folder: string) => Promise<string | undefined>; giveUp?: boolean; onAfter?: () => () => void } = {},
) {
  let next = 0;
  const asked: string[] = [];
  const registry = new FerretRegistry([]);
  const ports = {
    now: () => T0,
    newId: () => ferretId(`ferret${++next}`),
    newName: () => `fern${next}`,
    save: async () => {},
    saveTokens: async () => {},
    harness: () =>
      Object.assign(new FakeHarness(), {
        hasConversation: async () => true,
        unpackConversation: async () => ok({ conversation: 'moved-1' }),
      }),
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
    bindFolder: async (path: string) =>
      ok({ insideStateHome: false, realPath: REAL[path] ?? path, verify: async () => ok(undefined) }),
    // The kernel clock's `after`: a unit that wants the give-up fires it at once; every other row never reaches the deadline.
    after: (_delay: number, fire: () => void) => {
      if (options.giveUp === true) queueMicrotask(fire);
      return options.onAfter?.() ?? (() => {});
    },
    projectOfFolder:
      options.ask ??
      (async (folder: string) => {
        asked.push(folder);
        return FOLDERS[folder];
      }),
  } as unknown as FerretsPorts;
  const service = new FerretsService(registry, new FerretTokenDirectory(), ports);
  const start = async (request: StartRequest, origin: LaunchOrigin, admission?: StartAdmission): Promise<FerretId> => {
    const answer = await service.start(request, origin, admission);
    if (!answer.ok) throw new Error(`start refused: ${answer.error.reason}`);
    return answer.value;
  };
  const stamp = (id: FerretId) => registry.get(id)?.projectId;
  return { registry, service, start, stamp, asked };
}

describe('the owner starts a lead: the project that owns its folder, by the one ownership rule', () => {
  test('a folder of the shop stamps the shop, and the Vault then answers it', async () => {
    const f = fixture();
    const lead = await f.start({ folder: '/work/shop/app', by: 'owner' }, PERSON_ORIGIN);
    expect(f.stamp(lead)).toBe(SHOP);
    expect(await ferretProjects(f.registry).projectOf(lead)).toBe(SHOP);
  });

  test('a tie, nobody, and a folder with no answer stamp nothing', async () => {
    const f = fixture();
    expect(f.stamp(await f.start({ folder: '/work/tied', by: 'owner' }, PERSON_ORIGIN))).toBeUndefined();
    expect(f.stamp(await f.start({ folder: '/work/nobody', by: 'owner' }, PERSON_ORIGIN))).toBeUndefined();
    expect(f.stamp(await f.start({ folder: '/work/unknown', by: 'owner' }, PERSON_ORIGIN))).toBeUndefined();
  });

  test('a folder that is a LINK into another project stamps nothing: the spelling and the real folder disagree', async () => {
    const f = fixture();
    const lead = await f.start({ folder: '/work/shop/link-to-blog', by: 'owner' }, PERSON_ORIGIN);
    expect(f.stamp(lead)).toBeUndefined();
    // Both spellings were asked, so the answer is not the bare path's.
    expect(f.asked).toEqual(['/work/shop/link-to-blog', '/work/blog']);
  });

  test('a folder only the HOME project covers stamps nothing, and the start says why once', async () => {
    const f = fixture();
    const lead = await f.start({ folder: '/home/me/notes', by: 'owner' }, PERSON_ORIGIN);
    expect(f.stamp(lead)).toBeUndefined();
    const notice = f.registry.detailsOf(lead)?.notice ?? '';
    expect(notice.match(/covered only by your home project/gu)).toHaveLength(1);
    // The Vault answers nothing for it, so a project secret never reaches it.
    expect(await ferretProjects(f.registry).projectOf(lead)).toBeUndefined();
  });

  test('a question that fails or takes too long stamps nothing, and the start says so once', async () => {
    const failing = fixture({
      ask: async () => {
        throw new Error('projects are busy');
      },
    });
    const lead = await failing.start({ folder: '/work/shop', by: 'owner' }, PERSON_ORIGIN);
    expect(failing.stamp(lead)).toBeUndefined();
    const notice = failing.registry.detailsOf(lead)?.notice ?? '';
    expect(notice.match(/No project could be noted/gu)).toHaveLength(1);
  });

  test('a SLOW answer that comes before the deadline (a git slower than the old 3 seconds) still stamps, once, and the deadline is let go', async () => {
    let release: (project: string) => void = () => {};
    let cancelled = 0;
    const f = fixture({
      ask: () => new Promise<string>(resolve => (release = resolve)),
      onAfter: () => () => {
        cancelled += 1;
      },
    });
    const started = f.start({ folder: '/work/shop', by: 'owner' }, PERSON_ORIGIN);
    for (let turns = 0; turns < 50; turns += 1) await Promise.resolve();
    release(SHOP);
    const lead = await started;
    expect(f.stamp(lead)).toBe(SHOP);
    expect(cancelled).toBe(1);
    // One question, one ferret: a slow git starts no second ferret.
    expect(f.registry.list().length).toBe(1);
  });

  test('a question that never answers is given up after a few seconds, and the ferret still starts', async () => {
    const f = fixture({ ask: () => new Promise<never>(() => {}), giveUp: true });
    const lead = await f.start({ folder: '/work/shop', by: 'owner' }, PERSON_ORIGIN);
    expect(f.stamp(lead)).toBeUndefined();
    expect(f.registry.detailsOf(lead)?.notice ?? '').toContain('No project could be noted');
  });
});

describe('every other start takes the stamp of the ferret it belongs to, and never asks the folder', () => {
  test("a helper told ANOTHER project's folder gets its lead's stamp, not the folder's", async () => {
    const f = fixture();
    const lead = await f.start({ folder: '/work/shop', by: 'owner' }, PERSON_ORIGIN);
    f.asked.length = 0;
    const helper = await f.start({ folder: '/work/blog', by: 'ferret', parent: lead }, { kind: 'agent', ferret: lead });
    expect(f.stamp(helper)).toBe(SHOP);
    expect(f.asked).toEqual([]);
  });

  test("a helper of a lead with NO stamp gets none, even in a project's folder (a ferret from before the update stays without)", async () => {
    const f = fixture();
    const old = await f.start({ folder: '/work/nobody', by: 'owner' }, PERSON_ORIGIN);
    const helper = await f.start({ folder: '/work/shop', by: 'ferret', parent: old }, { kind: 'agent', ferret: old });
    expect(f.stamp(helper)).toBeUndefined();
    expect(
      f.stamp(await f.start({ folder: '/work/shop', by: 'ferret' }, { kind: 'agent', ferret: old })),
    ).toBeUndefined();
  });

  test("a loop round (agent origin with the lead behind it) takes the lead's stamp", async () => {
    const f = fixture();
    const lead = await f.start({ folder: '/work/shop', by: 'owner' }, PERSON_ORIGIN);
    const round = await f.start(
      { folder: '/work/blog', by: 'ferret', parent: lead, options: { mode: 'auto', title: 'round 1' } },
      { kind: 'agent', ferret: lead },
    );
    expect(f.stamp(round)).toBe(SHOP);
  });

  test('the Warden and the daemon (no ferret behind them) stamp nothing, whatever folder they name', async () => {
    const f = fixture();
    expect(f.stamp(await f.start({ folder: '/work/shop', by: 'ferret' }, AGENT_ORIGIN))).toBeUndefined();
    expect(f.stamp(await f.start({ folder: '/work/shop', by: 'ferret' }, DAEMON_ORIGIN))).toBeUndefined();
    expect(f.asked).toEqual([]);
  });

  test("the owner starting a helper by hand (a parent named) takes the lead's stamp, not the folder's", async () => {
    const f = fixture();
    const lead = await f.start({ folder: '/work/shop', by: 'owner' }, PERSON_ORIGIN);
    const helper = await f.start({ folder: '/work/blog', by: 'owner', parent: lead }, PERSON_ORIGIN);
    expect(f.stamp(helper)).toBe(SHOP);
  });

  test('a FORK runs as the person but takes the stamp of the ferret it is cut from', async () => {
    const f = fixture();
    const lead = await f.start({ folder: '/work/shop', by: 'owner' }, PERSON_ORIGIN);
    // A lead of the shop put a helper into the blog's checkout; the owner forks that helper: still the shop's, never the blog's.
    const helper = await f.start({ folder: '/work/blog', by: 'ferret', parent: lead }, { kind: 'agent', ferret: lead });
    const fork = await f.start({ folder: '/work/blog', by: 'owner' }, PERSON_ORIGIN, { stampFrom: helper });
    expect(f.stamp(fork)).toBe(SHOP);
    // A fork of a ferret with no stamp has none, though its folder is a project's.
    const bare = await f.start({ folder: '/work/nobody', by: 'owner' }, PERSON_ORIGIN);
    const bareFork = await f.start({ folder: '/work/shop', by: 'owner' }, PERSON_ORIGIN, { stampFrom: bare });
    expect(f.stamp(bareFork)).toBeUndefined();
  });

  test('a ferret MOVED IN from another machine stamps nothing, the folder is never asked, and the start says why once', async () => {
    const f = fixture();
    const moved = await f.start(
      { folder: '/work/shop', by: 'owner', relocated: { bytes: new Uint8Array(), relPath: 'c.jsonl' } as never },
      PERSON_ORIGIN,
    );
    expect(f.stamp(moved)).toBeUndefined();
    expect(f.asked).toEqual([]);
    expect((f.registry.detailsOf(moved)?.notice ?? '').match(/moved here from another machine/gu)).toHaveLength(1);
  });

  test("a person's start WITH the right to run on a linked machine (the route mints it for every start) is stamped like any other", async () => {
    const f = fixture();
    const lead = await f.start({ folder: '/work/shop', by: 'owner' }, PERSON_ORIGIN, { linked: {} as never });
    expect(f.stamp(lead)).toBe(SHOP);
    const helper = await f.start(
      { folder: '/work/blog', by: 'ferret', parent: lead },
      { kind: 'agent', ferret: lead },
      { linked: {} as never },
    );
    expect(f.stamp(helper)).toBe(SHOP);
  });
});

describe('the stamp is written once', () => {
  test('a later save of the record keeps it, and a stopped lead still answers its project', async () => {
    const f = fixture();
    const lead = await f.start({ folder: '/work/shop', by: 'owner' }, PERSON_ORIGIN);
    const held = f.registry.get(lead);
    if (held === undefined) throw new Error('no record');
    f.registry.put({ ...held, state: 'stopped' });
    expect(f.stamp(lead)).toBe(SHOP);
  });
});
