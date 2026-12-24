import type { FrameSlot } from '@ferretry/kernel/manifest';

/**
 * THE PLACES OF A COMPUTER'S FIRST PAGE (`home-page.tsx`), as a plugin's manifest names them (`panel('home.needs', …)`).
 */
export const HOME_SLOTS = {
  /** One line per thing that needs the person (`NeedLine`), and `useNeeds` to say how many. */
  needs: 'home.needs',
  /** Who works, waits, rests and stopped. */
  ferrets: 'home.ferrets',
  /** Every login and what is left on it. */
  left: 'home.left',
  /** Money and the machine today. */
  today: 'home.today',
  /** Quiet facts (`QuietFact`): connection, checks, version. */
  foot: 'home.foot',
} as const satisfies Readonly<Record<string, FrameSlot>>;
