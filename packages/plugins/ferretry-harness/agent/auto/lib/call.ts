/** What a tool call would do, by the tool's name and its input: a command, files written, files read, a page. Pure. */
import { type Arg, Judge, type Verdict } from './judge.ts';
import type { Place } from './places.ts';
import { readsPage } from './programs-web.ts';

export interface Call {
  readonly name: string;
  /** The ACP kind of the tool. */
  readonly kind: string;
  readonly input: unknown;
}

const arg = (text: string): Arg => ({ text, known: true });

export function judgeCall(call: Call, place: Place): Verdict {
  const input = (typeof call.input === 'object' && call.input !== null ? call.input : {}) as Record<string, unknown>;
  const text = (key: string): string | undefined => {
    const value = input[key];
    return typeof value === 'string' && value !== '' ? value : undefined;
  };
  return Judge.from(
    judge => {
      const command = text('command');
      const file = text('filePath');
      if (call.kind === 'execute') {
        if (command === undefined || call.name !== 'bash') return judge.stop('unread');
        const folder = text('workdir');
        if (folder !== undefined) judge.cwd = judge.path(arg(folder));
        return judge.script(command);
      }
      if (call.name === 'apply_patch') return patch(text('patchText') ?? '', judge);
      if (call.kind === 'edit') {
        if (file === undefined) return judge.stop('unread');
        // `write` takes the place of what stood there, `edit` changes a piece of it.
        return call.name === 'write' ? judge.replaces(arg(file)) : judge.writes(arg(file));
      }
      if (call.kind === 'fetch') {
        const address = text('url');
        return address === undefined ? judge.stop('unread') : readsPage(arg(address), rule => judge.stop(rule));
      }
      if (call.kind === 'read' || call.kind === 'search') {
        for (const path of [file, text('path'), text('include')]) if (path !== undefined) judge.reads(arg(path));
        if (call.kind === 'search') judge.searches(arg(text('path') ?? '.'));
        return;
      }
      // What a terminal is told is a command too, from a folder nobody here knows.
      if (/(?:^|__)terminal_(?:send|open)$/u.test(call.name)) {
        judge.cwd = call.name.endsWith('open') ? place.folder : undefined;
        const folder = text('folder');
        if (folder !== undefined) judge.cwd = judge.path(arg(folder));
        const typed = call.name.endsWith('open') ? command : text('text');
        if (typed !== undefined) judge.script(typed);
        return;
      }
      if (call.kind === 'other') return;
      judge.stop('unknown');
    },
    place,
    place.folder,
  );
}

/** Every file a patch names, however long it is. */
function patch(text: string, judge: Judge): void {
  let files = 0;
  for (const line of text.split(/\r?\n/u)) {
    const named = /^\*\*\* (Add File|Update File|Delete File|Move to):(.*)$/u.exec(line);
    if (named === null) continue;
    files += 1;
    const path = arg((named[2] as string).trim());
    if (named[1] === 'Delete File') judge.removes(path, false);
    else judge.writes(path);
  }
  if (files === 0) judge.stop('unread');
}
