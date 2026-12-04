const FORMAT = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: 'America/Los_Angeles',
});

/** The Pacific time of an instant, as "3:42 PM" (the owner reads times in PST). */
export const pstClock = (at: number): string => FORMAT.format(new Date(at));

/** The line over an Inbox list drawn from the offline copy. */
export const offlineCopyLine = (savedAt: number): string => `Offline copy, as of ${pstClock(savedAt)}`;
