/**
 * THE PARTS NO LAYOUT FILE CAN TAKE AWAY.
 *
 * A layout lists the panels it wants in a slot and the shell draws exactly that list (`planFrame`). That is right for a
 * side pane and a composer row, and wrong where a person is WAITED ON: a file with `conversation.above-composer: []` took
 * Claude's permission prompt out of the chat, and `home.needs: []` made the first page say "Nothing needs you right now".
 * The parts below are drawn whatever a file, this device or the daemon says. Reordering the others stays allowed; a
 * required part a file leaves out is put back where its slot normally draws it, and the check says so in one sentence
 * (`requiredNotes`). Nothing here changes what a layout file may contain: an old file keeps loading.
 *
 * Two rules, so a new panel cannot be forgotten:
 * - In a WHOLE slot (`home.needs`, the chat's above-composer, the first-run place) every panel is required, whoever declares it
 *   and whether or not this list knows it, except the few named in {@link MAY_BE_HIDDEN}.
 * - In the other slots only the parts in {@link REQUIRED_PARTS} are required. `required-parts.test.ts` reads the real
 *   manifests and fails when a panel in one of these slots stands in neither list, so the author of a new one must choose.
 *
 * A part is named by its plugin AND its id: Asks and Agenda both call a panel `home-needs`, and a layout names a panel by
 * its id alone.
 */

/** @public §5.3: read by the unit test over the real manifests, which fails when a panel in a guarded slot is in neither list. */
export interface RequiredPart {
  readonly slot: string;
  readonly plugin: string;
  readonly id: string;
  /** What the file left out, in the words the check uses ("the permission prompt"). */
  readonly says: string;
}

/** Slots whose EVERY panel is required, unknown ones included. Value: what a panel there is, for the check's sentence. */
export const REQUIRED_WHOLE_SLOTS: Readonly<Record<string, string>> = {
  'home.needs': 'a line in "Needs you"',
  'conversation.above-composer': 'a notice above the message box',
  'daemon.status': 'the first-run setup',
};

/** @public §5.3: the panels of a whole slot that a file may still hide: they are not about anyone waiting for an answer. */
export const MAY_BE_HIDDEN: readonly { readonly slot: string; readonly plugin: string; readonly id: string }[] = [
  { slot: 'conversation.above-composer', plugin: 'pulls', id: 'ferret-pr' },
  { slot: 'conversation.above-composer', plugin: 'voice', id: 'auto-read' },
  // The chat's head and the foot of the first page: only the parts below are owed.
  { slot: 'ferret.toolbar', plugin: 'conversation', id: 'turn' },
];

/** @public §5.3: the required parts of the slots that are not whole. */
export const REQUIRED_PARTS: readonly RequiredPart[] = [
  // The chat's head: whose chat this is, and why it is stopped.
  { slot: 'ferret.toolbar', plugin: 'ferrets', id: 'name', says: 'the ferret’s name' },
  { slot: 'ferret.toolbar', plugin: 'ferrets', id: 'status', says: 'the ferret’s state' },
  { slot: 'ferret.toolbar', plugin: 'warden', id: 'ferret-why', says: 'why the ferret is stopped' },
  { slot: 'ferret.toolbar', plugin: 'usage', id: 'budget-stop', says: 'that a budget stopped the ferret' },
  // "Something is wrong" lines.
  { slot: 'home.foot', plugin: 'connections', id: 'connection-foot', says: 'the connection line' },
  { slot: 'home.foot', plugin: 'warden', id: 'warden-foot', says: 'the Warden’s line' },
  { slot: 'home.foot', plugin: 'terminals', id: 'limits-foot', says: 'that ferrets have no memory limit' },
  { slot: 'home.foot', plugin: 'updates', id: 'updates-foot', says: 'the update line' },
  {
    slot: 'agenda.banner',
    plugin: 'access',
    id: 'agenda-notifications-off',
    says: 'the line that says notifications are off',
  },
];

/** @public §5.3: every slot the rules above reach: the list the real-manifest test walks. */
export const GUARDED_SLOTS: readonly string[] = [
  ...new Set([
    ...Object.keys(REQUIRED_WHOLE_SLOTS),
    ...REQUIRED_PARTS.map(part => part.slot),
    ...MAY_BE_HIDDEN.map(part => part.slot),
  ]),
];

/** Whether this panel of this slot is one a layout may not leave out. */
export function isRequiredPanel(slot: string, plugin: string, id: string): boolean {
  if (REQUIRED_WHOLE_SLOTS[slot] !== undefined)
    return !MAY_BE_HIDDEN.some(part => part.slot === slot && part.plugin === plugin && part.id === id);
  return REQUIRED_PARTS.some(part => part.slot === slot && part.plugin === plugin && part.id === id);
}

/** What a required panel is called in the list behind "Show". */
export function requiredSays(slot: string, plugin: string, id: string): string {
  const says = REQUIRED_PARTS.find(part => part.slot === slot && part.plugin === plugin && part.id === id)?.says;
  if (says !== undefined) return says;
  const whole = REQUIRED_WHOLE_SLOTS[slot];
  return whole === undefined ? `${plugin}.${id}` : `${whole} (${plugin}.${id})`;
}

/**
 * @public §5.3: the one sentence Settings says about the parts a layout left out: how many, the first two by name, and that they
 * are shown anyway. The names stay behind "Show".
 */
export function leftOutSays(names: readonly string[]): string {
  if (names.length === 1) return 'This layout leaves out 1 part that must be seen. It is shown anyway.';
  // Every panel of a whole slot has the same name once its id is cut off: each name once, then the first two.
  const named = [...new Set(names.map(name => name.replace(/ \([^)]*\)$/u, '')))].slice(0, 2).join(' and ');
  return `This layout leaves out ${names.length} parts that must be seen, such as ${named}. They are shown anyway.`;
}
