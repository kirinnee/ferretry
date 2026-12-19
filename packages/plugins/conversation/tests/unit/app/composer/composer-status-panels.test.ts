import { describe, expect, it } from 'bun:test';
import { isEndPanel, isStatusPanel } from '../../../../app/composer/composer-status-panels.ts';

describe('where a composer.tools panel is drawn', () => {
  it('puts Talk beside Send, at the end of the row, and nowhere else', () => {
    expect(isEndPanel({ plugin: 'voice', id: 'voice-mode-button' })).toBe(true);
    expect(isStatusPanel({ plugin: 'voice', id: 'voice-mode-button' })).toBe(false);
  });

  it('leaves attach, the mic and the readouts where they were', () => {
    expect(isEndPanel({ plugin: 'voice', id: 'dictation' })).toBe(false);
    expect(isEndPanel({ plugin: 'conversation', id: 'attachments' })).toBe(false);
    expect(isEndPanel({ plugin: 'usage', id: 'composer-quota' })).toBe(false);
    expect(isStatusPanel({ plugin: 'usage', id: 'composer-quota' })).toBe(true);
  });
});
