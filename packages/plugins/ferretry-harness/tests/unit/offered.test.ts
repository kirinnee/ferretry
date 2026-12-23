import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  FERRETRY_HARNESS_NOT_OFFERED,
  FERRETRY_HARNESS_OFFERED,
  HARNESS_KEYS,
  type AgentMode,
} from '../../contract/index.ts';
import { ferretryHarness } from '../../daemon/harness.ts';

const FY = '/opt/ferretry/bin/fy';
const VERSION = '5.1.0';
const kernel = { identity: { binaries: { client: 'fy' } }, roots: {} } as unknown as KernelPorts;

const build = (mode: AgentMode, offered?: boolean, placed = true) =>
  ferretryHarness({
    kernel,
    mode,
    acp: () => undefined,
    plan: async () => ({ ok: false, reason: 'no plan' }),
    modelIds: async () => ({ ids: [] }),
    fy: async () => (placed ? FY : undefined),
    version: () => VERSION,
    permissions: () => undefined,
    ...(offered === undefined ? {} : { offered }),
  });

describe('the offered gate', () => {
  test('the shipped constant is false: the agent is held back, and the sentence says why and what to use', () => {
    expect(FERRETRY_HARNESS_OFFERED).toBe(false);
    expect(FERRETRY_HARNESS_NOT_OFFERED).toBe(
      'Ferretry’s own agent is paused until its safety fix lands. Use Claude Code or Codex.',
    );
  });

  for (const mode of ['free', 'strict'] as const) {
    describe(`${HARNESS_KEYS[mode]}`, () => {
      test('by default it follows the constant: discover and detect say it is not offered', async () => {
        const harness = build(mode);
        const answer = { found: false as const, reason: FERRETRY_HARNESS_NOT_OFFERED };
        expect(await harness.discover()).toEqual(answer);
        expect(await harness.runtime?.detect()).toEqual(answer);
      });

      test('offered: false answers the sentence and never looks the client up', async () => {
        let looked = 0;
        const harness = ferretryHarness({
          kernel,
          mode,
          acp: () => undefined,
          plan: async () => ({ ok: false, reason: 'no plan' }),
          modelIds: async () => ({ ids: [] }),
          fy: async () => (looked++, FY),
          version: () => VERSION,
          permissions: () => undefined,
          offered: false,
        });
        expect(await harness.discover()).toEqual({ found: false, reason: FERRETRY_HARNESS_NOT_OFFERED });
        expect(looked).toBe(0);
      });

      test('offered: true finds the built-in harness, even where the client cannot be placed', async () => {
        expect(await build(mode, true).discover()).toEqual({
          found: true,
          binary: FY,
          version: VERSION,
          source: 'builtin',
        });
        expect(await build(mode, true, false).discover()).toEqual({
          found: true,
          binary: 'fy',
          version: VERSION,
          source: 'builtin',
        });
      });
    });
  }
});
