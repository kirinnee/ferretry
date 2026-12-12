import { describe, expect, it } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ClientProjectGateway } from '../../../cli/lib/gateway.ts';

const RECORD = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'nitroso',
  path: '/work/nitroso',
  source: 'existing-folder',
  createdAt: '2026-08-01T10:00:00.000Z',
};

const gatewayAnswering = (answer: unknown) =>
  new ClientProjectGateway({ call: () => Promise.resolve(answer) } as unknown as PluginClient);

describe('fy project add (the CLI gateway)', () => {
  it('accepts the registration answer that names the projects the folder contains (B5-19 S2)', async () => {
    const contains = [{ id: '22222222-2222-4222-8222-222222222222', name: 'zinc' }];
    const answer = await gatewayAnswering({ ...RECORD, contains }).register({
      kind: 'existing-folder',
      path: '/work/nitroso',
    });
    expect(String(answer.id)).toBe(RECORD.id);
    expect((answer as { contains?: unknown }).contains).toEqual(contains);
  });

  it('still accepts a registration answer without `contains`', async () => {
    const answer = await gatewayAnswering(RECORD).register({ kind: 'existing-folder', path: '/work/nitroso' });
    expect(answer.name).toBe('nitroso');
  });
});
