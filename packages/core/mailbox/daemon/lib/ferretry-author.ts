/** Who a daemon-side send says it is: the flags the send path carries, and the author a queue entry may already name. */
export interface FerretrySpeaker {
  readonly warden?: true | undefined;
  readonly agenda?: true | undefined;
  readonly loops?: true | undefined;
  readonly board?: true | undefined;
  readonly notice?: true | undefined;
  readonly guest?: true | undefined;
  readonly by?:
    | { readonly kind: string; readonly feature?: string | undefined; readonly name?: string | undefined }
    | undefined;
}

/**
 * The part of Ferretry speaking, as its sender chip names it: the Warden, Agenda, Loops, or a daemon notice, which is the
 * part its own producer named in `by` (Terminals, the Board…) and otherwise Delivery. `undefined` for a person or a ferret.
 */
export function ferretryAuthor(
  request: FerretrySpeaker,
): { readonly kind: 'ferretry'; readonly feature: string; readonly name?: string } | undefined {
  if (request.guest === true)
    return {
      kind: 'ferretry',
      feature: 'Guest',
      ...(request.by?.name === undefined ? {} : { name: request.by.name }),
    };
  const named = request.by?.kind === 'ferretry' ? request.by.feature : undefined;
  const feature =
    request.warden === true
      ? 'Warden'
      : request.agenda === true
        ? 'Agenda'
        : request.loops === true
          ? 'Loops'
          : request.board === true
            ? 'Board'
            : undefined;
  return feature !== undefined || request.notice === true
    ? { kind: 'ferretry', feature: feature ?? named ?? 'Delivery' }
    : undefined;
}

/** The flag a queued or retried daemon send carries for the part of Ferretry that named itself in `by`; any other part is a daemon notice. */
export function speakerFlagsOf(
  by: { readonly kind: string; readonly feature?: string | undefined } | undefined,
):
  | { readonly warden: true }
  | { readonly agenda: true }
  | { readonly loops: true }
  | { readonly board: true }
  | { readonly guest: true }
  | { readonly notice: true } {
  const feature = by?.kind === 'ferretry' ? by.feature : undefined;
  return feature === 'Warden'
    ? { warden: true }
    : feature === 'Agenda'
      ? { agenda: true }
      : feature === 'Loops'
        ? { loops: true }
        : feature === 'Board'
          ? { board: true }
          : feature === 'Guest'
            ? { guest: true }
            : { notice: true };
}

/** Whether a send is a daemon's own voice (never the owner's, and so never the owner's lane): every Ferretry part, a notice, a monitor's wake and a guest. */
export const daemonVoice = (request: FerretrySpeaker & { readonly monitor?: true | undefined }): boolean =>
  request.warden === true ||
  request.agenda === true ||
  request.loops === true ||
  request.board === true ||
  request.notice === true ||
  request.guest === true ||
  request.monitor === true;
