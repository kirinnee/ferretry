import { describe, it } from 'bun:test';
import should from 'should';
import {
  CHAT_LEAD_HIS_MS,
  CHAT_LEAD_UNREAD_MS,
  CHAT_LEAD_WINDOW_MS,
  ChatLeads,
  type ChatLeadAnswer,
  type ChatLeadPorts,
  type WardenSessionView,
  chatLeadMessage,
  letterAnswer,
  wordFate,
} from '../../daemon/lib/index.ts';
import { session } from './sweep-harness.ts';

/** What the Warden tells a lead the owner chats with: one ordinary message for one look, and the way up when the lead does not take it. */

interface Spec {
  readonly id: string;
  readonly parent?: string;
  readonly mode?: 'auto' | 'interactive';
  readonly status?: string;
}

const view = (spec: Spec): WardenSessionView => {
  const base = session({ id: spec.id, status: (spec.status ?? 'running') as never, mode: spec.mode ?? 'auto' });
  return { ...base, config: { ...base.config, ...(spec.parent === undefined ? {} : { parent: spec.parent }) } };
};

function world(...specs: readonly Spec[]) {
  let stored: Readonly<Record<string, readonly string[]>> = {};
  let ids = 0;
  const w = {
    now: 1_000_000,
    fleet: specs.map(view),
    /** Whether every record was read; not just after a start. */
    whole: true,
    offline: false,
    on: true,
    held: new Set<string>(),
    /** What the ordinary send answers. */
    answer: 'took' as ChatLeadAnswer,
    passiveRefused: false,
    ownerRefused: false,
    sent: [] as { lead: string; message: string; id: string }[],
    passive: [] as { lead: string; message: string }[],
    owner: [] as { lead: string; words: readonly string[] }[],
    /** The ferrets that hang, and the owner's notices of them. */
    hangs: new Set<string>(),
    hung: [] as string[],
    /** `lead>ferret`: when it sent it something. */
    acted: new Map<string, number>(),
    logged: [] as string[],
    stored: () => stored,
    damage: (lead: string, text: string) => {
      stored = { ...stored, [lead]: [text] };
    },
  };
  const ports: ChatLeadPorts = {
    offline: async () => w.offline,
    wardenOn: async () => w.on,
    fleet: async () => w.fleet,
    rosterWhole: async () => w.whole,
    held: lead => w.held.has(lead),
    send: async (lead, message, id) => {
      w.sent.push({ lead, message, id });
      return w.answer;
    },
    passive: async (lead, message) => {
      if (w.passiveRefused) throw new Error('refused');
      w.passive.push({ lead, message });
    },
    owner: async (lead, words) => {
      if (w.ownerRefused) return false;
      w.owner.push({ lead, words });
      return true;
    },
    ownerHang: async notice => {
      if (w.ownerRefused) return false;
      w.hung.push(notice.subject);
      return true;
    },
    stillHangs: async ferret => w.hangs.has(ferret),
    leadSent: async (lead, ferret, after) => {
      const sent = w.acted.get(`${lead}>${ferret}`);
      return sent !== undefined && sent > after ? sent : undefined;
    },
    mask: async text => text.replaceAll('hidden', '[masked]'),
    memory: {
      read: async () => stored,
      write: async posts => {
        stored = posts;
      },
    },
    log: what => void w.logged.push(what),
    token: () => {
      ids += 1;
      return `token-${String(ids)}`;
    },
    nowMs: () => w.now,
  };
  const leads = new ChatLeads(ports);
  const later = async (ms: number): Promise<void> => {
    w.now += ms;
    await leads.look();
  };
  return Object.assign(w, { leads, later, ports });
}

const CHAT: Spec = { id: 'chat', mode: 'interactive' };

