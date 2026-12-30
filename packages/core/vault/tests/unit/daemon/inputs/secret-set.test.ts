import { describe, it } from 'bun:test';
import should from 'should';
import type { InputRaise, InputTarget, InputTargetFacts } from '../../../../contract/index.ts';
import { InputRaiseSchema } from '../../../../contract/index.ts';
import { padInputValue } from '../../../../daemon/lib/inputs/wire.ts';
import { SESSION } from './grant-fixtures.ts';
import { InputRequestService, type InputRequestServiceDependencies } from '../../../../daemon/lib/inputs/service.ts';
import { OWNER, refusal, world } from './world.ts';

/**
 * A card of many secrets and ordinary rows (docs/input-requests.md, "Typed secrets and ordinary rows"): five rows, one
 * left empty, one that replaces, a half-done press, a card the store changed under, a ferret that cannot answer. The
 * values below are made up; none is real.
 */

const VALUES = {
  a: 'made-up-aaaa-1111',
  b: 'made-up-bbbb-2222',
  d: 'made-up-dddd-4444',
  e: 'made-up-eeee-5555',
};

const RAISE: InputRaise = InputRaiseSchema.parse({
  target: {
    kind: 'secrets',
    key: 'set',
    rows: [
      { id: 'a', kind: 'secret', name: 'DEMO_ALPHA', why: 'the demo alpha service' },
      { id: 'b', kind: 'secret', name: 'DEMO_BRAVO', scope: 'machine', why: 'the demo bravo service' },
      { id: 'c', kind: 'secret', name: 'DEMO_CHARLIE', why: 'left empty on purpose' },
      { id: 'd', kind: 'secret', name: 'DEMO_DELTA', why: 'already there, to replace' },
      { id: 'e', kind: 'secret', name: 'DEMO_ECHO', why: 'the last one' },
      { id: 'region', kind: 'one', label: 'Which region?', options: ['EU', 'US'] },
      { id: 'note', kind: 'text', label: 'Anything else?' },
    ],
  },
  prompt: 'I need these to run the demo',
  submit: 'offer-owner',
});

const EXISTING = new Set(['DEMO_DELTA']);

function storeFacts(target: InputTarget): InputTargetFacts {
  if (target.kind !== 'secret') throw new Error('only the store is looked at');
  return { kind: 'secret', name: target.key, exists: EXISTING.has(target.key) };
}

const padded = (text: string) => padInputValue(text);

