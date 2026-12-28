/**
 * `fy setting find|show|set`: a ferret asks, the person presses. The verb changes nothing, says so, tells the ferret what
 * the setting does not reach, and refuses what the card would not show.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import { findSettings, settablesOf } from '../../src/lib/commands/setting.ts';
import { runFy } from '../../src/lib/run.ts';
import { fakeWorld } from './fakes.ts';

const IN_CHAT = { FY_SESSION_ID: 'ferret-1' };
const run = async (words: readonly string[], environment: Record<string, string> = IN_CHAT) => {
  const { world, io, transport, connects } = fakeWorld({ registry, environment });
  const exit = await runFy(['setting', ...words], world);
  // No daemon is asked, whatever was typed: a device's setting is in the app.
  should(transport.sent).deepEqual([]);
  should(connects).deepEqual([]);
  return { exit, out: io.stdout(), err: io.stderr() };
};

describe('fy setting set', () => {
  it('should ask for the card, say that nothing changed, and say where the computer’s own voice has its speed', async () => {
    const { exit, out } = await run(['set', 'voice.speed', 'slower']);
    should(exit).equal(0);
    should(out).startWith('Nothing is changed yet.');
    should(out).containEql('Reading speed: slower (−0.1)').and.containEql('Do not say it is done');
    should(out).containEql('The computer’s own voice has its own line');
  });

  it('should take an amount, attached or apart', async () => {
    should((await run(['set', 'voice.speed', '--by', '-0.3'])).out).containEql('slower (−0.3)');
    should((await run(['set', 'voice.speed', '--by=-0.3'])).out).containEql('slower (−0.3)');
  });

  it('should exit 2 with the values it takes, and ask for no card', async () => {
    const { exit, out, err } = await run(['set', 'voice.speed', '9']);
    should(exit).equal(2);
    should(out).equal('');
    should(err).containEql('it takes 0.8 to 4.0, slower, faster');
  });

  it('should tell a person in their own terminal where the setting is, and not claim a card', async () => {
    const { exit, out, err } = await run(['set', 'voice.speed', 'slower'], {});
    should(exit).equal(1);
    should(out).equal('');
    should(err).containEql('nothing is changed').and.containEql('Reading speed');
  });
});

describe('fy setting find and show', () => {
  it('should find a setting by what a person says', () => {
    const names = (said: string) => findSettings(settablesOf(registry), said.split(' ')).map(decl => decl.name);
    should(names('my voice is too fast')[0]).equal('voice.speed');
    should(names('make it dark')[0]).equal('look.mode');
    should(names('put the menu at the bottom')[0]).equal('layout.menu');
    should(names('it is too crowded, make the rows tighter')[0]).equal('layout.density');
    should(names('stop pinging me at night')[0]).equal('notify.quiet-hours');
    should(names('bananas')).deepEqual([]);
  });

  it('should tell a ferret the shape of quiet hours, and ask for it as one word', async () => {
    should((await run(['show', 'notify.quiet-hours'])).out)
      .containEql('such as 22:00-07:00')
      .and.containEql('every notice on this device, “needs you” ones too');
    const asked = await run(['set', 'notify.quiet-hours', '22:00-07:00']);
    should(asked.exit).equal(0);
    should(asked.out).containEql('Quiet hours: 22:00 to 07:00');
    const wrong = await run(['set', 'notify.quiet-hours', 'at night']);
    should(wrong.exit).equal(2);
    should(wrong.err).containEql('such as 22:00-07:00');
  });

  it('should print what it takes, and never pretend to know the value', async () => {
    should((await run(['find', 'speed'])).out).containEql('voice.speed: Reading speed. Takes 0.8 to 4.0');
    should((await run(['show', 'voice.speed'])).out).containEql('can not read it');
    const none = await run(['find', 'bananas']);
    should(none.exit).equal(1);
    should(none.err).containEql('no setting fits "bananas"').and.containEql('voice.speed');
    should((await run(['show', 'voice.nothing'])).exit).equal(2);
  });
});
