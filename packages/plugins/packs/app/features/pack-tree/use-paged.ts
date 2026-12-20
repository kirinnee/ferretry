/** A long list shown a page at a time: `shown` grows by one page per `more()`, and resets when the list's identity changes. */
import { useEffect, useState } from 'react';
import { LIST_PAGE } from '../../lib/pack-model.ts';

export function usePaged(total: number, identity: string): { readonly shown: number; readonly more: () => void } {
  const [shown, setShown] = useState(LIST_PAGE);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different list starts from its first page again
  useEffect(() => setShown(LIST_PAGE), [identity]);
  return { shown: Math.min(shown, total), more: () => setShown(current => current + LIST_PAGE) };
}
