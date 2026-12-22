// The relay deploy's workflow and validation script, READ AS TEXT, and the Worker's own check of the operator bearer. The
// cases that RUN them (the bearer's derivation and the secrets-file statement in a real `bash`, `relay-config.sh` over a
// scratch tree) are tests/integration/worker/relay-config.test.ts: a unit test starts no process.
import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { operatorRefusal } from '../../../worker/src/adapters/operator-auth.ts';

const REPO = new URL('../../../../../../', import.meta.url).pathname;
const WORKFLOW = join(REPO, '.github/workflows/relay-hosted.yaml');
const SCRIPT = join(REPO, 'scripts/validate/relay-config.sh');

const workflowText = (): string => readFileSync(WORKFLOW, 'utf8');

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

describe('R135 the operator bearer is sha256(prefix ‖ token), installed by the deploy', () => {
  const cloudflareToken = 'cloudflare-token-fixture-not-real';
  const expected = sha256(Buffer.concat([Buffer.from('ferretry-relay-operator-v1\0'), Buffer.from(cloudflareToken)]));

  it('R135 the Worker accepts the derived bearer and refuses the raw token', () => {
    const accepts = new Request('https://relay.invalid/v1/operator/config', {
      headers: { Authorization: `Bearer ${expected}` },
    });
    expect(operatorRefusal(accepts, expected)).toBeNull();
    const raw = new Request('https://relay.invalid/v1/operator/config', {
      headers: { Authorization: `Bearer ${cloudflareToken}` },
    });
    expect(operatorRefusal(raw, expected)?.status).toBe(401);
    expect(operatorRefusal(raw, undefined)?.status).toBe(503);
  });
});

describe('R227 the relay deploy does not touch the link store', () => {
  const workflow = (): string => workflowText();
  const parsed = (): { on: { push: { paths: string[] } }; jobs: Record<string, unknown> } =>
    Bun.YAML.parse(workflow()) as never;

  it('R227 no step of the relay workflow names the link store, its config, its route or its Worker', () => {
    // A global resource allowlist may name its permitted binding; no job may deploy or control that Worker.
    const text = JSON.stringify(parsed().jobs);
    expect(text).not.toMatch(/link[-_ ]?store/iu);
    expect(text).not.toContain('wrangler.link-store');
    expect(text).not.toContain('/v1/operator/link-store');
    expect(text).not.toContain('/v1/link-store');
    expect(text).not.toContain('plugins/catalogs');
  });

  it('R227 every wrangler call deploys or sets secrets against the relay config only', () => {
    const calls = workflow()
      .split('\n')
      .filter(line => !line.trim().startsWith('#'))
      .filter(line => /\bwrangler (deploy|secret|publish|delete|versions|rollback)/u.test(line));
    expect(calls.length).toBeGreaterThanOrEqual(2);
    // By the relay's configuration, or (in the job that holds the token and has no checkout, so no configuration file)
    // by the relay Worker's own name.
    for (const line of calls) expect(line).toMatch(/--config wrangler\.hosted\.json|--name ferretry-hosted-relay/u);
    // `--secrets-file` rides the relay deploy; its content is the operator bearer (+ the pool), nothing for the store.
    expect(workflow()).toContain('--config wrangler.hosted.json --no-bundle --tag "$built"');
  });

  it('R227 the deploy runs on changes to the relay package only, so a store change cannot trigger it', () => {
    const paths = parsed().on.push.paths;
    expect(paths).toContain('packages/plugins/connections/**');
    expect(paths.filter(path => path.includes('registry') || /link/iu.test(path))).toEqual([]);
  });

  it('R227 the store has its own workflow, started only by an operator, which the relay deploy never calls', () => {
    const store = Bun.YAML.parse(readFileSync(join(REPO, '.github/workflows/link-store-hosted.yaml'), 'utf8')) as {
      on: Record<string, unknown>;
    };
    expect(Object.keys(store.on)).toEqual(['workflow_dispatch']);
    expect(workflow()).not.toContain('link-store-hosted');
  });

  it('R227 relay-config.sh pins the store deploy as manual-only and the relay workflow stays on its own config', () => {
    const script = readFileSync(SCRIPT, 'utf8');
    expect(script).toContain('must trigger on workflow_dispatch and nothing else');
    expect(script).toContain('--config wrangler.hosted.json\' "${workflow}"');
    expect(script).toContain('--config wrangler.link-store.hosted.json');
  });
});
