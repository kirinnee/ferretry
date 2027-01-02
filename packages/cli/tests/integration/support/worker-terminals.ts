import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect } from 'bun:test';
import { LEAD, WORKER, type WorkerComputer } from './worker-computer.ts';

/** What a ferret and a person do with a live terminal on `support/worker-computer.ts`. */
export function workerTerminals(it: WorkerComputer) {
  const tmux = (...words: string[]): string =>
    spawnSync('tmux', ['-S', join(it.daemon.home, 'state/terminals/tmux.sock'), ...words], { encoding: 'utf8' }).stdout;
  /** What stands on the screen of every pane, read from tmux itself: the ferret's own reading is a row of its own. */
  const screens = (): string =>
    tmux('list-panes', '-a', '-F', '#{pane_id}')
      .split('\n')
      .filter(each => each !== '')
      .map(pane => tmux('capture-pane', '-p', '-J', '-t', pane))
      .join('\n');
  const fy = async (...words: string[]) => await it.daemon.fy(LEAD, words);
  return {
    tmux,
    fy,
    open: async (name: string, ferret = LEAD) =>
      await it.daemon.fy(ferret, ['remote', 'terminal', 'office-box', '--name', name]),
    type: async (name: string, line: string) => await fy('terminal', 'send', name, line, '--key', 'enter'),
    shows: async (name: string, what: RegExp): Promise<void> => {
      let last = '';
      await it
        .until(
          `${what} in ${name}`,
          () => {
            last = screens();
            return what.test(last);
          },
          20_000,
        )
        .catch((error: unknown) => {
          throw new Error(`${String(error)}\n--- it shows ---\n${last}`);
        });
    },
    yes: async (): Promise<void> => {
      await it.ask();
      expect(await it.sayYes(it.passkey, ['run', 'terminal'])).toMatchObject({ kind: 'allowed' });
    },
    end: async () => await it.person('DELETE', `/v1/worker-access/grants/${WORKER}/${LEAD}`),
    dispose: async (): Promise<void> => {
      for (const line of tmux('list-sessions', '-F', '#{session_name}').split('\n'))
        if (line !== '') tmux('kill-session', '-t', line);
      await it.dispose();
    },
  };
}
