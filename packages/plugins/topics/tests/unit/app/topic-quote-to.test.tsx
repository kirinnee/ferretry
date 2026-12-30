/** WHERE WORDS MARKED ON A TOPIC GO WHEN NO MESSAGE BOX IS IN FRONT: the chat in front, else the topic's own ferret, only while the machine lists it by name. */
import { afterEach, describe, expect, it } from 'bun:test';
import { clearForegroundPinScope, type QuoteTo, setForegroundPinScope } from '@ferretry/app';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { CONVERSATION_KEEP_WORDS_HOOK } from '@ferretry/plugin-conversation/contract';
import { useQuoteTo } from '../../../app/lib/topic-quote-to.ts';
import { mountShell } from '../../support/app/topic-mount.tsx';
import { TopicShell } from '../../support/app/topic-shell.tsx';
import { DAEMON, topicWorld } from '../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
const scope = (ferretId: string) => ({ daemonId: DAEMON, ferretId });
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const kept: [string, string][] = [];
let seen: QuoteTo | undefined;
const keeper = { keep: (ferret: string, words: string) => void kept.push([ferret, words]) };

const wait = () => new Promise<void>(done => setTimeout(done, 30));

async function draw(options: {
  readonly lead: string | undefined;
  readonly listed: readonly string[];
  readonly hook?: unknown;
}) {
  const world = topicWorld();
  world.ferrets = options.listed.map(id => ({ id, name: id }));
  function Probe() {
    seen = useQuoteTo(world.client, DAEMON, options.lead);
    return <span data-to={seen?.ferret ?? ''}>{seen?.name ?? ''}</span>;
  }
  kept.length = 0;
  seen = undefined;
  mounted = await mountShell(
    <TopicShell hooks={options.hook === undefined ? {} : { [CONVERSATION_KEEP_WORDS_HOOK]: options.hook }}>
      <Probe />
    </TopicShell>,
  );
  await wait();
  return mounted.container.querySelector('[data-to]')?.getAttribute('data-to');
}

describe('the ferret a quote from a topic goes to', () => {
  it("is the topic's lead, named as the machine lists it, and puts the words behind that ferret's own", async () => {
    expect(await draw({ lead: 'zoe', listed: ['zoe'], hook: keeper })).toBe('zoe');
    expect(seen?.name).toBe('Zoe');
    seen?.keep('#T7\n> words');
    expect(kept).toEqual([['zoe', '#T7\n> words']]);
  });

  it('is the chat the page was opened from before the lead, when the machine lists it', async () => {
    const chat = scope('kai');
    setForegroundPinScope(chat);
    try {
      expect(await draw({ lead: 'zoe', listed: ['zoe', 'kai'], hook: keeper })).toBe('kai');
      expect(await draw({ lead: 'zoe', listed: ['zoe'], hook: keeper })).toBe('zoe');
    } finally {
      clearForegroundPinScope(chat);
    }
  });

  it('is none for a lead the machine does not list, no lead at all, or no Conversation: the quote is copied', async () => {
    expect(await draw({ lead: 'zoe', listed: [], hook: keeper })).toBe('');
    expect(await draw({ lead: undefined, listed: ['zoe'], hook: keeper })).toBe('');
    expect(await draw({ lead: 'zoe', listed: ['zoe'] })).toBe('');
    expect(await draw({ lead: 'zoe', listed: ['zoe'], hook: { not: 'a keeper' } })).toBe('');
  });
});
