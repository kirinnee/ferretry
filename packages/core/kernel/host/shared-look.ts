/**
 * One look shared by everybody who asked BEFORE it began. An answer is never older than its question: who asks while a look is
 * running does not get that one (it may have read something before the question) but the next, which begins when it ends, and
 * everybody who asks until then gets the same. So many askers at once cost two looks, not one each. A look that fails fails for
 * those who share it, and the next question looks again. `look` must answer a value nobody changes.
 */
export function sharedLook<T>(look: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | undefined;
  let next: Promise<T> | undefined;
  const begin = (): Promise<T> => {
    next = undefined;
    const mine = look().finally(() => {
      if (running === mine) running = undefined;
    });
    running = mine;
    return mine;
  };
  return () => {
    if (running === undefined) return begin();
    next ??= running.then(begin, begin);
    return next;
  };
}
