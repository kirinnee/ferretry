import { afterAll, beforeAll, expect } from 'bun:test';
import { type PairedDevice, pairedDevice } from './paired-device.ts';
import { bootRealDaemon, type RealDaemon } from './real-daemon.ts';

/** What the two files of a top-level start share: one real daemon with five ferrets, and the owner's device. The harness programs are stand-ins on the `PATH`. */
export const ASKER = { id: 'fx-asker', mode: 'interactive' } as const;
export const HELPER = { id: 'fx-helper', mode: 'interactive', parent: ASKER.id } as const;
export const WORKER = { id: 'fx-worker', mode: 'auto', parent: ASKER.id } as const;
export const LOOPER = { id: 'fx-alone', mode: 'auto' } as const;
export const OTHER = { id: 'fx-other', mode: 'interactive' } as const;
export const MODELS = (first: string) => `models:\n  - claude-opus-5-5\n  - claude-sonnet-5-5\ndefault: ${first}\n`;
export const WHY = ['--why', 'It is work of its own.'];

interface Row {
  readonly id: string;
  readonly name: string;
  readonly parent?: string;
  readonly mode?: string;
  readonly secureBrowser?: boolean;
  readonly fast?: boolean;
}
interface Card {
  readonly id: string;
  readonly text: string;
}

/** Boots it before the rows of the file that calls this, and ends it after them. */
export function topLevelWorld({
  claude,
  ...options
}: {
  readonly preload?: string;
  readonly workOn?: boolean;
  readonly claude?: string;
} = {}) {
  let daemon: RealDaemon;
  let app: PairedDevice;
  beforeAll(async () => {
    app = await pairedDevice();
    daemon = await bootRealDaemon(
      [ASKER, HELPER, WORKER, LOOPER, OTHER],
      {
        ...app.seed,
        'config/logins/la.yaml': 'harness: claude-code\nstore: ferretry\n',
        'config/model-sets/set-a.yaml': MODELS('claude-opus-5-5'),
        'config/profiles/pa.yaml': 'contents:\n  - modelSets/set-a\n',
        'config/runtimes/ra.yaml': 'login: la\nprofile: pa\n',
        'config/runtimes.yaml': 'defaultRuntime: ra\n',
        // Where a ferret really starts, it runs without a memory slice of its own, as in the other worlds that start one.
        ...(claude === undefined ? {} : { 'config/limits.yaml': 'enabled: false\n' }),
        'state/logins/credentials/la/.credentials.json': JSON.stringify({
          claudeAiOauth: { accessToken: 'test-access', refreshToken: 'test-refresh', expiresAt: 4_102_444_800_000 },
        }),
        // This one is held to secure browsing.
        [`state/ferrets/${OTHER.id}/details.json`]: JSON.stringify({ format: 1, options: { secureBrowser: true } }),
        'config/packs.yaml': 'routing:\n  prompt: "Everyday coding: claude-opus-5-5."\n',
      },
      {
        ...options,
        // Both programs are stand-ins, whichever a file starts: a real codex further down the path, as GitHub's integration machines have
        // one, refuses every start of a test.
        programs: { claude: claude ?? '#!/bin/sh\nexec sleep 600\n', codex: '#!/bin/sh\nexit 0\n' },
      },
    );
    // A device that opens without its passkey: what a passkey guards is Gate's own test.
    expect((await daemon.call('PATCH', '/v1/security', { unlockOnOpen: false })).status).toBe(200);
  });
  afterAll(async () => await daemon?.dispose());

  const fleet = async (): Promise<Row[]> => {
    const body = JSON.parse((await daemon.call('GET', '/v1/ferrets')).text) as Row[] | { ferrets: Row[] };
    return Array.isArray(body) ? body : body.ferrets;
  };
  const agendaOf = (ferret: string) => `/v1/ferrets/${ferret}/agenda`;
  /** The top-level questions of this ferret that wait for the owner. */
  const open = async (ferret: string): Promise<Card[]> => {
    const { items } = JSON.parse((await daemon.call('GET', agendaOf(ferret))).text) as { items: { id: string }[] };
    return items
      .map(item => ({ id: item.id, text: JSON.stringify(item) }))
      .filter(each => each.text.includes('start a top-level ferret'));
  };
  const pressed = (id: string, choice: string, note?: string) => ({
    action: 'resolve',
    id,
    response: { kind: 'multiple-choice', choice },
    askVersion: 1,
    ...(note === undefined ? {} : { note }),
  });
  const press = async (ferret: string, id: string, choice: string, note?: string) =>
    await app.call(daemon, 'POST', agendaOf(ferret), pressed(id, choice, note));
  const asks = async (who: string, brief: string, ...more: string[]) =>
    await daemon.fy(who, ['new', '--top-level', '--runtime', 'ra', ...WHY, ...more, brief]);
  const one = async (ferret: string): Promise<Card> => {
    const cards = await open(ferret);
    expect(cards).toHaveLength(1);
    const card = cards[0] as Card;
    // The list holds its first lines; the item itself holds its tabs.
    const shown = await daemon.call('GET', `${agendaOf(ferret)}/${card.id}/document`);
    expect(shown.status, shown.text).toBe(200);
    return { id: card.id, text: `${card.text}\n${shown.text}` };
  };
  return {
    get daemon() {
      return daemon;
    },
    fleet,
    agendaOf,
    open,
    pressed,
    press,
    asks,
    one,
  };
}
