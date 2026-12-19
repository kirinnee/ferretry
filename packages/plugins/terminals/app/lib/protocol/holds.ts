/**
 * The app's copy of the one wire shape it reads from a route another half serves (today's `protocol/src/lib`): which
 * part of a ferret's pane a snapshot reads (Ferrets' snapshot route). It is not in a frozen contract yet. It is a type
 * only: the app never parses the value, so there is no runtime schema here to cover.
 */
export type SnapshotScope = 'history' | 'screen';
