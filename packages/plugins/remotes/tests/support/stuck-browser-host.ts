/**
 * A disposable stand-in for a browser host that is stuck in its startup: it has started a Chrome-like process in a group of its
 * own, told its worker about it on the descriptor the worker gave it, and then ignores a polite stop. Only the worker's SIGKILL
 * ends it, and only the worker's sweep can end the Chrome it left. The Chrome's pid goes to the file named by the first argument.
 */
import { spawn } from 'node:child_process';
import { writeFileSync, writeSync } from 'node:fs';

process.on('SIGTERM', () => undefined);
const pidFile = process.argv[2];
if (pidFile === undefined) throw new Error('a pid file is required');
const chrome = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], {
  detached: true,
  stdio: 'ignore',
});
const fd = Number(process.env.FYW_GROUPS_FD);
if (Number.isInteger(fd)) {
  // What the worker must ignore: noise, ids that would reach everything or itself, and a retraction of a group never named.
  writeSync(fd, `noise\n+0\n+1\n+${process.ppid}\n-4194000\n`);
  // A record split across two writes is still one record.
  const named = `+${chrome.pid}`;
  writeSync(fd, named.slice(0, 2));
  writeSync(fd, `${named.slice(2)}\n`);
}
writeFileSync(pidFile, String(chrome.pid));
setInterval(() => undefined, 1000);
