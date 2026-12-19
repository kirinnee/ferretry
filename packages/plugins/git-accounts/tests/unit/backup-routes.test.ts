/**
 * The restore route holds the SAME authority as the projects routes it stands in for (`POST /v1/projects` and
 * `PUT /v1/projects/:id/accounts` are `filesystem.configure`), on top of the account's own `fleet.configure`, and leaves the
 * same two audit records those routes leave, one pair per project registered.
 */
import { describe, expect, test } from 'bun:test';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { filesystemConfigure } from '@ferretry/plugin-projects/contract';
import { GIT_ACCOUNT_CAPS } from '../../contract/index.ts';
import { backupRoutes } from '../../daemon/features/backup/routes.ts';
import { backupDocument, backupYaml } from '../../daemon/features/backup/files.ts';
import manifest from '../../manifest.ts';
import { HOME, PROJECT_A, PROJECT_B, project, world } from '../support/backup-world.ts';

type Decide = (demand: unknown) => { allowed: boolean; refusal: string; steppedUp?: boolean };

function call(decide: Decide | undefined, body: unknown) {
  const asked: unknown[] = [];
  const spent = { count: 0 };
  const context = {
    params: new Map([['id', 'github-4242']]),
    request: { text: async () => JSON.stringify(body) },
    ...(decide === undefined
      ? {}
      : {
          governance: {
            governed: true,
            decide: (demand: unknown) => {
              asked.push(demand);
              return decide(demand);
            },
          },
        }),
    spendStepUp: () => {
      spent.count++;
    },
  } as unknown as CallContext;
  return { context, asked, spent };
}

function setup(folders: string[] = [`${HOME}/work/hello`]) {
  const w = world({ projects: [], folders });
  const text = (id: string, name: string, folder: string) =>
    backupYaml(backupDocument(project({ id, name, path: `${HOME}${folder}` }), undefined, HOME));
  w.github.seed('octo-fake', {
    '.ferretry-backup': 'x',
    [`projects/hello-${PROJECT_A.slice(0, 8)}.yaml`]: text(PROJECT_A, 'Hello', '/work/hello'),
    [`projects/gone-${PROJECT_B.slice(0, 8)}.yaml`]: text(PROJECT_B, 'Gone', '/work/gone'),
  });
  const audits: AuditDraft[] = [];
  const routes = backupRoutes(w.service, async draft => {
    audits.push(draft);
  });
  return { w, audits, routes };
}

const RESTORE = 'POST /v1/git-accounts/:id/backup/restore' as const;
const BODY = { owner: 'octo-fake', ids: [PROJECT_A, PROJECT_B] };
const allowAll: Decide = () => ({ allowed: true, refusal: 'granted' });

const refusal = async (run: () => Promise<unknown>): Promise<ApiError> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('the restore route’s authority', () => {
  test('the route itself demands filesystem.configure, the grant POST /v1/projects and PUT …/accounts demand', () => {
    const declared = manifest.actions.routes.find(each => each.key === RESTORE);
    expect(declared?.capability).toEqual(filesystemConfigure);
    expect(declared?.caller).toBe('person');
  });

  test('a device that holds filesystem.configure but not fleet.configure registers nothing', async () => {
    const { w, audits, routes } = setup();
    const { context, asked } = call(
      demand =>
        demand === GIT_ACCOUNT_CAPS.backup
          ? { allowed: false, refusal: 'device-not-granted' }
          : { allowed: true, refusal: 'granted' },
      BODY,
    );
    const refused = await refusal(() => routes[RESTORE](context));
    expect([refused.status, refused.code]).toEqual([403, 'grant_device_not_granted']);
    expect(asked).toEqual([GIT_ACCOUNT_CAPS.backup]);
    expect(w.registered).toEqual([]);
    expect(audits).toEqual([]);
  });

  test('a step-up the account’s grant needs is asked for, naming the demand', async () => {
    const { routes } = setup();
    const { context } = call(() => ({ allowed: false, refusal: 'step-up-required' }), BODY);
    const refused = await refusal(() => routes[RESTORE](context));
    expect([refused.status, refused.code]).toEqual([403, 'grant_step_up_required']);
    expect(refused.extra).toEqual({ demand: GIT_ACCOUNT_CAPS.backup });
  });

  test('a call with no standing registers nothing', async () => {
    const { w, routes } = setup();
    const { context } = call(undefined, BODY);
    expect((await refusal(() => routes[RESTORE](context))).status).toBe(503);
    expect(w.registered).toEqual([]);
  });

  test('a step-up the machine wants asked every time is spent once', async () => {
    const { routes } = setup();
    const { context, spent } = call(() => ({ allowed: true, refusal: 'granted', steppedUp: true }), BODY);
    await routes[RESTORE](context);
    expect(spent.count).toBe(1);
  });
});

describe('the restore route’s audit', () => {
  test('each project registered leaves project.registered and project.accounts-changed, by the id it has here, then the restore itself', async () => {
    const { w, audits, routes } = setup();
    const { context } = call(allowAll, BODY);
    const answer = await routes[RESTORE](context);
    expect(answer.status).toBe(200);
    const here = w.projects[0]?.id as string;
    expect(audits.map(each => [each.event as string, each.subject, each.outcome])).toEqual([
      ['project.registered', here, 'succeeded'],
      ['project.accounts-changed', here, 'succeeded'],
      ['git-account.backup-restored', 'github-4242', 'succeeded'],
    ]);
    // The one with no folder here registered nothing and left no project record.
    expect(w.registered).toEqual([`${HOME}/work/hello`]);
  });

  test('a project that was skipped leaves no project audit', async () => {
    const { audits, routes } = setup([]);
    await routes[RESTORE](call(allowAll, BODY).context);
    expect(audits.map(each => each.event as string)).toEqual(['git-account.backup-restored']);
  });
});
