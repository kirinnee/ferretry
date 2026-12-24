import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * A spend limit that is accepted must be one that works. A REAL `fyd` on a bare machine (the repository's fake `claude`): a limit written
 * into a login's own file is accepted, and nothing measures it; the same limit in config/usage.yaml is measured. Invented login and numbers.
 */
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

const measured = async (): Promise<string[]> =>
  ((await daemon.call('GET', '/v1/usage/budgets')).json.budgets as { login: { id?: string } | string }[]).map(row =>
    typeof row.login === 'string' ? row.login : String(row.login?.id),
  );

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
});
afterAll(async () => {
  await daemon?.stop();
});

it('RED: a limit in a login file is accepted, says nothing in the check, and is not measured; in usage.yaml it is', async () => {
  await writeConfig(
    'logins/walk.yaml',
    'store: environment\nenv:\n  SYNTHETIC: fixture\nharness: claude-code\nbudget:\n  daily:\n    trigger: 5.25\n    hard: 10.5\n',
  );
  const status = (await daemon.call('GET', '/v1/config/status')).json;
  console.log('STATUS-AFTER-LOGIN-FILE', JSON.stringify(status));
  console.log('MEASURED-AFTER-LOGIN-FILE', JSON.stringify(await measured()));
  expect(JSON.stringify(status.issues ?? [])).not.toContain('budget');
  expect(await measured()).toEqual([]);

  await writeConfig('usage.yaml', 'budgets:\n  walk:\n    daily:\n      trigger: 5.25\n      hard: 10.5\n');
  console.log('MEASURED-AFTER-USAGE-YAML', JSON.stringify(await measured()));
  expect(await measured()).toEqual(['walk']);
});
