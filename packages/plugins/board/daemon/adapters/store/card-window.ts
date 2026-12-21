/** What a task read takes of a card's history. */
export interface Window {
  /** The newest this many structural (non-bulk) events. */
  readonly structural: number;
  /** The newest this many events of any kind. */
  readonly tail: number;
}

/**
 * The events of these cards that a window takes, in one statement: per card, its newest `structural` structural events
 * and its newest `tail` events of any kind (each a bounded index read), joined with `UNION ALL`.
 */
export const windowSql = (count: number, window: Window): string =>
  Array.from({ length: count }, () =>
    [
      ...(window.structural > 0
        ? [
            `SELECT * FROM (SELECT card_id, seq, data FROM card_events WHERE card_id = ? AND bulk = 0 ORDER BY seq DESC LIMIT ${window.structural})`,
          ]
        : []),
      ...(window.tail > 0
        ? [
            `SELECT * FROM (SELECT card_id, seq, data FROM card_events WHERE card_id = ? ORDER BY seq DESC LIMIT ${window.tail})`,
          ]
        : []),
    ].join(' UNION ALL '),
  ).join(' UNION ALL ');
