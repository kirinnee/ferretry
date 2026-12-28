/**
 * A SAVE THAT TAKES LONG. The daemon tries a write again for up to 15 s while its database does not answer; after two seconds the person is told that it
 * is still being saved, so nobody looks at a button that seems dead.
 */
import { useEffect, useState } from 'react';

export const STILL_SAVING = 'Still saving…';
export const STILL_SAVING_MS = 2_000;

/** Whether `saving` has lasted longer than a person takes for normal. */
export const useStillSaving = (saving: boolean): boolean => {
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!saving) return;
    const timer = setTimeout(() => setLong(true), STILL_SAVING_MS);
    return () => {
      clearTimeout(timer);
      setLong(false);
    };
  }, [saving]);
  return saving && long;
};
