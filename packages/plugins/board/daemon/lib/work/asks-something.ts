/**
 * WHETHER A FERRET HAS AN OPEN ITEM THAT ASKS THE OWNER SOMETHING, whatever task it names (an item written the agenda's way names none). The nudge
 * for a task that stands still keeps quiet while one is open: the ferret may be waiting for the answer. Its own topics and notices are no question
 * (every item file names a topic the ferret made), an item that only wants to be read is none, a to-do is a Got it underneath but the owner has
 * something to do, and anything that cannot be read counts as a question: a nudge that stays silent costs less than a second question.
 */
export interface AsksSomethingReads {
  find(query: {
    readonly in: string;
    readonly state: string[];
    readonly sort: string;
    readonly limit: number;
  }): Promise<{
    readonly rows: readonly { readonly id: string; readonly raiser?: string; readonly type: string }[];
  }>;
  readAgenda?(id: never): Promise<
    | {
        readonly page?: { readonly type?: string } | undefined;
        readonly agenda: { readonly rounds: readonly { readonly action: { readonly type: string } }[] };
      }
    | undefined
  >;
}

/** The newest items looked at. */
const NEWEST = 50;

export const asksSomething = async (asks: AsksSomethingReads, ferret: string): Promise<boolean> => {
  try {
    const page = await asks.find({ in: `ferret:${ferret}`, state: ['open'], sort: '-at', limit: NEWEST });
    for (const row of page.rows) {
      if (row.raiser !== ferret || row.type === 'topic' || row.type === 'notice') continue;
      const read = await asks.readAgenda?.(row.id as never);
      if (read === undefined || (read.page?.type ?? read.agenda.rounds.at(-1)?.action.type) !== 'got-it') return true;
    }
    return false;
  } catch {
    return true;
  }
};
