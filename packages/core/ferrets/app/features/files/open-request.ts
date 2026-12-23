/**
 * "OPEN THIS FILE IN FILES": how another panel of the same ferret page (the Instructions list) asks the Files panel to open
 * a file, without either holding the other. The Files panel subscribes for ONE ferret on ONE daemon (`scopeKey`) and opens
 * what is asked, once per request; a request with no Files panel mounted is not heard, so nothing opens on a later mount by
 * surprise, EXCEPT the click that is mounting the panel itself (a request of the last few seconds, `FRESH_MS`).
 */
import { useRef, useSyncExternalStore } from 'react';
import type { FerretsFileOpenSelection } from '../../../contract/index.ts';
import type { CodeReferenceOpenRequest } from './files-tab-model.ts';
import { type FilesScope, scopeKey } from './scope.ts';

const latest = new Map<string, CodeReferenceOpenRequest>();
/** When each ferret's newest request was made (ms since the epoch), to tell a click that is still being served from an old one. */
const madeAt = new Map<string, number>();
/**
 * A request made this recently is the click that is bringing the panel on screen: a Files panel that was never shown (a desktop
 * pane tab not yet opened) is only mounted BY that click, so its first render comes after the request. Heard, not dropped. An
 * older one stays unheard: a panel that mounts later, by itself, never opens a file from long ago.
 */
const FRESH_MS = 3_000;
/** The newest request each ferret's Files panel has already served, so a panel that mounts again inside `FRESH_MS` does not serve it twice. */
const handled = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();
let sequence = 0;

/**
 * Asks the Files panel of this ferret to open `path` (relative to the ferret's folder), with `selection` marked when given. The
 * numbers are passed on as they came: the Files panel reads them through `selectionFromReference`, the one place that decides
 * whether a line is one it can draw.
 */
export const requestFileOpen = (
  scope: FilesScope,
  path: string,
  selection?: FerretsFileOpenSelection,
  heading?: string,
): void => {
  const key = scopeKey(scope);
  sequence += 1;
  madeAt.set(key, Date.now());
  latest.set(key, {
    sequence,
    reference: {
      path,
      ...(selection === undefined ? {} : { line: selection.line }),
      ...(selection?.endLine === undefined ? {} : { endLine: selection.endLine }),
      ...(heading === undefined || heading === '' ? {} : { heading }),
    },
  });
  for (const listener of listeners.get(key) ?? []) listener();
};

/** Files has served this request: a panel mounted again within the fresh window must not open it a second time. */
export const markFileOpenHandled = (scope: FilesScope, requestSequence: number): void => {
  const key = scopeKey(scope);
  handled.set(key, Math.max(handled.get(key) ?? 0, requestSequence));
};

/** The newest request for this ferret, or null: handed to `FilesTab` as `requestedReference`. */
export const useFileOpenRequest = (scope: FilesScope | null): CodeReferenceOpenRequest | null => {
  const key = scope === null ? null : scopeKey(scope);
  // What was asked before this panel mounted is not its to open.
  const before = useRef<{ readonly key: string | null; readonly sequence: number } | null>(null);
  if (before.current === null || before.current.key !== key) {
    const asked = key === null ? undefined : latest.get(key);
    const fresh =
      key !== null &&
      asked !== undefined &&
      asked.sequence > (handled.get(key) ?? 0) &&
      Date.now() - (madeAt.get(key) ?? 0) < FRESH_MS;
    before.current = { key, sequence: asked === undefined ? 0 : fresh ? asked.sequence - 1 : asked.sequence };
  }
  const request = useSyncExternalStore(
    notify => {
      if (key === null) return () => undefined;
      const set = listeners.get(key) ?? new Set<() => void>();
      listeners.set(key, set);
      set.add(notify);
      return () => {
        set.delete(notify);
      };
    },
    () => (key === null ? null : (latest.get(key) ?? null)),
    () => null,
  );
  return request !== null && request.sequence > before.current.sequence ? request : null;
};
