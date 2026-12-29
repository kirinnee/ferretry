import { describe, it } from 'bun:test';
import should from 'should';
import {
  type AskMode,
  askModeOf,
  AUTO_NOT_LOOKED,
  AUTO_RULES,
  FERRETRY_HARNESS_CONFIG,
  type HarnessConfig,
  HarnessConfigSchema,
  metaOf,
} from '../../../contract/index.ts';
import { type AutoAnswerPorts, autoAnswer } from '../../../daemon/lib/auto-answer.ts';

type Permissions = HarnessConfig['permissions'];

describe('what the settings file means for each of the two', () => {
  const ROWS: readonly (readonly [Permissions | undefined, AskMode, AskMode])[] = [
    [undefined, 'allow-once', 'auto'],
    ['default', 'allow-once', 'auto'],
    // A word a person wrote for both stays the word for both.
    ['ask', 'ask', 'ask'],
    ['auto', 'auto', 'auto'],
    ['allow-once', 'allow-once', 'allow-once'],
    [{}, 'allow-once', 'auto'],
    [{ free: 'auto' }, 'auto', 'auto'],
    [{ strict: 'ask' }, 'allow-once', 'ask'],
    [{ free: 'ask', strict: 'allow-once' }, 'ask', 'allow-once'],
  ];
  for (const [permissions, free, strict] of ROWS)
    it(`${JSON.stringify(permissions)}: free ${free}, strict ${strict}`, () => {
      const config = HarnessConfigSchema.parse(permissions === undefined ? {} : { permissions });
      should(askModeOf(config, 'free')).equal(free);
      should(askModeOf(config, 'strict')).equal(strict);
    });

  it('means the same with no file at all, and takes no other word', () => {
    should(askModeOf(undefined, 'free')).equal('allow-once');
    should(askModeOf(undefined, 'strict')).equal('auto');
    should(HarnessConfigSchema.safeParse({ permissions: { strict: 'default' } }).success).equal(false);
    should(HarnessConfigSchema.safeParse({ permissions: 'never' }).success).equal(false);
  });
});

describe('the longer yes', () => {
  const chat = { folder: '/w/garden', mark: '1 2 3' };
  const ports = (project: AutoAnswerPorts['project']): AutoAnswerPorts => ({
    neighbours: async () => [],
    realFolder: async path => path,
    beginsRepository: async () => true,
    project,
  });
  const call = (auto: object) => ({ _meta: metaOf({ auto } as never) });
  it('is offered for the project the daemon itself finds there, and only beside writing elsewhere', async () => {
    const seen: string[] = [];
    const found = ports(async folder => {
      seen.push(folder);
      return chat;
    });
    const writes = AUTO_RULES['write-outside'];
    should(await autoAnswer('f', call({ asks: 'write-outside', only: '/w/garden' }), found)).eql({
      asks: writes,
      chat,
    });
    should(await autoAnswer('f', call({ asks: 'write-outside' }), found)).eql({ asks: writes });
    should(await autoAnswer('f', call({ asks: 'publish', only: '/w/garden' }), found)).eql({
      asks: AUTO_RULES.publish,
    });
    should(seen).eql(['/w/garden']);
  });
  it('is not offered when the daemon finds no project there, or cannot look', async () => {
    const asks = { asks: AUTO_RULES['write-outside'] };
    const said = call({ asks: 'write-outside', only: '/w/garden' });
    should(
      await autoAnswer(
        'f',
        said,
        ports(async () => undefined),
      ),
    ).eql(asks);
    should(
      await autoAnswer(
        'f',
        said,
        ports(() => Promise.reject(new Error('disk'))),
      ),
    ).eql(asks);
  });
});

