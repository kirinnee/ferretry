import {
  type BrowserElementTarget,
  type BrowserTarget,
  type BrowserTargetFields,
  browserTargetOf,
} from '../../contract/wire/target.ts';

/**
 * The target an act names. The action schema already holds every act to its target rule, so a missing
 * or wrong-kind target here is a defect in whoever built the action, not a caller's mistake.
 */
export function requiredTarget(fields: BrowserTargetFields): BrowserTarget {
  const target = browserTargetOf(fields);
  if (target === undefined) throw new Error('a browser act was built without its target');
  return target;
}

export function requiredElement(fields: BrowserTargetFields): BrowserElementTarget {
  const target = optionalElement(fields);
  if (target === undefined) throw new Error('a browser act was built without its target');
  return target;
}

export function optionalElement(fields: BrowserTargetFields): BrowserElementTarget | undefined {
  const target = browserTargetOf(fields);
  if (target?.kind === 'point') throw new Error('a browser act that takes an element was built with a point');
  return target;
}
