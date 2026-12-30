import { describe, it } from 'bun:test';
import should from 'should';
import { guardedWriteArguments } from '../../../../daemon/lib/tmux/write-guard.ts';

const BASE = { panePid: 42, command: 'claude', cursorRow: 3 };
const condition = (extra: Record<string, unknown>): string =>
  guardedWriteArguments('%1', { ...BASE, ...extra }, 'send-keys -t %1 Enter')?.[4] ?? '';

describe('the write guard’s screen conditions', () => {
  it('should ask for plain text with a search and for whole rows with an anchored, escaped expression', () => {
    const built = condition({ onScreen: ['Switch model'], onScreenRows: ['❯ 1. Yes, switch to Sonnet 5.5'] });
    should(built).containEql('#{C:Switch model}');
    should(built).containEql('#{C/r:^[[:space:]│|]*❯ 1\\. Yes#, switch to Sonnet 5\\.5[[:space:]│|]*$}');
  });

  it('should carry the characters of both languages as text, not as syntax', () => {
    should(condition({ onScreenRows: ['a, #{b} (c)'] })).containEql(
      '#{C/r:^[[:space:]│|]*a#, ##\\{b\\#} \\(c\\)[[:space:]│|]*$}',
    );
  });

  it('should refuse to build for a blank row, a row of two lines, a control character or one too long for a dialog row', () => {
    for (const row of ['', '   ', 'a\nb', 'a\u0000b', 'x'.repeat(201)])
      should(guardedWriteArguments('%1', { ...BASE, onScreenRows: [row] }, 'send-keys -t %1 Enter')).equal(undefined);
  });

  it('should ask for how a row begins, with nothing or a gap after it, and refuse the same rows', () => {
    should(condition({ onScreenRowStart: 'ctrl+c again' })).containEql(
      '#{C/r:^[[:space:]│|]*ctrl\\+c again([[:space:]]*|[[:space:]][[:space:]].*)$}',
    );
    should(guardedWriteArguments('%1', { ...BASE, onScreenRowStart: ' ' }, 'send-keys -t %1 Enter')).equal(undefined);
  });

  it('should add nothing for no rows', () => {
    should(condition({ onScreenRows: [] })).not.containEql('C/r');
  });
});
