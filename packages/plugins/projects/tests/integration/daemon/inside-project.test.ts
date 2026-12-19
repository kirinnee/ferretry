import { describe, expect, test } from 'bun:test';
import { owner, testHost } from '@ferretry/kernel/testing';
import type { ProjectInfo, ProjectRegistration } from '../../../contract/index.ts';
import { implementProjects } from '../../../daemon/index.ts';
import { fakeMachine } from '../../unit/daemon/support.ts';

const start = async () => {
  const machine = fakeMachine(['/work/nitroso', '/work/nitroso/zinc', '/work/nitroso/helium'], {
    '/work/nitroso/zinc': '/work/nitroso/zinc/.git',
  });
  const host = await testHost({ plugins: [implementProjects(machine)] });
  const register = async (path: string, name?: string) =>
    await host.request('POST', '/v1/projects', {
      body: { kind: 'existing-folder', path, ...(name === undefined ? {} : { name }) },
      as: owner(),
    });
  return { host, register, machine };
};

describe('POST /v1/projects for a folder inside, or holding, a project', () => {
  test('inside: 422 inside_project, the body names the project, and nothing is registered', async () => {
    const { host, register } = await start();
    const nitroso = (await register('/work/nitroso', 'Nitroso')).json<ProjectInfo>();

    const refused = await register('/work/nitroso/zinc');

    expect(refused.status).toBe(422);
    expect(refused.json()).toEqual({
      error: 'zinc is inside Nitroso, which is already a project.',
      code: 'inside_project',
      project: { id: nitroso.id, name: 'Nitroso' },
    });
    expect((await host.request('GET', '/v1/projects', { as: owner() })).json<ProjectInfo[]>()).toHaveLength(1);
    expect(host.published.map(event => event.event)).toEqual(['projects.registered']);
  });
  test('a clone or a new folder inside a project is refused the same way, before it is made', async () => {
    const { host, register, machine } = await start();
    await register('/work/nitroso');
    const clone = await host.request('POST', '/v1/projects', {
      body: { kind: 'clone', url: 'https://github.com/o/r.git', path: '/work/nitroso/r' },
      as: owner(),
    });
    expect([clone.status, clone.json<{ code: string }>().code]).toEqual([422, 'inside_project']);
    expect(machine.calls.some(call => call.startsWith('git clone'))).toBe(false);
  });
  test('holding: the answer lists the projects inside it in `contains`, and the list endpoint does not', async () => {
    const { host, register } = await start();
    // The old state: a nested project registered on its own, before the rule.
    const zinc = (await register('/work/nitroso/zinc', 'zinc')).json<ProjectInfo>();

    const parent = (await register('/work/nitroso')).json<ProjectRegistration>();

    expect(parent.contains).toEqual([{ id: zinc.id, name: 'zinc' }]);
    const listed = (await host.request('GET', '/v1/projects', { as: owner() })).json<ProjectRegistration[]>();
    expect(listed.every(project => !('contains' in project))).toBe(true);
  });
});
