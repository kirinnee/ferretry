/**
 * `PATCH /v1/pulls/watch/:project` over the kernel's REAL config service (PJ-5): a file that does not parse is left byte
 * for byte, comments included; a good one is changed for this project only, with its comments kept.
 */
import { describe, expect, test } from 'bun:test';
import { createConfigFiles } from '../../../../core/kernel/host/config/service.ts';
import { createMemoryHostFs } from '../../../../core/kernel/host/state/memory-fs.ts';
import type { CallContext, Clock, ConfigFileDef, Log, PlainApiResponse } from '@ferretry/kernel/contract';
import { PullsConfigDef } from '../../contract/index.ts';
import { configDoorOf } from '../../daemon/features/watch/config-door.ts';
import { watchRoutes } from '../../daemon/features/watch/routes.ts';

const HOME = '/home/fy-pulls';
const FILE = `${HOME}/config/pulls.yaml`;
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const clock: Pick<Clock, 'nowMs' | 'after' | 'every'> = {
  nowMs: () => 1_000_000,
  after: () => () => undefined,
  every: () => () => undefined,
};
const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
};

/** The route as the daemon wires it, over `initial` on the disk; `patch` sends one PATCH for `project`. */
async function world(initial: string) {
  const fs = createMemoryHostFs();
  fs.seed(FILE, initial);
  const service = createConfigFiles({
    home: HOME,
    fs,
    clock,
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'pulls', def: PullsConfigDef as ConfigFileDef<unknown> }],
  });
  await service.reload();
  const port = service.port('pulls');
  const routes = watchRoutes({
    service: {} as never,
    door: configDoorOf(port),
    config: () => port.file(PullsConfigDef),
    projects: async () => [P1, P2].map(id => ({ id, name: id, path: `/work/${id}` })) as never,
    accounts: async () => [],
    ferretProjects: async () => [],
  });
  const patch = async (project: string, body: object) =>
    (await routes['PATCH /v1/pulls/watch/:project']({
      request: new Request(`http://d/v1/pulls/watch/${project}`, { method: 'PATCH', body: JSON.stringify(body) }),
      params: new Map([['project', project]]),
    } as unknown as CallContext)) as PlainApiResponse;
  return { patch, text: async () => await fs.readText(FILE) };
}

describe('a watch edit on the real config file', () => {
  test.each([
    ['does not parse', `# my alerts\nprojects:\n  ${P1}: { watch: true\n  # half an edit\n`],
    ['parses but does not check', `# my alerts\nprojects:\n  ${P1}:\n    watch: sometimes # typo\n`],
  ])('a file that %s is refused and left byte for byte', async (_why, broken) => {
    const { patch, text } = await world(broken);
    const refused = await patch(P2, { watch: true });
    expect(refused.status).toBe(422);
    expect((JSON.parse(String(refused.body)) as { error: string }).error).toContain('config/pulls.yaml does not check');
    expect(await text()).toBe(broken);
  });

  test('a good file changes for this project only, and keeps its comments', async () => {
    const { patch, text } = await world(`# my alerts\nprojects:\n  ${P1}:\n    watch: true # keep\n`);
    expect((await patch(P2, { watch: false })).status).toBe(200);
    const after = await text();
    expect(after).toContain('# my alerts');
    expect(after).toContain('watch: true # keep');
    expect(after).toContain(P2);
  });
});
