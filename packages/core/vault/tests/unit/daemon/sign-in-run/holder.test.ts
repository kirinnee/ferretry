import { describe, it } from 'bun:test';
import { inspect } from 'node:util';
import should from 'should';
import { SIGN_IN_APP_CODE_SECONDS, SIGN_IN_HOLD_SECONDS } from '../../../../contract/index.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';
import { SignInHolder, type KeptAccount } from '../../../../daemon/lib/sign-in-run/holder.ts';

// Made-up values: nothing here is a real account.
const NAME = 'sam-example-user';
const SECRET = 'correct-horse-battery-9';
const ONE_TIME = '482913';
const SEC = 1000;

/** The fake clock and the fake timer the package's unit tests use: no real time passes, nothing sleeps. */
function build() {
  const clock = { ms: 1_000_000 };
  const timers: Array<{ at: number; fire: () => void }> = [];
  const values = new EphemeralValues({ now: () => clock.ms });
  const holder = new SignInHolder(
    {
      values,
      clock: { now: () => clock.ms },
      timers: {
        after: ms =>
          new Promise<void>(resolve => {
            timers.push({ at: clock.ms + ms, fire: resolve });
          }),
      },
    },
    { ferret: 'mvv6b4qw-49d0158d', page: 'page-1', lifetime: 'life-1' },
  );
  const advance = (seconds: number) => {
    clock.ms += seconds * SEC;
  };
  return { holder, values, advance, timers, clock };
}

const typedInto = () => {
  const written: string[] = [];
  return { written, write: (text: string) => void written.push(text) };
};

describe('SignInHolder: use once', () => {
  it('should hand a value to write ONCE, and answer nothing the second time', async () => {
    const { holder } = build();
    holder.take('password', SECRET);
    const first = typedInto();
    const second = typedInto();

    should(await holder.use('password', first.write)).equal('typed');
    should(await holder.use('password', second.write)).equal('nothing');
    should(first.written).eql([SECRET]);
    should(second.written).eql([]);
  });

  it('should mark a value used BEFORE write runs, so a second use inside the write types nothing', async () => {
    const { holder } = build();
    holder.take('password', SECRET);
    const inner: string[] = [];

    await holder.use('password', async () => {
      inner.push(await holder.use('password', () => undefined));
    });

    should(inner).eql(['nothing']);
  });

  it('should keep a used username and password for saving but never type them again', async () => {
    const { holder } = build();
    holder.take('username', NAME);
    holder.take('password', SECRET);
    await holder.use('username', () => undefined);
    await holder.use('password', () => undefined);

    should(holder.has('password')).equal(false);
    should(holder.canKeep()).equal(true);
    should(await holder.use('password', () => undefined)).equal('nothing');
  });

  it('should let go of a code after use, also for saving', async () => {
    const { holder } = build();
    holder.take('code', ONE_TIME);
    await holder.use('code', () => undefined);
    const kept: KeptAccount[] = [];

    should(holder.has('code')).equal(false);
    should(await holder.use('code', () => undefined)).equal('nothing');
    should(await holder.keep(account => void kept.push(account))).equal('nothing');
    should(kept).eql([]);
  });

  it('should answer failed, and say nothing of the text, when write throws; the value is let go like a refused one', async () => {
    const { holder } = build();
    holder.take('password', SECRET);

    should(
      await holder.use('password', () => {
        throw new Error(`the page said ${SECRET}`);
      }),
    ).equal('failed');
    should(holder.has('password')).equal(false);
    should(holder.canKeep()).equal(false);
    should(await holder.use('password', () => undefined)).equal('nothing');
    should(await holder.keep(() => undefined)).equal('nothing');
  });

  it('should let a username go too when its write fails, and take a new one afterwards', async () => {
    const { holder } = build();
    holder.take('username', NAME);
    await holder.use('username', () => {
      throw new Error('boom');
    });
    holder.take('username', 'another-made-up-name');
    const typed = typedInto();

    should(await holder.use('username', typed.write)).equal('typed');
    should(typed.written).eql(['another-made-up-name']);
  });

  it('should answer nothing for a role that never arrived and refuse an empty text', async () => {
    const { holder } = build();

    should(holder.take('password', '')).equal(false);
    should(await holder.use('password', () => undefined)).equal('nothing');
    should(holder.has('password')).equal(false);
  });
});

