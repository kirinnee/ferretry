import { describe, expect, test } from 'bun:test';
import { isSlotName } from '@ferretry/app';
import { contributedSlots, panelsInSlot } from '@ferretry/app/testing';
import { INPUT_CARD_CODES_SLOT, INPUT_SETTLED_SLOT } from '@ferretry/core-vault/contract';
import {
  ACCESS_DEVICE_NOTE_SLOT,
  ACCOUNTS_CONTRIBUTED_SLOTS,
  BROWSER_IDENTITY_ACCOUNTS_SLOT,
} from '../../../contract/index.ts';

describe('the slot Access’s Add device page offers under each device’s Revoke and Accounts fills', () => {
  test('Accounts writes the name Access owns, and puts its one panel there', () => {
    expect([...ACCOUNTS_CONTRIBUTED_SLOTS]).toEqual([
      ACCESS_DEVICE_NOTE_SLOT,
      INPUT_SETTLED_SLOT,
      INPUT_CARD_CODES_SLOT,
      BROWSER_IDENTITY_ACCOUNTS_SLOT,
    ]);
    // The name Access's app half offers (its own test pins `DEVICE_NOTE_SLOT` to the same literal): a shell test may not
    // import a half, so the agreed name is written here too.
    expect(ACCESS_DEVICE_NOTE_SLOT).toBe('access.device-note');
    expect(isSlotName(ACCESS_DEVICE_NOTE_SLOT)).toBe(true);
    expect(panelsInSlot(ACCESS_DEVICE_NOTE_SLOT)).toEqual(['accounts.device-rule-note']);
  });

  test('Accounts places no panel in any other access.* slot', () => {
    expect(contributedSlots('access.')).toEqual(['access.device-note']);
  });
});

describe('the slot the Vault’s input card offers once a saved account settled it, and Accounts fills', () => {
  test('Accounts imports the name the Vault owns, and puts its two panels there: "Don’t ask again", then "Always use"', () => {
    expect(INPUT_SETTLED_SLOT).toBe('vault.input-settled');
    expect(isSlotName(INPUT_SETTLED_SLOT)).toBe(true);
    expect(panelsInSlot(INPUT_SETTLED_SLOT)).toEqual(['accounts.sign-in-rule-offer', 'accounts.always-use']);
  });
});

describe('the slot the Vault’s input card offers while it asks for a code, and Accounts fills', () => {
  test('Accounts imports the name the Vault owns (one dot), and puts its one panel there', () => {
    expect(INPUT_CARD_CODES_SLOT).toBe('vault.input-card-codes');
    expect(isSlotName(INPUT_CARD_CODES_SLOT)).toBe(true);
    expect(panelsInSlot(INPUT_CARD_CODES_SLOT)).toEqual(['accounts.input-codes']);
  });

  test('Accounts places nothing else in any vault.* slot', () => {
    expect([...new Set(contributedSlots('vault.'))].sort()).toEqual(['vault.input-card-codes', 'vault.input-settled']);
  });
});

describe('the slot Browsers offers under each identity, and Accounts fills', () => {
  test('Accounts writes the name Browsers owns (its contract/slots.ts), and puts its one panel there', () => {
    expect(BROWSER_IDENTITY_ACCOUNTS_SLOT).toBe('browsers.identity-accounts');
    expect(isSlotName(BROWSER_IDENTITY_ACCOUNTS_SLOT)).toBe(true);
    expect(panelsInSlot(BROWSER_IDENTITY_ACCOUNTS_SLOT)).toEqual(['accounts.identity-accounts']);
  });

  test('Accounts places no panel in any other browsers.* slot', () => {
    expect(contributedSlots('browsers.')).toEqual(['browsers.identity-accounts']);
  });
});
