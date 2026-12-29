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
