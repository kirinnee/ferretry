/** Who a daemon-side send says it is: the flags the send path carries, and the author a queue entry may already name. */
export interface FerretrySpeaker {
  readonly warden?: true | undefined;
  readonly agenda?: true | undefined;
  readonly loops?: true | undefined;
  readonly notice?: true | undefined;
  readonly by?: { readonly kind: string; readonly feature?: string | undefined } | undefined;
}

/**
 * The part of Ferretry speaking, as its sender chip names it: the Warden, Agenda, Loops, or a daemon notice, which is the
 * part its own producer named in `by` (Terminals, the Board…) and otherwise Delivery. `undefined` for a person or a ferret.
 */
export function ferretryAuthor(
  request: FerretrySpeaker,
): { readonly kind: 'ferretry'; readonly feature: string } | undefined {
  const named = request.by?.kind === 'ferretry' ? request.by.feature : undefined;
  const feature =
    request.warden === true
      ? 'Warden'
      : request.agenda === true
        ? 'Agenda'
        : request.loops === true
          ? 'Loops'
          : undefined;
  return feature !== undefined || request.notice === true
    ? { kind: 'ferretry', feature: feature ?? named ?? 'Delivery' }
    : undefined;
}