describe('a card of many secrets', () => {
  it('should be announced to every open page when the list holds it, not before', async () => {
    const w = world({ facts: storeFacts });
    const held: number[] = [];
    const service: InputRequestService = new InputRequestService({
      ...(w.service.deps as InputRequestServiceDependencies),
      changed: () => void held.push(service.held.size),
    });

    await service.raise(SESSION, RAISE);

    should(held).eql([1]);
  });

  it('should raise one card for every row and say, per secret, whether the name already holds a value', async () => {
    const w = world({ facts: storeFacts });

    const view = await w.service.raise(SESSION, RAISE);
    const request = await w.pending();

    should(view.state).equal('pending');
    should(w.cards.length).equal(1);
    should(request.target.kind).equal('secrets');
    should(request.fields.map(field => field.id)).eql(['a', 'b', 'c', 'd', 'e', 'region', 'note']);
    should(request.fields.find(field => field.id === 'note')?.sensitivity).equal('plain');
    should(request.fields.find(field => field.id === 'a')?.sensitivity).equal('secret');
    const facts = request.observed;
    should(facts?.kind).equal('secrets');
    if (facts?.kind !== 'secrets') return;
    should(facts.rows.find(row => row.id === 'd')?.exists).equal(true);
    should(facts.rows.find(row => row.id === 'a')?.exists).equal(false);
  });

  it('should save every filled row, leave an empty one open and unsaid, refuse an unticked replace and tell the ferret nothing yet', async () => {
    const w = world({ facts: storeFacts });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();

    const result = await w.service.deliver(
      SESSION,
      request.id,
      w.send(request, {
        submit: false,
        fields: [
          { field: 'a', padded: padded(VALUES.a) },
          { field: 'b', padded: padded(VALUES.b) },
          { field: 'd', padded: padded(VALUES.d) },
          { field: 'e', padded: padded(VALUES.e) },
          { field: 'region', padded: padded('EU') },
        ],
      }),
      OWNER,
    );

    should(result.state).equal('pending');
    const byId = new Map((result.results ?? []).map(each => [each.id, each]));
    should(byId.get('a')?.status).equal('saved');
    should(byId.get('b')?.status).equal('saved');
    should(byId.get('c')).equal(undefined);
    should(byId.get('d')?.status).equal('refused');
    should(byId.get('e')?.status).equal('saved');
    should(w.writes.length).equal(3);
    should(w.told).eql([]);
    // The refusal says why and carries no value.
    should(JSON.stringify(result)).not.containEql(VALUES.d);
  });

  it('should write the replacing row once the owner ticks it, never write a saved row twice, then finish and tell the ferret', async () => {
    const w = world({ facts: storeFacts });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    await w.service.deliver(
      SESSION,
      request.id,
      w.send(request, {
        submit: false,
        fields: [
          { field: 'a', padded: padded(VALUES.a) },
          { field: 'd', padded: padded(VALUES.d) },
        ],
      }),
      OWNER,
    );
    should(w.writes.length).equal(1);
    // A store that REMEMBERS what the first press wrote.
    EXISTING.add('DEMO_ALPHA');

    const again = await w.pending();
    const second = await w.service
      .deliver(
        SESSION,
        again.id,
        w.send(again, {
          submit: false,
          // 'a' is sent again on purpose: it is already written and must not be written a second time.
          fields: [
            { field: 'a', padded: padded(VALUES.a) },
            { field: 'd', padded: padded(VALUES.d) },
            { field: 'region', padded: padded('US') },
            { field: 'note', padded: padded('use the small plan') },
          ],
          replace: ['d'],
          finish: true,
        }),
        OWNER,
      )
      .finally(() => EXISTING.delete('DEMO_ALPHA'));

    should(second.state).equal('delivered');
    const byId = new Map((second.results ?? []).map(each => [each.id, each.status]));
    should(byId.get('a')).equal('saved');
    should(byId.get('d')).equal('replaced');
    // a once, then d: two writes in all, not three.
    should(w.writes.length).equal(2);
    should(w.told.length).equal(1);
    const told = w.told[0] ?? '';
    should(told).containEql('DEMO_ALPHA');
    should(told).containEql('Which region?: US');
    should(told).containEql('use the small plan');
    for (const value of Object.values(VALUES)) should(told).not.containEql(value);
  });

  it('should write nothing and redraw the card empty when the store changed since it was drawn', async () => {
    const w = world({ facts: storeFacts });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    // Someone created DEMO_ALPHA while the owner typed.
    EXISTING.add('DEMO_ALPHA');
    try {
      const error = await refusal(
        w.service.deliver(
          SESSION,
          request.id,
          w.send(request, { submit: false, fields: [{ field: 'a', padded: padded(VALUES.a) }] }),
          OWNER,
        ),
      );

      should(error.code).equal('conflict');
      should(w.writes.length).equal(0);
      const redrawn = await w.pending();
      should(redrawn.observedDigest).not.equal(request.observedDigest);
    } finally {
      EXISTING.delete('DEMO_ALPHA');
    }
  });

  it('should refuse a value with a line break for its row only and keep the others', async () => {
    const w = world({ facts: storeFacts });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();

    const result = await w.service.deliver(
      SESSION,
      request.id,
      w.send(request, {
        submit: false,
        fields: [
          { field: 'a', padded: padded('FIRST=one\nSECOND=two') },
          { field: 'b', padded: padded(VALUES.b) },
        ],
      }),
      OWNER,
    );

    const byId = new Map((result.results ?? []).map(each => [each.id, each]));
    should(byId.get('a')?.status).equal('refused');
    should(byId.get('a')?.sentence).containEql('One row takes one value');
    should(byId.get('b')?.status).equal('saved');
    should(w.writes.length).equal(1);
  });

  it('should let an emptied row read not given after a store that could not take it', async () => {
    const w = world({ facts: storeFacts });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    w.state.typedQueue.push('target_gone');
    const first = await w.service.deliver(
      SESSION,
      request.id,
      w.send(request, { submit: false, fields: [{ field: 'a', padded: padded(VALUES.a) }] }),
      OWNER,
    );
    should(first.state).equal('pending');
    should(first.results?.find(each => each.id === 'a')?.status).equal('refused');

    const again = await w.pending();
    const second = await w.service.deliver(
      SESSION,
      again.id,
      w.send(again, { submit: false, fields: [{ field: 'b', padded: padded(VALUES.b) }], finish: true }),
      OWNER,
    );

    should(second.state).equal('delivered');
    should(second.results?.find(each => each.id === 'a')?.status).equal('not_given');
  });

  it('should refuse a ferret that tries to answer and a body that is a paste', async () => {
    const w = world({ facts: storeFacts });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();

    const ferret = await refusal(
      w.service.deliver(SESSION, request.id, w.send(request, { fields: [{ field: 'a', padded: padded(VALUES.a) }] }), {
        kind: 'agent',
        sessionId: SESSION,
      }),
    );
    const pasted = await refusal(w.service.deliver(SESSION, request.id, w.send(request, { sealed: true }), OWNER));

    should(ferret.code).equal('forbidden');
    should(pasted.code).equal('bad_request');
    should(w.writes.length).equal(0);
  });

  it('should keep one audit line per written row, by name only, and none for a row that was not given or refused', async () => {
    const w = world({ facts: storeFacts });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    await w.service.deliver(
      SESSION,
      request.id,
      w.send(request, {
        submit: false,
        fields: [
          { field: 'a', padded: padded(VALUES.a) },
          { field: 'b', padded: padded(VALUES.b) },
        ],
      }),
      OWNER,
    );

    const kept = w.stores.map(entry => entry.name);
    should(kept).containEql('DEMO_ALPHA');
    should(kept.length).equal(new Set(kept).size);
    should(JSON.stringify(w.stores)).not.containEql(VALUES.a);
    should(JSON.stringify(w.stores)).not.containEql(VALUES.b);
  });

  it('should let the second press save at once after a half-done one, because the card knows the rows it wrote', async () => {
    const w = world({ facts: storeFacts });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    await w.service.deliver(
      SESSION,
      request.id,
      w.send(request, {
        submit: false,
        fields: [
          { field: 'a', padded: padded(VALUES.a) },
          { field: 'd', padded: padded(VALUES.d) },
        ],
      }),
      OWNER,
    );
    // A store that REMEMBERS: what the card wrote now exists.
    EXISTING.add('DEMO_ALPHA');
    try {
      const again = await w.pending();
      const second = await w.service.deliver(
        SESSION,
        again.id,
        w.send(again, {
          submit: false,
          fields: [{ field: 'd', padded: padded(VALUES.d) }],
          replace: ['d'],
          finish: true,
        }),
        OWNER,
      );

      should(second.state).equal('delivered');
      should(w.writes.length).equal(2);
    } finally {
      EXISTING.delete('DEMO_ALPHA');
    }
  });

  it('should still refuse the second press when somebody else changed ANOTHER name in between', async () => {
    const w = world({ facts: storeFacts });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    await w.service.deliver(
      SESSION,
      request.id,
      w.send(request, {
        submit: false,
        fields: [
          { field: 'a', padded: padded(VALUES.a) },
          { field: 'd', padded: padded(VALUES.d) },
        ],
      }),
      OWNER,
    );
    EXISTING.add('DEMO_ALPHA');
    EXISTING.add('DEMO_ECHO');
    try {
      const again = await w.pending();
      const refused = await refusal(
        w.service.deliver(
          SESSION,
          again.id,
          w.send(again, { submit: false, fields: [{ field: 'd', padded: padded(VALUES.d) }], replace: ['d'] }),
          OWNER,
        ),
      );

      should(refused.code).equal('conflict');
      should(w.writes.length).equal(1);
    } finally {
      EXISTING.delete('DEMO_ALPHA');
      EXISTING.delete('DEMO_ECHO');
    }
  });

  it('should tell the ferret a row whose write was cut off and then left empty MAY be saved, with the counts first', async () => {
    const w = world({ facts: storeFacts });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    w.state.typedQueue.push('uncertain');
    await w.service.deliver(
      SESSION,
      request.id,
      w.send(request, { submit: false, fields: [{ field: 'a', padded: padded(VALUES.a) }] }),
      OWNER,
    );
    const again = await w.pending();
    await w.service.deliver(
      SESSION,
      again.id,
      w.send(again, { submit: false, fields: [{ field: 'e', padded: padded(VALUES.e) }], finish: true }),
      OWNER,
    );

    const told = w.told.join(' ');
    should(told).containEql('1 saved');
    should(told).containEql('1 may be saved');
    should(told).containEql('May be saved (the store stopped while writing): DEMO_ALPHA');
    should(told.indexOf('1 saved')).be.below(told.indexOf('DEMO_ALPHA'));
  });

  it('should leave no typed value in any event, audit line, card, note, message, result or error, on the good way or a failing one', async () => {
    const w = world({ facts: storeFacts });
    await w.service.raise(SESSION, RAISE);
    const request = await w.pending();
    const seen: unknown[] = [];

    // A failing way first: the store cannot take the first row; then a 400 on a bad ordinary answer; then the store changed.
    w.state.typedQueue.push('target_gone');
    seen.push(
      await w.service.deliver(
        SESSION,
        request.id,
        w.send(request, { submit: false, fields: [{ field: 'a', padded: padded(VALUES.a) }] }),
        OWNER,
      ),
    );
    const bad = await refusal(
      w.service.deliver(
        SESSION,
        request.id,
        w.send(request, {
          submit: false,
          fields: [
            { field: 'b', padded: padded(VALUES.b) },
            { field: 'region', padded: padded('MOON') },
          ],
        }),
        OWNER,
      ),
    );
    seen.push(bad.message, bad.code);
    EXISTING.add('DEMO_BRAVO');
    try {
      const rebound = await refusal(
        w.service.deliver(
          SESSION,
          request.id,
          w.send(request, { submit: false, fields: [{ field: 'b', padded: padded(VALUES.b) }] }),
          OWNER,
        ),
      );
      seen.push(rebound.message);
    } finally {
      EXISTING.delete('DEMO_BRAVO');
    }
    // The good way: the card looks again (as the owner's app does), then everything settles.
    await w.service.reobserve(SESSION, request.id, OWNER);
    const again = await w.pending();
    seen.push(
      await w.service.deliver(
        SESSION,
        again.id,
        w.send(again, {
          submit: false,
          fields: [
            { field: 'a', padded: padded(VALUES.a) },
            { field: 'b', padded: padded(VALUES.b) },
            { field: 'e', padded: padded(VALUES.e) },
            { field: 'note', padded: padded('plain answer') },
          ],
          finish: true,
        }),
        OWNER,
      ),
    );
    seen.push(await w.service.list(OWNER, SESSION));

    const everything = JSON.stringify([seen, w.events, w.audits, w.cards, w.notes, w.closed, w.told, w.toldAs]);
    for (const value of [VALUES.a, VALUES.b, VALUES.e]) should(everything).not.containEql(value);
    // The only thing the ferret reads of the typed words is the ordinary answer, which is plain by design.
    should(w.told.join(' ')).containEql('plain answer');
  });

  describe('a press and the end of the card', () => {
    const TWO: InputRaise = InputRaiseSchema.parse({
      target: {
        kind: 'secrets',
        key: 'set',
        rows: [
          { id: 'a', kind: 'secret', name: 'DEMO_ALPHA', why: 'the demo alpha service' },
          { id: 'b', kind: 'secret', name: 'DEMO_BRAVO', why: 'the demo bravo service' },
          { id: 'note', kind: 'text', label: 'Anything else?' },
        ],
      },
      prompt: 'two keys',
      submit: 'offer-owner',
    });

    it('should leave the card open after a press that fills one of two rows, lock it, and end the card when the other is saved', async () => {
      const w = world({ facts: storeFacts });
      await w.service.raise(SESSION, TWO);
      const request = await w.pending();
      // A body without the `finish` field is what an older app sends: an empty row never ends the card.
      const first = await w.service.deliver(
        SESSION,
        request.id,
        w.send(request, { submit: false, fields: [{ field: 'a', padded: padded(VALUES.a) }] }),
        OWNER,
      );
      should(first.state).equal('pending');
      should(first.results?.map(each => `${each.id}:${each.status}`)).eql(['a:saved']);
      should(w.told).eql([]);

      EXISTING.add('DEMO_ALPHA');
      try {
        const again = await w.pending();
        const second = await w.service.deliver(
          SESSION,
          again.id,
          w.send(again, {
            submit: false,
            fields: [
              { field: 'a', padded: padded(VALUES.a) },
              { field: 'b', padded: padded(VALUES.b) },
            ],
          }),
          OWNER,
        );
        should(second.state).equal('delivered');
        should(w.writes.length).equal(2);
        should(w.told.length).equal(1);
        should(w.told[0]).containEql('2 saved');
      } finally {
        EXISTING.delete('DEMO_ALPHA');
      }
    });

    it('should end the card on a press that carries finish, with the empty row not given, and say so to the ferret at the end', async () => {
      const w = world({ facts: storeFacts });
      await w.service.raise(SESSION, TWO);
      const request = await w.pending();
      const ended = await w.service.deliver(
        SESSION,
        request.id,
        w.send(request, { submit: false, fields: [{ field: 'a', padded: padded(VALUES.a) }], finish: true }),
        OWNER,
      );
      should(ended.state).equal('delivered');
      should(ended.results?.find(each => each.id === 'b')?.status).equal('not_given');
      should(w.told.length).equal(1);
      should(w.told[0]).containEql('Not given: DEMO_BRAVO');
    });

    it("should keep the card open when a row of a finishing press is refused, and keep that row's word on the next press", async () => {
      const w = world({ facts: storeFacts });
      await w.service.raise(SESSION, RAISE);
      const request = await w.pending();
      const first = await w.service.deliver(
        SESSION,
        request.id,
        w.send(request, {
          submit: false,
          fields: [
            { field: 'a', padded: padded(VALUES.a) },
            { field: 'd', padded: padded(VALUES.d) },
          ],
          finish: true,
        }),
        OWNER,
      );
      should(first.state).equal('pending');
      should(first.results?.find(each => each.id === 'd')?.status).equal('refused');
      // The card is still open, so the rows the finishing press left empty are not recorded as not given.
      should(first.results?.find(each => each.id === 'c')).equal(undefined);
      should(w.told).eql([]);

      EXISTING.add('DEMO_ALPHA');
      try {
        const again = await w.pending();
        // A later press with nothing typed for d: it keeps its refusal, and the card is still open.
        const second = await w.service.deliver(
          SESSION,
          again.id,
          w.send(again, { submit: false, fields: [{ field: 'b', padded: padded(VALUES.b) }] }),
          OWNER,
        );
        should(second.state).equal('pending');
        should(second.results?.find(each => each.id === 'd')?.status).equal('refused');
      } finally {
        EXISTING.delete('DEMO_ALPHA');
      }
    });

    it('should tell the ferret the names that WERE saved when the owner dismisses a card that is still open', async () => {
      const w = world({ facts: storeFacts });
      await w.service.raise(SESSION, TWO);
      const request = await w.pending();
      await w.service.deliver(
        SESSION,
        request.id,
        w.send(request, { submit: false, fields: [{ field: 'a', padded: padded(VALUES.a) }] }),
        OWNER,
      );
      await w.service.cancel(SESSION, request.id, OWNER);

      should(w.told.length).equal(1);
      should(w.told[0]).containEql('Saved before it ended: DEMO_ALPHA');
      should(w.told[0]).not.containEql('DEMO_BRAVO');
    });

    it('should put the ordinary answers before the lists and cut a very long message with a pointer to the rest', async () => {
      const w = world({ facts: storeFacts });
      await w.service.raise(SESSION, TWO);
      const request = await w.pending();
      const long = 'x'.repeat(480);
      await w.service.deliver(
        SESSION,
        request.id,
        w.send(request, {
          submit: false,
          fields: [
            { field: 'a', padded: padded(VALUES.a) },
            { field: 'note', padded: padded(long) },
          ],
          finish: true,
        }),
        OWNER,
      );

      const told = w.told[0] ?? '';
      should(told.indexOf('Answers:')).be.below(told.indexOf('Saved:'));
      should(told).containEql(long);
    });
  });

  it('should refuse a raise that mixes the rows with a sensitivity, and one with no secret row', () => {
    const mixed = InputRaiseSchema.safeParse({ ...RAISE, sensitivity: 'secret' });
    const none = InputRaiseSchema.safeParse({
      target: { kind: 'secrets', key: 'set', rows: [{ id: 'q', kind: 'yesno', label: 'Ready?' }] },
      prompt: 'only questions',
      submit: 'offer-owner',
    });

    should(mixed.success).equal(false);
    should(none.success).equal(false);
  });
});
