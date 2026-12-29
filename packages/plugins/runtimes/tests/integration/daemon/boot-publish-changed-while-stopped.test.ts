/**
 * WHAT AN OWNER CHANGED WHILE THE DAEMON WAS STOPPED: the one automatic resume after its start runs on the new row. The world is in
 * `support/boot-publish-world.ts`.
 */
import { expect, setDefaultTimeout, test } from 'bun:test';

import {
  ADDRESS,
  COMPANIES,
  type computer,
  endWorldsAfterEach,
  modelsOf,
  OTHER,
  PUBLISHED,
  usedComputer,
} from '../support/boot-publish-world.ts';

setDefaultTimeout(60_000);
endWorldsAfterEach();

/** What an owner changes while the daemon is stopped, and the models the runtime starts on then. */
const CHANGED: Record<
  string,
  {
    readonly before?: (it: Awaited<ReturnType<typeof computer>>) => void;
    readonly change: (it: Awaited<ReturnType<typeof computer>>) => void;
    readonly runtime?: string;
    readonly models: Readonly<Record<string, string>>;
    readonly address?: string;
  }
> = {
  'its file names a login of no other company': {
    change: it => {
      it.setLogins({ glm: 'glm', own: 'glm', plain: 'none' });
      it.config.runtimes['my-own'] = { login: 'plain', profile: 'mine' };
    },
    models: {},
  },
  "its login became another company's": {
    change: it => it.setLogins({ glm: 'glm', own: 'other' }),
    models: OTHER,
    address: COMPANIES.other.address,
  },
  "its login was a sign-in and became a company's key": {
    before: it => it.setLogins({ glm: 'glm', own: 'none' }),
    change: it => it.setLogins({ glm: 'glm', own: 'other' }),
    models: OTHER,
    address: COMPANIES.other.address,
  },
  'its file names another profile, which names another model': {
    change: it => {
      it.config.runtimes['my-own'] = { login: 'own', profile: 'quick' };
    },
    models: { ...PUBLISHED, ANTHROPIC_MODEL: 'glm-5.3-flash' },
  },
  'its model set names another model': {
    change: it => {
      it.config['model-sets'].mine = { models: ['glm-5.3-flash'], default: 'glm-5.3-flash' };
    },
    models: { ...PUBLISHED, ANTHROPIC_MODEL: 'glm-5.3-flash' },
  },
  'its model set names a slot of the company': {
    before: it => {
      it.config['model-sets'].mine = { models: ['glm-5.3-flash'], default: 'glm-5.3-flash' };
    },
    change: it => {
      it.config['model-sets'].mine = { models: ['opus'], default: 'opus' };
    },
    models: PUBLISHED,
  },
  'its model set names a model only the release knows': {
    change: it => {
      it.config['model-sets'].mine = { models: ['glm-5.4'], default: 'glm-5.4' };
    },
    models: {
      ANTHROPIC_MODEL: 'glm-5.4',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.4',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash',
    },
  },
  'its settings name another model for a slot': {
    before: it => {
      it.settings.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'glm-5.3';
    },
    change: it => {
      it.settings.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'glm-5.3-flash';
    },
    models: { ...PUBLISHED, ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.3-flash' },
  },
  'its settings name another model for a slot only the published catalog has': {
    change: it => {
      it.settings.env.CLAUDE_CODE_SUBAGENT_MODEL = 'glm-5.3';
    },
    models: { ...PUBLISHED, CLAUDE_CODE_SUBAGENT_MODEL: 'glm-5.3' },
  },
  'it is new': {
    change: it => {
      it.config.runtimes['my-second'] = { login: 'own', profile: 'quick' };
    },
    runtime: 'my-second',
    models: {
      ANTHROPIC_MODEL: 'glm-5.3-flash',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.4',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash',
    },
  },
};

test.each(Object.entries(CHANGED))(
  'a runtime changed while the daemon was stopped, and the one automatic resume after its start: it runs on the new row: %s',
  async (_what, { before, change, runtime = 'my-own', models, address = ADDRESS }) => {
    const it = await usedComputer(before);
    change(it);
    await it.restart();

    // Asked before anything the daemon does after its start.
    const resumed = it.resume(runtime);
    await it.begin();

    const { refused, env } = await resumed;
    expect(refused).toBeUndefined();
    expect(modelsOf(env)).toEqual(models);
    const row = (await it.rows()).find(published => published.displayName === runtime);
    if (Object.keys(models).length > 0) expect(row?.launchEnv?.ANTHROPIC_BASE_URL).toBe(address);
    // The runtime nobody changed keeps its good row.
    expect((await it.start('glm')).env).toMatchObject(PUBLISHED);
  },
);
