import { describe, expect, test } from 'bun:test';
import { isSlotName } from '@ferretry/app';
import { dependenciesOf, panelsInSlot } from '@ferretry/app/testing';
import {
  isMissingToolSlotProps,
  isRemoveInUseSlotProps,
  isWorksWithSlotProps,
  LOGINS_CONTRIBUTED_SLOTS,
  MACHINE_LEFT_SLOT,
  MISSING_TOOL_SLOT,
  REMOVE_IN_USE_SLOT,
  WORKS_WITH_SLOT,
} from '../../../contract/index.ts';

/**
 * Logins fills the two slots Runtimes' Add runtime page offers. Logins imports nothing of Runtimes, so the names are
 * written here as literals; Runtimes' own suite pins its two slot constants to the same literals.
 */
const ADD_RUNTIME_SLOT_NAMES = ['runtimes.add-runtime-login', 'runtimes.add-runtime-sign-in'] as const;

describe('the slots Runtimes’ Add runtime page offers and Logins fills', () => {
  test('Logins writes the two names Runtimes owns, and puts one panel in each', () => {
    expect([...LOGINS_CONTRIBUTED_SLOTS]).toEqual([...ADD_RUNTIME_SLOT_NAMES]);
    for (const slot of ADD_RUNTIME_SLOT_NAMES) {
      expect(isSlotName(slot)).toBe(true);
      expect(panelsInSlot(slot)).toEqual([
        `logins.${slot === 'runtimes.add-runtime-login' ? 'add-runtime-login' : 'add-runtime-sign-in'}`,
      ]);
    }
  });

  test('Logins imports nothing of Runtimes: Runtimes needs Logins, so the two agree by name and this test pairs them', () => {
    const { needs, uses } = dependenciesOf('logins');
    expect(needs).not.toContain('runtimes');
    expect(uses).not.toContain('runtimes');
    expect(dependenciesOf('runtimes').needs).toContain('logins');
  });
});

describe('the slot Conversation offers above its message box', () => {
  // Written as a literal: Logins imports nothing of Conversation, whose contract pins the same name.
  const ABOVE_COMPOSER = 'conversation.above-composer';

  test('Logins puts the sign-in card there, after Claude Code’s cards and before the agenda line', () => {
    expect(isSlotName(ABOVE_COMPOSER)).toBe(true);
    const panels = panelsInSlot(ABOVE_COMPOSER);
    const at = (panel: string): number => panels.indexOf(panel);
    expect(at('logins.ferret-sign-in')).toBeGreaterThan(at('claude-code.harness-dialog'));
    expect(at('logins.ferret-sign-in')).toBeLessThan(at('agenda.ferret-agenda-line'));
    expect(dependenciesOf('logins').needs).not.toContain('conversation');
    expect(dependenciesOf('logins').uses).not.toContain('conversation');
  });
});

describe('the slot Conversation offers beside a transcript row', () => {
  test('Logins puts the card of `fy show sign-in` there, for a command it declares itself', () => {
    expect(isSlotName('conversation.row')).toBe(true);
    expect(panelsInSlot('conversation.row')).toContain('logins.show-sign-in');
  });
});

describe('the slot a sign-in offers when its tool is not on the machine', () => {
  test('Runtimes, which owns the install, fills it', () => {
    expect(isSlotName(MISSING_TOOL_SLOT)).toBe(true);
    expect(panelsInSlot(MISSING_TOOL_SLOT)).toEqual(['runtimes.missing-tool']);
  });

  test('a panel is told the tool, its name and what to call, or draws nothing', () => {
    const props = { harness: 'codex', label: 'Codex', onInstalled: () => undefined };
    expect(isMissingToolSlotProps(props)).toBe(true);
    for (const missing of Object.keys(props))
      expect(isMissingToolSlotProps({ ...props, [missing]: undefined })).toBe(false);
    expect(isMissingToolSlotProps(null)).toBe(false);
  });

  test('bare is optional and a boolean, as quiet is', () => {
    const props = { harness: 'codex', label: 'Codex', onInstalled: () => undefined };
    expect(isMissingToolSlotProps({ ...props, bare: true })).toBe(true);
    expect(isMissingToolSlotProps({ ...props, bare: false })).toBe(true);
    expect(isMissingToolSlotProps({ ...props, bare: 'yes' })).toBe(false);
    expect(isMissingToolSlotProps({ ...props, bare: 1 })).toBe(false);
  });

  test('onWorking is optional and a function', () => {
    const props = { harness: 'codex', label: 'Codex', onInstalled: () => undefined };
    expect(isMissingToolSlotProps({ ...props, onWorking: () => undefined })).toBe(true);
    expect(isMissingToolSlotProps({ ...props, onWorking: true })).toBe(false);
    expect(isMissingToolSlotProps({ ...props, onWorking: 'no' })).toBe(false);
  });
});

describe('the slot for a sign-in the machine itself holds', () => {
  test('Antigravity fills it, and writes the name itself: it needs nothing else of Logins', () => {
    expect(isSlotName(MACHINE_LEFT_SLOT)).toBe(true);
    expect<string>(MACHINE_LEFT_SLOT).toBe('logins.machine-left');
    expect(panelsInSlot(MACHINE_LEFT_SLOT)).toEqual(['antigravity.left']);
  });
});

describe('the slot a login’s page offers for what can use it', () => {
  test('Runtimes fills it, from the keys alone', () => {
    expect(isSlotName(WORKS_WITH_SLOT)).toBe(true);
    expect(panelsInSlot(WORKS_WITH_SLOT)).toEqual(['runtimes.works-with']);
    expect(isWorksWithSlotProps({ harnesses: ['codex'] })).toBe(true);
    for (const wrong of [null, {}, { harnesses: 'codex' }, { harnesses: [1] }])
      expect(isWorksWithSlotProps(wrong)).toBe(false);
    // The plan lines a page may hand over: a word per agent, nothing else.
    expect(isWorksWithSlotProps({ harnesses: ['codex'], planWarnings: { copilot: 'A line.' } })).toBe(true);
    for (const wrong of ['A line.', null, { copilot: 1 }])
      expect(isWorksWithSlotProps({ harnesses: ['codex'], planWarnings: wrong })).toBe(false);
  });
});

describe('the slot a login’s removal offers while runtimes still use it', () => {
  test('Runtimes fills it, and the props are plain data and two callbacks', () => {
    expect(isSlotName(REMOVE_IN_USE_SLOT)).toBe(true);
    expect(panelsInSlot(REMOVE_IN_USE_SLOT)).toEqual(['runtimes.remove-in-use']);
    const props = { loginId: 'claude-work', name: 'work', onRemoved: () => undefined, onKeep: () => undefined };
    expect(isRemoveInUseSlotProps(props)).toBe(true);
    for (const missing of Object.keys(props))
      expect(isRemoveInUseSlotProps({ ...props, [missing]: undefined })).toBe(false);
    expect(isRemoveInUseSlotProps(null)).toBe(false);
  });
});
