import { isRecord } from './shared/is-record.ts';

/**
 * `ferrets.text-reader`, PROVIDED by Ferrets: the readers of the signs in a text (`:zelda`, `@src/boats.ts:12`, `&F12`, `%terminal:dev`), for a
 * page that is not a ferret's own chat and has no readers of its own (a loop's runs, Warden's report, a file of a project). The caller hands it
 * what it draws and gets it back with the readers around it, so every sign it holds is proved and pressed as in the chat
 * (docs/reference-standard.md §6). `render` takes and returns what a React tree can hold (`unknown` here: a contract holds no framework type).
 */
export const FERRETS_TEXT_READER_HOOK = 'ferrets.text-reader' as const;

export interface FerretsTextReaderProps {
  /** The ferret whose words they are: its files, terminals, pages and skills are proved. None: only what belongs to the whole machine. */
  readonly ferret?: string | undefined;
  readonly children: unknown;
}

export interface FerretsTextReader {
  readonly render: (props: FerretsTextReaderProps) => unknown;
}

export const isFerretsTextReader = (value: unknown): value is FerretsTextReader =>
  isRecord(value) && typeof value.render === 'function';

export default { name: FERRETS_TEXT_READER_HOOK, narrow: isFerretsTextReader } as const;
