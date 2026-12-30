import {
  AskIdSchema,
  askReference,
  ItemJoinResultSchema,
  ItemUnjoinResultSchema,
  stripAskReferenceSigil,
} from '../../contract/v2/index.ts';

interface JoinClient {
  call(
    route: string,
    request: {
      readonly params: Readonly<Record<string, string>>;
      readonly body?: unknown;
      readonly headers?: Readonly<Record<string, string>>;
    },
  ): Promise<unknown>;
}

/** The number of an item as it was typed: `A7` or `^A7`. */
function itemId(typed: string | undefined, missing: string): string {
  if (typed === undefined || typed.trim() === '') throw new Error(missing);
  const parsed = AskIdSchema.safeParse(stripAskReferenceSigil(typed.trim()));
  if (!parsed.success)
    throw new Error(
      `"${typed}" is no agenda item: write its number, like A7${/^#?T\d+$/u.test(typed.trim()) ? ' (fy topic merge joins topics)' : ''}`,
    );
  return parsed.data;
}

const names = (ids: readonly string[]): string => ids.map(askReference).join(', ');
const day = (instant: string): string =>
  new Date(instant).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' });

/** What a print of an item says of a join: where it went, or which items it goes together with. */
export const joinWords = (
  id: string,
  read: { readonly joinedInto?: string | undefined; readonly beside?: readonly string[] | undefined },
): readonly string[] => [
  ...(read.joinedInto === undefined
    ? []
    : [
        `${askReference(id)} was joined into ${askReference(read.joinedInto)}: write there. Take it back: fy agenda merge --undo ${id}`,
      ]),
  ...(read.beside === undefined || read.beside.length === 0
    ? []
    : [`${askReference(id)} goes together with ${names(read.beside)}`]),
];

/** `fy agenda merge A7 --into A3 --why "…" [--same]` and `fy agenda merge --undo A7`: the daemon decides who may and what stays open. */
export class JoinItemsController {
  constructor(
    private readonly client: JoinClient,
    private readonly io: { success(message: string): void },
  ) {}

  async #send(route: string, id: string, body: unknown): Promise<unknown> {
    return await this.client.call(route, {
      params: { id },
      body,
      headers: { 'x-fy-request-id': crypto.randomUUID() },
    });
  }

  async merge(
    from: readonly string[],
    into: string | undefined,
    why: string | undefined,
    same: boolean,
  ): Promise<void> {
    const usage = 'name the items and where they go: fy agenda merge A7 --into A3 --why "<reason>"';
    if (from.length === 0) throw new Error(usage);
    const target = itemId(into, usage);
    const done = ItemJoinResultSchema.parse(
      await this.#send('POST /v1/agendas/:id/merge', target, {
        from: from.map(id => itemId(id, usage)),
        ...(why === undefined ? {} : { why }),
        ...(same ? { same } : {}),
      }),
    );
    this.io.success(
      [
        ...(done.joined.length === 0 ? [] : [`${names(done.joined)} joined into ${askReference(done.into)}`]),
        ...(done.open.length === 0 ? [] : [`${names(done.open)} and ${askReference(done.into)} name each other now`]),
        ...(done.joined.length + done.open.length === 0 ? [`nothing to join: ${names(done.already)}`] : []),
        ...done.notes,
        ...[...done.joined, ...done.open].map(
          id => `take it back with: fy agenda merge --undo ${id} (until ${day(done.undoUntil)})`,
        ),
      ].join('\n'),
    );
  }

  /** Says where an item went, under its print; an item that was never joined, and a read that fails, say nothing. */
  async say(id: string): Promise<void> {
    const read = await this.client.call('GET /v1/agendas/:id', { params: { id } }).catch((): undefined => undefined);
    for (const line of joinWords(id, (read ?? {}) as Parameters<typeof joinWords>[1])) this.io.success(line);
  }

  async undo(id: string): Promise<void> {
    const done = ItemUnjoinResultSchema.parse(
      await this.#send('POST /v1/agendas/:id/unmerge', itemId(id, 'name the item: fy agenda merge --undo A7'), {}),
    );
    this.io.success(
      [
        `${askReference(done.item)} stands on its own again, as it was before ${askReference(done.from)}`,
        ...done.notes,
      ].join('\n'),
    );
  }
}
