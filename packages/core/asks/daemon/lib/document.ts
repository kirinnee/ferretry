import {
  type AskDocument,
  type AskDocumentRead,
  AskRefusedError,
  documentWords,
  etagOf,
  type RaiseParsed,
} from '../../contract/v2/index.ts';
import { MAX_AGENDA_TABS, MAX_AGENDA_TABS_LENGTH } from '../../contract/snapshot/agenda.ts';
import { decodeTabParts, TAB_CHUNK_BYTES } from '../find/plans.ts';
import type { AsksStorePort } from './store/ports.ts';
import { type Plan, planAskRow, planTabHeads, planTabPart } from './store/queries.ts';
import { type AskDb, idText } from './store/rows.ts';

/** The most tabs and characters a stored ask holds (what a raise and a patch accept): one read has a part for each. */
const READ_TABS = MAX_AGENDA_TABS;
/** A body is read as BYTES (four a character at most): see `planTabPart`. */
const PARTS_PER_TAB = Math.ceil((MAX_AGENDA_TABS_LENGTH * 4) / TAB_CHUNK_BYTES);

/**
 * The ask as the one document a person edits (`show --yaml`): the store's own words, nothing derived. The row and every tab come from
 * ONE read transaction on the worker (the tabs a fixed number of parts, as many as a tab may hold), so the etag, the words and the
 * tabs are one moment, never a row of one version and tabs of another. `undefined` when there is no such ask. `extra` are further
 * read plans of the SAME transaction (a topic's agenda pages): their rows come back in `extra`, from the same moment.
 */
export async function readDocument(
  store: Pick<AsksStorePort, 'together'>,
  id: number,
  extra: readonly Plan[] = [],
): Promise<
  { readonly row: AskDb; readonly read: AskDocumentRead; readonly extra: readonly (readonly unknown[])[] } | undefined
> {
  const plans = [
    planAskRow(id),
    planTabHeads(id, READ_TABS + 1),
    ...Array.from({ length: READ_TABS }, (_, at) =>
      Array.from({ length: PARTS_PER_TAB }, (_, part) =>
        planTabPart(id, at, part * TAB_CHUNK_BYTES + 1, TAB_CHUNK_BYTES),
      ),
    ).flat(),
    ...extra,
  ];
  const [rows, heads, ...parts] = (await store.together(plans)) as [
    readonly AskDb[],
    readonly { tab: string; len: number }[],
    ...(readonly { part: string }[])[],
  ];
  const row = rows[0];
  if (row === undefined) return undefined;
  if (heads.length > READ_TABS || heads.some(head => head.len > PARTS_PER_TAB * TAB_CHUNK_BYTES))
    throw new AskRefusedError(`${idText(id)} holds more tabs than one read carries`, 'invalid');
  const tabs = heads.map((head, at) => ({
    name: head.tab,
    body: decodeTabParts(parts.slice(at * PARTS_PER_TAB, (at + 1) * PARTS_PER_TAB).map(part => part[0]?.part ?? '')),
  }));
  const etag = etagOf(idText(row.id), row.version);
  const document: AskDocument = {
    etag,
    kind: row.kind,
    title: row.title,
    why: row.why,
    ...(row.recommendation === null ? {} : { recommendation: row.recommendation }),
    ...(row.how_to_resolve === null ? {} : { howToResolve: row.how_to_resolve }),
    ...(row.context === null ? {} : { context: row.context }),
    ...(row.options_json === null ? {} : { options: JSON.parse(row.options_json) as AskDocument['options'] }),
    ...(row.fields_json === null ? {} : { fields: JSON.parse(row.fields_json) as AskDocument['fields'] }),
    tabs,
  };
  return { row, read: { document, etag }, extra: parts.slice(READ_TABS * PARTS_PER_TAB) };
}

/**
 * The words a patch would write, validated by the one schema every ask is (so a document can hold nothing a raise cannot). The
 * kind, the subject and who raised it are the ask's own and never come from the file: a different `kind` is refused.
 */
export function patchedWords(row: AskDb, document: AskDocument): RaiseParsed {
  if (document.kind !== row.kind)
    throw new AskRefusedError(
      `the kind of an item cannot change (it is ${row.kind}, the file says ${document.kind})`,
      'invalid',
    );
  return documentWords(document, {
    about: { kind: row.about_kind, ...(row.about_ref === null ? {} : { ref: row.about_ref }) } as never,
    urgency: row.urgency,
    ...(row.from_ferret === null ? {} : { from: row.from_ferret }),
    raisedBy: row.raised_by,
  });
}
