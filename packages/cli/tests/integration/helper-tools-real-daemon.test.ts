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

/** The refused tools of every start of this ferret so far, once there are `count`. */
async function refused(ferret: string, count: number): Promise<readonly (string | undefined)[]> {
  const until = Date.now() + 20_000;
  for (;;) {
    const lines = (await readFile(join(homeOf(ferret), 'started.txt'), 'utf8').catch(() => ''))
      .split('\n')
      .flatMap(line => line.split(' ').find(word => word.startsWith('--disallowed-tools')) ?? []);
    if (lines.length >= count || Date.now() > until) {
      console.log(
        `PROBE ${ferret}: ${String(lines.length)} of ${String(count)} after ${String(Date.now() - until + 20_000)} ms`,
      );
      if (lines.length < count) await tell(ferret);
      return lines;
    }
    await Bun.sleep(100);
  }
}
/** All that a start says of itself when nothing came of it. */
async function tell(ferret: string): Promise<void> {
  const { home, run } = world.daemon;
  const sock = join(home, 'state/terminals/tmux.sock');
  const sh = async (title: string, line: string) => {
    const ran = await run('owner', ['sh', '-c', line], home);
    console.log(`PROBE-${title}\n${(ran.out + ran.err).slice(-9000)}`);
  };
  console.log('PROBE-row', (await world.daemon.call('GET', `/v1/ferrets/${ferret}`)).text.slice(0, 5000));
  await sh(
    'files',
    `cat '${home}/state/ferrets/${ferret}/start-queue.json'; ls -la '${home}/state/ferrets/${ferret}' '${homeOf(ferret)}'; cat '${home}/state/ferrets/${ferret}/ferret.json'`,
  );
  await sh(
    'panes',
    `tmux -S '${sock}' list-panes -a -F '#{session_name} #{pane_pid} #{pane_current_command} dead=#{pane_dead} status=#{pane_dead_status} #{pane_start_command}' | cut -c1-900; for p in $(tmux -S '${sock}' list-panes -a -F '#{pane_id}'); do echo "== $p"; tmux -S '${sock}' capture-pane -p -t "$p" | grep -v '^$' | tail -25; done`,
  );
  await sh(
    'machine',
    'nproc; uptime; free -m; df -h "$TMPDIR" /tmp "$HOME"; df -i "$TMPDIR" | tail -1; command -v claude fy tmux sh bun; ls -ld "$TMPDIR"; echo "$TMPDIR" | wc -c',
  );
  await sh(
    'mount',
    'mount | grep -E " /(fyt|tmp) "; id; ls -la "$(dirname "$(command -v claude)")"; claude --version; echo "rc $?"',
  );
  await sh('processes', "ps -eo pid,ppid,etimes,stat,args | grep -v ' ps -eo' | cut -c1-220 | tail -60");
  await sh('log', `tail -n 70 '${home}/logs/fyd.log' | cut -c1-700`);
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
