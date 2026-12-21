/**
 * THE SLOT REGISTRIES OFFERS (§5.2: plugin panels offer their own, named `<plugin>.<name>`).
 *
 * "Add a registry" (Sharing › Subscriptions) lists the public lists this machine can read for Find. Which lists exist is
 * not Registries' to know: each is its own plugin, so the page OFFERS one slot and draws whatever an installed plugin
 * puts in it. A plugin that is off has no row. Rows come in the order their manifests give (`panel(slot, { order })`).
 *
 * The slot hands its panels nothing but the shell's own `subject`; a row asks its own plugin for its own state. The
 * agreement a row keeps is one SHAPE (see `ADD_LIST_STATES`): a title, one line of text, a state and its own action.
 */

/** In "Add a registry": one row per public list a plugin offers. */
export const REGISTRY_ADD_LIST_SLOT = 'registry.add-list' as const;

/** Where a public list stands, in the words every row uses: not added, first read running, read, or the last read failed. */
export const ADD_LIST_STATES = ['off', 'reading', 'on', 'failed'] as const;
export type AddListState = (typeof ADD_LIST_STATES)[number];
