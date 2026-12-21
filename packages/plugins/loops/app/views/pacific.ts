/** An instant in Pacific time, in the words the topic page uses: "Dec 18, 11:02 AM". */
export const pacific = (instant: string): string =>
  new Date(instant).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Los_Angeles',
  });
