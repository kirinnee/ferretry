import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type CloneBundle, CloneBundleSchema, CloneReviewSchema } from '../../contract/index.ts';
import { copyChange, reviewRequest, SETTINGS_FILES } from '../../app/features/fleet/setup/copy-model.ts';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * COPYING A SETUP TO AN EMPTY COMPUTER, on two real daemons: what the page sends is reviewed, staged and applied, and the
 * apply ENDS. It is one change that several plugins write (logins, secrets, runtimes), so a unit with stand-ins cannot say
 * that it lands.
 */
/** Key logins made from a preset: the address and the models sit in the login's own file, and have to travel with it. */
const KEY_LOGINS: readonly { id: string; preset: string; halves?: readonly string[]; env: Record<string, string> }[] = [
  // For one tool only, as the app adds it, from a provider that offers more: only that tool's key travels.
  {
    id: 'claude-router',
    preset: 'openrouter',
    halves: ['claude-code'],
    env: { ANTHROPIC_BASE_URL: 'https://openrouter.ai/api' },
  },
  { id: 'claude-zai-glm', preset: 'zai-glm', env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' } },
  {
    id: 'claude-gateway',
    preset: 'custom-gateway',
    env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_MODEL: 'glm-5.1' },
  },
];
const secretOf = (id: string): string => `${id.toUpperCase().replaceAll('-', '_')}_KEY`;

let from: FreshDaemon;
let to: FreshDaemon;

const ok = async (daemon: FreshDaemon, method: string, path: string, body?: unknown) => {
  const answer = await daemon.call(method, path, body);
  expect(answer.status, `${path} ${answer.text}\n${daemon.logs().slice(-3000)}`).toBe(200);
  return answer.json;
};
const apply = async (daemon: FreshDaemon, change: unknown) => {
  const staged = await ok(daemon, 'POST', '/v1/runtimes/proposals', { change });
  return await ok(daemon, 'POST', `/v1/runtimes/proposals/${staged.id as string}/apply`, {});
};
const names = async (daemon: FreshDaemon) =>
  ((await ok(daemon, 'GET', '/v1/runtimes')).runtimes as { name: string }[]).map(runtime => runtime.name).toSorted();

beforeAll(async () => {
  // One after the other: started together, both would claim the same free port.
  from = await startFreshDaemon({ signedInToClaude: true });
  to = await startFreshDaemon({ withoutClaude: true });
  const claude = path.join(path.dirname(from.home), 'user-home/.claude');
  await mkdir(path.join(claude, 'skills/tidy-notes'), { recursive: true });
  await writeFile(
    path.join(claude, 'skills/tidy-notes/SKILL.md'),
    '---\nname: tidy-notes\ndescription: Tidies notes\n---\nTidy.\n',
  );
  await writeFile(path.join(claude, 'CLAUDE.md'), 'Be brief.\n');
  await writeFile(path.join(claude, 'settings.json'), JSON.stringify({ outputStyle: 'Explanatory' }));
  await writeFile(
    path.join(path.dirname(claude), '.claude.json'),
    JSON.stringify({ mcpServers: { charts: { type: 'http', url: 'https://mcp.example.test/charts' } } }),
  );
  await apply(from, { kind: 'setup.import', include: ['claude-code'] });
  for (const { id, preset, env, halves } of KEY_LOGINS) {
    await ok(from, 'POST', '/v1/secrets', { name: secretOf(id), value: 'sk-made-up-not-real' });
    const login = await ok(from, 'POST', '/v1/logins/changes', {
      kind: 'login.add',
      id,
      harness: 'claude-code',
      store: 'environment',
      preset,
      ...(halves === undefined ? {} : { halves }),
      env: { ...env, ANTHROPIC_AUTH_TOKEN: `\${secret:${secretOf(id)}}`, ANTHROPIC_API_KEY: '' },
    });
    await ok(from, 'POST', `/v1/logins/changes/${login.id as string}/apply`, {});
  }
});

afterAll(async () => {
  await Promise.all([from?.stop(), to?.stop()]);
});