describe('a word for a lead the owner chats with', () => {
  it('should not be taken for a lead that works alone, nor for one nobody knows', async () => {
    const w = world({ id: 'boss' });
    should(await w.leads.take({ lead: 'boss', message: 'one' })).be.false();
    should(await w.leads.take({ lead: 'gone', message: 'one' })).be.false();
    should(w.stored()).eql({});
    // But the word of a ferret that hangs wakes that one too.
    const hang = { sessionId: 'kid', sourceRef: 'r', subject: 's', why: 'w' };
    should(await w.leads.take({ lead: 'boss', message: 'kid does not answer', hang })).be.true();
  });

  it('should go as ONE ordinary message with all that came within the minute, a line for each, masked, and only once', async () => {
    const w = world(CHAT);
    should(await w.leads.take({ lead: 'chat', message: 'alpha stopped hidden', id: 'a' })).be.true();
    await w.later(CHAT_LEAD_WINDOW_MS / 2);
    should(await w.leads.take({ lead: 'chat', message: 'beta waits', id: 'b' })).be.true();
    await w.leads.take({ lead: 'chat', message: 'beta waits', id: 'b' });
    should(w.sent).eql([]);

    await w.later(CHAT_LEAD_WINDOW_MS / 2);
    should(w.sent.map(({ lead, message }) => ({ lead, message }))).eql([
      { lead: 'chat', message: 'The Warden has 2 things for you:\n1. alpha stopped [masked]\n2. beta waits' },
    ]);

    // Told: an id that went is not told again, also when its caller asks once more after a crash.
    await w.leads.take({ lead: 'chat', message: 'alpha stopped hidden', id: 'a' });
    await w.later(CHAT_LEAD_WINDOW_MS);
    should(w.sent).have.length(1);
    should(w.logged).eql(['warden.chat_lead_told']);
  });

  it('should be the message as it is when it is the only one', () => {
    should(chatLeadMessage(['alpha stopped'])).equal('alpha stopped');
  });

  it('should be asked again under the same id while it waits, and take no later word into it', async () => {
    const w = world(CHAT);
    w.answer = 'no';
    await w.leads.take({ lead: 'chat', message: 'first' });
    await w.later(CHAT_LEAD_WINDOW_MS);
    await w.leads.take({ lead: 'chat', message: 'second' });
    await w.later(10_000);
    w.answer = 'took';
    await w.later(10_000);
    should(w.sent.map(each => each.message)).eql(['first', 'first', 'first']);
    should(new Set(w.sent.map(each => each.id)).size).equal(1);

    await w.later(CHAT_LEAD_WINDOW_MS);
    should(w.sent.at(-1)?.message).equal('second');
    should(w.owner).eql([]);
  });

  it('should wait, and count no time, while the internet is down or the Warden is off', async () => {
    const w = world({ ...CHAT, parent: 'top' }, { id: 'top' });
    await w.leads.take({ lead: 'chat', message: 'first' });
    w.offline = true;
    await w.later(CHAT_LEAD_UNREAD_MS);
    w.offline = false;
    w.on = false;
    await w.later(CHAT_LEAD_UNREAD_MS);
    should([w.sent, w.passive, w.owner]).eql([[], [], []]);
    w.on = true;
    await w.later(10_000);
    should(w.sent).have.length(1);
  });

  it('should drop what is a day old, and read a damaged entry as nothing waiting', async () => {
    const w = world(CHAT);
    await w.leads.take({ lead: 'chat', message: 'old' });
    await w.later(24 * 60 * 60_000);
    w.damage('chat', '{');
    await w.later(CHAT_LEAD_WINDOW_MS);
    w.damage('chat', '{"words":3}');
    await w.later(CHAT_LEAD_WINDOW_MS);
    should([w.sent, w.owner]).eql([[], []]);
  });

  it('should carry twenty words at most, and the rest with the next message', async () => {
    const w = world(CHAT);
    for (let at = 1; at <= 21; at += 1) await w.leads.take({ lead: 'chat', message: `word ${String(at)}` });
    await w.later(CHAT_LEAD_WINDOW_MS);
    await w.later(10_000);
    should(w.sent).have.length(2);
    should(w.sent[0]?.message).startWith('The Warden has 20 things for you:');
    should(w.sent[1]?.message).equal('word 21');
  });
});

