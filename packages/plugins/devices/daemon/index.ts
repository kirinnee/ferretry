import { implementDaemon } from '@ferretry/kernel/manifest';
import { PhonesChanged } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { PhoneService } from './lib/phones.ts';
import { deviceRoutes, viewerSocket } from './lib/routes.ts';

/**
 * Devices (daemon half): the phones the linked workers list, the screens open on them, and the one stream per screen.
 *
 * WHO MAY CALL IS GATE'S: every route and the stream ask the `device` grant (and, for a governed device, the passkey unlock) and
 * are person-only. Ferrets are NOT admitted here yet: a ferret credential is ungoverned (it holds no grants), so a route open to
 * it would be a phone drive with no `device` grant at all; ferrets arrive with the agent tools that carry the owner's
 * "what agents may control" switch. The take-over rule for an agent (`PhoneService`'s `Driver`) is built and tested for them.
 */
export default implementDaemon(manifest, {
  build(ctx) {
    const { kernel, uses, needs } = ctx;
    // Remotes may be off: then no worker ever links and the list stays empty (never a failure).
    const service = new PhoneService(
      {
        linked: () => uses.remotes.current()?.linked() ?? [],
        onLinked: listener => uses.remotes.current()?.onLinked(listener) ?? (() => undefined),
        offers: id => uses.remotes.current()?.offers(id),
      },
      kernel.clock,
      kernel.log.child('devices'),
      () => kernel.events.publish(PhonesChanged, {}),
    );
    return {
      routes: deviceRoutes(service, kernel.redaction, async draft => await needs.gate.audit(draft)),
      sockets: { 'GET /v1/devices/:worker/:phone/stream': viewerSocket(service) },
      // Once every port is ready: hear workers link (the ones already linked are taken up too).
      beforeListen: async () => void service.start(),
    };
  },
});
