/** THE TASKS AN OPEN QUESTION NAMES: each stays out of Done, whoever has the next turn; what cannot be read is never "none". */
import { describe, expect, it } from 'bun:test';
import type { TaskId } from '../../../contract/index.ts';
import { askedAbout } from '../../../daemon/job-result-wiring.ts';

const TASK = 'F12' as TaskId;
const over = (links: readonly { readonly task: string; readonly mark: string; readonly from?: string }[]) =>
  askedAbout({
    find: async () => {
      throw new Error('a search by task finds no item that only links it');
    },
    openTaskLinks: async () => ({
      links: links.map((link, at) => ({ ask: `A${String(at + 1)}`, ...link })),
      next: null,
    }),
  } as never);

describe('an open question about a task', () => {
  it.each([
    ['one that waits for him', 'owner'],
    ['one he put on Later', 'owner-later'],
    ['one he wrote back on, where its ferret has the turn', 'lead'],
  ])('is %s', async (_name, mark) => {
    expect([...(await over([{ task: 'F12', mark, from: 'f1' }])())]).toEqual([TASK]);
  });

  it('is also one of the program, with no ferret behind it', async () => {
    expect([...(await over([{ task: 'F12', mark: 'owner' }])())]).toEqual([TASK]);
  });

  it('is none about another task, and none where nothing is open', async () => {
    expect((await over([{ task: 'F1', mark: 'owner', from: 'f1' }])()).has(TASK)).toBe(false);
    expect((await over([])()).size).toBe(0);
  });

  it('is not known where Asks cannot be read: that throws, and is never "none"', async () => {
    const broken = askedAbout({
      find: async () => ({ rows: [] }),
      openTaskLinks: async () => {
        throw new Error('locked');
      },
    } as never);
    await expect(broken()).rejects.toThrow('locked');
  });
});
