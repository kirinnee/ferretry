import { useCallback, useState } from 'react';

/** The project whose list was opened, beside the router's own fields in this history entry's state. */
const FIELD = 'fyOverviewAll';

const entryFields = (): Record<string, unknown> => {
  const state: unknown = globalThis.history?.state;
  return typeof state === 'object' && state !== null ? { ...(state as Record<string, unknown>) } : {};
};

/**
 * WHETHER THE PERSON OPENED THE WHOLE LIST ("All 100"), kept with the history entry it was opened on. A press on a repository leaves the
 * page; Back and a reload draw the list as long as it was, so the place the shell puts back is still there. A list drawn short again held
 * no such place: the page stood at its top, or moved by itself seconds later. A new visit is another entry, and starts short.
 */
export const useOpenedList = (project: string): readonly [opened: boolean, open: () => void] => {
  const [opened, setOpened] = useState(() => entryFields()[FIELD] === project);
  const open = useCallback(() => {
    setOpened(true);
    globalThis.history.replaceState({ ...entryFields(), [FIELD]: project }, '');
  }, [project]);
  return [opened, open];
};
