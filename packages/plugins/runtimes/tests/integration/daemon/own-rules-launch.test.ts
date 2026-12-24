import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmod, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AGENDA_INSTRUCTION,
  ALWAYS_ON_SECTIONS,
  BROWSER_INSTRUCTION,
  FERRET_SECTIONS,
} from '../../../daemon/lib/account/fixed-layer.ts';
import { NOT_SAID_AT_LAUNCH } from '../../../daemon/lib/own-rules.ts';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * Ferretry's own rules (tools, settings files, the browser, hypermedia, Pack mode, a helper's reporting) used to stand only in a
 * runtime's wrapper file, which a 5.0 launch never runs, so no ferret held them. Every launch now hands them to the harness as
 * launch parts (docs/launch-settings.md, "Ferretry's own rules").
 *
 * A REAL `fyd` (fresh machine, the repository's fake `claude`): a ferret is started through `POST /v1/ferrets` and the words are
 * looked for in its own home's memory file, which is what the harness reads. The sections are WALKED from the wrapper's own
 * lists, so a section added there and forgotten here turns this red.
 */
const FY = 'fy';
const PERSON = 'PERSON-RULE Always answer in rhymes. END-OF-RULES';

let daemon: FreshDaemon;

/** Where the `claude` shim writes the whole command line of every launch. */
const argvLog = (): string => path.join(daemon.root, 'argv.log');

/** A long argument is a text; no launch of Claude Code carries one. */
const MOST_AN_ARGUMENT_MAY_HOLD = 400;

/** The first sentence of each text: if it stood in a command line, the command line would hold the rule. */
const lead = (text: string): string => text.slice(0, 48);

/** No rule text stands in any command line of a launch: rules reach a ferret by file only (CLAUDE.md), never by argv. */
async function expectNoRuleInArgv(): Promise<void> {
  const argv = await readFile(argvLog(), 'utf8');
  expect(argv.length, 'the shim saw the launches').toBeGreaterThan(0);
  // No text of ours at all: not one argument of a Claude Code launch is long enough to be a rule (the longest is a path or a short id).
  for (const arg of argv.split('\0'))
    expect(arg.length, arg.slice(0, 60)).toBeLessThanOrEqual(MOST_AN_ARGUMENT_MAY_HOLD);
  const sections = [...ALWAYS_ON_SECTIONS(FY, true), ...ALWAYS_ON_SECTIONS(FY, false), ...FERRET_SECTIONS(FY)].map(
    section => section.text,
  );
  for (const words of [...sections, BROWSER_INSTRUCTION.on, BROWSER_INSTRUCTION.off, AGENDA_INSTRUCTION(FY), PERSON])
    expect(argv, lead(words)).not.toContain(lead(words));
}

async function writeConfig(file: string, text: string): Promise<void> {
  const put = await daemon.call('PUT', '/v1/config/file', { path: file, text });
  expect(put.status, put.text).toBe(200);
  const etag = put.json?.pending?.etag ?? (put.json?.outcome === 'held' ? put.json.etag : undefined);
  if (etag !== undefined) {
    const confirmed = await daemon.call('POST', '/v1/config/confirm', { path: file, etag });
    expect(confirmed.status, confirmed.text).toBe(200);
  }
}

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 90_000;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await Bun.sleep(300);
    value = await read();
  }
  return value;
}

/** Starts a ferret, waits until it is idle and returns its id. */
async function start(extra: Record<string, unknown> = {}): Promise<string> {
  const started = await daemon.call('POST', '/v1/ferrets', {
    folder: daemon.project,
    runtime: 'claude-default',
    mode: 'interactive',
    ...extra,
  });
  expect(started.status, started.text).toBe(201);
  const id = started.json.id as string;
  const launched = await eventually(
    async () => (await daemon.call('GET', `/v1/ferrets/${id}`)).json,
    ferret => ['idle', 'stopped'].includes(ferret?.state),
  );
  expect(launched.state).toBe('idle');
  return id;
}

const memoryOf = async (id: string): Promise<string> =>
  await readFile(path.join(daemon.home, 'state/claude-code/agent-homes', id, 'CLAUDE.md'), 'utf8');

