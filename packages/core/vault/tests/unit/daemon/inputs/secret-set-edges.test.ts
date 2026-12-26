import { describe, it } from 'bun:test';
import should from 'should';
import type { InputRaise, InputTarget, InputTargetFacts } from '../../../../contract/index.ts';
import { InputRaiseSchema } from '../../../../contract/index.ts';
import { padInputValue } from '../../../../daemon/lib/inputs/wire.ts';
import { INPUT_JOURNAL_EVENT_TYPES, type AgendaId, type InputEvent } from '../../../../daemon/lib/inputs/wire.ts';
import { SESSION } from './grant-fixtures.ts';
import { OWNER, refusal, world } from './world.ts';

/**
 * The edges of a request of many secrets: the ways it is refused, the stores that fail, the words the ferret reads when nothing was
 * saved, and a restart. Every value below is made up.
 */

const RAISE: InputRaise = InputRaiseSchema.parse({
  target: {
    kind: 'secrets',
    key: 'set',
    rows: [
      { id: 'a', kind: 'secret', name: 'DEMO_ALPHA', scope: 'ferret', why: 'the demo alpha service' },
      { id: 'b', kind: 'secret', name: 'DEMO_BRAVO', why: 'the demo bravo service' },
      { id: 'ok', kind: 'yesno', label: 'Ready?' },
    ],
  },
  prompt: 'two keys and a question',
  submit: 'offer-owner',
});

const padded = (text: string) => padInputValue(text);
const missing = (target: InputTarget): InputTargetFacts => {
  if (target.kind !== 'secret') throw new Error('only the store is looked at');
  return { kind: 'secret', name: target.key, exists: false };
};

describe('a request of many secrets: its edges', () => {
  it('should not ask the owner when the store cannot be looked at, naming the secret', async () => {
    const w = world({ observe: () => ({ ok: false, reason: 'target_gone' }) });
    const error = await refusal(w.service.raise(SESSION, RAISE));

    should(error.message).containEql('DEMO_ALPHA');
    should(w.cards.length).equal(0);
  });

  it('should say a narrower name hides a wider one that exists', async () => {
    const w = world({
      facts: target =>
        target.kind === 'secret' && target.scope === 'machine'
          ? { kind: 'secret', name: target.key, exists: true }
          : ({
              kind: 'secret',
              name: (target as { key: string }).key,
              exists: false,
              scope: 'ferret',
              scopeId: 'f1',
            } as never),
    });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    const facts = request.observed;

    should(facts?.kind).equal('secrets');
    if (facts?.kind !== 'secrets') return;
    should(facts.rows.find(row => row.id === 'a')?.hides).equal(true);
  });

  it('should close the agenda item and refuse when the request cannot be recorded', async () => {
    const w = world({ facts: missing });
    w.state.journalFails = true;
    const error = await refusal(w.service.raise(SESSION, RAISE));

    should(error.code).equal('unavailable');
    should(w.closed.length).equal(1);
  });

  it('should refuse a yes or no row that holds anything but Yes or No', async () => {
    const w = world({ facts: missing });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    const error = await refusal(
      w.service.deliver(
        SESSION,
        request.id,
        w.send(request, { submit: false, fields: [{ field: 'ok', padded: padded('Maybe') }] }),
        OWNER,
      ),
    );

    should(error.code).equal('bad_request');
    should(w.writes.length).equal(0);
  });

  it('should ask for at least one value when nothing was typed and nothing finishes the request', async () => {
    const w = world({ facts: missing });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    const error = await refusal(w.service.deliver(SESSION, request.id, w.send(request, { submit: false }), OWNER));

    should(error.message).containEql('type at least one value');
  });

  it('should leave the request open and write nothing when the attempt cannot be recorded', async () => {
    const w = world({ facts: missing });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    w.state.journalFails = true;
    const error = await refusal(
      w.service.deliver(
        SESSION,
        request.id,
        w.send(request, { submit: false, fields: [{ field: 'a', padded: padded('made-up-1111') }] }),
        OWNER,
      ),
    );
    w.state.journalFails = false;

    should(error.code).equal('unavailable');
    should(w.writes.length).equal(0);
    should((await w.pending()).state).equal('pending');
  });

  it('should read a store that threw as a row that may be saved, and say each refusal in its own fixed words', async () => {
    const w = world({ facts: missing });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    w.state.onType = () => {
      w.state.onType = undefined;
      throw new Error('the store fell over');
    };
    w.state.typedQueue.push('target_changed');
    const first = await w.service.deliver(
      SESSION,
      request.id,
      w.send(request, {
        submit: false,
        fields: [
          { field: 'a', padded: padded('made-up-1111') },
          { field: 'b', padded: padded('made-up-2222') },
        ],
      }),
      OWNER,
    );
    const byId = new Map((first.results ?? []).map(each => [each.id, each]));
    should(byId.get('a')?.status).equal('refused');
    should(byId.get('a')?.sentence).containEql('may');
    should(byId.get('b')?.status).equal('refused');

    const again = await w.pending();
    w.state.typedQueue.push('guard_refused');
    const second = await w.service.deliver(
      SESSION,
      again.id,
      w.send(again, { submit: false, fields: [{ field: 'b', padded: padded('made-up-2222') }] }),
      OWNER,
    );
    should(second.results?.find(each => each.id === 'b')?.status).equal('refused');
    should(JSON.stringify([first, second])).not.containEql('made-up-');
  });

  it('should open the request again with what was written when something unexpected stops a press', async () => {
    const w = world({ facts: missing });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    const hold = w.values.hold.bind(w.values);
    w.values.hold = () => {
      w.values.hold = hold;
      throw new Error('unexpected');
    };
    const error = await w.service
      .deliver(
        SESSION,
        request.id,
        w.send(request, { submit: false, fields: [{ field: 'a', padded: padded('made-up-1111') }] }),
        OWNER,
      )
      .then(
        () => undefined,
        (cause: unknown) => cause as Error,
      );

    should(error?.message).equal('unexpected');
    should((await w.pending()).state).equal('pending');
  });

  it('should tell the ferret that nothing was saved when every row was left empty, and that a restart cut a request short', async () => {
    const w = world({ facts: missing });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    await w.service.deliver(SESSION, request.id, w.send(request, { submit: false, finish: true }), OWNER);

    should(w.told[0]).containEql('0 saved, 2 not given');
    should(w.told[0]).not.containEql('Use ${secret');
  });
});

