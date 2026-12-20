/**
 * `registries.yaml` (§3.3 config): where today's `daemon.json` `registries` block went. The member unlock length sits beside
 * the link store, is bounded 1..90 days, defaults to 30, and RAISING it loosens, so it is the owner's to confirm.
 */
import { describe, expect, it } from 'bun:test';
import { RegistryConfigFile, RegistryConfigSchema, registryConfigLoosens } from '../../../contract/config.ts';
import { browser, registriesFixture, joinWith, makeRegistry, mintShare } from '../../support/daemon-host.ts';

const parse = (value: unknown) => RegistryConfigSchema.safeParse(value);

describe('registries.yaml', () => {
  it('should default the member unlock to 30 days and the link store to discovery', () => {
    // Act
    const config = RegistryConfigSchema.parse({});

    // Assert
    expect(config.memberUnlockDays).toBe(30);
    expect(config.linkStore).toEqual({ source: 'discovery' });
  });

  it('should take 1 to 90 days whole, and refuse 0, 91, a fraction and a word', () => {
    // Act / Assert
    for (const days of [1, 7, 90]) expect(parse({ memberUnlockDays: days }).success).toBe(true);
    for (const days of [0, -1, 91, 1.5, '30', null]) expect(parse({ memberUnlockDays: days }).success).toBe(false);
  });

  it('should refuse a key it does not declare', () => {
    // Act / Assert
    expect(parse({ memberUnlockDays: 30, unlockHours: 4 }).success).toBe(false);
  });

  it('should hold a longer unlock for the owner and let a shorter one through', () => {
    // Arrange
    const at = (memberUnlockDays: number) => RegistryConfigSchema.parse({ memberUnlockDays });

    // Act / Assert
    expect(registryConfigLoosens(at(30), at(60))).toEqual([
      'A member can stay unlocked for longer before their passkey is asked again.',
    ]);
    expect(registryConfigLoosens(undefined, at(31))).toHaveLength(1);
    expect(registryConfigLoosens(at(60), at(30))).toEqual([]);
    expect(registryConfigLoosens(undefined, at(30))).toEqual([]);
    expect(registryConfigLoosens(at(7), undefined)).toHaveLength(1);
  });

  it('should still hold a link store switched back on or pointed elsewhere', () => {
    // Arrange
    const store = (linkStore: unknown) => RegistryConfigSchema.parse({ linkStore });

    // Act / Assert
    expect(registryConfigLoosens(store({ enabled: false }), store({ source: 'discovery' }))).toEqual([
      'Download links can be published again.',
    ]);
    expect(registryConfigLoosens(store({ source: 'discovery' }), store({ url: 'https://links.example.net' }))).toEqual([
      'Download links can be sent to another store.',
    ]);
    expect(registryConfigLoosens(store({ source: 'discovery' }), store({ enabled: false }))).toEqual([]);
  });

  it('should be an owner-held configure file the plugin declares', () => {
    // Assert
    expect(RegistryConfigFile.file).toBe('registries.yaml');
    expect(RegistryConfigFile.axis).toBe('configure');
    expect(RegistryConfigFile.personOnly).toBe(true);
  });
});

describe('the member unlock length on the composed daemon half', () => {
  const joinedWith = async (options: Parameters<typeof registriesFixture>[0]) => {
    const fx = await registriesFixture(options);
    const registry = await makeRegistry(fx);
    return await joinWith(fx, await browser(), (await mintShare(fx, { registryIds: [registry] })).code);
  };

  it('should tell a joining browser 30 days when registries.yaml says nothing', async () => {
    // Act
    const joined = await joinedWith({});

    // Assert
    expect(joined.memberUnlockDays).toBe(30);
  });

  it('should tell a joining browser the owner’s 1 day, and the longest 90', async () => {
    // Act
    const short = await joinedWith({ memberUnlockDays: 1 });
    const long = await joinedWith({ memberUnlockDays: 90 });

    // Assert
    expect(short.memberUnlockDays).toBe(1);
    expect(long.memberUnlockDays).toBe(90);
  });
});
