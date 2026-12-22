import { describe, expect, test } from 'bun:test';
import { CAPABILITIES } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, type CallStanding } from '@ferretry/kernel/contract';
import { repoListScope } from '../../../../../daemon/lib/runtime/mounts/repo-list-gate.ts';
import actions from '../../../../../manifest/actions/90-worktrees.actions.ts';
import { type WorktreeSubsystem, worktreeRoutes } from '../../../../../daemon/lib/runtime/mounts/worktrees.ts';
import { requestOf } from '../../support/requests.ts';

/** The ApiError a handler threw, whole, so a test can read its message and the demand it carries. */
const refusalOf = async (work: Promise<unknown>): Promise<ApiError | undefined> =>
  await work.then(
    () => undefined,
    (error: unknown) => (error instanceof ApiError ? error : Promise.reject(error)),
  );

/**
 * Which project-page worktree reads ask for a passkey, tested as a REMOTE (governed, paired-device) caller: `decide` is
 * what Gate hands a call, and every test records whether the handler asked it anything.
 */

const LISTED = { commonDirectory: '/recorded/.git', worktrees: [], total: 0, truncated: false };

const subsystem = (roots: (() => Promise<readonly string[]>) | undefined): WorktreeSubsystem & { asked: string[] } => {
  const asked: string[] = [];
  const unused = async (): Promise<never> => {
    throw new Error('not part of this test');
  };
  return {
    asked,
    listTrashed: unused,
    restoreWorktree: unused,
    moveProject: unused,
    adopt: unused,
    list: unused,
    checkRemoval: unused,
    remove: unused,
    create: unused,
    listRepo: async commonDirectory => {
      asked.push(`path:${commonDirectory}`);
      return { ...LISTED, commonDirectory };
    },
    listProjectRepo: async (project, commonDirectory) => {
      asked.push(`project:${project}${commonDirectory === undefined ? '' : `@${commonDirectory}`}`);
      return LISTED;
    },
    ...(roots === undefined ? {} : { projectRoots: roots }),
    projectPaths: { home: '/work', realPath: async folder => folder },
  };
};

type Refusal = 'step-up-required' | 'device-not-granted' | 'not-granted';

/** A governed device that can do anything except what `refusal` removes; records every demand it was asked about. */
const remote = (refusal: Refusal | 'granted') => {
  const demands: unknown[] = [];
  const standing = {
    credential: { kind: 'authenticated', tokenClass: 'device' },
    governance: {
      governed: true,
      decide: (demand: unknown) => {
        demands.push(demand);
        return refusal === 'granted' ? { allowed: true, refusal } : { allowed: false, refusal };
      },
    },
    spendStepUp: () => undefined,
  } as unknown as CallStanding;
  return { standing, demands };
};

const list = async (worktrees: WorktreeSubsystem, standing: CallStanding | undefined, query: Record<string, string>) =>
  await worktreeRoutes(worktrees)['GET /v1/worktrees/repo'](
    requestOf({ method: 'GET', path: '/v1/worktrees/repo', query, ...(standing === undefined ? {} : { standing }) }),
  );

const WORK = ['/work/alpha'];

