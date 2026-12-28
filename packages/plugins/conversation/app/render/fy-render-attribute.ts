/**
 * The attribute on the `<code>` of the fence node the hypermedia reader hands the fence door (`fences.tsx`): the only
 * mark the door trusts. The reader decides a fence is exactly `fy-render` (CommonMark's own boundaries,
 * `hypermedia/fence-boundaries.ts`) before it makes the node.
 */
export const FY_RENDER_FENCE_ATTRIBUTE = 'data-fy-render-fence';
