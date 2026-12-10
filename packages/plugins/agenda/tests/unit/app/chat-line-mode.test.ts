import { describe, expect, it } from 'bun:test';
import { ChatLineMode, chatLineMode } from '../../../app/lib/chat-line-mode.ts';

describe('whether a chat draws the agenda line', () => {
  it('takes a ferret nothing has reported on as showing it, and tells listeners only when that changes', () => {
    const mode = new ChatLineMode();
    let heard = 0;
    const stop = mode.subscribe(() => (heard += 1));
    expect(mode.shown('d', 'f')).toBe(true);
    mode.report('d', 'f', true);
    expect(heard).toBe(0);
    mode.report('d', 'f', false);
    expect(mode.shown('d', 'f')).toBe(false);
    expect(mode.shown('d', 'other')).toBe(true);
    expect(mode.shown('e', 'f')).toBe(true);
    mode.report('d', 'f', false);
    expect(heard).toBe(1);
    mode.forget('d', 'f');
    expect(mode.shown('d', 'f')).toBe(true);
    expect(heard).toBe(2);
    stop();
    mode.report('d', 'f', false);
    expect(heard).toBe(2);
  });

  it('is one per device', () => {
    expect(chatLineMode).toBeInstanceOf(ChatLineMode);
  });
});
