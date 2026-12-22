/**
 * Docker's credential helper protocol, spoken by `docker-credential-<client>` (the client binary run under that name, by a
 * link the daemon makes in a private run folder). Pure: the verb, what docker wrote on standard input and what the daemon's
 * socket answered go in; the bytes to print and the exit code come out.
 *
 * Only `get` ever reaches the daemon, and what it prints is exactly what the daemon wrote. `list` answers "none",
 * `store` and `erase` do nothing and print nothing: this helper holds no credential and saves none, so a docker that
 * tries to keep one in it keeps nothing.
 */
export interface HelperAnswer {
  readonly out: string;
  readonly err: string;
  readonly code: number;
}

/** What to send the daemon's socket for this docker request, or the finished answer when nothing needs asking. */
export function helperRequest(verb: string | undefined, stdin: string): { readonly ask: string } | HelperAnswer {
  if (verb === 'list') return { out: '{}\n', err: '', code: 0 };
  if (verb === 'store' || verb === 'erase') return { out: '', err: '', code: 0 };
  if (verb !== 'get') return { out: '', err: 'usage: docker-credential <get|store|erase|list>\n', code: 1 };
  const server = stdin.trim();
  if (server === '' || /\s/u.test(server))
    return { out: '', err: 'a registry address is required on standard input\n', code: 1 };
  return { ask: `get ${server}` };
}

/** The answer to a `get`, from what the daemon wrote back (nothing: it refused or holds no credential). */
export function helperReply(reply: string | undefined): HelperAnswer {
  if (reply === undefined) return { out: '', err: 'the helper channel could not be reached\n', code: 1 };
  if (reply === '') return { out: '', err: 'credentials not found in native keychain\n', code: 1 };
  return { out: reply, err: '', code: 0 };
}
