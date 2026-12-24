import { describe, expect, it } from 'bun:test';
import { QuickAddAnswerSchema } from '../../../../contract/wire/index.ts';
import { DaemonCallError } from '@ferretry/app';
import {
  publishDestination,
  addedSentence,
  alreadySentence,
  defaultRegistryName,
  defaultRegistryOf,
  listedLive,
  ownerRefusal,
  quickAddOutcome,
  reviewSentence,
  roleLabel,
  undoneSentence,
} from '../../../../app/features/registries/registries-model.ts';
import { sharedItemFor } from '../../../../app/features/registries/registry-row-model.ts';
import { addedAnswer, REGISTRY, ITEM, itemPreview, ownedRegistry, sharedItem } from '../support/registry-views.ts';

const SECOND = `cat_${'d'.repeat(22)}`;
const SKILL = '/home/k/.claude/skills/pdf-tools/SKILL.md';

describe('the default registry', () => {
  it('labels only the default, by its role or by the id the list names', () => {
    expect(roleLabel(ownedRegistry({ role: 'default' }))).toBe('default');
    expect(roleLabel(ownedRegistry(), REGISTRY)).toBe('default');
    expect(roleLabel(ownedRegistry(), SECOND)).toBeNull();
    expect(roleLabel(ownedRegistry())).toBeNull();
  });

  it('finds the default by the id first, then by role', () => {
    const first = ownedRegistry();
    const second = ownedRegistry({ id: SECOND, name: 'Other', role: 'default' });
    expect(defaultRegistryOf([first, second], REGISTRY)).toBe(first);
    expect(defaultRegistryOf([first, second], undefined)).toBe(second);
    expect(defaultRegistryOf([first], undefined)).toBeUndefined();
  });

  it('names the registry one tap would make after the machine, and falls back when it has no name', () => {
    expect(defaultRegistryName('studio-box')).toBe('studio-box’s skills');
    expect(defaultRegistryName('  ')).toBe('My skills');
    expect(defaultRegistryName(undefined)).toBe('My skills');
    expect(defaultRegistryName('x'.repeat(100))).toBe(`${'x'.repeat(71)}’s skills`);
  });

  it('says where Add goes, and never claims a registry that is not made yet', () => {
    expect(publishDestination(ownedRegistry(), 'studio-box')).toBe('Publish in Team skills');
    expect(publishDestination(undefined, 'studio-box')).toBe('Publish in a new registry, studio-box’s skills');
  });
});

describe('quickAddOutcome', () => {
  it('maps an add to the registry name and the Undo token', () => {
    const answer = QuickAddAnswerSchema.parse(addedAnswer());
    expect(quickAddOutcome(answer, [])).toEqual({
      kind: 'added',
      registryName: 'Team skills',
      token: answer.outcome === 'added' ? answer.undo.token : '',
    });
  });

  it('names the registry an "already" only gave an id for, or says "your default registry"', () => {
    const answer = QuickAddAnswerSchema.parse({
      outcome: 'already',
      registryId: REGISTRY,
      itemId: ITEM,
      itemVersion: 2,
    });
    expect(quickAddOutcome(answer, [ownedRegistry()])).toEqual({ kind: 'already', registryName: 'Team skills' });
    expect(quickAddOutcome(answer, [])).toEqual({ kind: 'already', registryName: 'your default registry' });
  });

  it('carries the review and its reasons, with or without a preview', () => {
    const { registryId: _drop, ...preview } = itemPreview();
    const withPreview = QuickAddAnswerSchema.parse({ outcome: 'review', reasons: ['warnings'], preview });
    const outcome = quickAddOutcome(withPreview, []);
    expect(outcome.kind).toBe('review');
    expect(outcome.kind === 'review' && outcome.preview?.name).toBe('pdf-tools');
    const without = QuickAddAnswerSchema.parse({ outcome: 'review', reasons: ['needs-summary'] });
    expect(quickAddOutcome(without, [])).toEqual({ kind: 'review', preview: undefined, reasons: ['needs-summary'] });
  });
});

describe('the sentences', () => {
  it('says why a tap stopped, one sentence per reason', () => {
    expect(reviewSentence(['warnings'])).toContain('something to read');
    expect(reviewSentence(['problems', 'needs-summary'])).toContain('left out');
    expect(reviewSentence(['problems', 'needs-summary'])).toContain('summary');
    expect(reviewSentence([])).toBe('');
    expect(reviewSentence(['mystery'])).toBe('');
  });

  it('says what was added, what was already there, and what Undo did', () => {
    expect(addedSentence('Team skills')).toBe('Published in Team skills');
    expect(alreadySentence('Team skills')).toBe('Already in Team skills');
    const base = { registryId: REGISTRY, itemId: ITEM, revision: 5, itemRemoved: false } as const;
    expect(undoneSentence({ ...base, mode: 'retracted' }, 'Team skills')).toBe(
      'Taken back. It was never in Team skills for anyone.',
    );
    expect(undoneSentence({ ...base, mode: 'withdrawn' }, 'Team skills')).toContain('Withdrawn from Team skills.');
  });

  it('has a sentence for every new refusal, and offers Preview again for a moved item', () => {
    const refusal = (code: string) => ownerRefusal(new DaemonCallError(409, code, 'x'));
    expect(refusal('registries_full').sentence).toContain('256');
    expect(refusal('items_full').sentence).toContain('shared items');
    expect(refusal('item_listed').sentence).toBe('That is already in this registry.');
    expect(refusal('current_changed')).toMatchObject({ previewAgain: true });
    expect(refusal('changed_since_preview')).toMatchObject({ previewAgain: true });
    expect(refusal('undo_expired').sentence).toContain('Undo ran out of time');
    expect(refusal('undo_expired').previewAgain).toBe(false);
    expect(refusal('source_ambiguous').sentence).toContain('Pick a registry');
  });
});

describe('shared items', () => {
  it('lists the registries that still list an item live', () => {
    const item = sharedItem({
      registries: [
        { registryId: REGISTRY, state: 'live' },
        { registryId: SECOND, state: 'withdrawn', withdrawnAt: '2026-10-31T09:00:00.000Z' },
      ],
    });
    expect(listedLive(item)).toEqual([REGISTRY]);
  });

  it('matches a row to its item by path, by skill name, or by MCP id', () => {
    const skill = sharedItem();
    const mcp = sharedItem({
      itemId: `itm_${'m'.repeat(22)}`,
      kind: 'mcp',
      name: 'acme-mcp',
      source: { kind: 'mcp', id: 'acme', name: 'acme' },
    });
    const items = [skill, mcp];
    expect(sharedItemFor(items, { kind: 'skill', skill: SKILL })).toBe(skill);
    expect(sharedItemFor(items, { kind: 'skill', skill: 'pdf-tools' })).toBe(skill);
    expect(sharedItemFor(items, { kind: 'skill', skill: '/elsewhere/SKILL.md' })).toBeUndefined();
    expect(sharedItemFor(items, { kind: 'mcp', mcp: 'acme' })).toBe(mcp);
    expect(sharedItemFor(items, { kind: 'mcp', mcp: 'other' })).toBeUndefined();
  });
});
