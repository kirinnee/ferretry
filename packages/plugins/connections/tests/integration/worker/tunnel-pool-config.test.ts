/**
 * HOW THE TUNNEL POOL REACHES THE WORKER (`docs/cloudflare-tunnel-pool.md`, `docs/relay-protocol.md` §15): static reads
 * of `.github/workflows/relay-hosted.yaml`. The pool is a list of Cloudflare API tokens, so R654 holds that it travels
 * only through the environment and a pipe's stdin (never an argument, a file in the repo or a log line), and R655 holds
 * that the deploy's secrets file is ADDITIVE (an unset pool installs nothing and the Worker keeps the pool it has).
 *
 * WHICH HALF RUNS WHERE. These are the R655 halves: they read the workflow as text AND run the exact jq program it runs,
 * in a real `jq`, so they are the integration tier's (a unit test starts no process). The R654 halves, which read the
 * workflow and the Worker configuration as text only, are tests/unit/worker/tunnel-pool-config.test.ts. The half beyond
 * both, a real `wrangler secret put` against a real Cloudflare account, only exists in the deploy workflow on the
 * protected `main` run, and no test here pretends to do it.
 */
import { describe, expect } from 'bun:test';
import { guarantee } from '../../support/guarantee.ts';

const POOL = 'HOSTED_TUNNEL_ACCOUNTS';

const read = async (relative: string): Promise<string> => await Bun.file(new URL(relative, import.meta.url)).text();
const workflowText = async (): Promise<string> => await read('../../../../../../.github/workflows/relay-hosted.yaml');

describe('the tunnel pool secret in the hosted workflow', () => {
  guarantee(
    ['R655'],
    'should leave TUNNEL_ACCOUNTS out of the deploy secrets file when the pool secret is unset',
    async () => {
      const workflow = await workflowText();
      const program = workflow.match(/'(\{RELAY_OPERATOR_TOKEN: \$token\}[^']*)'/u)?.[1];
      if (program === undefined) throw new Error('the hosted workflow no longer builds a deploy secrets file');
      const run = (pool: string | undefined): string => {
        const env: Record<string, string> = { PATH: process.env.PATH ?? '' };
        if (pool !== undefined) env[POOL] = pool;
        const result = Bun.spawnSync(['jq', '-cn', '--arg', 'token', 't', program], { env });
        expect(result.exitCode).toBe(0);
        return result.stdout.toString().trim();
      };
      // Additive: a secrets file that names only the operator bearer installs nothing else and deletes nothing, so the
      // Worker keeps the pool it already holds. A blank secret is the same as an unset one.
      expect(run(undefined)).toBe('{"RELAY_OPERATOR_TOKEN":"t"}');
      expect(run('')).toBe('{"RELAY_OPERATOR_TOKEN":"t"}');
      expect(run('[{"name":"pool-1"}]')).toBe(
        '{"RELAY_OPERATOR_TOKEN":"t","TUNNEL_ACCOUNTS":"[{\\"name\\":\\"pool-1\\"}]"}',
      );
      // The file reaches Wrangler as a secrets file on the deploy, and nothing in the workflow deletes a secret.
      expect(workflow).toContain('--secrets-file "$secrets_file"');
      expect(workflow).not.toMatch(/wrangler secret (delete|bulk)/u);
    },
  );

  guarantee(
    ['R655'],
    'should refuse a pool that is not a JSON array before anything is written, saying only that',
    async () => {
      const workflow = await workflowText();
      const install = workflow.slice(workflow.indexOf('Install the tunnel pool secret'));
      // The check comes before the put, exits non-zero, and its sentence names no value.
      const check = install.indexOf('fromjson | type == "array"');
      const put = install.indexOf('wrangler secret put TUNNEL_ACCOUNTS');
      expect(check).toBeGreaterThan(-1);
      expect(put).toBeGreaterThan(check);
      expect(install.slice(check, put)).toContain('HOSTED_TUNNEL_ACCOUNTS is not a JSON array; nothing was changed');
      expect(install.slice(check, put)).toContain('exit 1');
      // The bad value is a shape the check really rejects: run the same jq over three values that are not arrays.
      for (const bad of ['{"a":1}', '"text"', 'not json']) {
        const result = Bun.spawnSync(['jq', '-en', 'env.HOSTED_TUNNEL_ACCOUNTS | fromjson | type == "array"'], {
          env: { PATH: process.env.PATH ?? '', [POOL]: bad },
        });
        expect(result.stdout.toString().trim() === 'true').toBe(false);
      }
    },
  );
});
