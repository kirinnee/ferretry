/**
 * Whether what stands in a message box is a COMMAND to the agent's own program and no sentence: `/compact`, `!ls`, `$skill`. A path (`/home/me is full`),
 * a sum (`$5`) and an item's old sign (`!A5`) are words.
 */
export const isCommandWords = (words: string): boolean =>
  /^\s*(?:\/[a-z][\w:.-]*(?=\s|$)|!(?![A-Z]\d+\b)[^\s!?.]|\$[a-z][\w:-]*(?=\s|$))/iu.test(words);
