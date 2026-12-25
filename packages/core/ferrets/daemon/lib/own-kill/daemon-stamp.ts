/**
 * This daemon's pid and its start time, from the one line of `/proc/self/stat` the kernel's host facts read: `pid (name) state
 * ppid …`, with the start time as field 22. The name may hold spaces and `)`, so the fields are counted after the LAST `)`.
 * Written into our `pkill` so it can spare THIS home's daemon by number AND start time. `undefined` where the line cannot be
 * read as that (not Linux): the script then spares nothing by number, and a machine with no slice has nothing for it to act on.
 */
export function parseDaemonStamp(line: string): { readonly pid: number; readonly start: string } | undefined {
  const close = line.lastIndexOf(')');
  const pid = /^\s*([0-9]+) /u.exec(line)?.[1];
  const start = line
    .slice(close + 2)
    .trim()
    .split(/\s+/u)[19];
  if (close < 0 || pid === undefined || start === undefined || !/^[0-9]+$/u.test(start)) return undefined;
  return { pid: Number(pid), start };
}
