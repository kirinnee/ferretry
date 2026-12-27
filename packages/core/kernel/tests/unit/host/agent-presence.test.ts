import { expect, test } from 'bun:test';
import {
  agentMayRun,
  OWN_PROCESS_CAP,
  sayableProgram,
  type ProcessLook,
  type ProcessTable,
} from '../../../host/agent-presence.ts';

const UID = 1000;
const HOME = '/made/up/agent-homes/ferret-a';
const look = (programs: string[], home: ProcessLook['home'], owner = UID, path?: string): ProcessLook => ({
  owner,
  programs,
  ...(path === undefined ? {} : { path }),
  home,
});
const FOLDER = '/made/up/home/state/antigravity/downloads/agy';
const table = (rows: Record<number, ProcessLook | undefined>): ProcessTable => ({
  pids: async () => Object.keys(rows).map(Number),
  look: async pid => rows[pid],
});
const ask = (t: ProcessTable) =>
  agentMayRun({ table: t, uid: UID, homes: [HOME], programs: ['agy'], folders: [FOLDER] });

test('an unreadable systemd and (sd-pam) of our own user never count, whatever they hide', async () => {
  const result = await ask(table({ 1: look(['systemd'], 'unreadable'), 2: look(['(sd-pam)'], 'unreadable') }));
  expect(result).toEqual({ kind: 'clear' });
});

test('a left-over child with this HOME that is not agy does not count', async () => {
  expect(await ask(table({ 7: look(['node', 'devserver'], 'inside') }))).toEqual({ kind: 'clear' });
});

test('agy with this HOME is running, named by program and number; so is agy whose environment cannot be read', async () => {
  expect(await ask(table({ 9: look(['agy'], 'inside') }))).toEqual({ kind: 'running', program: 'agy', pid: 9 });
  expect(await ask(table({ 10: look(['agy'], 'unreadable') }))).toEqual({ kind: 'running', program: 'agy', pid: 10 });
});

test('agy of another HOME does not count', async () => {
  expect(await ask(table({ 11: look(['agy'], 'elsewhere') }))).toEqual({ kind: 'clear' });
});

test('a live process nothing can be read of counts, unless its HOME is read and is another', async () => {
  expect(await ask(table({ 12: look([], 'unreadable') }))).toEqual({ kind: 'running', program: '?', pid: 12 });
  expect(await ask(table({ 13: look([], 'elsewhere') }))).toEqual({ kind: 'clear' });
});

test('another user’s process and a process that ended while it was looked at do not count', async () => {
  expect(await ask(table({ 14: look(['agy'], 'inside', 0), 15: undefined }))).toEqual({ kind: 'clear' });
});

test('a look that fails (not "gone") is a table that could not be read: not proved, never "gone"', async () => {
  const t: ProcessTable = {
    pids: async () => [16],
    look: async () => Promise.reject(new Error('too many open files')),
  };
  expect(await ask(t)).toEqual({ kind: 'unproved', why: 'table_unreadable' });
});

test('/proc itself unreadable is not proved', async () => {
  const t: ProcessTable = { pids: async () => Promise.reject(new Error('no /proc')), look: async () => undefined };
  expect(await ask(t)).toEqual({ kind: 'unproved', why: 'table_unreadable' });
});

test('more of our own user’s processes than the cap is not proved; other users’ processes are not counted against it', async () => {
  const many: ProcessTable = {
    pids: async () => Array.from({ length: OWN_PROCESS_CAP + 1 }, (_, index) => index + 1),
    look: async () => look(['systemd'], 'unreadable'),
  };
  expect(await ask(many)).toEqual({ kind: 'unproved', why: 'too_many' });
  const strangers: ProcessTable = {
    pids: async () => Array.from({ length: OWN_PROCESS_CAP + 100 }, (_, index) => index + 1),
    look: async () => look(['systemd'], 'unreadable', 0),
  };
  expect(await ask(strangers)).toEqual({ kind: 'clear' });
});

test('a program may be said to a person only in plain characters', () => {
  expect(sayableProgram('agy')).toBe('agy');
  expect(sayableProgram('a b/../ü')).toBe('ab..');
  expect(sayableProgram('///')).toBe('?');
  expect(sayableProgram('x'.repeat(100))).toHaveLength(32);
});

test('the installed agent is not called agy: a program whose whole path is in the install folder counts, in any version, also once its file was replaced', async () => {
  const installed = (version: string) => look(['antigravity'], 'inside', UID, `${FOLDER}/${version}/antigravity`);
  expect(await ask(table({ 20: installed('1.5.32') }))).toEqual({ kind: 'running', program: 'antigravity', pid: 20 });
  expect(await ask(table({ 21: installed('1.0.0') }))).toEqual({ kind: 'running', program: 'antigravity', pid: 21 });
  expect(await ask(table({ 22: look(['antigravity'], 'unreadable', UID, `${FOLDER}/1.5.32/antigravity`) }))).toEqual({
    kind: 'running',
    program: 'antigravity',
    pid: 22,
  });
  expect(await ask(table({ 23: look(['antigravity'], 'elsewhere', UID, `${FOLDER}/1.5.32/antigravity`) }))).toEqual({
    kind: 'clear',
  });
});

test('an editor that is called antigravity elsewhere never counts, whatever it hides; a path that only starts like the folder does not either', async () => {
  expect(await ask(table({ 24: look(['antigravity'], 'unreadable', UID, '/opt/editor/antigravity') }))).toEqual({
    kind: 'clear',
  });
  expect(await ask(table({ 25: look(['antigravity'], 'inside', UID, `${FOLDER}-other/1/antigravity`) }))).toEqual({
    kind: 'clear',
  });
});
