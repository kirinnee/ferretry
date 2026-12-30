import { describe, expect, it } from 'bun:test';
import { taskNumberFacts } from '../../../app/lib/number-facts.ts';

describe('what the small card on a task’s number says', () => {
  it('says where it stands in the page’s own lane word, and whether the board asks the owner', () => {
    expect(taskNumberFacts({ badges: ['needs-you'] }, 'Doing')).toEqual({ stands: 'Doing', needsYou: true });
    expect(taskNumberFacts({ badges: ['blocked'] }, 'Doing')).toEqual({ stands: 'Doing', needsYou: false });
  });

  it('asks the owner on a done task too, while a question on it is open: the daemon says when', () => {
    expect(taskNumberFacts({ badges: ['needs-you'] }, 'Done')).toEqual({ stands: 'Done', needsYou: true });
    expect(taskNumberFacts({ badges: [] }, 'Done')).toEqual({ stands: 'Done', needsYou: false });
  });

  it('leaves where it stands out when the page names no lane', () => {
    expect(taskNumberFacts({}, undefined)).toEqual({ needsYou: false });
    expect(taskNumberFacts({ badges: [] }, '')).toEqual({ needsYou: false });
  });

  it('shows a private task’s number only', () => {
    expect(taskNumberFacts({ badges: [], visibility: 'private' }, 'Doing')).toEqual({
      stands: 'Doing',
      needsYou: false,
      isPrivate: true,
    });
  });
});