describe('SignInHolder: refused', () => {
  it('should let a refused password go, also for saving, and type only the new one afterwards', async () => {
    const { holder } = build();
    holder.take('password', SECRET);
    await holder.use('password', () => undefined);

    holder.refused('password');
    should(holder.canKeep()).equal(false);
    holder.take('password', 'a-second-made-up-9');
    const typed = typedInto();
    should(await holder.use('password', typed.write)).equal('typed');
    should(await holder.use('password', typed.write)).equal('nothing');
    should(typed.written).eql(['a-second-made-up-9']);
  });

  it('should keep nothing for saving after the only password was refused', async () => {
    const { holder } = build();
    holder.take('password', SECRET);
    await holder.use('password', () => undefined);
    holder.refused('password');

    should(await holder.keep(() => undefined)).equal('nothing');
  });
});

describe('SignInHolder: keep', () => {
  it('should hand the username and the password to the save once, then everything is gone', async () => {
    const { holder } = build();
    holder.take('username', NAME);
    holder.take('password', SECRET);
    await holder.use('username', () => undefined);
    await holder.use('password', () => undefined);
    const kept: KeptAccount[] = [];

    should(await holder.keep(account => void kept.push(account))).equal('kept');
    should(await holder.keep(account => void kept.push(account))).equal('nothing');
    should(kept).eql([{ username: NAME, password: SECRET }]);
    should(holder.over).equal(true);
    should(holder.take('password', SECRET)).equal(false);
  });

  it('should keep nothing for a password that was never typed', async () => {
    const { holder } = build();
    holder.take('password', SECRET);

    should(await holder.keep(() => undefined)).equal('nothing');
  });

  it('should answer failed when the save throws, and still let everything go', async () => {
    const { holder } = build();
    holder.take('password', SECRET);
    await holder.use('password', () => undefined);

    should(
      await holder.keep(() => {
        throw new Error(SECRET);
      }),
    ).equal('failed');
    should(holder.over).equal(true);
  });

  it('should offer a password without a username when none was typed', async () => {
    const { holder } = build();
    holder.take('password', SECRET);
    await holder.use('password', () => undefined);
    const kept: KeptAccount[] = [];

    await holder.keep(account => void kept.push(account));
    should(kept).eql([{ password: SECRET }]);
  });
});

describe('SignInHolder: drop and time', () => {
  it('should let everything go at drop and take nothing more', async () => {
    const { holder } = build();
    holder.take('username', NAME);
    holder.drop();

    should(holder.has('username')).equal(false);
    should(await holder.use('username', () => undefined)).equal('nothing');
    should(holder.take('username', NAME)).equal(false);
  });

  it('should hold at 14:59 after the first value and have nothing at 15:00', async () => {
    const { holder, advance } = build();
    holder.take('username', NAME);
    advance(SIGN_IN_HOLD_SECONDS - 1);
    should(holder.has('username')).equal(true);
    advance(1);

    should(holder.has('username')).equal(false);
    should(await holder.use('username', () => undefined)).equal('nothing');
    should(holder.over).equal(true);
  });

  it('should count the 15 minutes from the FIRST value, not from a later one', () => {
    const { holder, advance } = build();
    holder.take('username', NAME);
    advance(SIGN_IN_HOLD_SECONDS - 10);
    holder.take('password', SECRET);
    advance(10);

    should(holder.has('password')).equal(false);
  });

  it('should say when it ends, and nothing before a first value', () => {
    const { holder, clock } = build();
    should(holder.deadline()).equal(undefined);
    holder.take('username', NAME);

    should(holder.deadline()).equal(clock.ms + SIGN_IN_HOLD_SECONDS * SEC);
  });

  it('should drop when the injected timer fires, whatever the clock says, and ask for exactly 15 minutes', async () => {
    const { holder, timers, clock } = build();
    holder.take('username', NAME);
    should(timers.length).equal(1);
    should(timers[0]?.at).equal(clock.ms + SIGN_IN_HOLD_SECONDS * SEC);
    timers[0]?.fire();
    await Promise.resolve();
    await Promise.resolve();

    should(holder.has('username')).equal(false);
  });

  it('should start the timer once, at the first value only', () => {
    const { holder, timers } = build();
    holder.take('username', NAME);
    holder.take('password', SECRET);

    should(timers.length).equal(1);
  });
});

