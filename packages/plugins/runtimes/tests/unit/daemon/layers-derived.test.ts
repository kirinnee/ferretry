import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { RuntimeIdSchema } from '../../../contract/index.ts';
import { modelSourcesOf, TEST_STARTERS } from '../../support/starters.ts';
import { stopWorlds, world } from '../../support/profile-layers-world.ts';

afterEach(stopWorlds);

/**
 * The profile stack a launch reads is that of the SELECTED runtime alone, resolved the way a start and `runtime show` resolve
 * it (starter pins and generated pinned profiles included), and no layer read ever asks Logins anything.
 */
const runtime = (name: string) => RuntimeIdSchema.parse(name);
const PINNED = 'ferretry-claude-pinned-claude-sonnet-5-5';
const sources = modelSourcesOf({ ...TEST_STARTERS, claude: 'claude-opus-5-5' });
const you = sampleLogin('claude-you');
const other = sampleLogin('claude-other');

describe('layers of a runtime derived from its login', () => {
  it('should read the profile its pin selects, as the roster shows it, not the shared built-in one', async () => {
    // Arrange — pinned to Sonnet while Opus is the starter: the runtime sits on a pinned profile naming no skill.
    const { port } = await world(
      {
        runtimes: {},
        profiles: {
          'ferretry-claude': { contents: ['skills/shared', 'settings/shared-comfort'] },
          [PINNED]: { contents: ['instructions/ferretry-work-alone'] },
        },
      },
      { logins: [you], sources, pins: { 'claude:claude-you': 'claude-sonnet-5-5' } },
    );
    await port.get(runtime('claude-you'));

    // Act
    const layers = await port.layers(runtime('claude-you'));

    // Assert
    should(layers).deepEqual({
      runtime: 'claude-you',
      profile: PINNED,
      mcp: [],
      skills: [],
      settings: [],
      hooks: [],
    });
    should((await port.get(runtime('claude-you')))?.profile).equal(PINNED);
  });

  it('should give a runtime on the starter model the skills of the shared profile', async () => {
    // Arrange
    const { port } = await world(
      { runtimes: {}, profiles: { 'ferretry-claude': { contents: ['skills/shared'] } } },
      { logins: [you], sources, pins: { 'claude:claude-you': 'claude-opus-5-5' } },
    );
    await port.get(runtime('claude-you'));

    // Act
    const layers = await port.layers(runtime('claude-you'));

    // Assert
    should(layers?.profile).equal('ferretry-claude');
    should(layers?.skills).deepEqual(['shared']);
  });

  it('should read the generated pinned profile no file holds, and let a runtime file name it', async () => {
    // Arrange — the roster shows the generated profile of claude-you's pinned model; an explicit runtime names it.
    const { port } = await world(
      { runtimes: { work: { login: 'claude-other', profile: PINNED } }, profiles: {} },
      { logins: [you, other], sources, pins: { 'claude:claude-you': 'claude-sonnet-5-5' } },
    );
    await port.get(runtime('claude-you'));

    // Act
    const resolved = await port.resolve(runtime('work'));
    const layers = await port.layers(runtime('work'));

    // Assert — admission agrees with the roster (it said the profile did not exist), and the layers are the built-in ones.
    should(resolved.ok).equal(true);
    should(layers?.profile).equal(PINNED);
    should(layers?.settings).deepEqual(['ferretry-claude-comfort']);
  });
});

describe('layers of a healthy runtime beside broken items elsewhere', () => {
  it('should not be refused by an unused profile with a base that is missing', async () => {
    // Arrange
    const { port } = await world(
      {
        runtimes: { work: { login: 'claude-you', profile: 'good' } },
        profiles: { good: { contents: ['skills/pdf'] }, unused: { contents: ['profile/nowhere'] } },
      },
      { logins: [you], sources },
    );

    // Act
    const layers = await port.layers(runtime('work'));

    // Assert
    should(layers?.skills).deepEqual(['pdf']);
  });

  it('should still be refused, in a sentence, by its own broken stack', async () => {
    // Arrange
    const { port } = await world(
      {
        runtimes: { work: { login: 'claude-you', profile: 'bad' } },
        profiles: { bad: { contents: ['profile/nowhere'] } },
      },
      { logins: [you], sources },
    );

    // Act
    const sentence = await port.layers(runtime('work')).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    // Assert
    should(sentence).containEql('nowhere');
  });
});

