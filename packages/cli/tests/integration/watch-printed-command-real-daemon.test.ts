import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE COMMAND `fy task triage` PRINTS FOR A WATCH STARTS AS IT STANDS, over a real daemon with the real `fy`. A real ferret typed it, the watch waited
 * for a yes, and the ferret told its owner that it watched. A watch now simply starts, for a runtime that runs commands unasked and for a Claude one that
 * asks before each (its own runtime asked when the command was typed): nobody is asked again, and the last line says so.
 */
setDefaultTimeout(120_000);
const FREE = 'mwbn0101-5e55c4ee';
const ASKS = 'mwbn0102-5e55c4ee';
const OTHER_SETTING = '0'.repeat(64);
let daemon: RealDaemon;

beforeAll(async () => {
  const launched = {
    format: 1,
    runtime: 'garden',
    // What a launch in the mode that runs commands unasked leaves; its other settings do not matter to a watch.
    sections: {
      'permission-mode': createHash('sha256').update('"skip"').digest('hex'),
      'fixed-layer': OTHER_SETTING,
      settings: OTHER_SETTING,
      hooks: OTHER_SETTING,
    },
  };
  daemon = await bootRealDaemon(
    [
      { id: FREE, mode: 'interactive', runtime: 'garden' },
      { id: ASKS, mode: 'interactive', runtime: 'garden' },
    ],
    {
      'config/logins/claude-you.yaml': 'harness: claude-code\nstore: ferretry\n',
      'config/profiles/default.yaml': 'contents: []\n',
      'config/runtimes/garden.yaml': 'login: claude-you\nprofile: default\n',
      'config/harness-claude-code.yaml': 'permissionMode: skip\nchannels: false\n',
      [`state/claude-code/launch-settings/${FREE}.json`]: JSON.stringify(launched),
    },
    { workOn: true },
  );
  // The tasks here are of no project, and that board starts off.
  const on = await daemon.fy('owner', ['board', 'on', '--project', 'Unfiled']);
  if (on.code !== 0) throw new Error(on.err);
});
afterAll(async () => await daemon?.dispose());

const words = (line: string): string[] =>
  [...line.matchAll(/"([^"]*)"|(\S+)/gu)].map(found => found[1] ?? found[2] ?? '');
const lastLine = (text: string): string => text.trimEnd().split('\n').at(-1) ?? '';

/** A task of the ferret's own, triaged as a tiny Watch: the start command its answer prints, with a real check in it. */
const printed = async (ferret: string, title: string): Promise<string[]> => {
  const made = await daemon.fy(ferret, [
    ...['task', 'new', title, '--kind', 'chore', '--ask', `Please watch this: ${title}.`],
    ...['--ask-source', 'the owner', '--assignee', ferret, '--json'],
  ]);
  expect(made.code, made.err).toBe(0);
  const id = (made.json as { task: { id: string } }).task.id;
  const triaged = await daemon.fy(ferret, ['task', 'triage', id, '--kind', 'watch', '--size', 'tiny', '--risk', 'low']);
  expect(triaged.code, triaged.err).toBe(0);
  expect(triaged.out, 'no word of a yes').not.toMatch(/\byes\b/u);
  const command = /`fy (watch start [^`]+)`/u.exec(triaged.out)?.[1];
  expect(command, triaged.out).toMatch(/ --until \S+T\S+Z --wake /u);
  return words((command ?? '').replace('<command>', 'true'));
};
/** The same words without one option and its value. */
const without = (args: readonly string[], flag: string): string[] =>
  args.filter((_, at) => args[at] !== flag && args[at - 1] !== flag);

describe('the printed command of a watch', () => {
  it('starts as it stands, and the last line says until when it watches', async () => {
    const started = await daemon.fy(FREE, await printed(FREE, 'The fountain in the garden'));
    expect(started.code, started.err).toBe(0);
    expect(lastLine(started.out), started.out).toMatch(/^WATCHING until .+ Pacific$/u);
    expect(started.out).toContain('now: running');
  });

  it('with no end given it runs until it is stopped, says so on its last line, and starts', async () => {
    const started = await daemon.fy(FREE, without(await printed(FREE, 'The lamps by the gate'), '--until'));
    expect(started.code, started.err).toBe(0);
    expect(started.out).not.toMatch(/No --until was given/u);
    expect(lastLine(started.out), started.out).toBe('WATCHING until it is stopped');
  });

  it('a Claude ferret whose runtime asks before each command starts it too: nobody is asked again', async () => {
    const args = await printed(ASKS, 'The kettle in the kitchen');
    const started = await daemon.fy(ASKS, args);
    const shown = await daemon.fy(ASKS, ['watch', 'show', args[2] ?? '']);
    for (const said of [started, shown]) {
      expect(said.code, said.err).toBe(0);
      expect(lastLine(said.out), said.out).toMatch(/^WATCHING until .+ Pacific$/u);
      expect(said.out).not.toMatch(/waits for the owner/u);
    }
  });
});
