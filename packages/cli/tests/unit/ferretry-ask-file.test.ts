/** The app's reading and edit of `harness-ferretry.yaml` (Runtimes) against its owner's (the Ferretry harness): neither may import the other. */
import { describe, it } from 'bun:test';
import { askModeOf, HarnessConfigSchema } from '@ferretry/plugin-ferretry-harness/contract';
import {
  FERRETRY_AGENTS,
  FERRETRY_ASK_WAYS,
  ferretryAsksOf,
  withFerretryAsk,
} from '@ferretry/plugin-runtimes/contract';
import { readConfigText } from '@ferretry/std/yaml';
import should from 'should';

const meansToTheHarness = (text: string) => {
  const read = readConfigText(text);
  const config = HarnessConfigSchema.safeParse(read.ok ? (read.read.value ?? {}) : undefined);
  return config.success ? { free: askModeOf(config.data, 'free'), strict: askModeOf(config.data, 'strict') } : null;
};

const FILES = [
  '',
  '# only words\n',
  'showApps: false\n',
  'permissions: default\n',
  'permissions: ask\n',
  'permissions: auto\n',
  'permissions: allow-once\n',
  'permissions: {}\n',
  'permissions:\n  free: ask\n',
  'permissions:\n  strict: allow-once # mine\n',
  'permissions:\n  free: auto\n  strict: ask\n',
  'permissions: never\n',
  'permissions:\n  free: default\n',
  'permissions:\n  other: ask\n',
];

describe('how the questions of Ferretry’s own agents are met, as its file says it', () => {
  for (const text of FILES)
    it(`is read alike by the app and the harness: ${JSON.stringify(text)}`, () => {
      const app = ferretryAsksOf(text);
      should(app).eql(meansToTheHarness(text));
      if (app === null) return void should(withFerretryAsk(text, 'free', 'ask')).equal(null);
      for (const agent of FERRETRY_AGENTS)
        for (const way of FERRETRY_ASK_WAYS) {
          const edited = withFerretryAsk(text, agent, way) ?? 'nothing: [';
          should(meansToTheHarness(edited)).eql({ ...app, [agent]: way });
          if (app[agent] === way) should(edited).equal(text);
        }
    });

  it('leaves the rest of the file as it was, and does not touch one it cannot read', () => {
    should(withFerretryAsk('# mine\nshowApps: false # no\n', 'free', 'auto')).equal(
      '# mine\nshowApps: false # no\npermissions:\n  free: auto\n',
    );
    should(withFerretryAsk('permissions: [', 'free', 'auto')).equal(null);
    should(withFerretryAsk('- a list\n', 'free', 'auto')).equal(null);
  });
});
