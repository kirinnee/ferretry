/**
 * The `end-mascot` panel: the cheering ferret, placed in the `onboarding.end` slot (the picture on Onboarding's last page,
 * "You're set up"). Onboarding offers the slot and imports nothing of this; the ferret is the shared `Ferret` of
 * `@ferretry/app/ui` (its drawing loads as a lazy chunk), so it moves like every other one: it hops when tapped, and in this
 * pose its eyes are shut in a smile, so they do not follow the pointer. No props, no subject, no data.
 */
import { Ferret } from '@ferretry/app/ui';

export function EndMascotPanel() {
  return <Ferret pose="cheer" />;
}
