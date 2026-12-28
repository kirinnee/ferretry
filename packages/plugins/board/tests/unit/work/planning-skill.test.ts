import { describe, expect, test } from 'bun:test';
import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import type { SharedTree } from '@ferretry/kernel/contract';
import { readConfigText } from '@ferretry/std/yaml';
import {
  planningLaunchSource,
  planningParts,
  PLANNING_INSTRUCTION_ID,
  PLANNING_SKILL_WARNING,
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
  test('a folder that cannot be written starts the ferret without the skill and says so in one stable sentence', async () => {
    const warned: string[] = [];
    const source = planningLaunchSource({
      tree: async () => {
        throw new Error('disk full at /home/someone/state/board');
      },
      warn: sentence => warned.push(sentence),
    });
    expect(await source.parts(spec('codex'))).toEqual([]);
    expect(warned).toEqual([`${PLANNING_SKILL_WARNING} (ferret f1)`]);
    expect(warned[0]).not.toContain('disk full');
    expect(warned[0]).not.toContain('/home');
  });
  test('a thrown value that is not an error is said the same way', async () => {
    const warned: string[] = [];
    const source = planningLaunchSource({
      tree: async () => {
        throw 'refused';
      },
      warn: sentence => warned.push(sentence),
    });
    expect(await source.parts(spec('codex'))).toEqual([]);
    expect(warned).toEqual([`${PLANNING_SKILL_WARNING} (ferret f1)`]);
  });
});

describe('the planning skill text', () => {
  const [, front = '', ...rest] = PLANNING_SKILL_TEXT.split('---\n');
  const body = rest.join('---\n');
  test('its frontmatter parses with the repo’s YAML reader: a name and a description that says when to use it', () => {
    const read = readConfigText(front);
    expect(read.ok).toBe(true);
    const fields = (read.ok ? read.read.value : {}) as { name?: string; description?: string };
    expect(fields.name).toBe(PLANNING_SKILL_NAME);
    for (const trigger of ['plan', 'split', 'helpers', 'parallel', 'merge train', 'test strategy'])
      expect(fields.description).toContain(trigger);
    // Not every new wish: a small one would read all of it for nothing.
    expect(fields.description).not.toMatch(/intent|\bask\b/iu);
    // Folded over short lines, so the description is one sentence run together.
    expect(fields.description).not.toContain('\n');
  });
  test('every section header is there, in order', () => {
    const at = PLANNING_SKILL_SECTIONS.map(header => body.indexOf(`\n${header}\n`));
    expect(at.every(index => index > 0)).toBe(true);
    expect(at).toEqual(at.toSorted((left, right) => left - right));
  });
  test(`no line of the whole file is over ${PLANNING_SKILL_MAX_LINE_WORDS} words`, () => {
    const long = PLANNING_SKILL_TEXT.split('\n')
      .map(line => ({ line, words: line.trim().split(/\s+/u).filter(Boolean).length }))
      .filter(entry => entry.words > PLANNING_SKILL_MAX_LINE_WORDS);
    expect(long).toEqual([]);
  });
  test('every numbered section carries a concrete example', () => {
    const sections = body.split(/\n(?=## )/u).filter(section => /^## [0-9]/u.test(section));
    expect(sections).toHaveLength(PLANNING_SKILL_SECTIONS.length);
    // Sections 2 and 6 give theirs inline; the rest open a line with "Example".
    for (const section of sections) expect(section).toMatch(/\bExample\b/u);
  });
  test('it says the same way of work as the start text: triage first, what is unknown is a Discovery task that ends in next tasks', () => {
    for (const word of [
      'A plain question and a tiny job need none of this.',
      'Triage it before you split it.',
      'Something unknown that changes the work is a Discovery task first, never a guess.',
      'A Discovery changes nothing. It ends with an answer and the next tasks, and each of them is triaged too.',
      '`fy task triage <task id>` comes first. `fy task answer <task id>` ends a Discovery and makes the next tasks.',
    ])
      expect(PLANNING_SKILL_TEXT).toContain(word);
    expect(PLANNING_SKILL_TEXT).not.toMatch(/discovery step|scoping|find-out/iu);
  });
  test('it speaks Board’s words and names no project’s own command', () => {
    expect(PLANNING_SKILL_TEXT).not.toMatch(/\b(card|phase)s?\b/iu);
    expect(PLANNING_SKILL_TEXT).not.toMatch(/bunfig|remote\.sh|heavy\.lock/u);
  });
});
