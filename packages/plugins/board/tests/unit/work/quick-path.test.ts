import { describe, expect, it } from 'bun:test';
import type { PrLink, Task, TaskId } from '../../../contract/index.ts';
import { isQuick, prStillOpen, quickStart } from '../../../daemon/lib/work/quick-path.ts';
import { stagedWork } from '../../../daemon/lib/work/stage-rules.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { triage } from './fixtures.ts';

/** What the untriaged tasks here are a part of: a triaged task at work. */
const PART = { of: 'F9' as TaskId, reads: false };

/** The task nobody triaged: born at triage with a holder and no record. */
const untriaged = (over: Partial<Task> = {}): Task => boardTask({ id: 'F1', assignee: 'helper', ...over });

describe('a task nobody triaged takes the quick path', () => {
  it('should write the smallest true triage and move to work with no spec when a ferret starts on it', () => {
    const started = quickStart(untriaged(), NOW, [], PART);

    expect(started?.from).toBe('triage');
    expect(started?.to).toBe('work');
    expect(started?.lane).toBe('doing');
    expect(started?.reason).toBe('part of &F9, triaged there');
    expect(started?.work.spec).toBeUndefined();
    expect(started?.work.triage).toMatchObject({ size: 'tiny', quick: true, discovery: null });
  });

  it('should leave a task someone triaged alone, and still need its spec to reach work', () => {
    const triaged = untriaged({ work: { kind: 'make', stage: 'triage', triage: triage() } });

    expect(quickStart(triaged, NOW, [], PART)).toBeNull();
    const refused = stagedWork(triaged, { stage: 'work' }, NOW);
    expect(refused.ok).toBe(false);
  });

  it('should let no one but the Board write the quick mark: a person’s triage never carries it', () => {
    const quick = quickStart(untriaged(), NOW, [], PART);
    const task = { ...untriaged(), work: quick?.work as Task['work'] };

    expect(isQuick(task)).toBe(true);
    expect(isQuick(untriaged({ work: { kind: 'make', stage: 'triage', triage: triage() } }))).toBe(false);
  });
});

describe('an open pull request', () => {
  it('should be one that is neither merged nor closed, also while GitHub has not answered for it yet', () => {
    const open = (state: PrLink['state']): boolean => prStillOpen({ state } as PrLink);
    expect([open('open'), open('unknown'), open('merged'), open('closed')]).toEqual([true, true, false, false]);
  });
});