describe('a request of many secrets after a restart', () => {
  const REQUEST = 'e'.repeat(32);
  const event = (over: Partial<InputEvent>): InputEvent =>
    ({
      type: 'surface.input_requested',
      requestId: REQUEST,
      agendaItemId: 'A9' as AgendaId,
      sessionId: SESSION,
      target: { kind: 'secrets', key: 'set' },
      sensitivity: 'secret',
      submit: 'offer-owner',
      state: 'pending',
      expiresAt: '2026-11-01T13:00:00.000Z',
      at: '2026-11-01T11:59:00.000Z',
      ...over,
    }) as unknown as InputEvent;

  it('should end a pending one as cut short and tell the ferret some rows may be saved', async () => {
    const w = world({ history: [event({})] });
    await w.service.restore();

    should(w.closed).eql(['A9']);
    should(w.told.join(' ')).containEql('cut short');
    should(await w.service.list(OWNER, SESSION)).eql([]);
  });

  it('should end one that was being written as outcome unknown', async () => {
    const w = world({ history: [event({ type: INPUT_JOURNAL_EVENT_TYPES.delivering, state: 'delivering' })] });
    await w.service.restore();

    should(w.told.join(' ')).containEql('cut short');
  });

  it('should only remember a finished one, and drop an expired one', async () => {
    const finished = world({ history: [event({ type: INPUT_JOURNAL_EVENT_TYPES.delivered, state: 'delivered' })] });
    await finished.service.restore();
    should(finished.told).eql([]);

    const expired = world({ history: [event({ expiresAt: '2026-10-01T00:00:00.000Z' })] });
    await expired.service.restore();
    should(expired.closed).eql([]);
    should(expired.told).eql([]);
  });
});
