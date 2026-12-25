import type { z } from 'zod';

/** Which fields of a told fact the board could not read, for a sentence a person reads: the schema's own message (a pattern, a code) is never shown. */
export const unreadFields = (error: z.ZodError): string => {
  const names = new Set(error.issues.map(issue => issue.path.join('.')).filter(name => name !== ''));
  return names.size === 0 ? 'its shape is not known' : `it does not know this ${[...names].slice(0, 5).join(', ')}`;
};
