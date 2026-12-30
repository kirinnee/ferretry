import { expect, test } from 'bun:test';
import { DEFAULT_GATE_CONFIG } from '@ferretry/core-gate/contract';
import { projectRuleDeclineAllowed } from '../../../daemon/adapters/access-security.ts';

const NOW = Date.parse('2026-11-01T12:00:00.000Z');
const access = (configure: boolean, until = NOW + 10_000) =>
  ({
    current: () => ({
      devices: async () => [
        { id: 'phone', grants: { secrets: { configure } }, idleExpiresAt: new Date(until).toISOString() },
      ],
    }),
  }) as never;
test('a durable No needs the live device and the machine’s Accounts configure right', async () => {
  expect(await projectRuleDeclineAllowed(access(true), DEFAULT_GATE_CONFIG, NOW, 'device:phone')).toBe(true);
  expect(await projectRuleDeclineAllowed(access(false), DEFAULT_GATE_CONFIG, NOW, 'device:phone')).toBe(false);
  expect(await projectRuleDeclineAllowed(access(true, NOW), DEFAULT_GATE_CONFIG, NOW, 'device:phone')).toBe(false);
  expect(await projectRuleDeclineAllowed(access(true), undefined, NOW, 'device:phone')).toBe(false);
  expect(await projectRuleDeclineAllowed(access(true), DEFAULT_GATE_CONFIG, NOW, 'device:unknown')).toBe(false);
  expect(await projectRuleDeclineAllowed(access(true), DEFAULT_GATE_CONFIG, NOW, 'agent')).toBe(false);
  expect(await projectRuleDeclineAllowed(access(false), undefined, NOW, 'host')).toBe(true);
});
