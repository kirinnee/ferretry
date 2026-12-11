import {
  type AskDocument,
  type AskDocumentRead,
  AskRefusedError,
  documentWords,
  etagOf,
  type RaiseParsed,
} from '../../contract/v2/index.ts';
import { planTabChunk, planTabFrom, TAB_CHUNK_CHARS } from '../find/plans.ts';
import type { AsksStorePort } from './store/ports.ts';
import { type AskDb, idText } from './store/rows.ts';

/** The tabs of one ask, in order, with their RAW bodies (what the ferret wrote, never masked: only the raiser and the owner read this). */
async function tabsOf(store: Pick<AsksStorePort, 'one'>, id: number): Promise<AskDocument['tabs']> {
  const tabs: { name: string; body: string }[] = [];
  for (let ord = 0; ; ) {
    const head = await store.one<{ tab: string; ord: number; len: number }>(planTabFrom(id, ord));
    if (head === undefined) return tabs;
    let body = '';
    for (let from = 1; from <= head.len; from += TAB_CHUNK_CHARS)
      body += (await store.one<{ part: string }>(planTabChunk(id, head.ord, from, TAB_CHUNK_CHARS)))?.part ?? '';
    tabs.push({ name: head.tab, body });
    ord = head.ord + 1;
  }
}

/** The ask as the one document a person edits (`show --yaml`): the store's own words, nothing derived. */
export async function readDocument(store: Pick<AsksStorePort, 'one'>, row: AskDb): Promise<AskDocumentRead> {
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
    urgency: row.urgency,
    tabs: await tabsOf(store, row.id),
  };
  return { document, etag };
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
    about:
      row.about_kind === 'machine'
        ? { kind: 'machine' }
        : ({ kind: row.about_kind, ref: row.about_ref ?? '' } as never),
    ...(row.from_ferret === null ? {} : { from: row.from_ferret }),
    raisedBy: row.raised_by,
  });
}
