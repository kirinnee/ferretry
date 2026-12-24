/**
 * The browser entry for "a setting asked for in the chat": the REAL setting card over settings held in memory, inside the
 * chat's own column, in each of its states.
 *
 *   ?theme=<family>-<mode>
 */
import type { SettingHere } from '@ferretry/app';
import { settable, type SettableDecl } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import { askedSettings } from '../../../../app/setting-cards/card-lines.ts';
import { KeptChanges } from '../../../../app/setting-cards/kept-changes.ts';
import { SettingCard } from '../../../../app/setting-cards/setting-card.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const values: Record<string, string> = {};
(window as unknown as { __values: Record<string, string> }).__values = values;
const listeners = new Set<() => void>();

const here = (decl: SettableDecl, start: string): SettingHere => {
  values[decl.name] = start;
  return {
    decl,
    owner: 'Voice',
    href: '/d/scene/settings/voice',
    binding: {
      read: () => values[decl.name] ?? '',
      write: value => {
        values[decl.name] = value;
        for (const listener of [...listeners]) listener();
      },
      subscribe: listener => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      ...(decl.name === 'voice.speed' ? { preview: () => ({ label: 'Hear it', play: () => () => undefined }) } : {}),
      resolve: name => (decl.value.kind === 'named' ? undefined : name),
    },
  };
};

const settings = [
  here(
    settable('voice.speed', {
      where: 'device',
      title: 'Reading speed',
      says: [],
      value: { kind: 'number', min: 0.8, max: 2, step: 0.1, less: 'slower', more: 'faster', unit: 'x' },
      note: 'This is for replies this device reads itself. The computer’s own voice, which speaks in voice mode, has no speed setting yet.',
    }),
    '1.1',
  ),
  here(
    settable('look.mode', {
      where: 'device',
      title: 'Colour mode',
      says: [],
      value: {
        kind: 'choice',
        options: [
          { id: 'light', label: 'Light' },
          { id: 'dark', label: 'Dark' },
        ],
      },
    }),
    'light',
  ),
  here(
    settable('look.text-size', {
      where: 'device',
      title: 'Text size',
      says: [],
      value: {
        kind: 'choice',
        options: [
          { id: 'default', label: 'Default' },
          { id: 'large', label: 'Large' },
          { id: 'larger', label: 'Larger' },
        ],
        less: 'smaller',
        more: 'bigger',
      },
    }),
    'default',
  ),
  here(
    settable('voice.voice', { where: 'device', title: 'Voice', says: [], value: { kind: 'named', maxLength: 200 } }),
    'best',
  ),
];

const record = new KeptChanges(null);
const now = Date.now();

function Asked({ chat, words, at = now }: { readonly chat: string; readonly words: string; readonly at?: number }) {
  const asked = askedSettings(
    [{ key: `${chat}#0`, words: ['setting', 'set', ...words.split(' ')], alone: true, state: 'ended' }],
    settings,
    chat,
  );
  return (
    <div className="fy-transcript-piece" data-scene={chat}>
      <SettingCard asked={asked} at={at} ferret={chat} record={record} />
      <p className="fy-scene-after" data-transcript-density="message">
        Press the card when it suits you.
      </p>
    </div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="kt-chat-surface fy-transcript-shell">
    <div className="fy-transcript-content">
      <Asked chat="one" words="voice.speed slower" />
      <Asked chat="several" words="look.mode=dark look.text-size=bigger" />
      <Asked chat="already" words="look.mode light" />
      <Asked chat="unknown" words="voice.voice Anna" />
      <Asked at={now - 48 * 60 * 60_000} chat="old" words="look.mode dark" />
    </div>
  </main>,
);
