import type { SettingBinding, SettingHere } from '@ferretry/app';
import { settable, type SettableDecl } from '@ferretry/kernel/manifest';
import type { ConversationRowFyCommand } from '../../../../contract/index.ts';

/** A device setting held in memory, with the binding the app would give for it. */
export interface HeldSetting {
  readonly here: SettingHere;
  value: string;
  /** Changes it as something else than the card would (Settings, another card). */
  readonly change: (value: string) => void;
}

export const held = (decl: SettableDecl, start: string, more: Partial<SettingBinding> = {}): HeldSetting => {
  const listeners = new Set<() => void>();
  const change = (value: string): void => {
    held.value = value;
    for (const listener of [...listeners]) listener();
  };
  const held: HeldSetting = {
    value: start,
    change,
    here: {
      decl,
      owner: 'Voice',
      binding: {
        read: () => held.value,
        write: change,
        subscribe: listener => {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
        ...more,
      },
    },
  };
  return held;
};

export const SPEED = settable('voice.speed', {
  where: 'device',
  title: 'Reading speed',
  says: [],
  value: { kind: 'number', min: 0.8, max: 2, step: 0.1, less: 'slower', more: 'faster', unit: 'x' },
  note: 'The computer’s own voice has no speed setting yet.',
});
export const MODE = settable('look.mode', {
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
});
export const VOICE = settable('voice.voice', {
  where: 'device',
  title: 'Voice',
  says: [],
  value: { kind: 'named', maxLength: 200 },
});

/** The command a ferret ran, as the row hands it over. */
export const ran = (words: string, more: Partial<ConversationRowFyCommand> = {}): ConversationRowFyCommand => ({
  key: 'call-1#0',
  words: ['setting', 'set', ...words.split(' ')],
  alone: true,
  state: 'ended',
  ...more,
});

/** Settings of the computer, as the app lists them: no binding. */
export const AT_ONCE: SettingHere = {
  owner: 'Packs',
  decl: settable('helpers.at-once', {
    where: 'computer',
    title: 'Helpers at once',
    says: [],
    value: { kind: 'number', min: 0, max: 100, step: 1, less: 'fewer', more: 'more' },
    stored: { file: 'packs.yaml', key: ['limits', 'interactiveChildren'], unset: '20' },
  }),
};
export const DEPTH: SettingHere = {
  owner: 'Packs',
  decl: settable('helpers.depth', {
    where: 'computer',
    title: 'Helpers of helpers',
    says: [],
    value: { kind: 'number', min: 1, max: 4, step: 1 },
    stored: { file: 'packs.yaml', key: ['limits', 'maxDepth'], unset: '2' },
  }),
};
export const ROUTING: SettingHere = {
  owner: 'Packs',
  decl: settable('helpers.routing', {
    where: 'computer',
    title: 'Which model helpers use',
    says: [],
    value: { kind: 'text', maxLength: 1200 },
    stored: { file: 'packs.yaml', key: ['routing', 'prompt'] },
  }),
};
