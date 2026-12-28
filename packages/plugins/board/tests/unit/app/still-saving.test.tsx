/** A save that takes long: the button cannot be pressed twice, and after two seconds it says that it is still at it. Every name is invented. */
import { afterEach, describe, expect, it, jest } from 'bun:test';
import { MACHINE_READ_DEADLINE_MS } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { boardErr, type BoardResult } from '../../../contract/index.ts';
import { BOARD_UNSURE_MESSAGE } from '../../../contract/unsure.ts';
import type { CommentOutcome } from '../../../app/hooks/use-design-comments.ts';
import { STILL_SAVING, STILL_SAVING_MS } from '../../../app/hooks/use-still-saving.ts';
import type { BoardWriteError } from '../../../app/lib/board-client.ts';
import { CommentBox } from '../../../app/views/detail/comment-thread.tsx';
import { ApproveSpec } from '../../../app/views/detail/work-sections.tsx';
import { SILENT_WRITE_MS } from '../../../daemon/adapters/store/lazy-db.ts';

ensureDom();
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});
const pass = async (ms: number): Promise<void> => await interact(async () => void jest.advanceTimersByTime(ms));

describe('a save that takes long', () => {
  it('is told how it ended before the app gives the machine up', () => {
    // The daemon's own time, and the first try of a write that comes when that time is just over.
    expect(SILENT_WRITE_MS + 2_000).toBeLessThan(MACHINE_READ_DEADLINE_MS);
  });

  it('the yes says so after two seconds, takes one press, and then what the machine said', async () => {
    jest.useFakeTimers();
    try {
      const end = Promise.withResolvers<BoardResult<unknown, BoardWriteError>>();
      let presses = 0;
      const approve = () => {
        presses += 1;
        return end.promise;
      };
      view = await mount(<ApproveSpec onApprove={approve} version={2} waits={false} />);
      const root = view.container;
      const button = must(root.querySelector('button'), 'the yes');
      button.getBoundingClientRect = () => new DOMRect(16, 794, 358, 44);
      await interact(() => button.click());
      // The shorter words leave it as wide as it was, or it moves into the row above.
      expect(button.style.minWidth).toBe('358px');
      expect(button.textContent).toContain('Saving…');
      await pass(STILL_SAVING_MS - 1);
      expect(button.textContent).toContain('Saving…');
      await pass(1);
      expect(button.textContent).toContain(STILL_SAVING);
      await interact(() => button.click());
      expect(presses).toBe(1);
      await interact(async () =>
        end.resolve(boardErr({ status: 503, message: BOARD_UNSURE_MESSAGE, boardCode: null })),
      );
      expect(root.querySelector('[role="alert"]')?.textContent).toBe(BOARD_UNSURE_MESSAGE);
      expect(button.textContent).toContain('Approve version 2');
      expect(button.style.minWidth).toBe('');
    } finally {
      jest.useRealTimers();
    }
  });

  it('the box of a comment says so beside the words, and why it was not kept', async () => {
    jest.useFakeTimers();
    try {
      const end = Promise.withResolvers<CommentOutcome>();
      view = await mount(
        <CommentBox
          done="Keep"
          first="water it"
          label="Your comment"
          onClose={() => undefined}
          onSay={() => end.promise}
        />,
      );
      const root = view.container;
      await interact(() => must(root.querySelector<HTMLButtonElement>('button[type="submit"]'), 'Keep').click());
      await pass(STILL_SAVING_MS - 1);
      expect(root.querySelector('[role="status"]')).toBeNull();
      await pass(1);
      expect(root.querySelector('[role="status"]')?.textContent).toBe(STILL_SAVING);
      await interact(async () => end.resolve({ kind: 'failed', why: BOARD_UNSURE_MESSAGE }));
      expect(root.querySelector('[role="status"]')).toBeNull();
      expect(root.querySelector('[role="alert"]')?.textContent).toBe(BOARD_UNSURE_MESSAGE);
      expect(root.querySelector('textarea')?.value).toBe('water it');
    } finally {
      jest.useRealTimers();
    }
  });
});
