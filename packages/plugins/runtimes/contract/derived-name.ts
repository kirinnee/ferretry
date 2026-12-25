/**
 * THE NAME OF THE RUNTIME FERRETRY MAKES FOR A LOGIN that has none of its own: the login's id, or, when something else holds that
 * name, the id with a suffix made from the id alone. Pure, so everybody who must know which login a runtime's name belongs to can
 * tell without asking which runtimes are made at this moment: the daemon that makes them, and the judge of a runtime's first file.
 */

/** The longest a runtime name may be (`RuntimeNameSchema`). */
export const MAX_RUNTIME_NAME = 64;

/** Five lowercase base-36 characters from a 32-bit FNV-1a of `text`: short, stable, and the same on every machine. */
export function stableSuffix(text: string): string {
  let hash = 0x811c9dc5;
  for (const char of text) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(5, '0').slice(-5);
}

/** The name a login's runtime gets when its own id is taken. */
export const suffixedRuntimeName = (login: string): string =>
  `${login.slice(0, MAX_RUNTIME_NAME - 6)}-${stableSuffix(login)}`;

/**
 * The login whose own runtime has this name, or `undefined` when the name belongs to none. A login's id comes before another's
 * suffixed name, as when they are made. Whether that login has such a runtime NOW is not asked, on purpose: one that needs signing
 * in, or whose tool is not installed, has none for the moment, and its name must not become another login's in that moment.
 */
export const loginOfRuntimeName = (name: string, logins: readonly string[]): string | undefined =>
  logins.includes(name) ? name : logins.find(login => suffixedRuntimeName(login) === name);
