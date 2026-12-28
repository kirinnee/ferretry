import { describe, expect, test } from 'bun:test';
import { askName, ferretNames, waitLine } from '../../../app/lib/ferrets.ts';
import { ferret } from './support/client.ts';

describe('how the project page names a ferret and says why it waits', () => {
  test('the task big and the call name small; with no task the folder big; a placeholder is no task', () => {
    expect(ferretNames(ferret('athena', '/work/harbor', { title: 'Port the page', titleSource: 'owner' }))).toEqual({
      title: 'Port the page',
      ferret: 'Athena',
    });
    expect(ferretNames(ferret('athena', '/work/harbor'))).toEqual({ title: 'harbor', ferret: 'Athena' });
    expect(ferretNames(ferret('athena', '/work/harbor', { title: 'interactive', titleSource: 'auto' })).title).toBe(
      'harbor',
    );
  });

  test('"Needs you" tells two ferrets with no task in one folder apart by the call name; a task is enough alone', () => {
    expect(askName(ferret('athena', '/work/harbor'))).toBe('harbor (Athena)');
    expect(askName(ferret('hayden', '/work/harbor'))).toBe('harbor (Hayden)');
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
