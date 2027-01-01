import { describe, expect, it } from 'bun:test';
import { publishHeldFiles, requestOpens } from '@ferretry/app';
import { LessonsSettingsSurface } from '../../../app/src/lessons-settings.tsx';
import { byText, click, textOf, waitFor, waitForText } from '../../support/app/dom-helpers.ts';
import { interact, mount, must } from '../../support/app/dom.ts';
import { AT, fakeLessonsDaemon } from '../../support/app/lessons.ts';

describe('Settings › Lessons', () => {
  it('switches the machine default and each ferret, showing the daemon’s note', async () => {
    const daemon = fakeLessonsDaemon();
    daemon.state.ferrets = [
      { ferretId: 'ferret-hadi', name: 'hadi', passive: true, since: AT, setBy: 'default' },
      { ferretId: 'ferret-kofi-long-id', passive: false, since: AT, setBy: 'owner' },
    ];
    const view = await mount(<LessonsSettingsSurface connection={daemon.connection} />);
    await waitForText(view.container, 'On');
    const toggle = must(view.container.querySelector<HTMLButtonElement>('[role="switch"]'), 'switch');
    await waitForText(view.container, 'Hadi');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(textOf(view.container)).toContain('Passive lessons for new ferrets');
    // The directory of every ferret of the machine is not read for a page that needs their names alone.
    expect(daemon.calls.filter(call => call.route === 'GET /v1/lessons/directory')).toEqual([]);
    expect(textOf(view.container)).toContain('ferret-k…');

    await click(toggle);
    await waitForText(toggle, 'Off');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(daemon.calls.find(call => call.route === 'PATCH /v1/lessons/config')?.body).toEqual({
      passiveDefault: false,
    });

    const kofi = must(view.container.querySelector('[data-lessons-ferret="ferret-kofi-long-id"]'), 'kofi row');
    await click(byText(kofi, 'button', 'Turn on'));
    await waitForText(view.container, 'Re-instructed; it costs one turn.');
    expect(daemon.calls.at(-1)).toMatchObject({
      route: 'PATCH /v1/ferrets/:ferretId/lessons',
      body: { passive: true },
    });
    await waitForText(
      must(view.container.querySelector('[data-lessons-ferret="ferret-kofi-long-id"]'), 'row'),
      'Turn off',
    );

    daemon.once('PATCH /v1/ferrets/:ferretId/lessons', {
      refuse: { status: 403, code: 'grant_refused', message: 'fleet.use is closed' },
    });
    await click(byText(view.container, '[data-lessons-ferret="ferret-hadi"] button', 'Turn off'));
    await waitForText(view.container, 'fleet.use is closed');
    await view.unmount();
  });

  it('says why the default could not be read or written, and when there are no ferrets', async () => {
    const daemon = fakeLessonsDaemon();
    daemon.once('GET /v1/lessons/config', {
      refuse: { status: 500, code: 'internal', message: 'lessons.yaml is invalid' },
    });
    const broken = await mount(<LessonsSettingsSurface connection={daemon.connection} />);
    await waitForText(broken.container, 'lessons.yaml is invalid');
    expect(must(broken.container.querySelector<HTMLButtonElement>('[role="switch"]'), 'switch').disabled).toBe(true);
    await waitForText(broken.container, 'No ferret runs on this machine now.');
    await broken.unmount();

    const refusing = fakeLessonsDaemon();
    refusing.once('PATCH /v1/lessons/config', {
      refuse: { status: 403, code: 'grant_refused', message: 'fleet.configure is closed' },
    });
    let release: () => void = () => undefined;
    refusing.once(
      'GET /v1/lessons/ferrets',
      () =>
        new Promise(resolve => {
          release = () => resolve({ body: [] });
        }),
    );
    const view = await mount(<LessonsSettingsSurface connection={refusing.connection} />);
    expect(textOf(view.container)).toContain('Reading which ferrets learn…');
    release();
    await waitForText(view.container, 'On');
    await click(must(view.container.querySelector('[role="switch"]'), 'switch'));
    await waitForText(view.container, 'fleet.configure is closed');
    await view.unmount();
  });

  it('asks for the ferrets that ended only when a person presses for them, and switches one there', async () => {
    const daemon = fakeLessonsDaemon();
    daemon.state.ferrets = [
      { ferretId: 'ferret-hadi', name: 'hadi', passive: true, since: AT, setBy: 'default' },
      { ferretId: 'ferret-kofi', name: 'kofi', passive: true, since: AT, setBy: 'default' },
    ];
    daemon.state.ended = ['ferret-kofi'];
    const asked = () => daemon.calls.filter(call => call.route === 'GET /v1/lessons/ferrets').map(call => call.query);
    const view = await mount(<LessonsSettingsSurface connection={daemon.connection} />);
    try {
      await waitForText(view.container, 'Hadi');
      expect(textOf(view.container)).not.toContain('Kofi');
      expect(asked()).toEqual([{ which: 'running' }]);

      await click(byText(view.container, 'button', 'Show them'));
      await waitForText(view.container, 'Kofi');
      expect(asked()).toHaveLength(2);
      // The one that runs stands above, once.
      expect(view.container.querySelectorAll('[data-lessons-ferret="ferret-hadi"]')).toHaveLength(1);
      await click(byText(view.container, '[data-lessons-ferret="ferret-kofi"] button', 'Turn off'));
      await waitForText(view.container, 'Re-instructed; it costs one turn.');
    } finally {
      await view.unmount();
    }
  });

  it('says that no ferret has ended, and when the ended ones could not be read', async () => {
    for (const [refused, sentence] of [
      [false, 'No ferret has ended on this machine.'],
      [true, 'The ferrets that ended could not be read.'],
    ] as const) {
      const daemon = fakeLessonsDaemon();
      daemon.state.ferrets = [{ ferretId: 'ferret-hadi', name: 'hadi', passive: true, since: AT, setBy: 'default' }];
      const view = await mount(<LessonsSettingsSurface connection={daemon.connection} />);
      try {
        await waitForText(view.container, 'Hadi');
        if (refused)
          daemon.once('GET /v1/lessons/ferrets', {
            refuse: { status: 500, code: 'internal', message: 'the machine is busy' },
          });
        await click(byText(view.container, 'button', 'Show them'));
        await waitForText(view.container, sentence);
        // The one that runs is there as before, and can still be switched.
        expect(view.container.querySelectorAll('[data-lessons-ferret="ferret-hadi"]')).toHaveLength(1);
      } finally {
        await view.unmount();
      }
    }
  });

  it('B5-24 shows the default switch and a ferret’s Turn on/off as working while the daemon answers', async () => {
    const daemon = fakeLessonsDaemon();
    daemon.state.ferrets = [{ ferretId: 'ferret-hadi', name: 'hadi', passive: true, since: AT, setBy: 'default' }];
    const view = await mount(<LessonsSettingsSurface connection={daemon.connection} />);
    await waitForText(view.container, 'Hadi');
    const toggle = must(view.container.querySelector<HTMLButtonElement>('[role="switch"]'), 'switch');

    let release: () => void = () => undefined;
    daemon.once(
      'PATCH /v1/lessons/config',
      () =>
        new Promise(resolve => {
          release = () => resolve({ body: { ...daemon.state.config, passiveDefault: false } });
        }),
    );
    await click(toggle);
    expect(toggle.getAttribute('aria-busy')).toBe('true');
    expect(toggle.getAttribute('aria-disabled')).toBe('true');
    release();
    await waitForText(toggle, 'Off');
    expect(toggle.getAttribute('aria-busy')).toBeNull();

    let releaseFerret: () => void = () => undefined;
    daemon.once(
      'PATCH /v1/ferrets/:ferretId/lessons',
      () =>
        new Promise(resolve => {
          releaseFerret = () =>
            resolve({
              body: {
                lessons: { ferretId: 'ferret-hadi', name: 'hadi', passive: false, since: AT, setBy: 'owner' },
                reinstructed: true,
                sendId: 'send-1',
                note: 'Re-instructed; it costs one turn.',
              },
            });
        }),
    );
    const row = must(view.container.querySelector('[data-lessons-ferret="ferret-hadi"]'), 'row');
    const turn = byText(row, 'button', 'Turn off') as HTMLButtonElement;
    await click(turn);
    expect(turn.getAttribute('aria-busy')).toBe('true');
    expect(turn.disabled).toBe(true);
    releaseFerret();
    await waitForText(view.container, 'Re-instructed; it costs one turn.');
    await view.unmount();
  });

  it('shows what waits for the owner when the save is held, and the refusal while another edit is held', async () => {
    const daemon = fakeLessonsDaemon();
    const view = await mount(<LessonsSettingsSurface connection={daemon.connection} />);
    await waitForText(view.container, 'On');
    const toggle = must(view.container.querySelector<HTMLButtonElement>('[role="switch"]'), 'switch');

    // The kernel held the write: the switch shows the settings still in effect, and the daemon's sentence says why.
    daemon.once('PATCH /v1/lessons/config', { body: { ...daemon.state.config, held: ['a secret is named in model'] } });
    await click(toggle);
    await waitForText(view.container, 'Waiting for your approval: a secret is named in model');
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    // Another edit of lessons.yaml already waits for the owner: the save is refused, saying so.
    daemon.once('PATCH /v1/lessons/config', {
      refuse: {
        status: 409,
        code: 'config_held',
        message: 'lessons.yaml has a change waiting for your approval; confirm or discard it first, then save again.',
      },
    });
    await click(toggle);
    await waitForText(
      view.container,
      'lessons.yaml has a change waiting for your approval; confirm or discard it first, then save again.',
    );
    expect(view.container.querySelector('[data-lessons-held]')).toBeNull();
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await view.unmount();
  });

  it('draws one line and one Decide while the machine holds lessons.yaml, and reads the default again after the answer', async () => {
    const daemon = fakeLessonsDaemon();
    const view = await mount(<LessonsSettingsSurface connection={{ ...daemon.connection, daemon: 'm' }} />);
    await waitForText(view.container, 'On');
    const configReads = (): number => daemon.calls.filter(call => call.route === 'GET /v1/lessons/config').length;
    const before = configReads();
    expect(view.container.querySelector('[data-held-decide]')).toBeNull();
    await interact(() => publishHeldFiles('m', new Map([['lessons.yaml', 'A3']])));
    await waitForText(view.container, 'Waiting for your OK');
    expect(textOf(view.container)).not.toContain('Settings ›');
    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('[data-held-decide-button]'), 'Decide').click(),
    );
    expect(requestOpens.take('m')).toBe('A3');
    await interact(() => publishHeldFiles('m', new Map()));
    await waitFor(() => configReads() > before, 'the default read again');
    expect(view.container.querySelector('[data-held-decide]')).toBeNull();
    await interact(() => publishHeldFiles('m', undefined));
    await view.unmount();
  });

  it('says so, and holds no background load, when the daemon cannot answer which ferrets learn', async () => {
    const daemon = fakeLessonsDaemon();
    daemon.once('GET /v1/lessons/ferrets', { refuse: { status: 404, code: 'not_found', message: 'no such route' } });
    const view = await mount(<LessonsSettingsSurface connection={daemon.connection} />);
    await waitForText(view.container, 'isn’t available on this machine');
    expect(view.container.querySelector('[data-loading="background"]')).toBeNull();
    await view.unmount();
  });
});
