import { describe, expect, test } from 'bun:test';
import { panelsInSlot } from '@ferretry/app/testing';
import { ACTIONS_ROW_SLOT } from '@ferretry/core-ferrets/contract';

describe('the slots Registries fills', () => {
  test('Registries puts its Add skills row in the Actions ▾ menu, through the name Ferrets owns', () => {
    expect(panelsInSlot(ACTIONS_ROW_SLOT)).toContain('registries.add-skills-row');
  });
});
