import { fewAtOnce } from '@ferretry/app/ui';
import type { ContentOf } from './use-pull-content.ts';

/** Reads of GitHub under way at once, over every pull request on the page. */
const turn = fewAtOnce(3);
/** How many answers are held for the next time their file is drawn. A picture may be 5 MB, so only the last few. */
const HELD = 12;

/** The same reads, but few at once, and one file of one side only once: GitHub counts each. One that failed is asked again. */
export function readOnce(read: ContentOf): ContentOf {
  const held = new Map<string, ReturnType<ContentOf>>();
  return async (side, path) => {
    const key = `${side}:${path}`;
    const known = held.get(key);
    if (known !== undefined) return await known;
    const asked = turn(async () => await read(side, path));
    held.set(key, asked);
    for (const oldest of held.keys()) {
      if (held.size <= HELD) break;
      held.delete(oldest);
    }
    asked.catch(() => {
      if (held.get(key) === asked) held.delete(key);
    });
    return await asked;
  };
}