describe('copying a setup to an empty computer (SIT)', () => {
  it('lands every runtime and login, and says it is done', async () => {
    const before = await names(from);
    expect(before.length).toBeGreaterThan(0);
    // Both daemons run on this one computer, so the export is given the name another computer would have.
    const exported = await ok(from, 'GET', '/v1/runtimes/export');
    const bundle: CloneBundle = CloneBundleSchema.parse({ ...exported, machine: 'old-computer' });
    const request = reviewRequest({
      bundle,
      source: { daemonId: bundle.daemon, name: 'old-computer' },
      targetName: 'new-computer',
      settings: [],
    });
    const review = CloneReviewSchema.parse(await ok(to, 'POST', '/v1/runtimes/clone/review', request));
    const answer = await apply(to, copyChange({ review, request, choices: { mode: 'alongside', skip: [] } }));

    expect(answer.outcome).toBe('executed');
    const tree = async (daemon: FreshDaemon) =>
      (
        await Array.fromAsync(
          new Bun.Glob('{instructions,mcp,profiles,skills,claude-code}/**/*').scan(path.join(daemon.home, 'config')),
        )
      )
        .filter(file => !file.includes('schema'))
        .toSorted();
    // Every part under its own name, the skill's own text with it, and nothing left behind.
    expect(await tree(to)).toEqual(expect.arrayContaining(await tree(from)));
    // What is built in here already is used as it is, never written out as if a person had made it.
    expect((await tree(to)).filter(file => /ferretry-(claude|codex)\.yaml$/.test(file))).toEqual([]);
    const skill = async (daemon: FreshDaemon) =>
      await readFile(path.join(daemon.home, 'state/skills/installed/tidy-notes/SKILL.md'), 'utf8');
    expect(await skill(to)).toBe(await skill(from));
    expect(answer.summary).not.toContain('Not ');
    expect(await names(to)).toEqual(before);
    // Each login is the file it was there.
    for (const { id } of KEY_LOGINS) {
      const file = async (daemon: FreshDaemon) =>
        Bun.YAML.parse(await readFile(path.join(daemon.home, 'config/logins', `${id}.yaml`), 'utf8')) as Record<
          string,
          unknown
        >;
      expect(await file(to)).toEqual(await file(from));
    }
  });

  it('asks for settings files a computer really has', async () => {
    // The page reads each of them from the source; one no computer knows is said to have failed, on every copy.
    for (const name of SETTINGS_FILES)
      expect(await ok(from, 'GET', `/v1/config/file?path=${name}`)).toMatchObject({ path: name });
  });

  it('says that nothing changed when nothing did', async () => {
    const exported = await ok(from, 'GET', '/v1/runtimes/export');
    const bundle: CloneBundle = CloneBundleSchema.parse({ ...exported, machine: 'old-computer' });
    const request = reviewRequest({
      bundle,
      source: { daemonId: bundle.daemon, name: 'old-computer' },
      targetName: 'new-computer',
      settings: [],
    });
    const review = CloneReviewSchema.parse(await ok(to, 'POST', '/v1/runtimes/clone/review', request));

    // A runtime Ferretry made by itself lands on the profile it was sent on, so nobody is told that it was changed here.
    expect(review.items.map(({ ref, note }) => [ref, note])).toEqual([]);
  });

  it('lands a second time beside the first, with nothing signed in between', async () => {
    const exported = await ok(from, 'GET', '/v1/runtimes/export');
    const bundle: CloneBundle = CloneBundleSchema.parse({ ...exported, machine: 'old-computer' });
    const request = reviewRequest({
      bundle,
      source: { daemonId: bundle.daemon, name: 'old-computer' },
      targetName: 'new-computer',
      settings: [],
    });
    const review = CloneReviewSchema.parse(await ok(to, 'POST', '/v1/runtimes/clone/review', request));
    const before = await names(to);
    const answer = await apply(
      to,
      copyChange({ review, request, choices: { mode: 'alongside', skip: [], full: true } }),
    );

    expect(answer.outcome).toBe('executed');
    expect(await names(to)).toEqual(expect.arrayContaining(before));
    expect((await names(to)).length).toBeGreaterThan(before.length);
  });

  it('says that a changed MCP server stays as it is here, and keeps saying so', async () => {
    const file = path.join(from.home, 'config/mcp');
    const [name] = (await Array.fromAsync(new Bun.Glob('*.yaml').scan(file))).filter(one => !one.includes('schema'));
    const at = path.join(file, name as string);
    await writeFile(at, (await readFile(at, 'utf8')).replace('/charts', '/charts-2'));
    // A server changed by hand waits for the owner; the owner at the machine confirms it, so it is the version in effect.
    const relative = `mcp/${name as string}`;
    let waiting: { etag: string; state: string } | undefined;
    for (let tries = 0; waiting?.state !== 'pending' && tries < 40; tries += 1) {
      await Bun.sleep(250);
      waiting = (await ok(from, 'GET', `/v1/config/file?path=${encodeURIComponent(relative)}`)) as {
        etag: string;
        state: string;
      };
    }
    expect(waiting?.state).toBe('pending');
    await ok(from, 'POST', '/v1/config/confirm', { path: relative, etag: waiting?.etag });
    const reviewed = async () => {
      const exported = await ok(from, 'GET', '/v1/runtimes/export');
      const bundle: CloneBundle = CloneBundleSchema.parse({ ...exported, machine: 'old-computer' });
      const request = reviewRequest({
        bundle,
        source: { daemonId: bundle.daemon, name: 'old-computer' },
        targetName: 'new-computer',
        settings: [],
      });
      const review = CloneReviewSchema.parse(await ok(to, 'POST', '/v1/runtimes/clone/review', request));
      return { review, item: review.items.find(item => item.kind === 'mcp') };
    };
    let seen = await reviewed();
    for (let tries = 0; seen.item === undefined && tries < 40; tries += 1) {
      await Bun.sleep(250);
      seen = await reviewed();
    }

    expect(seen.item?.note).toContain('cannot change one that is already here yet');
    expect(seen.item?.choice).not.toBe('take');
    expect((await reviewed()).item).toEqual(seen.item);
  });
});