describe('to the parent, then to the parent', () => {
  it('should go to the next lead above after ten minutes, and never to the owner while one is there', async () => {
    const w = world({ ...CHAT, parent: 'boss' }, { id: 'boss' });
    w.held.add('chat');
    await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
    await w.later(CHAT_LEAD_WINDOW_MS);
    await w.later(CHAT_LEAD_UNREAD_MS - 1);
    should([w.sent, w.passive]).eql([[], []]);
    w.held.clear();
    w.answer = 'no';
    await w.later(CHAT_LEAD_WINDOW_MS);
    should(w.passive).eql([{ lead: 'boss', message: 'alpha stopped' }]);
    await w.later(CHAT_LEAD_UNREAD_MS);
    should([w.sent.length, w.passive.length, w.owner]).eql([1, 1, []]);
  });

  it('should wait anew at a lead above that the owner chats with too', async () => {
    const w = world({ ...CHAT, parent: 'upper' }, { id: 'upper', mode: 'interactive' });
    w.held.add('chat');
    await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
    await w.later(CHAT_LEAD_WINDOW_MS);
    await w.later(CHAT_LEAD_UNREAD_MS);
    should(w.sent).eql([]);
    await w.later(CHAT_LEAD_WINDOW_MS);
    should(w.sent.map(({ lead, message }) => ({ lead, message }))).eql([{ lead: 'upper', message: 'alpha stopped' }]);
  });

  it('should pass a lead that ended at once, and one above that refuses', async () => {
    const w = world({ ...CHAT, parent: 'boss' }, { id: 'boss', parent: 'upper' }, { id: 'upper', mode: 'interactive' });
    await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
    w.fleet = [view({ ...CHAT, parent: 'boss', status: 'completed' }), ...w.fleet.slice(1)];
    w.passiveRefused = true;
    await w.later(CHAT_LEAD_WINDOW_MS);
    await w.later(CHAT_LEAD_WINDOW_MS);
    should(w.sent.map(({ lead, message }) => ({ lead, message }))).eql([{ lead: 'upper', message: 'alpha stopped' }]);
    should(w.owner).eql([]);
  });

  it('should be the owner’s one quiet notice only when no lead is left, tried again while it is refused', async () => {
    const w = world(CHAT);
    w.answer = 'no';
    w.ownerRefused = true;
    await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
    await w.leads.take({ lead: 'chat', message: 'beta waits' });
    await w.later(CHAT_LEAD_WINDOW_MS);
    await w.later(CHAT_LEAD_UNREAD_MS);
    should(w.owner).eql([]);
    w.ownerRefused = false;
    await w.later(10_000);
    should(w.owner).eql([{ lead: 'chat', words: ['alpha stopped', 'beta waits'] }]);
    await w.later(CHAT_LEAD_UNREAD_MS);
    should(w.owner).have.length(1);
  });

  it('should never give the owner a word that is for leads alone, also not after it was handed on', async () => {
    const w = world({ ...CHAT, parent: 'upper' }, { id: 'upper', mode: 'interactive' });
    w.answer = 'no';
    await w.leads.take({ lead: 'chat', message: 'for leads', leadOnly: true });
    await w.leads.take({ lead: 'chat', message: 'for anybody' });
    for (let at = 0; at < 2; at += 1) {
      await w.later(CHAT_LEAD_WINDOW_MS);
      await w.later(CHAT_LEAD_UNREAD_MS);
    }
    should(w.owner).eql([{ lead: 'upper', words: ['for anybody'] }]);

    const alone = world(CHAT);
    alone.answer = 'no';
    await alone.leads.take({ lead: 'chat', message: 'for leads', leadOnly: true });
    await alone.later(CHAT_LEAD_WINDOW_MS);
    await alone.later(CHAT_LEAD_UNREAD_MS);
    await alone.later(CHAT_LEAD_WINDOW_MS);
    should(alone.owner).eql([]);
    should(alone.logged).eql(['warden.chat_lead_unheard']);
  });

  it('should drop a word for one lead alone that it did not take: whoever gave it goes to the next one', async () => {
    const w = world({ ...CHAT, parent: 'upper' }, { id: 'upper', mode: 'interactive' });
    w.answer = 'no';
    await w.leads.take({ lead: 'chat', message: 'stuck work', stays: true });
    await w.later(CHAT_LEAD_WINDOW_MS);
    await w.later(CHAT_LEAD_UNREAD_MS);
    w.answer = 'took';
    await w.later(CHAT_LEAD_WINDOW_MS);
    await w.later(CHAT_LEAD_WINDOW_MS);
    should(w.owner).eql([]);
    should(w.logged).eql([]);
  });

  const MIN = 60_000;
  /** The owner is at the lead: their hold, or their words in its box. */
  const atIt = {
    hold: (w: ReturnType<typeof world>, there: boolean): void => {
      if (there) w.held.add('chat');
      else w.held.delete('chat');
    },
    words: (w: ReturnType<typeof world>, there: boolean): void => {
      w.answer = there ? 'his' : 'took';
    },
    kept: (w: ReturnType<typeof world>, there: boolean): void => {
      w.answer = there ? 'his-kept' : 'took';
    },
  };
  const minutes = async (w: ReturnType<typeof world>, count: number): Promise<void> => {
    for (let at = 0; at < count; at += 1) await w.later(MIN);
  };

  it('should go to the lead above after ten minutes also while the owner is at the first one', async () => {
    for (const set of Object.values(atIt)) {
      const w = world({ ...CHAT, parent: 'boss' }, { id: 'boss' });
      set(w, true);
      await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
      await minutes(w, 10);
      should(w.passive).eql([]);
      await minutes(w, 1);
      should(w.passive).eql([{ lead: 'boss', message: 'alpha stopped' }]);
      should(w.owner).eql([]);
    }
  });

  it('should be no notice for the owner while they are at the only lead, but after two hours', async () => {
    should(CHAT_LEAD_HIS_MS).equal(120 * MIN);
    for (const set of Object.values(atIt)) {
      const w = world(CHAT);
      set(w, true);
      await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
      await minutes(w, 110);
      should(w.owner).eql([]);
      await minutes(w, 11);
      should(w.owner).eql([{ lead: 'chat', words: ['alpha stopped'] }]);
    }
  });

  it('should reach the only lead once the owner lets go after an hour, and never be a notice', async () => {
    for (const set of Object.values(atIt)) {
      const w = world(CHAT);
      set(w, true);
      await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
      await minutes(w, 60);
      set(w, false);
      await minutes(w, 1);
      should(w.sent.at(-1)?.message).equal('alpha stopped');
      const sent = w.sent.length;
      await minutes(w, 120);
      should([w.sent.length, w.owner]).eql([sent, []]);
    }
  });

  it('should give the lead its ten minutes again after the owner let go, before they hear it', async () => {
    const w = world(CHAT);
    w.held.add('chat');
    await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
    await minutes(w, 60);
    w.held.clear();
    w.answer = 'no';
    await minutes(w, 9);
    should(w.owner).eql([]);
    await minutes(w, 2);
    should(w.owner).have.length(1);
  });

  it('should not call a hold that is not known the owner’s, and type nothing', async () => {
    const w = world(CHAT);
    (w.ports as { held: ChatLeadPorts['held'] }).held = () => undefined;
    await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
    await minutes(w, 32);
    should([w.sent, w.owner.length]).eql([[], 1]);
  });

  const hang = (sessionId: string) => ({
    sessionId,
    sourceRef: `r.${sessionId}`,
    subject: `${sessionId} hangs`,
    why: 'It hangs.',
  });

  it('should end as the one notice of a ferret that hangs, beside the joined one of the other words', async () => {
    const w = world({ ...CHAT, parent: 'upper' }, { id: 'upper', mode: 'interactive' });
    w.answer = 'no';
    w.hangs.add('kid');
    await w.leads.take({ lead: 'chat', message: 'kid does not answer', id: 'k', hang: hang('kid') });
    await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
    await w.later(CHAT_LEAD_WINDOW_MS);
    await w.later(CHAT_LEAD_UNREAD_MS);
    should([w.hung, w.owner]).eql([[], []]);
    await w.later(CHAT_LEAD_WINDOW_MS);
    w.ownerRefused = true;
    await w.later(CHAT_LEAD_UNREAD_MS);
    should([w.hung, w.owner]).eql([[], []]);
    w.ownerRefused = false;
    await w.later(10_000);
    await w.later(CHAT_LEAD_UNREAD_MS);
    should([w.hung, w.owner]).eql([['kid hangs'], [{ lead: 'upper', words: ['alpha stopped'] }]]);
  });

  it('should follow a ferret that hangs also when its lead has the word: the next lead, then the owner, once', async () => {
    for (const mode of ['auto', 'interactive'] as const) {
      const w = world({ ...CHAT, parent: 'boss' }, { id: 'boss', mode }, { id: 'kid', parent: 'chat' });
      w.hangs.add('kid');
      await w.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
      await minutes(w, 10);
      const heard = () => w.sent.map(each => each.lead);
      should(heard()).eql(['chat']);
      should((await w.leads.hangs()).map(({ ferret, to }) => [ferret, to])).eql([['kid', 'chat']]);
      await minutes(w, 4);
      should(heard()).eql(['chat', 'boss']);
      should(w.hung).eql([]);
      should((await w.leads.hangs()).map(({ ferret, to }) => [ferret, to])).eql([['kid', 'boss']]);
      await minutes(w, 12);
      should(w.hung).eql(['kid hangs']);
      await minutes(w, 120);
      should([heard(), w.hung, w.owner, w.passive]).eql([['chat', 'boss'], ['kid hangs'], [], []]);
    }
  });

  it('should follow no further one that works again or was stopped, nor any other word', async () => {
    for (const helped of ['works', 'stopped', 'gone'] as const) {
      const w = world(CHAT, { id: 'kid', parent: 'chat' });
      w.hangs.add('kid');
      await w.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
      await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
      await minutes(w, 10);
      should(w.sent).have.length(1);
      if (helped === 'works') w.hangs.clear();
      else
        w.fleet = [view(CHAT), ...(helped === 'gone' ? [] : [view({ id: 'kid', parent: 'chat', status: 'stopped' })])];
      await minutes(w, 60);
      should([w.sent.length, w.hung, w.owner]).eql([1, [], []]);
    }
  });

  it('should wait for a lead in the middle of a turn, ten minutes from its end, two hours at most', async () => {
    const untaken = async (busyFor: number, whole: number) => {
      const w = world({ ...CHAT, parent: 'boss' }, { id: 'boss' }, { id: 'kid', parent: 'chat' });
      w.answer = 'busy';
      await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
      await minutes(w, busyFor);
      const early = [w.passive.length, w.owner.length];
      if (busyFor < whole) w.answer = 'no';
      await minutes(w, whole - busyFor);
      return [...early, w.passive.length, w.owner.length];
    };
    should(await untaken(40, 45)).eql([0, 0, 0, 0]);
    should(await untaken(40, 55)).eql([0, 0, 1, 0]);
    should(await untaken(125, 125)).eql([1, 0, 1, 0]);

    // The usual end: it gets it when the turn is over, once, and nobody else hears.
    const w = world(CHAT);
    w.answer = 'busy';
    await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
    await minutes(w, 40);
    w.answer = 'took';
    await minutes(w, 60);
    should(new Set(w.sent.map(each => each.id)).size).equal(1);
    should([w.logged, w.owner]).eql([['warden.chat_lead_told'], []]);
  });

  it('should hold a message without proof as the lead’s own while its turn runs, whatever its fate; only one taken back is lost', () => {
    const fates = ['accepted', 'queued', 'delivered', 'unaccounted', 'timed_out', 'cancelled'] as const;
    should(fates.map(fate => wordFate(fate, undefined))).eql(['busy', 'busy', 'took', 'kept', 'kept', 'no']);
    should(['busy', 'compacting', 'launching', 'unreadable', 'stopped'].map(why => wordFate('accepted', why))).eql([
      'busy',
      'busy',
      'kept',
      'kept',
      'kept',
    ]);
    for (const why of ['question', 'dialog', 'draft', 'typing']) should(wordFate('accepted', why)).equal('his-kept');
  });

  it('should take a refusal for a letter the lead does not have only where nothing was kept', () => {
    should(letterAnswer({ ok: true, value: { fate: 'accepted', waitReason: 'busy' } }, true)).equal('busy');
    const refused = (code: string) => [false, true].map(asks => letterAnswer({ ok: false, error: { code } }, asks));
    for (const code of ['send_unconfirmed', 'session_send_failed', 'send_refused', 'a code nobody knows yet'])
      should(refused(code)).eql(['kept', 'his-kept']);
    for (const code of ['session_launching', 'not_found', 'invalid']) should(refused(code)).eql(['no', 'his']);
    should(refused('composer_occupied')).eql(['his', 'his']);
  });

  it('should pass nobody over in the middle of a turn for a message without proof, and ten minutes after the first turn', async () => {
    const goesUpAt = async (work: number, rest: number, answer: ChatLeadAnswer = 'kept'): Promise<number> => {
      const w = world({ ...CHAT, parent: 'boss' }, { id: 'boss' });
      const [chat, boss] = w.fleet as [WardenSessionView, WardenSessionView];
      const turn = (turnState: 'working' | 'your-turn'): void => {
        const turnStateAt = new Date(w.now).toISOString();
        w.fleet = [{ ...chat, state: { ...chat.state, turnState, turnStateAt } }, boss];
      };
      w.answer = answer;
      await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
      for (let minute = 0; minute < 150; minute += 1) {
        if (w.passive.length > 0) return minute;
        if (minute % (work + rest) === 0) turn('working');
        if (minute % (work + rest) === work) turn('your-turn');
        await minutes(w, 1);
      }
      return Number.POSITIVE_INFINITY;
    };
    // At rest all the while: ten minutes from the try, as before. One long turn: ten minutes after its end, never in it.
    should(await goesUpAt(0, 200)).equal(11);
    should(await goesUpAt(40, 200)).equal(50);
    // Many short turns: counted from the end of the first, and over at rest.
    should(await goesUpAt(3, 2)).equal(14);
    // A turn without an end: two hours are the most. Refused or taken back: no turn can bring it any more.
    should(await goesUpAt(200, 1)).equal(121);
    should(await goesUpAt(200, 1, 'no')).equal(11);
  });

  it('should give a lead its ten minutes again with each thing it sends the ferret, and go on up when that did not help', async () => {
    const w = world({ ...CHAT, parent: 'boss' }, { id: 'boss' }, { id: 'kid', parent: 'chat' });
    w.hangs.add('kid');
    await w.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
    for (let acts = 0; acts < 3; acts += 1) {
      await minutes(w, 9);
      w.acted.set('chat>kid', w.now);
    }
    await minutes(w, 9);
    should(w.sent.map(each => each.lead)).eql(['chat']);
    await minutes(w, 15);
    should(w.sent.map(each => each.lead)).eql(['chat', 'boss']);
    await minutes(w, 15);
    should(w.hung).eql(['kid hangs']);
  });

  it('should say that a lead has the word since it first had it, whatever it sent the ferret since', async () => {
    const w = world({ ...CHAT, parent: 'boss' }, { id: 'boss' }, { id: 'kid', parent: 'chat' });
    w.hangs.add('kid');
    await w.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
    await minutes(w, 2);
    const first = await w.leads.hangs();
    should(first.map(({ ferret, to }) => [ferret, to])).eql([['kid', 'chat']]);
    await minutes(w, 3);
    w.acted.set('chat>kid', w.now);
    // Past its first ten minutes, so what it sent was looked up and its time has begun anew.
    await minutes(w, 8);
    should(w.sent.map(each => each.lead)).eql(['chat']);
    should(await w.leads.hangs()).eql(first);
  });

  it('should go on up two hours after the first word, though the lead still writes to the ferret that hangs', async () => {
    const w = world({ ...CHAT, parent: 'boss' }, { id: 'boss' }, { id: 'kid', parent: 'chat' });
    w.hangs.add('kid');
    await w.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
    let up = 0;
    for (let minute = 1; minute <= 180 && up === 0; minute += 1) {
      await minutes(w, 1);
      if (minute % 9 === 0) w.acted.set('chat>kid', w.now);
      if (w.sent.some(each => each.lead === 'boss')) up = minute;
    }
    // One minute until it is typed, two hours from there, and the minute in which the next lead is written to.
    should(up).be.within(121, 123);
    should(w.sent.filter(each => each.lead === 'chat')).have.length(1);
  });

  it('should count that time from what the lead sent, not from when it was looked up', async () => {
    const w = world({ ...CHAT, parent: 'boss' }, { id: 'boss' }, { id: 'kid', parent: 'chat' });
    w.hangs.add('kid');
    await w.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
    await minutes(w, 3);
    w.acted.set('chat>kid', w.now);
    await minutes(w, 9);
    should(w.sent.map(each => each.lead)).eql(['chat']);
    await minutes(w, 3);
    should(w.sent.map(each => each.lead)).eql(['chat', 'boss']);
  });

  it('should throw nothing away and go to nobody while the records are still read just after a start', async () => {
    const w = world(CHAT, { id: 'kid', parent: 'chat' });
    const { fleet } = w;
    w.hangs.add('kid');
    await w.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
    Object.assign(w, { fleet: [], whole: false });
    await minutes(w, 45);
    should([w.sent, w.hung, w.owner]).eql([[], [], []]);
    Object.assign(w, { fleet, whole: true });
    await minutes(w, 2);
    should(w.sent).have.length(1);

    // And when the lead has the word already.
    Object.assign(w, { fleet: [], whole: false });
    await minutes(w, 35);
    should([w.sent.length, w.hung]).eql([1, []]);
    Object.assign(w, { fleet, whole: true });
    await minutes(w, 2);
    should([w.sent.length, w.hung]).eql([1, ['kid hangs']]);
  });

  it('should count only the lead’s own time once it has the word: ten minutes from the end of its turn', async () => {
    should(CHAT_LEAD_UNREAD_MS).equal(10 * MIN);
    const w = world(CHAT, { id: 'kid', parent: 'chat' });
    const [chat, kid] = w.fleet as [WardenSessionView, WardenSessionView];
    const turn = (turnState: 'working' | 'your-turn'): void => {
      const turnStateAt = new Date(w.now).toISOString();
      w.fleet = [{ ...chat, state: { ...chat.state, turnState, turnStateAt } }, kid];
    };
    w.hangs.add('kid');
    await w.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
    await minutes(w, 1);
    turn('working');
    await minutes(w, 14);
    turn('your-turn');
    await minutes(w, 9);
    should(w.hung).eql([]);
    await minutes(w, 1);
    should(w.hung).eql(['kid hangs']);
  });

  it('should go up from a lead of many short turns ten minutes after the first of them, and never in the middle of one', async () => {
    const heardAt = async (work: number, rest: number): Promise<number> => {
      const w = world({ ...CHAT, parent: 'boss' }, { id: 'boss' }, { id: 'kid', parent: 'chat' });
      const [chat, ...others] = w.fleet as [WardenSessionView, ...WardenSessionView[]];
      const turn = (turnState: 'working' | 'your-turn'): void => {
        const turnStateAt = new Date(w.now).toISOString();
        w.fleet = [{ ...chat, state: { ...chat.state, turnState, turnStateAt } }, ...others];
      };
      w.hangs.add('kid');
      await w.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
      await minutes(w, 1);
      for (let minute = 0; minute < 150; minute += 1) {
        if (w.logged.includes('warden.chat_lead_handed_on')) return minute;
        if (minute % (work + rest) === 0) turn('working');
        if (minute % (work + rest) === work) turn('your-turn');
        await minutes(w, 1);
      }
      return Number.POSITIVE_INFINITY;
    };
    should(await heardAt(1, 5)).equal(11);
    // Its ten minutes are over at minute 17, in the middle of the next turn, which ends at minute 19.
    should(await heardAt(7, 5)).equal(20);
  });

  it('should leave a lead in the middle of a turn its time, two hours at most', async () => {
    const w = world(CHAT, { id: 'kid', parent: 'chat' });
    const [chat, kid] = w.fleet as [WardenSessionView, WardenSessionView];
    w.fleet = [{ ...chat, state: { ...chat.state, turnState: 'working' } }, kid];
    w.hangs.add('kid');
    await w.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
    await minutes(w, 115);
    should(w.hung).eql([]);
    await minutes(w, 10);
    should(w.hung).eql(['kid hangs']);
  });

  it('should be dropped once the ferret works again: before it was sent, and before it goes up', async () => {
    const early = world(CHAT);
    await early.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
    await early.later(CHAT_LEAD_WINDOW_MS);
    should([early.sent, early.hung]).eql([[], []]);

    const w = world(CHAT);
    w.hangs.add('kid');
    w.answer = 'no';
    await w.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
    await w.later(CHAT_LEAD_WINDOW_MS);
    w.hangs.clear();
    await w.later(10_000);
    // The message on its way stays as it was.
    should(w.sent.map(each => each.message)).eql(['kid does not answer', 'kid does not answer']);
    await w.later(CHAT_LEAD_UNREAD_MS);
    should([w.hung, w.owner]).eql([[], []]);
  });

  it('should leave out one that works again when the owner lets go, and send the rest', async () => {
    const w = world(CHAT);
    w.hangs.add('kid');
    w.answer = 'his';
    await w.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
    await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
    await minutes(w, 40);
    w.hangs.clear();
    w.answer = 'took';
    await minutes(w, 2);
    should(w.sent.at(-1)?.message).equal('alpha stopped');

    const only = world(CHAT);
    only.hangs.add('kid');
    only.held.add('chat');
    await only.leads.take({ lead: 'chat', message: 'kid does not answer', hang: hang('kid') });
    await minutes(only, 40);
    only.hangs.clear();
    only.held.clear();
    await minutes(only, 120);
    should([only.sent, only.hung, only.owner]).eql([[], [], []]);
  });

  it('should look once at a time, and go on after a look that failed', async () => {
    const w = world(CHAT);
    await w.leads.take({ lead: 'chat', message: 'alpha stopped' });
    w.now += CHAT_LEAD_WINDOW_MS;
    await Promise.all([w.leads.look(), w.leads.look()]);
    should(w.sent).have.length(1);

    await w.leads.take({ lead: 'chat', message: 'beta waits' });
    const { send } = w.ports;
    (w.ports as { send: ChatLeadPorts['send'] }).send = async () => {
      throw new Error('no terminal');
    };
    await should(w.later(CHAT_LEAD_WINDOW_MS)).be.rejected();
    (w.ports as { send: ChatLeadPorts['send'] }).send = send;
    await w.later(10_000);
    should(w.sent.at(-1)?.message).equal('beta waits');
  });
});
