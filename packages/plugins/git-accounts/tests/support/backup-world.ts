/**
 * A backup service over a scripted GitHub and a scripted project list, with a clock a test moves by hand.
 */
import type { Log, StatePort } from '@ferretry/kernel/contract';
import type { ProjectId, ProjectInfo, ProjectsApi } from '@ferretry/plugin-projects/contract';
import { err, ok } from '@ferretry/std';
import { type GitAccount, type GitApiAnswer, type GitApiCall } from '../../contract/index.ts';
import { BackupService } from '../../daemon/features/backup/service.ts';
import { FakeBackupGithub } from './fake-backup-github.ts';

export const HOME = '/home/octo';
export const PROJECT_A = '11111111-1111-4111-8111-111111111111';
export const PROJECT_B = '22222222-2222-4222-8222-222222222222';

export const account = (login = 'octo-fake', id = 'github-4242'): GitAccount => ({
  id,
  provider: 'github',
  host: 'github.com',
  hostUserId: id.split('-')[1] as string,
  login,
  scopes: ['repo'],
  keys: {},
  createdAt: '2026-11-01T10:00:00.000Z',
});

export const project = (overrides: Partial<Record<keyof ProjectInfo, unknown>> = {}): ProjectInfo =>
  ({
    id: PROJECT_A,
    name: 'Hello World',
    path: `${HOME}/work/hello`,
    source: 'existing-folder',
    createdAt: '2026-11-02T10:00:00.000Z',
    accounts: ['github-4242'],
    repos: [{ path: '.', remote: 'https://github.com/octo-fake/hello', provider: 'github' }],
    ...overrides,
  }) as ProjectInfo;

const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
} as unknown as Log;

export function world(
  options: {
    projects?: ProjectInfo[];
    accounts?: GitAccount[];
    folders?: string[];
    /** Where the service's GitHub calls go instead of the in-memory fake (the integration test sends them over a socket). */
    api?: (id: string, call: GitApiCall) => Promise<GitApiAnswer>;
  } = {},
) {
  const github = new FakeBackupGithub();
  const projects: ProjectInfo[] = options.projects ?? [project()];
  const accounts = options.accounts ?? [account()];
  const folders = new Set(options.folders ?? [`${HOME}/work/hello`]);
  let stored: unknown;
  const state = {
    read: async () => ({ ok: true, value: stored }),
    update: async (_def: unknown, change: (current: unknown) => unknown) => {
      stored = change(stored);
      return { ok: true };
    },
  } as unknown as StatePort;
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  let nowMs = Date.parse('2026-12-15T10:00:00.000Z');
  const registered: string[] = [];
  const linked = new Map<string, readonly string[]>();
  const api: ProjectsApi = {
    list: async () => [...projects],
    find: async id => projects.find(each => each.id === id),
    ownershipOfFolder: async () => ({ project: undefined, commonDirectory: undefined }),
    register: async request => {
      if (request.kind !== 'existing-folder') return err({ code: 'registration_failed', message: 'unsupported' });
      const made = project({
        id: `00000000-0000-4000-8000-${String(registered.length + 1).padStart(12, '0')}` as ProjectId,
        name: request.name ?? 'x',
        path: request.path,
        accounts: undefined,
        repos: undefined,
      });
      registered.push(request.path);
      projects.push(made);
      return ok(made);
    },
    remove: async id => ok(projects.find(each => each.id === id) as ProjectInfo),
    mergeConsent: async () => 'ask',
    homeProfileOf: async () => undefined,
    settings: async () => undefined,
    setAccounts: async (id, ids) => {
      linked.set(id, ids);
      return ok(projects.find(each => each.id === id) as ProjectInfo);
    },
  };
  const service = new BackupService({
    accounts: {
      list: async () => accounts,
      api: async (id, call: GitApiCall) => {
        if (options.api !== undefined) return await options.api(id, call);
        return github.handle(call.method, call.path, call.body, call.ifNoneMatch) as never;
      },
    },
    projects: () => api,
    state,
    after: (delay, fn) => {
      const timer = { at: nowMs + delay, fn, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    now: () => new Date(nowMs).toISOString(),
    home: () => HOME,
    folderExists: async path => folders.has(path),
    log: quiet,
  });
  return {
    github,
    service,
    projects,
    registered,
    linked,
    folders,
    stored: () => stored as { targets: Record<string, unknown>[] } | undefined,
    /** Moves the clock and runs what came due (and waits for the run it started). */
    advance: async (ms: number) => {
      nowMs += ms;
      for (const timer of timers.filter(each => each.live && each.at <= nowMs)) {
        timer.live = false;
        timer.fn();
      }
      await service.settled();
    },
    pending: () => timers.filter(each => each.live).length,
  };
}
