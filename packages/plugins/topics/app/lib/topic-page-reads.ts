/**
 * THE PAGE LAST READ UNDER EACH GROUP OF A TOPIC, per topic and per device (the browser's own storage; nothing goes to the daemon). A press on
 * a group's tab opens the page last read there. A browser that keeps nothing (or a value that is not what was written) simply has no page
 * read yet: the group's own page, or the first below it, opens.
 */
const keyOf = (daemon: string, topic: string): string => `fy.topic.pages-read:${daemon}:${topic}`;

const readAll = (key: string): Record<string, string> => {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(key) ?? '{}');
    if (typeof parsed !== 'object' || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  } catch {
    return {};
  }
};

export interface PagesRead {
  /** The id of the page last read under the group of this name (case aside), or undefined. */
  readonly get: (group: string) => string | undefined;
  readonly set: (group: string, page: string) => void;
}

/** The reads of one topic on this device, kept in memory and written through. */
export const pagesReadOf = (daemon: string, topic: string): PagesRead => {
  const key = keyOf(daemon, topic);
  const held = readAll(key);
  return {
    get: group => held[group.toLowerCase()],
    set: (group, page) => {
      held[group.toLowerCase()] = page;
      try {
        globalThis.localStorage?.setItem(key, JSON.stringify(held));
      } catch {
        // A full or refused store: the read is kept in memory for this visit.
      }
    },
  };
};
