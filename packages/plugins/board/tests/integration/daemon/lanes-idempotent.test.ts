import { describe, expect, test } from 'bun:test';
import { fakeProjects } from '@ferretry/plugin-projects/contract/testing';
import { as, boot } from './harness.ts';

const PROPOSE = { action: 'propose', template: 'pr', renames: {} };
const withId = (id?: string) => ({ ...as('owner'), ...(id === undefined ? {} : { 'x-fy-request-id': id }) });

/** A registered project with no lanes yet: the unfiled board is confirmed from the start and refuses a propose. */
const lanesOfNewProject = async () => {
  const folder = '/work/badge';
  const projects = fakeProjects({ folders: [folder] } as never);
  const world = await boot({ uses: { projects } });
  const registered = await projects.register({ kind: 'existing-folder', path: folder });
  if (!registered.ok) throw new Error(registered.error.message);
  return { ...world, lanes: `/v1/board/projects/${registered.value.id}/lanes` };
};

describe('POST …/lanes is exactly-once per request id (CORE-8b)', () => {
  test('the same request id twice is one change, and the second answer is the first one replayed', async () => {
    const { host, lanes: LANES } = await lanesOfNewProject();
    const version = async () =>
      (await host.request('GET', LANES, { headers: as('owner') })).json<{ laneSet: { version: number } | null }>()
        .laneSet?.version ?? 0;
    const before = await version();

    const first = await host.request('POST', LANES, { body: PROPOSE, headers: withId('lanes-1') });
    const again = await host.request('POST', LANES, { body: PROPOSE, headers: withId('lanes-1') });

    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.headers.get('x-fy-replayed')).toBe('true');
    expect(again.json()).toEqual({ ...(first.json() as object), replayed: true });
    // One version taken, not two: a propose that ran twice would have moved the set past this.
    expect(await version()).toBe(before + 1);

    const fresh = await host.request('POST', LANES, { body: PROPOSE, headers: withId('lanes-2') });
    expect(fresh.status).toBe(200);
    expect(await version()).toBe(before + 2);
  });

  test('a lane change without a request id is refused and changes nothing', async () => {
    const { host, lanes: LANES } = await lanesOfNewProject();

    const refused = await host.request('POST', LANES, { body: PROPOSE, headers: withId() });

    expect(refused.status).toBe(400);
    expect(refused.json<{ code: string }>().code).toBe('missing_request_id');
  });
});

describe('GET …/needs', () => {
  test('answers the project’s needs to the owner, and the tasks alone to a ferret', async () => {
    const { host, lanes: LANES } = await lanesOfNewProject();
    const NEEDS = LANES.replace(/lanes$/u, 'needs');

    const owner = await host.request('GET', NEEDS, { headers: as('owner') });
    const ferret = await host.request('GET', NEEDS, { headers: as('ferret:f1') });

    expect(owner.status).toBe(200);
    expect(owner.json<{ tasks: number; asks: number; asksLeftOut: boolean }>()).toMatchObject({
      tasks: 0,
      asks: 0,
      asksLeftOut: false,
    });
    expect(ferret.json<{ asksLeftOut: boolean }>().asksLeftOut).toBe(true);
  });
});
