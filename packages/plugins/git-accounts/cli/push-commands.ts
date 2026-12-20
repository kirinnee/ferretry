/**
 * The refs a `git push` is about to change, read from what git sends FIRST (the command list of `git-receive-pack`), so
 * the SSH helper can refuse a push to the default branch before a single command reaches GitHub.
 *
 * What git sends, in order, after the server's advertisement: pkt-lines (4 hex digits of length, counting themselves, then
 * the payload), each either `shallow <oid>` (a push from a shallow clone) or a command `<old-oid> <new-oid> <refname>`
 * (the first one carries `NUL <capabilities>` after the name), ended by a flush `0000`. The pack follows. Nothing here
 * reads past that flush, and nothing is ever guessed: a line this does not understand is a refusal, never a pass.
 */

/** The most bytes read while looking for the command list: a push of thousands of refs is still far below it. */
export const MAX_COMMAND_BYTES = 1024 * 1024;

export type PushScan =
  /** The list is not complete yet: read more. */
  | { readonly kind: 'more' }
  /** The list is complete and names none of the protected refs: send these `bytes` (the list through its flush), then the rest. */
  | { readonly kind: 'clear'; readonly bytes: number }
  /** The list names a protected ref (`change`), or could not be read (`change` absent): nothing is sent. */
  | { readonly kind: 'refused'; readonly change?: RefChange };

/** One command of a push: which ref, and the commits it moves between. */
export interface RefChange {
  readonly ref: string;
  readonly from: string;
  readonly to: string;
}

const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const decoder = new TextDecoder('utf-8', { fatal: false });

/** The change a command line makes, or `undefined` when the line is not a command (`shallow`) or cannot be read (`null`). */
function refOf(payload: string): RefChange | undefined | null {
  if (payload.startsWith('shallow ') && OID.test(payload.slice(8).replace(/\n$/u, ''))) return undefined;
  const line = payload.split('\0', 1)[0]?.replace(/\n$/u, '') ?? '';
  const parts = line.split(' ');
  const [oldOid, newOid, ...name] = parts;
  if (oldOid === undefined || newOid === undefined || !OID.test(oldOid) || !OID.test(newOid) || name.length === 0)
    return null;
  // A ref name never holds a space, so more than one word is not a command this knows.
  return name.length === 1 ? { ref: name[0] as string, from: oldOid, to: newOid } : null;
}

/** Looks at the first `bytes` git has sent. Pure: call it again with more bytes until it stops saying `more`. */
export function scanPushCommands(bytes: Uint8Array, protect: ReadonlySet<string>): PushScan {
  const incomplete = (): PushScan => (bytes.length >= MAX_COMMAND_BYTES ? { kind: 'refused' } : { kind: 'more' });
  let at = 0;
  for (;;) {
    if (at + 4 > bytes.length) return incomplete();
    const head = decoder.decode(bytes.subarray(at, at + 4));
    if (!/^[0-9a-f]{4}$/u.test(head)) return { kind: 'refused' };
    const length = Number.parseInt(head, 16);
    if (length === 0) return { kind: 'clear', bytes: at + 4 };
    // 1 (delimiter) and 2 (response end) are not part of a command list; a line shorter than its own header cannot be.
    if (length < 4) return { kind: 'refused' };
    if (at + length > bytes.length) return incomplete();
    const payload = decoder.decode(bytes.subarray(at + 4, at + length));
    at += length;
    // A signed push carries its commands inside a certificate this does not parse: refuse it rather than pass it unread.
    if (payload.startsWith('push-cert')) return { kind: 'refused' };
    const change = refOf(payload);
    if (change === null) return { kind: 'refused' };
    if (change !== undefined && protect.has(change.ref)) return { kind: 'refused', change };
  }
}