describe('scoped path decisions and live proof claims', () => {
  const paths = {
    home: '/work',
    realPath: async (folder: string) => {
      if (folder.endsWith('/gone')) throw new Error('missing folder');
      return folder;
    },
  };
  test('a missing registration excludes itself without hiding healthy roots, and missing rows are excluded', async () => {
    const scope = await repoListScope(
      remote('step-up-required').standing as CallContext,
      async () => ['/work/gone', ...WORK],
      paths,
      false,
    );
    expect(await scope.contains('/work/alpha/src')).toBe(true);
    expect(await scope.contains('/work/alpha/gone')).toBe(false);
    expect(await scope.contains('/work/gone')).toBe(false);
    expect(await scope.contains('relative')).toBe(false);
  });
  test('an unavailable home proves no scope', async () => {
    const scope = await repoListScope(
      remote('step-up-required').standing as CallContext,
      async () => WORK,
      { ...paths, home: '/work/gone' },
      false,
    );
    expect(await scope.contains('/work/alpha')).toBe(false);
  });
  test('an ordinary scoped read never claims a held proof or upgrades to the full view', async () => {
    const { standing, demands } = remote('granted');
    let claims = 0;
    const scope = await repoListScope(
      {
        ...standing,
        presentation: { stepUp: true },
        governance: {
          governed: true,
          decide: (demand: unknown) => {
            demands.push(demand);
            return { allowed: true, steppedUp: true };
          },
        },
        claimStepUp: () => {
          claims += 1;
          return true;
        },
      } as unknown as CallContext,
      async () => WORK,
      paths,
      false,
    );
    expect(claims).toBe(0);
    expect(scope.full).toBe(false);
    expect(await scope.contains('/work/alpha')).toBe(true);
    expect(await scope.contains('/external')).toBe(false);
    expect(demands).toEqual([]);
  });
  test('an already-admitted request must claim a live proof; an exhausted proof leaves only the scoped view', async () => {
    const standing = remote('granted').standing;
    const call = {
      ...standing,
      presentation: { stepUp: true },
      governance: { governed: true, decide: () => ({ allowed: true, steppedUp: true }) },
      claimStepUp: () => false,
    } as unknown as CallContext;
    const scope = await repoListScope(call, async () => WORK, paths, false);
    expect(scope.full).toBe(false);
    expect(await scope.contains('/work/alpha')).toBe(true);
    expect(await refusalOf(scope.require('/external'))).toMatchObject({ status: 403, code: 'grant_step_up_required' });
    const full = await repoListScope({ ...call, claimStepUp: () => true }, async () => WORK, paths, true);
    expect(full.full).toBe(true);
    expect(await full.contains('/external')).toBe(true);
    await full.require('/external');
  });
});

describe('the repository worktree list is a read: it asks no passkey for a registered project', () => {
  test('the route declares filesystem.use, so a remote device is not stepped up by the spine', () => {
    const route = actions.routes?.find(candidate => candidate.path === '/v1/worktrees/repo');
    expect(route?.capability).toEqual({ capability: CAPABILITIES.filesystem, axis: 'use' });
  });

  test('named by a project id: answered, and the handler asks Gate nothing more', async () => {
    const worktrees = subsystem(async () => WORK);
    const { standing, demands } = remote('step-up-required');
    const response = await list(worktrees, standing, { project: 'p1' });
    expect(response.status).toBe(200);
    expect(worktrees.asked).toEqual(['project:p1']);
    expect(demands).toEqual([]);
  });

  test('named by a registered project and its recorded common directory (the move offer): no passkey', async () => {
    const worktrees = subsystem(async () => WORK);
    const { standing, demands } = remote('step-up-required');
    const response = await list(worktrees, standing, { moveProject: 'p1', commonDir: '/work/alpha/sub/.git' });
    expect(response.status).toBe(200);
    expect(worktrees.asked).toEqual(['project:p1@/work/alpha/sub/.git']);
    expect(demands).toEqual([]);
  });

  test('a repository named by path INSIDE a registered project folder: no passkey', async () => {
    const worktrees = subsystem(async () => WORK);
    const { standing, demands } = remote('step-up-required');
    const response = await list(worktrees, standing, { commonDir: '/work/alpha/sub/.git' });
    expect(response.status).toBe(200);
    expect(worktrees.asked).toEqual(['path:/work/alpha/sub/.git']);
    expect(demands).toEqual([]);
  });
});

describe('the ferrets-working refresh: the same plain read a ferret state change repeats', () => {
  /** A paired device holding configure AND a live step-up: the case where a careless read could spend its proof. */
  const holder = () => {
    const demands: unknown[] = [];
    let claims = 0;
    const standing = {
      credential: { kind: 'authenticated', tokenClass: 'device' },
      presentation: { stepUp: true },
      governance: {
        governed: true,
        decide: (demand: unknown) => {
          demands.push(demand);
          return { allowed: true, steppedUp: true };
        },
      },
      claimStepUp: () => {
        claims += 1;
        return true;
      },
      spendStepUp: () => {
        claims += 1;
      },
    } as unknown as CallStanding;
    return { standing, demands, claims: () => claims };
  };

  test.each([
    ['named by project id', { project: 'p1' }],
    ['named by project and recorded common directory', { moveProject: 'p1', commonDir: '/work/alpha/sub/.git' }],
  ])('%s: no Gate decision, no proof claimed or spent, however often it repeats', async (_name, query) => {
    const worktrees = subsystem(async () => WORK);
    const { standing, demands, claims } = holder();
    for (let refresh = 0; refresh < 3; refresh += 1) {
      const response = await list(worktrees, standing, query);
      expect(response.status).toBe(200);
    }
    expect(demands).toEqual([]);
    expect(claims()).toBe(0);
  });
});