describe('SignInHolder: a code from an app', () => {
  it('should type an app code at 30 seconds less one, and answer too_old at 30', async () => {
    const young = build();
    young.holder.take('code', ONE_TIME, 'app');
    young.advance(SIGN_IN_APP_CODE_SECONDS - 1);
    should(young.holder.has('code')).equal(true);
    should(await young.holder.use('code', () => undefined)).equal('typed');

    const old = build();
    old.holder.take('code', ONE_TIME, 'app');
    old.advance(SIGN_IN_APP_CODE_SECONDS);
    should(old.holder.has('code')).equal(false);
    should(await old.holder.use('code', () => undefined)).equal('too_old');
    should(await old.holder.use('code', () => undefined)).equal('too_old');
  });

  it('should answer too_old at 31 seconds and let a new code take its place', async () => {
    const { holder, advance } = build();
    holder.take('code', ONE_TIME, 'app');
    advance(SIGN_IN_APP_CODE_SECONDS + 1);
    should(await holder.use('code', () => undefined)).equal('too_old');

    holder.take('code', '555111', 'app');
    should(await holder.use('code', () => undefined)).equal('typed');
  });

  it('should not age a code from email or by hand at 30 seconds', async () => {
    const { holder, advance } = build();
    holder.take('code', ONE_TIME, 'email');
    advance(SIGN_IN_APP_CODE_SECONDS + 1);

    should(await holder.use('code', () => undefined)).equal('typed');
  });
});

describe('SignInHolder: masks and prints', () => {
  it('should mask a password and a code from the ferret reads at once, before they are typed', () => {
    const { holder, values } = build();
    holder.take('password', SECRET);
    holder.take('code', ONE_TIME);

    const read = values.scrub('mvv6b4qw-49d0158d', `${SECRET} ${ONE_TIME}`);
    should(read.includes(SECRET)).equal(false);
    should(read.includes(ONE_TIME)).equal(false);
    should(values.scrubAll(SECRET).includes(SECRET)).equal(false);
  });

  it('should NOT mask a username: an ordinary word that holds it reads unchanged, here and in another session', () => {
    const { holder, values } = build();
    holder.take('username', 'sam');
    holder.take('password', SECRET);
    const text = `a sample of ${SECRET}`;

    should(values.scrub('mvv6b4qw-49d0158d', text)).equal('a sample of [redacted:input sign-in password]');
    should(values.scrub('another-ferret', 'a sample')).equal('a sample');
    should(values.scrubAll('a sample')).equal('a sample');
    should(values.heldCount()).equal(1);
  });

  it('should keep the mask after the sign-in ended, for the page may still show the value', () => {
    const { holder, values } = build();
    holder.take('password', SECRET);
    holder.drop();

    should(values.scrub('mvv6b4qw-49d0158d', SECRET).includes(SECRET)).equal(false);
  });

  it('should show [held values] in JSON, inspect, template text and string conversion, never a value', async () => {
    const { holder } = build();
    holder.take('username', NAME);
    holder.take('password', SECRET);
    holder.take('code', ONE_TIME);
    await holder.use('password', () => undefined);
    const shown = [
      JSON.stringify(holder),
      JSON.stringify({ nested: [holder] }),
      inspect(holder, { depth: 9, showHidden: true }),
      `${holder}`,
      String(holder),
      holder.toString(),
      Object.keys(holder).join(','),
      Object.getOwnPropertyNames(holder).join(','),
    ];

    for (const text of shown) {
      should(text.includes(NAME)).equal(false);
      should(text.includes(SECRET)).equal(false);
      should(text.includes(ONE_TIME)).equal(false);
    }
    should(shown[0]).equal('"[held values]"');
    should(shown[2]).equal('[held values]');
    should(shown[3]).equal('[held values]');
  });

  it('should have no member that returns a value', () => {
    const { holder } = build();
    holder.take('password', SECRET);
    const members = [
      ...Object.getOwnPropertyNames(Object.getPrototypeOf(holder) as object),
      ...Object.getOwnPropertyNames(holder),
    ];

    // Only these may exist: each answers a yes/no, a name, a time or a count, or runs a callback itself.
    should(members.toSorted()).eql(
      [
        'boundTo',
        'canKeep',
        'constructor',
        'deadline',
        'drop',
        'ferret',
        'has',
        'keep',
        'lifetime',
        'over',
        'page',
        'refused',
        'take',
        'toJSON',
        'toString',
        'use',
      ].toSorted(),
    );
    const everything = members.map(name => {
      const value: unknown = (holder as unknown as Record<string, unknown>)[name];
      return typeof value === 'function' ? '' : String(value);
    });
    should(everything.join('|').includes(SECRET)).equal(false);
  });

  it('should say what it is bound to', () => {
    const { holder } = build();

    should(holder.boundTo('mvv6b4qw-49d0158d', 'page-1', 'life-1')).equal(true);
    should(holder.boundTo('mvv6b4qw-49d0158d', 'page-1', 'life-2')).equal(false);
    should(holder.boundTo('another', 'page-1', 'life-1')).equal(false);
    should(holder.boundTo('mvv6b4qw-49d0158d', 'page-2', 'life-1')).equal(false);
  });
});
