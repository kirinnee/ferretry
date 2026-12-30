import {
  type AsksApiV2,
  type AskFindQuery,
  type AskFull,
  AskIdSchema,
  AskNotFoundError,
  type AskRow,
  parseFindQuery,
} from '@ferretry/core-asks/contract/v2';
import { INPUT_LIST_WHY, inputListSubject } from '@ferretry/core-asks/contract/v2';
import type { AgendaRow, AskMessagesPage, AskRowsPage, AskTabsPage, AskVersionsPage } from '../../contract/index.ts';

/** The three child pages of one ask. */
export type AskChildName = 'tabs' | 'messages' | 'versions';

/**
 * THE ASK READS THE APP HAS (G1): one Find page, one ask, one child page of an ask: each a pass-through of the v2 port,
 * with one rule of its own. An `input` ask names a secret's target in its words, so a list, a page or a child page never
 * carries them: the fixed sentences stand in (relay-protocol §14), as the roll-up's rows always did. A2 swaps the port's
 * implementation behind these reads; nothing here is a second Find.
 */
export class AskReads {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'child'>,
    /** Says where each open notice stands (`notices.ts`). */
    private readonly place: (rows: readonly AskRow[]) => Promise<readonly AgendaRow[]> = async rows => rows,
  ) {}

  /** One page of summary rows. A query the engine refuses is {@link AskQueryError} (400, the message names the valid values). */
  async find(query: AskFindQuery): Promise<AskRowsPage> {
    parseFindQuery(query);
    const page = await this.asks.find(query);
    return { ...page, rows: await this.place(page.rows.map(coverRow)) } as AskRowsPage;
  }

  /** The full ask, or {@link AskNotFoundError}. */
  async show(ref: string): Promise<AskFull> {
    const id = AskIdSchema.safeParse(ref);
    const found = id.success ? await this.asks.show(id.data) : undefined;
    if (found === undefined) throw new AskNotFoundError(ref);
    return found.type === 'input' ? coverFull(found) : found;
  }

  /** One child page. An `input` ask has none to show. */
  async child(
    ref: string,
    which: AskChildName,
    query: { readonly limit?: number; readonly cursor?: string },
  ): Promise<AskTabsPage | AskMessagesPage | AskVersionsPage> {
    const ask = await this.show(ref);
    if (ask.type === 'input') {
      const empty = await this.asks.child(ask.id, which, { limit: 1 });
      return { ...empty, rows: [], next: null } as AskTabsPage;
    }
    return (await this.asks.child(ask.id, which, query)) as AskTabsPage | AskMessagesPage | AskVersionsPage;
  }
}

/** A row of an `input` ask says only the fixed sentences. */
function coverRow(row: AskRow): AskRow {
  if (row.type !== 'input') return row;
  const { summary: _summary, ...rest } = row;
  return { ...rest, title: inputListSubject(row.title), summary: INPUT_LIST_WHY };
}

/** The full `input` ask: the fixed sentences, nothing else it holds. */
function coverFull(ask: AskFull): AskFull {
  const { recommendation: _r, howToResolve: _h, context: _c, options: _o, answer: _a, summary: _s, ...rest } = ask;
  return { ...rest, title: inputListSubject(ask.title), why: INPUT_LIST_WHY };
}
