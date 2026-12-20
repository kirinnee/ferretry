import { describe, expect, test } from 'bun:test';
import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import type { SharedTree } from '@ferretry/kernel/contract';
import {
  planningLaunchSource,
  planningParts,
  PLANNING_INSTRUCTION_ID,
} from '../../../daemon/lib/work/planning-skill/parts.ts';
import {
  PLANNING_SKILL_INSTRUCTION,
  PLANNING_SKILL_MAX_LINE_WORDS,
  PLANNING_SKILL_NAME,
  PLANNING_SKILL_SECTIONS,
  PLANNING_SKILL_TEXT,
} from '../../../daemon/lib/work/planning-skill/text.ts';

const TREE = { shared: 'ferretry-planning' } as unknown as SharedTree;
const spec = (harness: string) =>
  ({ ferret: 'f1', harness }) as unknown as Parameters<ReturnType<typeof planningLaunchSource>['parts']>[0];

describe('the planning skill parts', () => {
  for (const harness of ['claude-code', 'codex']) {
    test(`${harness} gets the skill with its folder and the one instruction line`, () => {
      expect(planningParts(harness, TREE)).toEqual([
        { kind: 'skill', name: 'ferretry-planning', tree: TREE },
        { kind: 'instruction', id: PLANNING_INSTRUCTION_ID, text: PLANNING_SKILL_INSTRUCTION },
      ]);
    });
  }
  test('a harness the family table does not record gets neither part', () => {
    expect(planningParts('unknown-harness', TREE)).toEqual([]);
  });
  test('a launch with no folder to share gets neither part: no line points at a skill that is not there', () => {
    expect(planningParts('codex', undefined)).toEqual([]);
  });
  test('the instruction names the skill', () => {
    expect(PLANNING_SKILL_INSTRUCTION).toContain(PLANNING_SKILL_NAME);
  });
});

describe('the planning skill source', () => {
  test('it asks for the folder once per launch and answers the parts', async () => {
    let asked = 0;
    const source = planningLaunchSource({
      tree: async () => {
        asked += 1;
        return TREE;
      },
      warn: () => undefined,
    });
    const parts: readonly LaunchPart[] = await source.parts(spec('claude-code'));
    expect(parts.map(part => part.kind)).toEqual(['skill', 'instruction']);
    expect(asked).toBe(1);
  });
  test('an unrecorded harness never asks for the folder', async () => {
    let asked = 0;
    const source = planningLaunchSource({
      tree: async () => {
        asked += 1;
        return TREE;
      },
      warn: () => undefined,
    });
    expect(await source.parts(spec('unknown-harness'))).toEqual([]);
    expect(asked).toBe(0);
  });
  test('a folder that cannot be written starts the ferret without the skill and says so, with no path', async () => {
    const warned: string[] = [];
    const source = planningLaunchSource({
      tree: async () => {
        throw new Error('disk full');
      },
      warn: sentence => warned.push(sentence),
    });
    expect(await source.parts(spec('codex'))).toEqual([]);
    expect(warned).toEqual(['Board: ferret f1 started without the planning skill (disk full)']);
  });
  test('a thrown value that is not an error is still said in words', async () => {
    const warned: string[] = [];
    const source = planningLaunchSource({
      tree: async () => {
        throw 'refused';
      },
      warn: sentence => warned.push(sentence),
    });
    expect(await source.parts(spec('codex'))).toEqual([]);
    expect(warned[0]).toContain('(refused)');
  });
});

describe('the planning skill text', () => {
  const [, front = '', ...rest] = PLANNING_SKILL_TEXT.split('---\n');
  const body = rest.join('---\n');
  test('its frontmatter parses: a name and a description that says when to use it', () => {
    const fields = Object.fromEntries(
      front
        .trim()
        .split('\n')
        .map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]),
    );
    expect(fields.name).toBe(PLANNING_SKILL_NAME);
    for (const trigger of ['plan', 'split', 'helpers', 'intent', 'parallel', 'merge train', 'test strategy'])
      expect(fields.description).toContain(trigger);
  });
  test('every section header is there, in order', () => {
    const at = PLANNING_SKILL_SECTIONS.map(header => body.indexOf(`\n${header}\n`));
    expect(at.every(index => index > 0)).toBe(true);
    expect(at).toEqual(at.toSorted((left, right) => left - right));
  });
  test(`no line of the body is over ${PLANNING_SKILL_MAX_LINE_WORDS} words`, () => {
    const long = body
      .split('\n')
      .map(line => ({ line, words: line.trim().split(/\s+/u).filter(Boolean).length }))
      .filter(entry => entry.words > PLANNING_SKILL_MAX_LINE_WORDS);
    expect(long).toEqual([]);
  });
  test('it speaks Board’s words and names no project’s own command', () => {
    expect(PLANNING_SKILL_TEXT).not.toMatch(/\b(card|phase)s?\b/iu);
    expect(PLANNING_SKILL_TEXT).not.toMatch(/bunfig|remote\.sh|heavy\.lock/u);
  });
});
