/**
 * WHAT "NEEDS YOU" HOLDS, COUNTED IN ONE PLACE. Every plugin that can need the person draws its own lines (`HOME_SLOTS.needs`) and
 * says here how many it drew, or that it does not know yet, or that it could not find out. The page then says one true thing: a
 * number, a calm line when every plugin has answered with none, or what could not be checked. It never says "nothing" too early.
 */
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';

/** `undefined`: still reading. A number: that many lines are drawn. `failed`: it could not be read, in the owner's words. */
export type NeedsAnswer = undefined | number | { readonly failed: string };

export interface NeedsTotal {
  readonly count: number;
  /** At least one plugin has not answered yet. */
  readonly reading: boolean;
  /** What could not be checked ("sign-ins"), in the order it was said. */
  readonly failed: readonly string[];
}

type Say = (id: string, answer: NeedsAnswer | null) => void;

const NOTHING: NeedsTotal = { count: 0, reading: false, failed: [] };
const SayContext = createContext<Say | undefined>(undefined);
const TotalContext = createContext<NeedsTotal>(NOTHING);

export function totalOf(answers: ReadonlyMap<string, NeedsAnswer>): NeedsTotal {
  let count = 0;
  let reading = false;
  const failed: string[] = [];
  for (const answer of answers.values()) {
    if (answer === undefined) reading = true;
    else if (typeof answer === 'number') count += answer;
    else failed.push(answer.failed);
  }
  return { count, reading, failed };
}

export function NeedsBoard({ children }: { readonly children: ReactNode }) {
  const [answers, setAnswers] = useState<ReadonlyMap<string, NeedsAnswer>>(() => new Map());
  const say = useMemo<Say>(
    () => (id, answer) =>
      setAnswers(held => {
        const next = new Map(held);
        if (answer === null) next.delete(id);
        else next.set(id, answer);
        return next;
      }),
    [],
  );
  const total = useMemo(() => totalOf(answers), [answers]);
  return (
    <SayContext.Provider value={say}>
      <TotalContext.Provider value={total}>{children}</TotalContext.Provider>
    </SayContext.Provider>
  );
}

/** A plugin's word on its own lines. Outside the page (a suite, another surface) nobody counts and nothing happens. */
export function useNeeds(id: string, answer: NeedsAnswer): void {
  const say = useContext(SayContext);
  const failed = typeof answer === 'object' ? answer.failed : undefined;
  const count = typeof answer === 'number' ? answer : undefined;
  useEffect(() => {
    if (say === undefined) return undefined;
    say(id, failed === undefined ? count : { failed });
    return () => say(id, null);
  }, [say, id, count, failed]);
}

export const useNeedsTotal = (): NeedsTotal => useContext(TotalContext);
