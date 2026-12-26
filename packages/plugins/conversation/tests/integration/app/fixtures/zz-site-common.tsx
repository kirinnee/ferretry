/** THROWAWAY (never merged): shared bits of the website picture scenes. Made-up data only. */
import { swatchAttributes } from '@ferretry/app';
import { InstantSchema } from '@ferretry/std';
import type { ChatLogRow } from '../../../../app/chat/conversation-rows.ts';
import { logRow } from '../../../support/chat-log-rows.ts';

export const params = new URLSearchParams(window.location.search);

/** The look the app reads is three root attributes; `?theme=studio-light|studio-dark` sets them before anything mounts. */
export const setLook = (name: string): void => {
  const root = document.documentElement;
  const { 'data-style': style, 'data-palette': palette, 'data-mode': mode } = swatchAttributes(name);
  root.setAttribute('data-style', style);
  root.setAttribute('data-palette', palette);
  root.setAttribute('data-mode', mode);
  root.setAttribute('data-theme', name);
};
setLook(params.get('theme') ?? 'studio-light');

export const at = (s: number) => InstantSchema.parse(`2026-10-29T10:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.000Z`);
export const text = (n: number, role: 'user' | 'assistant', t: string): ChatLogRow =>
  logRow(n, role === 'user' ? 'user' : 'assistant-text', t, { at: at(n) });
export const call = (n: number, name: string, input: unknown): ChatLogRow =>
  logRow(n, 'tool-call', JSON.stringify(input), { at: at(n), tool: { name, id: `call:${n}` } });
export const result = (n: number, id: number, t: string): ChatLogRow =>
  logRow(n, 'tool-result', t, { at: at(n), tool: { name: '', id: `call:${id}` } });

export const FENCE = '`'.repeat(3);

/** One tool-card run: read a file, edit it. */
export const fixRows = (start: number): ChatLogRow[] => [
  call(start, 'Read', { file_path: 'src/login/form.ts' }),
  result(start + 1, start, 'ok'),
  call(start + 2, 'Edit', {
    file_path: 'src/login/form.ts',
    old_string: 'await send(email, password);\nif (!email) showError("Email is required");',
    new_string: 'if (!email) return showError("Email is required");\nawait send(email, password);',
  }),
  result(start + 3, start + 2, 'The file src/login/form.ts has been updated.'),
];
