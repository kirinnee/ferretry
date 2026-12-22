/**
 * The `end-mascot` panel: the cheering ferret, placed in the `onboarding.end` slot (the picture on Onboarding's last page,
 * "You're set up"). Onboarding offers the slot and imports nothing of this; the ferret is the shared `Ferret` of
 * `@ferretry/app/ui`, so it blinks, looks at the pointer and hops when tapped like every other one. No props, no subject,
 * no data.
 */
import { Ferret } from '@ferretry/app/ui';

export function EndMascotPanel() {
  return <Ferret pose="cheer" />;
}