describe('the repository worktree list keeps the passkey for a repository it cannot tie to a project', () => {
  const outside = async (query: Record<string, string>, roots: (() => Promise<readonly string[]>) | undefined) => {
    const worktrees = subsystem(roots);
    const { standing, demands } = remote('step-up-required');
    const refused = await refusalOf(list(worktrees, standing, query));
    return { refused, demands, worktrees };
  };

  test('a path outside every project asks filesystem.configure and lists nothing, and says it is a read', async () => {
    const { refused, demands, worktrees } = await outside({ commonDir: '/etc/other/.git' }, async () => WORK);
    expect([refused?.status, refused?.code]).toEqual([403, 'grant_step_up_required']);
    expect(refused?.extra).toEqual({ demand: { capability: CAPABILITIES.filesystem, axis: 'configure' } });
    expect(refused?.message).toContain(
      'reading the full worktree list or a repository outside your authorized projects',
    );
    expect(refused?.message).not.toContain('changing the settings');
    expect(demands).toEqual([{ capability: CAPABILITIES.filesystem, axis: 'configure' }]);
    expect(worktrees.asked).toEqual([]);
  });

  test('a sibling folder that merely shares a prefix is outside', async () => {
    const { refused } = await outside({ commonDir: '/work/alpha-two/.git' }, async () => WORK);
    expect(refused?.status).toBe(403);
  });

  test('a path that climbs out of the project is outside', async () => {
    const { refused } = await outside({ commonDir: '/work/alpha/../../etc/other/.git' }, async () => WORK);
    expect(refused?.status).toBe(403);
  });

  test('a relative path is never inside', async () => {
    const { refused } = await outside({ commonDir: 'sub/.git' }, async () => WORK);
    expect(refused?.status).toBe(403);
  });

  test('a project list that cannot be read, or is not bound, is not "inside"', async () => {
    const failing = await outside({ commonDir: '/work/alpha/sub/.git' }, async () => {
      throw new Error('registry unreadable');
    });
    expect(failing.refused?.status).toBe(403);
    const unbound = await outside({ commonDir: '/work/alpha/sub/.git' }, undefined);
    expect(unbound.refused?.status).toBe(403);
  });

  test('a device that was never given the filesystem is refused with the grant code, not asked to step up', async () => {
    const worktrees = subsystem(async () => WORK);
    const { standing } = remote('device-not-granted');
    const refused = await refusalOf(list(worktrees, standing, { commonDir: '/etc/other/.git' }));
    expect([refused?.status, refused?.code]).toEqual([403, 'grant_device_not_granted']);
  });

  test('a caller that holds configure (or is at the machine) lists it', async () => {
    const worktrees = subsystem(async () => WORK);
    const { standing, demands } = remote('granted');
    expect((await list(worktrees, standing, { commonDir: '/etc/other/.git' })).status).toBe(200);
    expect(demands).toHaveLength(1);
  });

  test('a call with no standing is refused: a repository named by path is never read on a guess', async () => {
    const refused = await refusalOf(
      list(
        subsystem(async () => WORK),
        undefined,
        { commonDir: '/etc/other/.git' },
      ),
    );
    expect([refused?.status, refused?.code]).toEqual([503, 'repo_list_gate_unavailable']);
  });
});

describe('every worktree write keeps the passkey (filesystem.configure)', () => {
  test.each(['POST /v1/worktrees', 'POST /v1/worktrees/adopt', 'POST /v1/worktrees/move', 'POST /v1/worktrees/remove'])(
    '%s',
    key => {
      const [method, path] = key.split(' ');
      const route = actions.routes?.find(candidate => candidate.method === method && candidate.path === path);
      expect(route?.capability).toEqual({ capability: CAPABILITIES.filesystem, axis: 'configure' });
    },
  );

  test.each(['GET /v1/worktrees', 'GET /v1/worktrees/removal'])('%s stays a read (filesystem.use)', key => {
    const [method, path] = key.split(' ');
    const route = actions.routes?.find(candidate => candidate.method === method && candidate.path === path);
    expect(route?.capability).toEqual({ capability: CAPABILITIES.filesystem, axis: 'use' });
  });
});
