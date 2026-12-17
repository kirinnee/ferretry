/**
 * The one text rule of everything Asks stores: U+0000 is refused, with a sentence. A NUL cannot be kept faithfully by every tool that
 * touches a database file (a SQL text function stops at it), so no stored text, a topic's or an agenda's or an ask's, may hold one.
 */
export const NO_NUL_MESSAGE = 'text cannot hold a NUL character (U+0000): take it out';

/** Whether `value` holds no NUL character. */
export const noNul = (value: string): boolean => !value.includes('\u0000');
