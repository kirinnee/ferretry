import { describe, expect, it } from 'bun:test';

const REPO = new URL('../../../../../../', import.meta.url);

/** The link store's deploy script is run for real: a person deploys it, never CI and never a headless shell. */
describe('link-store Worker deployment script', () => {
  it('R695 a deploy is refused in CI unless the unattended flag is set', () => {
    const script = new URL('scripts/local/link-store-deploy.sh', REPO).pathname;
    const env = { PATH: process.env['PATH'] ?? '', HOME: '/nonexistent', CI: 'true' };
    const refused = Bun.spawnSync(['bash', script], { env, stdin: 'ignore', cwd: new URL('.', REPO).pathname });
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr.toString()).toContain('refusing to deploy the link store from CI');
    const headless = Bun.spawnSync(['bash', script], {
      env: { PATH: env.PATH, HOME: env.HOME },
      stdin: 'ignore',
      cwd: new URL('.', REPO).pathname,
    });
    expect(headless.exitCode).toBe(1);
    expect(headless.stderr.toString()).toContain('without a terminal');
  });
});
