import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { type ChangedKeyPorts, loginKeyChanged } from '../../../../daemon/lib/ferrets/changed-key.ts';

// A ferret holds the key its login had at launch. Only a key of that LOGIN, written after that launch, makes it outdated.

const STARTED = '2026-12-20T10:00:00.000Z' as Instant;
const BEFORE = '2026-12-20T09:00:00.000Z' as Instant;
const AFTER = '2026-12-20T11:00:00.000Z' as Instant;

const ports = (over: Partial<ChangedKeyPorts> = {}): ChangedKeyPorts => ({
  launched: async () => ({ names: ['MCP_TOKEN', 'STUDIO_KEY'], at: STARTED }),
  loginNames: async () => ['STUDIO_KEY'],
  written: async () => [
    { name: 'STUDIO_KEY', updatedAt: BEFORE },
    { name: 'MCP_TOKEN', updatedAt: BEFORE },
  ],
  ...over,
});

describe('whether a ferret still holds an old key', () => {
  test('the key of its login was written again after the launch: yes', async () => {
    expect(await loginKeyChanged(ports({ written: async () => [{ name: 'STUDIO_KEY', updatedAt: AFTER }] }))).toBe(
      true,
    );
  });

  test('nothing was written since, or the key was deleted: no', async () => {
    expect(await loginKeyChanged(ports())).toBe(false);
    expect(await loginKeyChanged(ports({ written: async () => [] }))).toBe(false);
  });

  test('a secret that is not the login’s never marks it: a token of an MCP server renews itself', async () => {
    expect(await loginKeyChanged(ports({ written: async () => [{ name: 'MCP_TOKEN', updatedAt: AFTER }] }))).toBe(
      false,
    );
  });

  test('a key its login refers to now and the launch did not use says nothing about this ferret', async () => {
    const written = async () => [{ name: 'OTHER_KEY', updatedAt: AFTER }];
    expect(await loginKeyChanged(ports({ loginNames: async () => ['OTHER_KEY'], written }))).toBe(false);
  });

  test('a launch that is not known, or used no secret, is never judged, and nothing more is read for it', async () => {
    const never = async (): Promise<never> => {
      throw new Error('read for nothing');
    };
    expect(await loginKeyChanged(ports({ launched: async () => undefined, loginNames: never, written: never }))).toBe(
      false,
    );
    const none = async () => ({ names: [], at: STARTED });
    expect(await loginKeyChanged(ports({ launched: none, loginNames: never, written: never }))).toBe(false);
    expect(await loginKeyChanged(ports({ loginNames: async () => [], written: never }))).toBe(false);
  });
});
