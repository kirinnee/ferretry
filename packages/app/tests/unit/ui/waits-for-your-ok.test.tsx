import { describe, expect, it } from 'bun:test';
import { publishHeldFiles } from '../../../src/shell/held-files.ts';
import { requestOpens } from '../../../src/shell/request-kinds.ts';
import { type Authority, type ViewPlace, WithViewPlace } from '../../../src/shell/view-place.tsx';
import { WaitsForYourOk } from '../../../src/ui/waits-for-your-ok.tsx';
import { interact, mount, must } from '../../support/dom.ts';

const place = (confirm: Authority): ViewPlace => ({
  daemon: 'm',
  machine: 'desk',
  online: true,
  authority: () => ({ kind: 'open' }),
  authorityOf: route => (route === 'POST /v1/config/confirm' ? confirm : { kind: 'open' }),
  press: async act => await act(),
});

describe('the line a page draws while its file waits for the person’s OK', () => {
  it('stands only while the machine holds that very file, and goes by itself after the answer', async () => {
    const view = await mount(<WaitsForYourOk daemon="m" file="browsers.yaml" />);
    const said = (): string => view.container.textContent ?? '';
    expect(said()).toBe('');
    await interact(() => publishHeldFiles('m', new Map([['usage.yaml', 'A1']])));
    expect(said()).toBe('');
    await interact(() => publishHeldFiles('elsewhere', new Map([['browsers.yaml', 'A2']])));
    expect(said()).toBe('');
    await interact(() => publishHeldFiles('m', new Map([['browsers.yaml', 'A3']])));
    expect(said()).toBe('Waiting for your OKDecide');
    // Answered here or on another device: the source reads the machine again.
    await interact(() => publishHeldFiles('m', new Map()));
    expect(said()).toBe('');
    await interact(() => publishHeldFiles('elsewhere', new Map()));
    await view.unmount();
  });

  it('Decide opens the Request of the change that waits NOW, on this machine', async () => {
    await interact(() => publishHeldFiles('m', new Map([['browsers.yaml', 'A3']])));
    const view = await mount(<WaitsForYourOk daemon="m" file="browsers.yaml" />);
    await interact(() => publishHeldFiles('m', new Map([['browsers.yaml', 'A4']])));
    await interact(() => must(view.container.querySelector('button'), 'Decide').click());
    expect(requestOpens.take('m')).toBe('A4');
    await interact(() => publishHeldFiles('m', new Map()));
    await view.unmount();
  });

  it('tells its page once that the answer came, so the page reads its values again', async () => {
    let answered = 0;
    const view = await mount(<WaitsForYourOk daemon="m" file="browsers.yaml" onAnswered={() => (answered += 1)} />);
    await interact(() => publishHeldFiles('m', new Map([['browsers.yaml', 'A3']])));
    // A newer save of the same file still waits: nothing is answered yet.
    await interact(() => publishHeldFiles('m', new Map([['browsers.yaml', 'A4']])));
    expect(answered).toBe(0);
    await interact(() => publishHeldFiles('m', new Map()));
    expect(answered).toBe(1);
    await interact(() => publishHeldFiles('m', new Map([['usage.yaml', 'A5']])));
    expect(answered).toBe(1);
    // The one that reads the machine goes: the line goes with it, and that is no answer.
    await interact(() => publishHeldFiles('m', new Map([['browsers.yaml', 'A6']])));
    await interact(() => publishHeldFiles('m', undefined));
    expect(view.container.textContent).toBe('');
    expect(answered).toBe(1);
    // It is back and the machine no longer lists the file: now it was answered.
    await interact(() => publishHeldFiles('m', new Map()));
    expect(answered).toBe(2);
    await interact(() => publishHeldFiles('m', new Map()));
    await view.unmount();
  });

  it('two files that wait are two lines, each with its own Request', async () => {
    const files = new Map([
      ['browsers.yaml', 'A3'],
      ['proxies.yaml', 'A5'],
    ]);
    await interact(() => publishHeldFiles('m', files));
    const view = await mount(
      <>
        <WaitsForYourOk daemon="m" file="browsers.yaml" />
        <WaitsForYourOk daemon="m" file="proxies.yaml" />
      </>,
    );
    const buttons = [...view.container.querySelectorAll('button')];
    expect(buttons).toHaveLength(2);
    await interact(() => must(buttons[1], 'the second Decide').click());
    expect(requestOpens.take('m')).toBe('A5');
    await interact(() => publishHeldFiles('m', new Map()));
    await view.unmount();
  });

  it('a folder of files is one line per Request, each naming its files, and tells its page as soon as one of them is answered', async () => {
    let answered = 0;
    const view = await mount(<WaitsForYourOk daemon="m" file="logins/" onAnswered={() => (answered += 1)} />);
    const said = (): readonly string[] =>
      [...view.container.querySelectorAll('[data-held-decide]')].map(line => line.textContent ?? '');
    await interact(() =>
      publishHeldFiles(
        'm',
        new Map([
          ['logins/one.yaml', 'A3'],
          ['logins/two.yaml', 'A3'],
          ['logins/three.yaml', 'A4'],
          ['logins.yaml', 'A5'],
          ['logins-old/four.yaml', 'A6'],
        ]),
      ),
    );
    expect(said()).toEqual([
      'Waiting for your OK: logins/one.yaml, logins/two.yamlDecide',
      'Waiting for your OK: logins/three.yamlDecide',
    ]);
    await interact(() => publishHeldFiles('m', new Map([['logins/three.yaml', 'A4']])));
    expect(said()).toEqual(['Waiting for your OK: logins/three.yamlDecide']);
    expect(answered).toBe(1);
    await interact(() => publishHeldFiles('m', undefined));
    await view.unmount();
  });

  it('a device that may not decide reads that it waits, with no button that would end in a refusal', async () => {
    await interact(() => publishHeldFiles('m', new Map([['browsers.yaml', 'A3']])));
    const view = await mount(
      <WithViewPlace place={place({ kind: 'refused', refusal: 'device-not-granted' })}>
        <WaitsForYourOk daemon="m" file="browsers.yaml" />
      </WithViewPlace>,
    );
    expect(view.container.textContent).toBe('Waiting for an OK');
    expect(view.container.querySelector('button')).toBeNull();
    await view.unmount();
    // A passkey or an unlock is asked for by the press, so there the button stands.
    for (const kind of ['open', 'step-up', 'locked'] as const) {
      const other = await mount(
        <WithViewPlace place={place({ kind })}>
          <WaitsForYourOk daemon="m" file="browsers.yaml" />
        </WithViewPlace>,
      );
      expect(other.container.querySelector('button')?.textContent).toBe('Decide');
      await other.unmount();
    }
    await interact(() => publishHeldFiles('m', new Map()));
  });

  it('says nothing for a page that does not know its machine', async () => {
    const view = await mount(<WaitsForYourOk daemon={undefined} file="browsers.yaml" />);
    expect(view.container.textContent).toBe('');
    await view.unmount();
  });
});
