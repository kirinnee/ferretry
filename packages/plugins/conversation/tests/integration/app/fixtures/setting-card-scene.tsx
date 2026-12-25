/**
 * The browser entry for "a ferret asked for a setting": the REAL `SettingCard` over settings held in memory (the menu's place, the
 * notice switches, quiet hours), under a stand-in transcript and above a stand-in composer. Nothing here is a person's: the values
 * are made up. `?card=menu|quiet|notice` picks the card, `?theme=<family>-<mode>` the look.
 */
import type { SettingHere } from '@ferretry/app';
import { memoryStore } from '@ferretry/app';
import { settable, type SettableDecl } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import '../../../../../logins/app/views/ferret-sign-in-panel.css';
import { askedSettings } from '../../../../app/setting-cards/card-lines.ts';
import { KeptChanges } from '../../../../app/setting-cards/kept-changes.ts';
import { SettingCard } from '../../../../app/setting-cards/setting-card.tsx';
import type { ConversationRowFyCommand } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const MENU = settable('layout.menu', {
  where: 'device',
  title: 'Where the menu is',
  says: [],
  value: {
    kind: 'choice',
    options: [
      { id: 'side', label: 'In the side menu' },
      { id: 'bottom', label: 'A bar at the bottom' },
    ],
  },
  note: 'At this screen size. Your phone and laptop each keep their own.',
});
const NOTICE = (name: string, title: string): SettableDecl =>
  settable(name, { where: 'device', title, says: [], value: { kind: 'switch' } });
const clockOf = (minute: number): string =>
  new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(Date.UTC(2000, 0, 1, 0, minute));
const windowLabel = (value: string): string => {
  const m = /^(\d\d):(\d\d)-(\d\d):(\d\d)$/u.exec(value);
  return m === null ? 'Off' : `${clockOf(Number(m[1]) * 60 + Number(m[2]))} to ${clockOf(Number(m[3]) * 60 + Number(m[4]))}`;
};
const DENSITY = settable('layout.density', {
  where: 'device',
  title: 'How much fits',
  says: [],
  value: {
    kind: 'choice',
    options: [
      { id: 'comfortable', label: 'Roomy' },
      { id: 'compact', label: 'Close together' },
    ],
  },
  note: 'At this screen size. Your phone and laptop each keep their own.',
});
const QUIET = settable('notify.quiet-hours', {
  where: 'device',
  title: 'Quiet hours',
  says: [],
  value: { kind: 'times' },
  note: 'Quiet hours silence every notice on this device, “needs you” ones too. Other devices are not touched.',
});

/** A setting held in memory, with the words a real binding would have. */
const held = (decl: SettableDecl, start: string, more: Partial<NonNullable<SettingHere['binding']>> = {}): SettingHere => {
  const listeners = new Set<() => void>();
  let value = start;
  const change = (next: string): void => {
    value = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    decl,
    owner: 'Kernel',
    binding: {
      read: () => value,
      write: change,
      subscribe: listener => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      ...more,
    },
  };
};

const ran = (words: string): ConversationRowFyCommand => ({
  key: 'call-1#0',
  words: ['setting', 'set', ...words.split(' ')],
  alone: true,
  state: 'ended',
});

const NOW = Date.now();
const card = params.get('card') ?? 'menu';
const menuHeld = held(MENU, 'side', {
  everywhere: {
    available: () => true,
    write: async value => {
      menuHeld.binding?.write(value);
      return 'was-side';
    },
    undo: async () => menuHeld.binding?.write('side'),
  },
});
const withLink = (here: SettingHere): SettingHere => Object.assign(here, { href: '/settings-stand-in' });
const scenes: Record<string, { readonly words: string; readonly heres: readonly SettingHere[] }> = {
  menu: { words: 'layout.menu bottom', heres: [withLink(menuHeld)] },
  folded: { words: 'layout.menu bottom', heres: [withLink(menuHeld)] },
  superseded: { words: 'layout.menu bottom', heres: [withLink(menuHeld)] },
  density: { words: 'layout.density compact', heres: [withLink(held(DENSITY, 'comfortable'))] },
  quiet: { words: 'notify.quiet-hours 22:00-07:00', heres: [withLink(held(QUIET, 'off', { label: windowLabel }))] },
  notice: {
    words: 'notify.needs-you off',
    heres: [held(NOTICE('notify.needs-you', 'Notice: needs you'), 'on', { warning: value => (value === 'off' ? 'You would no longer hear when a ferret is waiting on you.' : undefined) })],
  },
};
const scene = scenes[card] ?? (scenes.menu as (typeof scenes)[string]);
const ferret = 'scene-ferret';
const asked = askedSettings([ran(scene.words)], [...scene.heres], ferret);
const newer = askedSettings([ran(scene.words, { key: 'call-2#0' })], [...scene.heres], ferret);
const oldAt = card === 'folded' ? NOW - 48 * 3_600_000 : NOW - 60_000;

createRoot(document.getElementById('root') as HTMLElement).render(
  <main
    style={{
      boxSizing: 'border-box',
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
      height: '100dvh',
      margin: '0 auto',
      maxWidth: 720,
      padding: 16,
    }}
  >
    <div style={{ flex: 1, overflow: 'auto' }}>
      <p style={{ margin: '0 0 8px' }}>You: can you move the menu to the bottom?</p>
      <p style={{ margin: '0 0 12px' }}>Ferret: I can ask for it. The change is yours to press.</p>
      <SettingCard asked={asked} at={card === 'folded' || card === 'superseded' ? oldAt : NOW} ferret={ferret} record={new KeptChanges(memoryStore())} />
      {params.get('both') === null ? null : (
        <div className="fy-slot" data-slot="conversation.row">
          <div className="fy-panel">
            <div className="fy-lg-chat" data-show-sign-in="open">
              <p className="fy-lg-chat__title">A stand-in sign-in card (the real markup is the logins plugin's)</p>
            </div>
          </div>
        </div>
      )}
      {card === 'superseded' ? <SettingCard asked={newer} at={NOW} ferret={ferret} record={new KeptChanges(memoryStore())} /> : null}
    </div>
    <div style={{ border: '1px solid var(--border)', borderRadius: 12, color: 'var(--muted)', padding: 12 }}>
      Message the ferret…
    </div>
  </main>,
);
