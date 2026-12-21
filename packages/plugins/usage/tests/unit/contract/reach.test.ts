import { describe, expect, it } from 'bun:test';
import { ferretReach } from '../../../contract/index.ts';

const lineage = (caller: string, ferret: string): boolean => ferret === caller || ferret === `${caller}-helper`;

describe('ferretReach: who may read which ferret’s numbers', () => {
  it('lets the owner or a person (no calling ferret) read every ferret', () => {
    const reach = ferretReach(undefined, () => false);
    expect(reach('anyone')).toBe(true);
  });
  it('lets a ferret read its own lineage only, by the same mayTouch rule Ferrets applies', () => {
    const reach = ferretReach('lead', lineage);
    expect(reach('lead')).toBe(true);
    expect(reach('lead-helper')).toBe(true);
    expect(reach('stranger')).toBe(false);
  });
});
