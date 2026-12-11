/** How long ago an instant was, in the shortest honest words ("now", "5m", "3h", "2d"). A time in the future reads "now". */
export const askAge = (at: string, now: number = Date.now()): string => {
  const then = Date.parse(at);
  if (Number.isNaN(then)) return '';
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
};

/** A moment in Pacific time, the owner's: "3:42 PM". */
export const pacificClock = (at: number | string): string =>
  new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });

/** When a snoozed ask comes back, in Pacific time: "Dec 9, 3:42 PM". */
export const pacificMoment = (at: string): string =>
  new Date(at).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Los_Angeles',
  });
