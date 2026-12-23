import { expect, test } from 'bun:test';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { limitTitle, noticeWords } from '../../daemon/lib/notice-words.ts';

const BODY = [
  'To carry on now, start the same work on another login, such as claude-second-account-with-a-long-name, or raise the limit of this login, or wait for it to reset. It resets Thu, Dec 24, 10:00 AM PST.',
  'Login "claude-default" spent $50.00 today on this machine, past its $40.00 hard limit.',
  'Or wait for the reset and resume them with `fy resume <id>`.',
].join('\n');

test('the first line of the body is the why, cut at a word; every other line is a point of the details', () => {
  const words = noticeWords(BODY);
  expect(words.why.length).toBeLessThanOrEqual(160);
  expect(words.why.endsWith('…')).toBe(true);
  // The line that had to be cut is kept whole as the first point, and the rest follow in order.
  expect(words.context?.split('\n')[0]).toStartWith('To carry on now');
  expect(words.context).toContain('`fy resume <id>`');
  checkNoticeWords({ title: 'claude-default hit its $40 limit', ...words });
});

test('a body of one short line has no details, and a body of one long word is cut where it stands, never dropped', () => {
  expect(noticeWords('Nothing to do.')).toEqual({ why: 'Nothing to do.' });
  expect(noticeWords('x'.repeat(400)).why.length).toBeLessThanOrEqual(160);
});

test('a title that fits stays; the longest login name is cut and the title still says what happened', () => {
<<<<<<< HEAD
  expect(limitTitle('work hit its $60.00 daily spend limit', 'work', 'daily')).toBe(
    'work hit its $60.00 daily spend limit',
  );
=======
  expect(limitTitle('work hit its $60.00 daily spend limit', 'work', 'daily')).toBe('work hit its $60.00 daily spend limit');
>>>>>>> origin/fix/notice-words-A4
  for (const period of ['daily', 'weekly'] as const) {
    const login = 'a-login-with-a-very-long-name-'.padEnd(64, 'x');
    const title = limitTitle(`${login} hit its $60.00 ${period} spend limit`, login, period);
    expect(title).toEndWith(` hit its ${period} spend limit`);
    checkNoticeWords({ title, ...noticeWords(BODY) });
  }
});
