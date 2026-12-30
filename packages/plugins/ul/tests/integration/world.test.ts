import { describe, expect, test } from 'bun:test';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { UNFILED_PROJECT_ID } from '@ferretry/plugin-board/contract';
import { repoOf, wordWorld } from '../../daemon/adapters/world.ts';

/** A project of two repositories: `api` (checked out twice, one a work tree whose common directory is the main checkout's) and `web`. */
const project = (repos: ProjectInfo['repos']): ProjectInfo =>
  ({ id: 'garden', path: '/work/garden', repos }) as ProjectInfo;
const TWO = project([
  { path: 'api', commonDirectories: ['/work/garden/api/.git'] },
  { path: 'web', commonDirectories: ['/work/garden/web/.git'] },
]);

describe('the repository row of a project that a folder belongs to', () => {
  test('each repository is found by the common directory of the folder', () => {
    expect(repoOf(TWO, '/work/garden/api/.git')).toBe('api');
    expect(repoOf(TWO, '/work/garden/web/.git')).toBe('web');
  });

  test('a work tree anywhere finds the main checkout’s row, because its common directory is the main checkout’s', () => {
    expect(repoOf(TWO, '/work/garden/api/.git')).toBe('api');
    const moved = project([{ path: 'api', commonDirectories: ['/work/garden/api/.git', '/elsewhere/api-tree/.git'] }]);
    expect(repoOf(moved, '/elsewhere/api-tree/.git')).toBe('api');
  });

  test('a row with no common directories kept has each checkout’s own .git; the project folder itself is "."', () => {
    expect(repoOf(project([{ path: 'api' }]), '/work/garden/api/.git')).toBe('api');
    expect(repoOf(project([{ path: '.' }]), '/work/garden/.git')).toBe('.');
  });

  test('no match is no row: nothing outside the project is chosen and no folder is walked up to', () => {
    expect(repoOf(TWO, '/other/place/.git')).toBeUndefined();
    expect(repoOf(TWO, undefined)).toBeUndefined();
    expect(repoOf(project(undefined), '/work/garden/api/.git')).toBeUndefined();
  });
});

/** The world UL finds its places in, over ports that answer as a machine with one project of one repository would. */
describe('the world of UL', () => {
  const garden = {
    id: 'garden',
    path: '/work/garden',
    repos: [{ path: 'api', commonDirectories: ['/work/garden/api/.git'] }],
  };
  const folders: Record<string, string> = {
    'f-own': '/work/garden/api',
    'f-docs': '/work/garden/docs',
    'f-away': '/elsewhere',
  };
  const projects = {
    ownershipOfFolder: async (folder: string) =>
      folder === '/work/garden/api'
        ? { project: garden, commonDirectory: '/work/garden/api/.git' }
        : folder === '/work/garden/docs'
          ? { project: garden, commonDirectory: '/work/garden/docs/.git' }
          : { project: undefined, commonDirectory: undefined },
    find: async (id: string) => (id === 'garden' ? garden : undefined),
  };
  const cards: Record<string, unknown> = {
    K1: { projectId: 'garden', topic: { id: 'T1' }, work: {}, assignee: 'f-own', owner: 'f-lead' },
    K2: { projectId: UNFILED_PROJECT_ID, work: { topic: { id: 'T2' } }, assignee: null, owner: 'f-own' },
    K3: { projectId: 'garden', work: {}, assignee: null, owner: null },
    K4: { projectId: 'garden', work: {}, owner: undefined },
  };
  const asks = {
    show: async (id: string) =>
      id === 'A1'
        ? { from: 'f-own', type: 'choice' }
        : id === 'A2'
          ? { type: 'notice' }
          : id === 'A3'
            ? { from: 'f-lead', type: 'topic' }
            : undefined,
    readAgenda: async (id: string) => (id === 'A1' ? { topic: 'T1' } : undefined),
  };
  const ferrets = {
    get: async (id: string) =>
      folders[id] === undefined ? (id === 'f-lead' ? {} : undefined) : { folder: folders[id] },
    mayTouch: (caller: string, target: string) => caller === target,
  };
  const on = wordWorld({
    asks: asks as never,
    ferrets: ferrets as never,
    projects: () => projects as never,
    board: () => ({ card: async (id: string) => cards[id] }) as never,
  });
  const off = wordWorld({
    asks: asks as never,
    ferrets: ferrets as never,
    projects: () => undefined,
    board: () => undefined,
  });

  test('an item with its ferret, one with none (the owner’s), a topic and an ask nobody has', async () => {
    expect(await on.ask('A1')).toEqual({ from: 'f-own', topic: false });
    expect(await on.ask('A2')).toEqual({ from: '', topic: false });
    expect(await on.ask('A3')).toEqual({ from: 'f-lead', topic: true });
    expect(await on.ask('A9')).toBeUndefined();
    expect(await on.topicOfItem('A1')).toBe('T1');
    expect(await on.topicOfItem('A2')).toBeUndefined();
    expect(on.mayTouch('f-own', 'f-own')).toBe(true);
    expect(on.mayTouch('f-docs', 'f-own')).toBe(false);
  });

  test('a task: its topic from the card or from its work, its project unless unfiled, its ferret the assignee, else the owner, else none, and none when the card is not there or the Board is off', async () => {
    expect(await on.task('K1')).toEqual({ topic: 'T1', project: 'garden', ferret: 'f-own' });
    expect(await on.task('K2')).toEqual({ topic: 'T2', ferret: 'f-own' });
    expect(await on.task('K3')).toEqual({ project: 'garden' });
    expect(await on.task('K4')).toEqual({ project: 'garden' });
    expect(await on.task('K9')).toBeUndefined();
    expect(await off.task('K1')).toBeUndefined();
  });

  test('the project of a ferret: with its repository, without one, none for a folder of no project or a ferret with no folder or no record, and none while Projects is off', async () => {
    expect(await on.projectOfFerret('f-own')).toEqual({ project: 'garden', repo: 'api' });
    expect(await on.projectOfFerret('f-docs')).toEqual({ project: 'garden' });
    expect(await on.projectOfFerret('f-away')).toBeUndefined();
    expect(await on.projectOfFerret('f-lead')).toBeUndefined();
    expect(await on.projectOfFerret('f-nobody')).toBeUndefined();
    expect(await off.projectOfFerret('f-own')).toBeUndefined();
  });

  test('a project is known when Projects has it, and every project is taken as known while Projects is off', async () => {
    expect(await on.projectKnown('garden')).toBe(true);
    expect(await on.projectKnown('shed')).toBe(false);
    expect(await off.projectKnown('anything')).toBe(true);
  });
});
