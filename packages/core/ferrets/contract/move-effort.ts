/** The move planner's effort rule: carry it unless an informative target says it cannot take it. */
export function loginMoveEffort(
  carried: string | undefined,
  target: { readonly catalog: boolean; readonly efforts: readonly string[] } | undefined,
): string | undefined {
  const informative = target !== undefined && (target.catalog || target.efforts.length > 0);
  return carried === undefined || (informative && !target.efforts.includes(carried)) ? undefined : carried;
}
