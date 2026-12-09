/** One request id per DISTINCT body: the same body sent again (a retry) keeps its id, so the daemon answers the first result; a changed body gets a new one (the same id with another body is a conflict). */
import { useRef } from 'react';

export const useRequestId = (body: unknown, mint: () => string = () => crypto.randomUUID()): string => {
  const held = useRef<{ readonly key: string; readonly id: string } | undefined>(undefined);
  const key = JSON.stringify(body) ?? '';
  if (held.current === undefined || held.current.key !== key) held.current = { key, id: mint() };
  return held.current.id;
};
