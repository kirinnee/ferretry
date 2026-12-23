import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type CloneBundle, CloneBundleSchema, CloneReviewSchema } from '../../contract/index.ts';
import { copyChange, reviewRequest } from '../../app/features/fleet/setup/copy-model.ts';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * COPYING A SETUP TO AN EMPTY COMPUTER, on two real daemons: what the page sends is reviewed, staged and applied, and the
 * apply ENDS. It is one change that several plugins write (logins, secrets, runtimes), so a unit with stand-ins cannot say
 * that it lands.
 */
/** Key logins made from a preset: the address and the models sit in the login's own file, and have to travel with it. */
const KEY_LOGINS = [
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
  for (const { id, preset, env } of KEY_LOGINS) {
    await ok(from, 'POST', '/v1/secrets', { name: secretOf(id), value: 'sk-made-up-not-real' });
    const login = await ok(from, 'POST', '/v1/logins/changes', {
      kind: 'login.add',
      id,
      harness: 'claude-code',
      store: 'environment',
      preset,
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
    // Each login is the file it was there, but for the line that says where it came from.
    for (const { id } of KEY_LOGINS) {
      const file = async (daemon: FreshDaemon) =>
        Bun.YAML.parse(await readFile(path.join(daemon.home, 'config/logins', `${id}.yaml`), 'utf8')) as Record<
          string,
          unknown
        >;
      const { origin: _origin, ...landed } = await file(to);
      expect(landed).toEqual(await file(from));
    }
  });
});