const occurrences = (text: string, word: string): number => text.split(word).length - 1;

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  const linked = Bun.spawn(
    [
      process.execPath,
      path.resolve(import.meta.dir, '../../../../../cli/bin/fy.ts'),
      'runtime',
      'link',
      'claude',
      '--yes',
      '--name',
      'claude-default',
    ],
    {
      env: {
        HOME: daemon.userHome,
        FY_HOME: daemon.home,
        FY_URL: daemon.url,
        PATH: `${path.join(daemon.root, 'bin')}:/usr/bin:/bin`,
        LANG: 'C.UTF-8',
        XDG_CONFIG_HOME: path.join(daemon.userHome, '.config'),
        XDG_CACHE_HOME: path.join(daemon.userHome, '.cache'),
        FY_MODEL_CATALOG: 'off',
        FY_LOCAL_MODELS: 'off',
        FY_RELAY_DIRECTORY_ORIGIN: 'off',
        FY_UPDATE_CHECK: 'off',
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  expect(await linked.exited).toBe(0);
  // A shim first: it writes every launch's whole command line and then runs the repository's fake `claude` unchanged.
  const claude = path.join(daemon.root, 'bin', 'claude');
  await rename(claude, `${claude}-real`);
  await writeFile(claude, `#!/bin/sh\nprintf '%s\\0' "$@" >> '${argvLog()}'\nexec '${claude}-real' "$@"\n`);
  await chmod(claude, 0o755);
  await writeConfig(
    'logins/claude-login.yaml',
    `${JSON.stringify({ store: 'environment', env: { REVIEW_FIXTURE: 'synthetic' }, harness: 'claude-code' })}\n`,
  );
  // The person's own rules stand last of all, after Ferretry's own.
  await writeConfig('instructions/person-style.yaml', `text: ${JSON.stringify(PERSON)}\n`);
  await writeConfig('profiles/person.yaml', 'contents:\n  - instructions/person-style\n');
  await writeConfig('runtimes/claude-default.yaml', 'login: claude-login\nprofile: person\n');
});

afterAll(async () => {
  await daemon?.stop();
});

describe("Ferretry's own rules in a ferret's home", () => {
  it('give a lead every always-on section, the browser rule, hypermedia and Pack mode, once each, with the agenda text left out', async () => {
    const memory = await memoryOf(await start());

    for (const section of ALWAYS_ON_SECTIONS(FY, false)) expect(occurrences(memory, section.text), section.id).toBe(1);
    expect(occurrences(memory, BROWSER_INSTRUCTION.off)).toBe(1);
    expect(occurrences(memory, BROWSER_INSTRUCTION.on)).toBe(0);
    // Every per-ferret section of the wrapper is said once, or is named as one that is not said: none is forgotten.
    for (const section of FERRET_SECTIONS(FY))
      expect(occurrences(memory, section.text), section.id).toBe(NOT_SAID_AT_LAUNCH.includes(section.id) ? 0 : 1);
    expect(occurrences(memory, AGENDA_INSTRUCTION(FY))).toBe(0);
    expect(memory).not.toContain('Sub-ferret: you were started by a lead ferret');
    // The person's words are the last of the file; Ferretry's own come before them.
    expect(memory.trimEnd().endsWith('END-OF-RULES')).toBe(true);
    expect(memory.indexOf(ALWAYS_ON_SECTIONS(FY, false)[0]?.text ?? '')).toBeLessThan(memory.indexOf(PERSON));
    await expectNoRuleInArgv();
  });

  it('tell a helper how it reports to its lead, with hypermedia, Pack mode and the browser rule once each', async () => {
    const first = await memoryOf(await start({ role: 'helper' }));

    for (const section of ALWAYS_ON_SECTIONS(FY, true)) expect(occurrences(first, section.text), section.id).toBe(1);
    expect(occurrences(first, BROWSER_INSTRUCTION.off)).toBe(1);
    for (const section of FERRET_SECTIONS(FY))
      expect(occurrences(first, section.text), section.id).toBe(NOT_SAID_AT_LAUNCH.includes(section.id) ? 0 : 1);
    expect(occurrences(first, AGENDA_INSTRUCTION(FY))).toBe(0);
    // The routing line follows the Pack words in the file (Pack is on by default on a fresh machine).
    const pack = FERRET_SECTIONS(FY).find(section => section.id === 'pack')?.text ?? '';
    const afterPack = first.slice(first.indexOf(pack) + pack.length).trimStart();
    expect(afterPack.length, 'a routing line follows the Pack words').toBeGreaterThan(0);
    expect(
      afterPack.startsWith('## ') || afterPack.startsWith(PERSON),
      'the line is its own, not another section',
    ).toBe(false);
    await expectNoRuleInArgv();
  });

  it('say the new words after a Restart CLI, once each: a switch turned off and a rule edited are both in the new file', async () => {
    const id = await start();
    const was = await memoryOf(id);
    const pack = FERRET_SECTIONS(FY).find(section => section.id === 'pack')?.text ?? '';
    expect(occurrences(was, pack)).toBe(1);

    // Change two things first, so the file can only pass by having been rewritten at the new launch.
    await writeConfig(
      'instructions/person-style.yaml',
      `text: ${JSON.stringify(PERSON.replace('rhymes', 'riddles'))}\n`,
    );
    const off = await daemon.call('PATCH', `/v1/ferrets/${id}/pack`, { enabled: false });
    expect(off.status, off.text).toBe(200);
    const restarted = await daemon.call('POST', '/v1/restarts', { scope: 'ids', ids: [id], when: 'now' });
    expect(restarted.status, restarted.text).toBe(200);
    const again = await eventually(
      async () => await memoryOf(id),
      memory => memory.includes('riddles'),
    );

    expect(again).not.toContain('rhymes');
    expect(occurrences(again, pack), 'Pack mode, switched off').toBe(0);
    for (const section of ALWAYS_ON_SECTIONS(FY, false)) expect(occurrences(again, section.text), section.id).toBe(1);
    for (const section of FERRET_SECTIONS(FY).filter(s => s.id === 'hypermedia'))
      expect(occurrences(again, section.text)).toBe(1);
    expect(again.trimEnd().endsWith('END-OF-RULES')).toBe(true);
    await expectNoRuleInArgv();
  });
});
