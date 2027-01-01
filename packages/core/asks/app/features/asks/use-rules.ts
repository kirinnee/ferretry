/** One ferret's rules as this page holds them: read at first and again whenever the ferret's asks change, so a rule it wrote down shows without a reload. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AsksChangedV2 } from '../../../contract/v2/index.ts';
import { readRules, type RulesClient, type RulesNow } from './rules-api.ts';

/** `reading` until the first answer; `unread` when no answer ever came (an older computer, a refusal). */
type RulesRead = RulesNow | 'reading' | 'unread';

export function useRules(client: RulesClient, ferret: string) {
  const [read, setRead] = useState<RulesRead>('reading');
  const generation = useRef(0);
  const [turn, setTurn] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `turn` is the person asking again
  useEffect(() => {
    let live = true;
    const ask = (): void => {
      const mine = ++generation.current;
      void readRules(client, ferret).then(next => {
        // A read that fails later keeps the list that stands: the rules did not go away with the line.
        if (live && mine === generation.current) setRead(held => next ?? (typeof held === 'string' ? 'unread' : held));
      });
    };
    ask();
    const stop = client.subscribe(AsksChangedV2, ask);
    return () => {
      live = false;
      stop();
    };
  }, [client, ferret, turn]);
  return {
    read,
    take: useCallback((now: RulesNow) => {
      generation.current += 1;
      setRead(now);
    }, []),
    again: useCallback(() => setTurn(last => last + 1), []),
  };
}
