/**
 * THE PLACES SETTINGS › MACHINES OFFERS. The remotes plugin knows who is registered and linked; what runs over a link is another plugin's to draw.
 * The names and the props below are the whole agreement. Where no panel is placed the page is as it is without them.
 */

/** Under one machine's row; the panel's `subject` is its device id. */
export const MACHINE_ROW_SLOT = 'remotes.machine-row' as const;
/** In "Add a machine", under the install line. */
export const ADD_MACHINE_SLOT = 'remotes.add-machine' as const;

export interface AddMachineSlotProps {
  /** Puts `--yes-from <text>` into the install line: whose yes the new machine takes. */
  readonly onYesFrom: (text: string) => void;
}
