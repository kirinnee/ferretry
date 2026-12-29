/**
 * Board judges the home project against the owner's home folder with its links resolved, through its REAL manifest and wiring.
 * Table line 4 with `/home/alex` a link to `/var/home/alex`: Home is registered at the resolved folder and lists the main checkout
 * `code/app`; W lists only a linked work tree of it. A ferret in the checkout belongs to W (line 4 over 5) only when Board sees Home
 * as the home project, which it cannot without the manifest's `checkDirectory` permission (the kernel then refuses the probe and the
 * home stays the unresolved link, so Home looks like an ordinary project and wins on line 3).
 */
import { describe, expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot } from './harness.ts';

const HOME_ID = '6f2c2f1e-0000-4000-8000-000000000001';
const W_ID = '6f2c2f1e-0000-4000-8000-000000000002';
const CREATED = '2026-12-21T00:00:00.000Z';
const FOLDER = '/var/home/alex/code/app/src';
const COMMON = '/var/home/alex/code/app/.git';

const projects = [
  {
    id: HOME_ID,
    name: 'Home',
    path: '/var/home/alex',
    source: 'existing-folder',
    createdAt: CREATED,
    repos: [{ path: 'code/app' }],
  },
  {
    id: W_ID,
    name: 'W',
    path: '/srv/w',
    source: 'existing-folder',
    createdAt: CREATED,
    repos: [{ path: 'app-wt', commonDirectories: [COMMON] }],
  },
];
const uses = {
  projects: {
    list: async () => projects,
    find: async (id: string) => projects.find(project => project.id === id),
    settings: async () => undefined,
  },
};

const worksOn = async (directories: Record<string, string>): Promise<string[]> => {
  const { host, ferrets } = await boot({
    uses,
    ownerHome: '/home/alex',
    directories,
    spawn: async () => ({ exitCode: 0, stdout: `${COMMON}\n`, stderr: '' }) as never,
  });
  ferrets.add({ id: ferretId('f1'), folder: FOLDER });
  for (const id of [HOME_ID, W_ID])
    await host.request('PUT', `/v1/board/projects/${id}/switch`, { body: { on: true }, headers: as('owner') });
  await host.request('POST', '/v1/board/triage', {
    body: { triage: triage({ size: 'small' }), title: 'Fixed Gate', ask: 'Fix the gate' },
    headers: as('ferret:f1'),
  });
  const board = await host.request('GET', '/v1/board', { headers: as('owner') });
  return board.json<{ tasks: { projectId: string }[] }>().tasks.map(task => task.projectId);
};

describe('Board resolves a symlinked home through its own manifest', () => {
  test('a ferret in the main checkout under a linked home is W’s, as in Projects and Git accounts', async () => {
    expect(await worksOn({ '/home/alex': '/var/home/alex' })).toEqual([W_ID]);
  });
});
