/**
 * A LOGIN FILE'S `pool` AS TEXT (pure). The file is the owner's, comments and all, so the key is read and set through the
 * shared configuration-text helpers (`@ferretry/std/yaml`): every other key and every comment stays exactly as written. A
 * `pool` nested under another key (a harness half) is not the login's and is never read or touched.
 */
import { type LoginPool, LoginPoolSchema } from '@ferretry/plugin-logins/contract';
import { readConfigText, setConfigKey } from '@ferretry/std/yaml';

/** The pool the file names; `undefined` when it names none, names a word that is not a pool, or does not read (it then counts as none). */
export function poolOfFile(text: string): LoginPool | undefined {
  const read = readConfigText(text);
  if (!read.ok) return undefined;
  const value = read.read.value;
  const word = typeof value === 'object' && value !== null && 'pool' in value ? value.pool : undefined;
  const parsed = LoginPoolSchema.safeParse(word);
  return parsed.success ? parsed.data : undefined;
}

/** The same text with the pool set: that one line replaced, or one line added at the end. Throws when the text is not a readable mapping. */
export const withPool = (text: string, pool: LoginPool): string => setConfigKey(text, 'pool', pool);
