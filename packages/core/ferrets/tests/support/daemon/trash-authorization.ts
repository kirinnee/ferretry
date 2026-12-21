import type { TrashAuthorization } from '../../../contract/index.ts';

/** A caller's two answers from one scripted question: `authorized` repeats what the last `confirm` heard. */
export const answering = (ask: () => Promise<boolean>): TrashAuthorization => {
  let last = false;
  return {
    confirm: async () => {
      last = false;
      const answer = await ask();
      last = answer;
      return answer;
    },
    authorized: () => last,
  };
};

/** A permission held in memory: both answers read it, so a change is seen by the next synchronous look. */
export const saying = (say: () => boolean): TrashAuthorization => ({ confirm: async () => say(), authorized: say });
