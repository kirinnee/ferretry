import { describe, expect, test } from 'bun:test';
import type { ConfigFileStatus, ConfigWriteOutcome } from '@ferretry/kernel/contract';
import type { PullsConfig } from '../../contract/index.ts';
import type { ConfigDoor } from '../../daemon/features/watch/config-door.ts';
import { watchRoutes } from '../../daemon/features/watch/routes.ts';
import { saveProjectSetting } from '../../daemon/features/watch/save.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

/** A file in memory with a version that moves on every write, so a write pinned to an old version is a conflict. */
function world(initial: PullsConfig, state: ConfigFileStatus['state'] = 'valid') {
  let config = initial;
  let version = 1;
  const writes: { readonly ifMatch: string | undefined; readonly projects: unknown }[] = [];
  /** Runs once, between a try's read and its write: somebody else saves. */
  let interfere: (() => void) | undefined;
  const door: ConfigDoor = {
    etag: async () => `v${String(version)}`,
    state: () => ({ state, inEffect: true, sentences: [] }),
    write: async (_def, _name, edit, options): Promise<ConfigWriteOutcome> => {
      interfere?.();
      interfere = undefined;
      writes.push({ ifMatch: options?.ifMatch, projects: edit.patch.projects });
      if (options?.ifMatch !== `v${String(version)}`) return { kind: 'conflict' };
      version += 1;
      config = { projects: edit.patch.projects as PullsConfig['projects'] };
      return { kind: 'written', etag: `v${String(version)}`, loosened: [] };
    },
  };
  return {
    door,
    config: () => config,
    writes,
    elsewhere: (change: () => void): void => {
      interfere = () => {
        version += 1;
        change();
      };
    },
    now: () => config,
  };
}

describe('saving one project’s watch setting', () => {
  test('writes only this project onto the file as it is, pinned to the version it read', async () => {
    const file = world({ projects: { [B]: { watch: false, notify: {} } } });
    const saved = await saveProjectSetting(file.door, file.config, A, { watch: true });
    expect(saved.kind).toBe('done');
    expect(file.writes).toEqual([{ ifMatch: 'v1', projects: expect.objectContaining({ [A]: expect.anything() }) }]);
    expect(Object.keys(file.now().projects).sort()).toEqual([A, B]);
  });

  test('an edit of another project that lands first is kept: the save reads again and writes onto it', async () => {
    const file = world({ projects: {} });
    file.elsewhere(
      () =>
        file.now().projects !== undefined && Object.assign(file.now().projects, { [B]: { watch: true, notify: {} } }),
    );
    const saved = await saveProjectSetting(file.door, file.config, A, { watch: true });
    expect(saved.kind).toBe('done');
    expect(file.writes.map(write => write.ifMatch)).toEqual(['v1', 'v2']);
    expect(Object.keys(file.now().projects).sort()).toEqual([A, B]);
  });

  test('gives up after three tries with a busy answer and writes nothing', async () => {
    const file = world({ projects: {} });
    const stubborn: ConfigDoor = { ...file.door, write: async () => ({ kind: 'conflict' }) };
    expect((await saveProjectSetting(stubborn, file.config, A, { watch: true })).kind).toBe('busy');
    expect(file.writes).toEqual([]);
  });

  test('a file that does not check is never written over', async () => {
    const file = world({ projects: {} }, 'invalid');
    expect((await saveProjectSetting(file.door, file.config, A, { watch: true })).kind).toBe('damaged');
    expect(file.writes).toEqual([]);
  });
});

describe('the PATCH route over a door that cannot settle', () => {
  const patch = async (door: ConfigDoor) => {
    const routes = watchRoutes({
      service: {} as never,
      door,
      config: () => ({ projects: {} }),
      projects: async () => [{ id: A } as never],
      accounts: async () => [],
      ferretProjects: async () => [],
    });
    const request = new Request('http://daemon/v1/pulls/watch/x', {
      method: 'PATCH',
      body: JSON.stringify({ watch: true }),
      headers: { 'content-type': 'application/json' },
    });
    return await routes['PATCH /v1/pulls/watch/:project']({ request, params: new Map([['project', A]]) } as never);
  };

  test('after three conflicts the answer is a 409 with a sentence, and nothing was written', async () => {
    const file = world({ projects: {} });
    let tries = 0;
    const answer = await patch({
      ...file.door,
      write: async () => {
        tries += 1;
        return { kind: 'conflict' };
      },
    });
    expect(answer.status).toBe(409);
    expect(tries).toBe(3);
    expect(answer.body).toContain('kept changing while this was saved');
  });

  test('a refused write is a 422 with the reason, and a broken file a 422 naming it', async () => {
    const file = world({ projects: {} });
    const refused = await patch({
      ...file.door,
      write: async () => ({ kind: 'refused', reason: 'schema', issues: [] }),
    });
    expect(refused.status).toBe(422);
    expect(refused.body).toContain('the setting was refused: schema');
    const broken = await patch(world({ projects: {} }, 'invalid').door);
    expect(broken.status).toBe(422);
    expect(broken.body).toContain('config/pulls.yaml does not check');
  });
});
