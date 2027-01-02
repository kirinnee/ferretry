import { afterAll, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ASKER, HELPER, topLevelWorld } from './support/top-level-world.ts';

/**
 * WHICH OF CLAUDE'S TOOLS A REAL START LEAVES OUT (docs/launch-settings.md, "The light start"), through the real `fy` and a real daemon; the
 * stand-in Claude writes down the words it was started with. Claude's own helpers go only where Ferretry's helpers can be had instead.
 */
setDefaultTimeout(240_000);

// The terminals outlive their daemon, as they should: ended here, before the daemon and its home go (this hook stands before the world's own).
afterAll(async () => {
  const { home, run } = world.daemon;
  await run('owner', ['tmux', '-S', join(home, 'state/terminals/tmux.sock'), 'kill-server'], home);
});
const world = topLevelWorld({
  preload: join(import.meta.dir, 'support/quiet-machine-preload.ts'),
  // Asked for its version it answers and ends, as the real one does: a start waits for that answer.
  claude: `#!/bin/sh
[ "$1" = --version ] && { echo '2.1.353 (Claude Code)'; exit 0; }
[ -n "$CLAUDE_CONFIG_DIR" ] && echo "$*" >> "$CLAUDE_CONFIG_DIR/started.txt"
exec sleep 600
`,
});
const homeOf = (ferret: string) => join(world.daemon.home, 'state/claude-code/agent-homes', ferret);
const WITH_PACK = '--disallowed-tools=AskUserQuestion,Task,Agent,Workflow';
const WITHOUT = '--disallowed-tools=AskUserQuestion';

/** The refused tools of every start of this ferret so far, once there are `count`. A start that failed says why at once, a late one after a minute. */
async function refused(ferret: string, count: number): Promise<readonly (string | undefined)[]> {
  const until = Date.now() + 60_000;
  for (;;) {
    const lines = (await readFile(join(homeOf(ferret), 'started.txt'), 'utf8').catch(() => ''))
      .split('\n')
      .flatMap(line => line.split(' ').find(word => word.startsWith('--disallowed-tools')) ?? []);
    if (lines.length >= count) return lines;
    const { text } = await world.daemon.call('GET', `/v1/ferrets/${ferret}`);
    if (Date.now() > until || (JSON.parse(text) as { cause?: { kind?: string } }).cause?.kind === 'start_failed')
      throw new Error(
        `${String(lines.length)} of ${String(count)} starts were seen: ${text}\n${await world.daemon.warnings()}`,
      );
    await Bun.sleep(100);
  }
}
async function helperOf(parent: string): Promise<string> {
  const before = new Set((await world.fleet()).map(row => row.id));
  const ran = await world.daemon.fy(parent, ['start', '--detach', '--runtime', 'ra', 'Rake the leaves.']);
  expect(ran.code, ran.err + ran.out).toBe(0);
  const fresh = (await world.fleet()).filter(row => !before.has(row.id));
  expect(fresh.map(row => row.parent)).toEqual([parent]);
  return fresh[0]!.id;
}
const denied = async (ferret: string): Promise<readonly string[]> =>
  JSON.parse(await readFile(join(homeOf(ferret), 'settings.json'), 'utf8')).permissions.deny;

it('a helper that may start helpers has none of Claude’s own; one at the last depth keeps Agent, and both start light', async () => {
  const first = await helperOf(ASKER.id);
  const last = await helperOf(HELPER.id);
  expect(await refused(first, 1)).toEqual([WITH_PACK]);
  expect(await refused(last, 1)).toEqual([WITHOUT]);
  for (const ferret of [first, last]) {
    const list = await denied(ferret);
    expect(list).toContain('ScheduleWakeup');
    expect(list).not.toContain('Agent');
  }
});

it('Pack mode switched off between two starts gives Claude’s own helpers back at the next one', async () => {
  const ferret = await helperOf(ASKER.id);
  expect(await refused(ferret, 1)).toEqual([WITH_PACK]);
  const off = await world.daemon.call('PATCH', `/v1/ferrets/${ferret}/pack`, { enabled: false });
  expect(off.status, off.text).toBe(200);
  for (const act of ['stop', 'resume']) {
    const done = await world.daemon.call(
      'POST',
      `/v1/ferrets/${ferret}/${act}`,
      {},
      { 'x-fy-request-id': crypto.randomUUID() },
    );
    expect(done.status, `${act}: ${done.text}`).toBeLessThan(300);
  }
  expect(await refused(ferret, 2)).toEqual([WITH_PACK, WITHOUT]);
});
