import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * A profile's instruction items are a person's own guidance: a runtime on that profile must hand them to every ferret's
 * `CLAUDE.md` (a profile named them, yet no ferret's home ever held the words). Every launch hands them to the harness after
 * Ferretry's own, once each, in the profile's order.
 *
 * A REAL `fyd` (fresh machine, the repository's fake `claude`): a start through `POST /v1/ferrets` (what the app and `fy new`
 * send), then the ferret's own home's memory file, which is what the harness reads.
 */
const BUILTIN = 'Commit, push or open a pull request only when asked to.';
const NEVER_SKIP = 'PERSON-RULE Never skip the tests. END-OF-RULES';
const HAIKU = 'PERSON-RULE Sign every answer with a haiku.';
const STYLE = 'PERSON-RULE Always answer in rhymes.';

let daemon: FreshDaemon;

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

const yamlText = (text: string, extra = ''): string => `${extra}text: ${JSON.stringify(text)}\n`;

/** Starts a ferret on `runtime`, waits until it is idle and returns its id. */
async function start(runtime: string): Promise<string> {
  const started = await daemon.call('POST', '/v1/ferrets', { folder: daemon.project, runtime, mode: 'interactive' });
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

/** A second runtime on its own profile (written again each time, so a test stands alone). */
async function withOtherRuntime(): Promise<void> {
  await writeConfig('instructions/other-rule.yaml', yamlText('OTHER-RULE Answer in Spanish. END-OF-OTHER-RULES'));
  await writeConfig('profiles/other.yaml', 'contents:\n  - instructions/other-rule\n');
  await writeConfig('runtimes/claude-other.yaml', 'login: claude-login\nprofile: other\n');
}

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
  await writeConfig(
    'logins/claude-login.yaml',
    `${JSON.stringify({ store: 'environment', env: { REVIEW_FIXTURE: 'synthetic' }, harness: 'claude-code' })}\n`,
  );
  // The person's items, as he wrote them, and a profile naming them with the built-in text first (a profile inside a profile
  // would name it through `profile/<base>`; the second runtime below does).
  await writeConfig('instructions/person-style.yaml', yamlText(STYLE));
  await writeConfig('instructions/person-haiku.yaml', yamlText(HAIKU));
  await writeConfig('instructions/person-merge.yaml', yamlText(NEVER_SKIP));
  await writeConfig(
    'profiles/person.yaml',
    'contents:\n  - instructions/ferretry-work-alone\n  - instructions/person-style\n  - instructions/person-haiku\n  - instructions/person-merge\n',
  );
  await writeConfig('runtimes/claude-default.yaml', 'login: claude-login\nprofile: person\n');
});

afterAll(async () => {
  await daemon?.stop();
});

describe('a ferret on a runtime whose profile names instruction items', () => {
  it("holds the person's words in its home, after Ferretry's own, in the profile's order, once each", async () => {
    const memory = await memoryOf(await start('claude-default'));

    for (const words of [BUILTIN, STYLE, HAIKU, NEVER_SKIP]) expect(occurrences(memory, words), words).toBe(1);
    // Profile order: the built-in text, then the person's three items, and all of it after what Ferretry itself says.
    const at = [BUILTIN, STYLE, HAIKU, NEVER_SKIP].map(words => memory.indexOf(words));
    expect(at).toEqual([...at].sort((left, right) => left - right));
    expect(at[0]).toBeGreaterThan(0);
    // The person's last word is the last word of the file: nothing of Ferretry's or a plugin's stands after it, and nothing was cut.
    expect(memory.trimEnd().endsWith('END-OF-RULES')).toBe(true);
  });

  it('gives a Restart CLI the edited words, and says nothing twice', async () => {
    const id = await start('claude-default');
    await writeConfig('instructions/person-haiku.yaml', yamlText('PERSON-RULE Haiku only, edited.'));

    const restarted = await daemon.call('POST', '/v1/restarts', { scope: 'ids', ids: [id], when: 'now' });
    expect(restarted.status, restarted.text).toBe(200);
    const memory = await eventually(
      async () => await memoryOf(id),
      text => text.includes('Haiku only, edited.'),
    );

    expect(occurrences(memory, 'Haiku only, edited.')).toBe(1);
    expect(memory).not.toContain(HAIKU);
    expect(occurrences(memory, NEVER_SKIP)).toBe(1);
    await writeConfig('instructions/person-haiku.yaml', yamlText(HAIKU));
  });

  it('puts one copy of a text that two items hold, and leaves out an item written for another harness', async () => {
    await writeConfig('instructions/person-merge-again.yaml', yamlText(NEVER_SKIP));
    await writeConfig('instructions/codex-only.yaml', yamlText('PERSON-RULE codex only words.', 'harness: codex\n'));
    await writeConfig(
      'profiles/person.yaml',
      'contents:\n  - instructions/person-style\n  - instructions/codex-only\n  - instructions/person-merge\n  - instructions/person-merge-again\n',
    );

    const memory = await memoryOf(await start('claude-default'));

    expect(occurrences(memory, NEVER_SKIP)).toBe(1);
    expect(occurrences(memory, STYLE)).toBe(1);
    expect(memory).not.toContain('codex only words');
  });

  it('starts, and says in its home that rules are missing, when an item cannot be read', async () => {
    await writeConfig(
      'profiles/person.yaml',
      'contents:\n  - instructions/person-style\n  - instructions/does-not-exist\n',
    );

    const memory = await memoryOf(await start('claude-default'));

    expect(memory).toContain(STYLE);
    expect(memory).toContain('does-not-exist');
    expect(memory.toLowerCase()).toContain('could not read');
  });

  it("gives a ferret started on ANOTHER runtime that runtime's own profile rules only, as a helper does", async () => {
    await withOtherRuntime();

    const memory = await memoryOf(await start('claude-other'));

    expect(occurrences(memory, 'OTHER-RULE Answer in Spanish.')).toBe(1);
    expect(memory.trimEnd().endsWith('END-OF-OTHER-RULES')).toBe(true);
    expect(memory).not.toContain('PERSON-RULE');
  });

  it('gives a ferret switched to another runtime the rules of the new profile and none of the old', async () => {
    await withOtherRuntime();
    await writeConfig('profiles/person.yaml', 'contents:\n  - instructions/person-style\n');
    const id = await start('claude-default');
    expect(await memoryOf(id)).toContain(STYLE);

    const moved = await daemon.call('POST', `/v1/ferrets/${id}/move`, { agent: 'claude-other', conversation: 'fresh' });
    expect(moved.status, moved.text).toBeLessThan(300);
    const memory = await eventually(
      async () => await memoryOf(id),
      text => text.includes('OTHER-RULE'),
    );

    expect(memory).toContain('OTHER-RULE Answer in Spanish.');
    expect(memory).not.toContain(STYLE);
  });
});
