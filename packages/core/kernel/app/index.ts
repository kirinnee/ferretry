import { createElement } from 'react';
import { provideToShell } from '@ferretry/app';
import { implementApp } from '../manifest/index.ts';
import manifest from '../plugin.ts';
import { configFilesCommands } from './config-files/commands.ts';
import { HeldChangeSource } from './config-files/held-change-request.tsx';
import { ConfigFilesSurface } from './config-files/panel.tsx';
import { DoctorSettings } from './doctor/doctor-settings.tsx';
import { HostChecks } from './doctor/host-checks.tsx';
import { NameSettings } from './name-settings.tsx';
import { PluginAskSource } from './plugins/plugin-ask-request.tsx';
import { PluginsSettings } from './plugins/plugins-settings.tsx';
import { SimpleSettings } from './simple-settings.tsx';

/**
 * The Kernel's app half (§2.3): the settings every daemon has whatever plugins it runs — the configuration FILES (the
 * YAML a machine's settings live in, with an editor), the DOCTOR report (the same host checks `fy doctor` prints) and
 * the HOST CHECKS reachability tab. They read only the kernel's own routes (`GET /v1/config/status|file`,
 * `PUT /v1/config/file`, `POST /v1/config/confirm|discard`, `GET /v1/doctor`, `GET /v1/health`) through the client the shell
 * builds per daemon.
 *
 * It also gives the one Requests modal (Asks owns it) a card for every held configuration change, with Allow and Refuse:
 * a background view, once per paired machine, that registers the `config-held` request kind through the shell's seam,
 * and beside it the `plugin-ask` kind: a plugin a ferret asks to have turned on or off.
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => ({
      settings: {
        name: () => createElement(NameSettings, { client }),
        plugins: () => createElement(PluginsSettings, { client }),
        simple: () => createElement(SimpleSettings, { client }),
        files: () => createElement(ConfigFilesSurface, { client }),
        doctor: () => createElement(DoctorSettings, { client }),
        'host-checks': () => createElement(HostChecks, { client }),
      },
    }),
  }),
  // "Configuration files" in the command bar, as today's settings search offered it.
  { commands: configFilesCommands, background: { 'held-changes': HeldChangeSource, 'plugin-asks': PluginAskSource } },
);