describe('a layer read asks Logins nothing', () => {
  it('should make no Logins call for a runtime present, gone or never derived', async () => {
    // Arrange — warm: a start (here a get) derived `claude-you` from its login before the reads.
    const { port, loginCalls } = await world(
      { runtimes: { work: { login: 'claude-other', profile: 'a' } }, profiles: { a: { contents: ['skills/pdf'] } } },
      { logins: [you, other], sources },
    );
    await port.get(runtime('claude-you'));
    loginCalls.length = 0;

    // Act
    const known = await port.layers(runtime('claude-you'));
    const file = await port.layers(runtime('work'));
    const gone = await port.layers(runtime('nobody'));

    // Assert
    should([known?.profile, file?.profile, gone]).deepEqual(['ferretry-claude', 'a', undefined]);
    should(loginCalls).deepEqual([]);
  });

  it('should make no Logins call on a cold start, answering what it knows', async () => {
    // Arrange — nothing has derived the login's runtime yet.
    const { port, loginCalls } = await world({ runtimes: {}, profiles: {} }, { logins: [you], sources });
    loginCalls.length = 0;

    // Act
    const layers = await port.layers(runtime('claude-you'));

    // Assert
    should(layers).equal(undefined);
    should(loginCalls).deepEqual([]);
  });

  it('should add no Logins call to the start that resolved the runtime', async () => {
    // Arrange
    const { port, loginCalls } = await world({ runtimes: {}, profiles: {} }, { logins: [you], sources });
    await port.resolve(runtime('claude-you'));
    const resolving = [...loginCalls];

    // Act
    await port.layers(runtime('claude-you'));

    // Assert
    should(loginCalls).deepEqual(resolving);
  });
});

describe('layers of a provider login seen for the first time', () => {
  // A Kimi-like environment login whose own catalog defaults to a model other than the harness starter, with nothing pinned yet.
  const KIMI = 'ferretry-claude-pinned-kimi-k3-1m';
  const kimiCatalog = {
    label: 'Kimi',
    docs: 'https://example.test/kimi',
    claude: {
      models: [
        {
          id: 'kimi-k3-1m',
          label: 'Kimi K3',
          tier: 'best',
          context: 1_000_000,
          efforts: ['low'],
          defaultEffort: 'low',
          default: true,
        },
      ],
    },
  };
  const base = modelSourcesOf({ ...TEST_STARTERS, claude: 'claude-opus-5-5' });
  const provider = {
    ...base,
    catalogs: { ...base.catalogs, kimi: kimiCatalog },
    presets: [{ id: 'kimi', catalog: 'kimi', variables: { claude: ['ANTHROPIC_BASE_URL'] } }],
  } as unknown as typeof base;
  const kimiKey = sampleLogin('kimi-key', { store: 'environment' });
  const templates = [{ kind: 'templates', id: 'kimi-key', harness: 'claude-code', preset: 'kimi' }] as never;

  it('should resolve the profile the roster shows, not the shared Opus one, before any pin is recorded', async () => {
    // Arrange — the shared profile carries skills; the Kimi profile (generated) carries none.
    const { port } = await world(
      { runtimes: {}, profiles: { 'ferretry-claude': { contents: ['skills/shared', 'settings/shared-comfort'] } } },
      { logins: [kimiKey], templates, sources: provider },
    );

    // Act
    const resolved = await port.resolve(runtime('kimi-key'));
    const layers = await port.layers(runtime('kimi-key'));

    // Assert
    should(resolved.ok).equal(true);
    should(layers?.profile).equal(KIMI);
    should(layers?.skills).deepEqual([]);
  });
});
