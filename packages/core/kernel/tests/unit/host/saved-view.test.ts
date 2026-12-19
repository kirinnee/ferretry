import { describe, expect, test } from 'bun:test';
import type { Redaction } from '../../../contract/bound.ts';
import { ApiError } from '../../../contract/http.ts';
import { savedView } from '../../../host/saved-view.ts';

const reading =
  (label: string): Redaction['read'] =>
  async fn =>
    await fn({ text: (value: string) => `${label}:${value}` } as never);

describe('the saved-secrets view the host hands every plugin', () => {
  test('refuses, whole, while no redaction is bound: nothing is shown unmasked', async () => {
    const view = savedView(() => undefined);
    for (const call of [() => view.read(async () => 'x'), () => view.version()]) {
      const refused = await call().catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ApiError);
      expect(refused).toMatchObject({ status: 503, code: 'redaction_unavailable' });
    }
  });

  test('reads and versions through the bound redaction`s own saved view, asked when it is used', async () => {
    let bound: Redaction | undefined;
    const view = savedView(() => bound);
    bound = {
      read: reading('live'),
      saved: { read: reading('saved'), version: async () => 'v7' },
    };
    expect(await view.read(async scope => scope.text('a'))).toBe('saved:a');
    expect(await view.version()).toBe('v7');
  });

  test('answers a redaction with no saved view by its own masks and an unversioned name', async () => {
    const view = savedView(() => ({ read: reading('live') }));
    expect(await view.read(async scope => scope.text('a'))).toBe('live:a');
    expect(await view.version()).toBe('unversioned');
  });
});
