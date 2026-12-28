import { describe, expect, test } from 'bun:test';
import { askName, ferretNames, waitLine } from '../../../app/lib/ferrets.ts';
import { ferret } from './support/client.ts';

describe('how the project page names a ferret and says why it waits', () => {
  test('the task big and the call name small; with no task the call name big and nothing under it (the folder is the project own name here); a placeholder is no task', () => {
    expect(ferretNames(ferret('athena', '/work/harbor', { title: 'Port the page', titleSource: 'owner' }))).toEqual({
      title: 'Port the page',
      ferret: 'Athena',
    });
    expect(ferretNames(ferret('athena', '/work/harbor'))).toEqual({ title: 'Athena', ferret: null });
    expect(ferretNames(ferret('athena', '/work/harbor', { title: 'interactive', titleSource: 'auto' }))).toEqual({
      title: 'Athena',
      ferret: null,
    });
  });

  test('"Needs you" names a ferret with no task by its call name, which tells two in one folder apart; a task is enough alone', () => {
    expect(askName(ferret('athena', '/work/harbor'))).toBe('Athena');
    expect(askName(ferret('hayden', '/work/harbor'))).toBe('Hayden');
    expect(askName(ferret('athena', '/work/harbor', { title: 'Port the page', titleSource: 'owner' }))).toBe(
      'Port the page',
    );
  });

  test('a ferret that waits says what for in the machine’s words; a stopped one, or one that does not wait, says nothing', () => {
    expect(
      waitLine(
        ferret('a', '/w', {
          state: 'starting',
          waiting: { condition: 'waits for memory, 2 ahead of it, starts by itself' },
        }),
      ),
    ).toBe('Waits for memory, 2 ahead of it, starts by itself');
    expect(waitLine(ferret('a', '/w', { state: 'starting', waiting: { condition: 'a login' } }))).toBe(
      'Waiting: a login',
    );
    expect(waitLine(ferret('a', '/w', { state: 'stopped', waiting: { condition: 'a login' } }))).toBeNull();
    expect(waitLine(ferret('a', '/w'))).toBeNull();
  });
});
