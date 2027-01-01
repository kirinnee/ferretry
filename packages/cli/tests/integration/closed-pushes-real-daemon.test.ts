import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { REPO } from './support/merge-names.ts';
import { checkoutOf, connectedProject, LEAD } from './support/merge-world.ts';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE CLOSED PUSHES ON A REAL DAEMON: the repository of a linked project stands in the one Git settings file for ferrets that work above it, as soon
 * as the project is linked, and real git that reads the file pushes there no more. GitHub is a stand-in, and nothing is sent anywhere.
 */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [LEAD],
    {},
    { preload: join(import.meta.dir, 'support/stand-in-github-preload.ts'), workOn: true },
  );
});
afterAll(async () => await daemon?.dispose());

describe('the settings that close a push to a linked repository', () => {
  it('are written when a project is linked, hold no secret of the person’s own settings, and git obeys them', async () => {
    const file = join(daemon.home, 'state/git-accounts/agent-homes/gh/closed-pushes.gitconfig');
    const token = `ghp_${'y'.repeat(36)}`;
    writeFileSync(
      join(dirname(daemon.home), 'user-home/.gitconfig'),
      `[url "https://someone:${token}@github.com/"]\n\tinsteadOf = https://github.com/\n`,
    );
    await connectedProject(daemon);
    const read = () => (existsSync(file) ? readFileSync(file, 'utf8') : '');
    for (const until = Date.now() + 20_000; !read().includes(REPO) && Date.now() < until; ) await Bun.sleep(100);
    expect(read()).toContain(`pushInsteadOf = "https://github.com/${REPO}"`);
    expect(read()).not.toContain(token);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const pushed = Bun.spawnSync(['git', 'push', 'origin', 'HEAD:main'], {
      cwd: checkoutOf(daemon),
      env: {
        PATH: process.env.PATH ?? '',
        HOME: join(dirname(daemon.home), 'user-home'),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_PARAMETERS: `'protocol.https.allow'='never' 'include.path'='${file}'`,
      },
    });
    expect(pushed.exitCode).not.toBe(0);
    expect(pushed.stderr.toString()).toContain(`/dev/null/start-this-ferret-in-the-own-folder-of/${REPO}`);
  });

  it('a ferret that runs in the project gets the account in its own file, and loses it there when the link goes', async () => {
    const file = join(daemon.home, `state/git-accounts/agent-homes/gh/ferret-${LEAD.id}.gitconfig`);
    const read = () => (existsSync(file) ? readFileSync(file, 'utf8') : '');
    const until = async (word: string) => {
      for (const end = Date.now() + 20_000; !read().includes(word) && Date.now() < end; ) await Bun.sleep(100);
      expect(read()).toContain(word);
    };
    await until('@users.noreply.github.com"');
    const who = /email = "([^"]+)"/u.exec(read())?.[1] ?? '';
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const [project] = (JSON.parse((await daemon.call('GET', '/v1/projects')).text) as { projects: { id: string }[] })
      .projects;
    expect((await daemon.call('PUT', `/v1/projects/${project?.id ?? ''}/accounts`, { accounts: [] })).status).toBe(200);
    await until('git-refuse-to-sign');
    expect(read()).toContain(`email = "${who}"`);
  });
});