describe('an edit that asks less is held for the owner', () => {
  const held = (before: Permissions | undefined, after: Permissions | undefined): readonly string[] => {
    const file = (permissions: Permissions | undefined) =>
      permissions === undefined ? undefined : HarnessConfigSchema.parse({ permissions });
    return FERRETRY_HARNESS_CONFIG.loosens?.(file(before), file(after)) ?? [];
  };
  const FREE_AUTO = 'Ferretry Free ferrets now ask only for what looks risky';
  const FREE_NEVER = 'Ferretry Free ferrets now run every tool without asking';
  const STRICT_AUTO = 'Ferretry Strict ferrets now ask only for what looks risky';
  const STRICT_NEVER = 'Ferretry Strict ferrets now run every tool without asking';
  const ROWS: readonly (readonly [Permissions | undefined, Permissions | undefined, readonly string[]])[] = [
    [undefined, 'default', []],
    [undefined, { free: 'allow-once', strict: 'auto' }, []],
    [undefined, 'ask', []],
    [undefined, 'allow-once', [STRICT_NEVER]],
    ['ask', undefined, [FREE_NEVER, STRICT_AUTO]],
    ['ask', 'auto', [FREE_AUTO, STRICT_AUTO]],
    ['ask', { free: 'ask', strict: 'auto' }, [STRICT_AUTO]],
    ['ask', { free: 'ask' }, [STRICT_AUTO]],
    ['auto', 'allow-once', [FREE_NEVER, STRICT_NEVER]],
    ['auto', { free: 'ask', strict: 'allow-once' }, [STRICT_NEVER]],
    ['allow-once', 'auto', []],
    [{ free: 'auto', strict: 'auto' }, 'auto', []],
  ];
  for (const [before, after, words] of ROWS)
    it(`${JSON.stringify(before)} to ${JSON.stringify(after)}`, () => void should(held(before, after)).eql([...words]));
});

describe('what Auto answers to one question', () => {
  const ports = (over: Partial<AutoAnswerPorts> = {}): AutoAnswerPorts => ({
    neighbours: async () => [],
    realFolder: async path => path,
    beginsRepository: async () => false,
    project: async () => undefined,
    ...over,
  });
  const asked = (auto: Parameters<typeof metaOf>[0]): Record<string, unknown> => ({
    toolCallId: 't',
    _meta: metaOf(auto),
  });
  const OTHERS = { asks: AUTO_RULES['others-work'] };

  it('goes at once, or asks with the sentence of the rule', () => {
    should(autoAnswer('f1', asked({ auto: { goes: true, folders: [] } }), ports())).eql({ goes: true });
    should(autoAnswer('f1', asked({ auto: { asks: 'system' } }), ports())).eql({ asks: AUTO_RULES.system });
  });

  it('sends back what nobody has to decide', () => {
    should(autoAnswer('f1', asked({ auto: { asks: 'steps' } }), ports())).eql({ refuses: AUTO_RULES.steps });
  });

  it('asks when the agent said nothing, or something else', () => {
    should(autoAnswer('f1', { toolCallId: 't' }, ports())).eql({ asks: AUTO_NOT_LOOKED });
    should(autoAnswer('f1', { _meta: { 'ferretry.dev': { auto: { goes: 'yes' } } } }, ports())).eql({
      asks: AUTO_NOT_LOOKED,
    });
  });

  it('asks for a worktree another ferret works in', async () => {
    const at = async (folder: string, over: Partial<AutoAnswerPorts> = {}) =>
      await autoAnswer(
        'f1',
        asked({ auto: { goes: true, folders: ['/w/a', '/w/b'] } }),
        ports({ neighbours: async ferret => (ferret === 'f1' ? [{ folder }] : []), ...over }),
      );
    should(await at('/w/b')).eql(OTHERS);
    should(await at('/w/b/src/lib')).eql(OTHERS);
    should(await at('/w/bee')).eql({ goes: true });
    should(await at('/w')).eql({ goes: true });
    // By its real place, and only when it is there.
    should(await at('/link', { realFolder: async () => '/w/a' })).eql(OTHERS);
    should(await at('/w/a', { realFolder: async () => undefined })).eql({ goes: true });
    // A worktree of its own that lies inside.
    should(await at('/w/a/trees/c/src', { beginsRepository: async folder => folder === '/w/a/trees/c' })).eql({
      goes: true,
    });
  });

  it('asks when nobody can say who else is running', async () => {
    const failing = ports({
      neighbours: async () => {
        throw new Error('gone');
      },
    });
    should(await autoAnswer('f1', asked({ auto: { goes: true, folders: ['/w/a'] } }), failing)).eql(OTHERS);
  });
});
