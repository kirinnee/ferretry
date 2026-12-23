import type { FerretRole, FerretState, FerretSummary } from './ids.ts';

/**
 * The first line every ferret answer prints (`fy new`, `start`, `status`, `resume`): who it is and where it stands.
 *
 * `<name> (<id>)  <state>  <harness>  [runtime=..]  [login=..]  [pack=..]  [parent=..]  <role>` — parts joined by two
 * spaces, the parts a ferret has not left out. It is owned HERE, with its reader beside it, because two programs must
 * agree on it: the CLI prints it, and the app reads it back out of a transcript to say what a ferret started.
 */
export type FerretHeadlineFacts = Pick<
  FerretSummary,
  'name' | 'id' | 'state' | 'harness' | 'runtime' | 'login' | 'pack' | 'parent' | 'role'
>;

/** The headline of a ferret, as the terminal prints it. */
export function ferretHeadline(view: FerretHeadlineFacts): string {
  return [
    `${view.name} (${view.id})`,
    view.state,
    view.harness,
    view.runtime === undefined ? '' : `runtime=${view.runtime}`,
    view.login === undefined ? '' : `login=${view.login}`,
    view.pack === undefined ? '' : `pack=${view.pack}`,
    view.parent === undefined ? '' : `parent=${view.parent}`,
    view.role,
  ]
    .filter(part => part !== '')
    .join('  ');
}

/** What a printed headline says: the facts it carries, no more. */
export interface ReadFerretHeadline {
  readonly name: string;
  readonly id: string;
  readonly state: FerretState;
  readonly harness: string;
  readonly runtime?: string;
  readonly login?: string;
  readonly pack?: string;
  readonly parent?: string;
  readonly role: FerretRole;
}

const HEADLINE =
  /^(\S.*?) \(([A-Za-z0-9][A-Za-z0-9_-]*)\) {2}(starting|working|idle|stopped) {2}(\S+)((?: {2}(?:runtime|login|pack|parent)=\S+)*) {2}(lead|helper)$/u;

/** A headline's `key=value` parts, in the order they are printed. */
const PARTS = / {2}(runtime|login|pack|parent)=(\S+)/gu;

/** The facts a printed headline carries, or `undefined` for any other line. The inverse of {@link ferretHeadline}. */
export function readFerretHeadline(line: string): ReadFerretHeadline | undefined {
  const match = HEADLINE.exec(line.trimEnd());
  if (match === null) return undefined;
  const [, name, id, state, harness, parts, role] = match;
  const keyed: Partial<Record<'runtime' | 'login' | 'pack' | 'parent', string>> = {};
  for (const part of (parts ?? '').matchAll(PARTS)) keyed[part[1] as keyof typeof keyed] = part[2] as string;
  return {
    name: name as string,
    id: id as string,
    state: state as FerretState,
    harness: harness as string,
    ...keyed,
    role: role as FerretRole,
  };
}
