/** What a ferret reads about the pull requests that wait for it: one message for all of them, and the two ways to answer. */
import type { PullNotice } from '../../../contract/index.ts';

/** How many notices one message names. */
export const NAMED_AT_ONCE = 10;

const numbers = (notices: readonly PullNotice[]): string => notices.map(each => String(each.n)).join(' ');

export const noticeMessage = (notices: readonly PullNotice[], bin: string): string => {
  const named = notices.slice(0, NAMED_AT_ONCE);
  const hidden = notices.length - named.length;
  const isNews = notices.every(each => each.once === true);
  return [
    isNews ? 'News about pull requests:' : 'Pull requests that wait for you:',
    ...named.map(each => `- ${String(each.n)}: ${each.pull}: ${each.line} ${each.url}`),
    ...(hidden > 0 ? [`…and ${String(hidden)} more: \`${bin} notice ls\`.`] : []),
    isNews
      ? `Say that you have read it: \`${bin} notice take ${numbers(named)}\`.`
      : `Say that you have it: \`${bin} notice take ${numbers(named)}\`, and do it: once it is done, the notice ends by itself. To wait on purpose: \`${bin} notice wait ${String(named[0]?.n ?? 1)} --until 2h --why "..."\`.`,
  ].join('\n');
};
