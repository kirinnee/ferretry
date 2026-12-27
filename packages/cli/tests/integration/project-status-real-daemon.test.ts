import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { MAIN, REPO } from './support/merge-names.ts';
import { checkoutOf, connectedProject, LEAD } from './support/merge-world.ts';
import { bootRealDaemon, type RealDaemon, type RanFy } from './support/real-daemon.ts';

/**
 * A FERRET SEES HOW ITS PROJECT STANDS, on a real daemon with the real `fy`: once the watch has looked, `fy project status` and `fy pr status` on the
 * default branch say main's CI in the same words. GitHub is a stand-in.
 */

setDefaultTimeout(120_000);

const NOBODY = { id: 'fx-nobody', mode: 'auto', folder: 'user-home/elsewhere' } as const;
let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [LEAD, NOBODY],
    {},
    { preload: join(import.meta.dir, 'support/stand-in-github-preload.ts'), workOn: true },
  );
  await connectedProject(daemon);
});
afterAll(async () => await daemon?.dispose());

const debug = async () => console.log('DEBUG', (await daemon.call('GET', '/v1/pulls/watch')).text.slice(0, 1500), Bun.spawnSync(['sh', '-c', `ls -laR ${daemon.home}/state/pulls | head -40; tail -c 3000 ${daemon.home}/logs/*.log 2>/dev/null; ls ${daemon.home} ${daemon.home}/state`]).stdout.toString().slice(0, 5000));
const seen = async (args: readonly string[]): Promise<RanFy> => {
  let said = await daemon.fy(LEAD.id, args, checkoutOf(daemon));
  for (const until = Date.now() + 45_000; !said.out.includes('CI fails') && Date.now() < until; ) {
    await Bun.sleep(500);
    said = await daemon.fy(LEAD.id, args, checkoutOf(daemon));
  }
  await debug();
  return said;
};

describe('fy project status', () => {
  it('says CI of main, its commit and the open PRs of the ferret’s own project', async () => {
    const said = await seen(['project', 'status']);
    expect(said.code, said.err).toBe(0);
    expect(said.out).toContain(`${REPO}   in .`);
    expect(said.out).toContain(`main: CI fails (${MAIN.slice(0, 7)})`);
    expect(said.out).toContain('no open PR');
    expect(said.out).toContain(`gh run list --branch main -R ${REPO}`);
    // A commit's own words are a stranger's.
    const json = await daemon.fy(LEAD.id, ['project', 'status', '--json'], checkoutOf(daemon));
    expect(json.json).toMatchObject({ outcome: 'project', repos: [{ branch: 'main', sha: MAIN, ci: 'failing' }] });
    expect(json.out).not.toContain('Plant');
  });

  it('and fy pr status on main says the same, not "open a pull request"', async () => {
    const said = await seen(['pr', 'status']);
    expect(said.code, said.err).toBe(0);
    expect(said.out).toContain(`${REPO} is on main, its default branch`);
    expect(said.out).toContain(`main: CI fails (${MAIN.slice(0, 7)})`);
    expect(said.out).not.toContain('gh pr create');
  });

  it('a ferret of no project is told so', async () => {
    const said = await daemon.fy(NOBODY.id, ['project', 'status']);
    expect([said.code, said.out]).toEqual([1, expect.stringContaining('outside every project')]);
  });
});
