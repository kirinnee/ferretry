/**
 * One more row in a ferret's own details (Setup › Info), under where it works: what another plugin knows of this ferret and a person may change
 * there. A panel is handed the ferret as its `subject`, draws a row shaped like Info's own (`fy-info-row`), and draws nothing while it has nothing to say.
 */
export const INFO_ROW_SLOT = 'ferrets.info-row' as const;

export default { slot: INFO_ROW_SLOT } as const;
