import { askReference } from '../../contract/v2/index.ts';

const names = (ids: readonly string[]): string => ids.map(askReference).join(', ');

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

/** Says where an item went, under its print; an item that was never joined, and a read that fails, say nothing. */
export async function sayJoin(
  client: { call(route: string, request: { readonly params: Readonly<Record<string, string>> }): Promise<unknown> },
  say: (line: string) => void,
  id: string,
): Promise<void> {
  const read = await client.call('GET /v1/agendas/:id', { params: { id } }).catch((): undefined => undefined);
  for (const line of joinWords(id, (read ?? {}) as Parameters<typeof joinWords>[1])) say(line);
}
