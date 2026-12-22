/**
 * Each harness's data words come from its own plugin's kit (E-276 PR 13 Claude, PR 14 Codex): the command that starts it, the
 * variable that points it at its home, the skill folders it keeps for itself, and (Claude) its fast-mode rule. Runtimes reads
 * them. A runtime whose kit leaves one out is refused by the table in `account-materialise-missing-kit.test.ts`.
 *
 * The table that the frozen goldens still import (`claudeFastSupport`) are pinned equal to the
 * kit's words here, so the two cannot drift while both exist.
 */
import { describe, expect, it } from 'bun:test';
import type { RuntimesHarnessKit } from '../../../contract/index.ts';
import { ownedSkillEntriesOf } from '../../../daemon/lib/assets.ts';
import type { FleetApplyPlan } from '../../../daemon/lib/provisioning.ts';
import { claudeFastSupport, fastSupportOf } from '../../../daemon/lib/service/foreign.ts';
import { REAL_KITS } from '../../support/real-kits.ts';
import { twoHarnessWorld, wrapperText } from '../../support/two-harness-world.ts';

const CLAUDE_KIT = REAL_KITS.get('claude') as RuntimesHarnessKit;
const CODEX_KIT = REAL_KITS.get('codex') as RuntimesHarnessKit;
const MODELS = [
  'claude-opus-5-5',
  'claude-opus-4-8',
  'Claude-OPUS-5',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
  'gpt-6',
  '',
];

const without = (kit: RuntimesHarnessKit, member: keyof RuntimesHarnessKit): RuntimesHarnessKit =>
  Object.fromEntries(Object.entries(kit).filter(([key]) => key !== member)) as RuntimesHarnessKit;

describe("Claude's words, as its kit gives them", () => {
  it('should give the command, the home variable and the skill folders Claude keeps for itself', () => {
    expect(CLAUDE_KIT.command).toBe('claude');
    expect(CLAUDE_KIT.homeEnv).toBe('CLAUDE_CONFIG_DIR');
    expect(CLAUDE_KIT.ownedSkillEntries).toEqual([]);
  });

  it('should agree with the tables the frozen goldens still import, so the two cannot drift', () => {
    for (const model of MODELS) expect(CLAUDE_KIT.fastSupport?.(model)).toBe(claudeFastSupport(model));
  });
});

describe("Codex's words, as its kit gives them", () => {
  it('should give the command, the home variable and the skill folders Codex keeps for itself, and no fast-mode rule', () => {
    expect(CODEX_KIT.command).toBe('codex');
    expect(CODEX_KIT.homeEnv).toBe('CODEX_HOME');
    expect(CODEX_KIT.ownedSkillEntries).toEqual(['.system']);
    expect(CODEX_KIT.fastSupport).toBeUndefined();
  });
});

describe('fast mode through the kit', () => {
  it('should say what the Claude kit says, and nothing when Claude gives no rule', () => {
    expect(fastSupportOf('claude', 'claude-opus-5-5', CLAUDE_KIT)).toEqual({ fast: true });
    expect(fastSupportOf('claude', 'claude-sonnet-5-5', CLAUDE_KIT)).toEqual({ fast: false });
    expect(fastSupportOf('claude', 'claude-opus-5-5', undefined)).toEqual({});
    expect(fastSupportOf('claude', 'claude-opus-5-5', without(CLAUDE_KIT, 'fastSupport'))).toEqual({});
  });

  it('should give Codex no fast-mode claim, because its own kit makes none', () => {
    expect(fastSupportOf('codex', 'gpt-6', CODEX_KIT)).toEqual({});
  });
});

describe('the skill folders a harness keeps for itself', () => {
  it("should read each harness's own from its kit", () => {
    expect(ownedSkillEntriesOf({ ownedSkillEntries: ['.mine'] })).toEqual(['.mine']);
    expect(ownedSkillEntriesOf(CLAUDE_KIT)).toEqual([]);
    expect(ownedSkillEntriesOf(undefined)).toEqual([]);
    expect(ownedSkillEntriesOf(CODEX_KIT)).toEqual(['.system']);
    expect(ownedSkillEntriesOf({ ownedSkillEntries: ['.mine'] })).toEqual(['.mine']);
  });

  it('should reserve nothing for a harness whose kit names none (the plan refuses such a Codex kit before it writes)', () => {
    expect(ownedSkillEntriesOf(undefined)).toEqual([]);
    expect(ownedSkillEntriesOf(without(CODEX_KIT, 'ownedSkillEntries'))).toEqual([]);
  });
});

describe('the launch line through the kit words', () => {
  it('should write the command and home variable each kit gives', async () => {
    const kit: RuntimesHarnessKit = { ...CLAUDE_KIT, command: 'claude-alt', homeEnv: 'ALT_CLAUDE_HOME' };
    const codexKit: RuntimesHarnessKit = { ...CODEX_KIT, command: 'codex-alt', homeEnv: 'ALT_CODEX_HOME' };
    const { service, plans } = twoHarnessWorld({
      kits: () =>
        new Map([
          ['claude', kit],
          ['codex', codexKit],
        ] as const),
    });
    await expect(service.publishFromFiles()).resolves.toBe('applied');
    const plan = plans[0] as FleetApplyPlan;
    const claude = wrapperText(plan, 'claude-default');
    expect(claude).toContain('export ALT_CLAUDE_HOME=');
    expect(claude).toContain('claude-alt');
    expect(claude).not.toContain('CLAUDE_CONFIG_DIR=');
    const codexText = wrapperText(plan, 'codex-default');
    expect(codexText).toContain('export ALT_CODEX_HOME=');
    expect(codexText).toContain('codex-alt');
    expect(codexText).not.toContain('export CODEX_HOME=');
  });

  it("should write Codex's own command and home variable from the real kits", async () => {
    const { service, plans } = twoHarnessWorld({ kits: () => REAL_KITS });
    await expect(service.publishFromFiles()).resolves.toBe('applied');
    expect(wrapperText(plans[0] as FleetApplyPlan, 'codex-default')).toContain('export CODEX_HOME=');
  });
});
