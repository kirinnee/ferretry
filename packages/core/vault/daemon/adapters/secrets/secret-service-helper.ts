/**
 * Run by a kernel-verified gjs, with the key on stdin. Gio talks to the session bus directly: unlike secret-tool,
 * SearchItems exposes locked matches, and CreateItem's replace=false never overwrites a key. We never call Unlock,
 * CreateCollection or Prompt. A returned prompt path is a refusal, not permission to show it.
 * Protocol: one JSON reply; service-absent is distinct from an empty item and every unavailable answer.
 */
export const SECRET_SERVICE_HELPER = String.raw`
const { Gio, GLib } = imports.gi;
const reply = value => print(JSON.stringify(value));
const refuse = reason => { throw new Error(reason); };
const service = 'org.freedesktop.secrets';
const root = '/org/freedesktop/secrets';
const iface = 'org.freedesktop.Secret.Service';
let bus;
const call = (destination, path, api, method, signature, values, result) =>
    bus.call_sync(destination, path, api, method,
        signature ? new GLib.Variant(signature, values) : null,
        new GLib.VariantType(result), Gio.DBusCallFlags.NO_AUTO_START, 5000, null).deep_unpack();
const secretCall = (path, api, method, signature, values, result) =>
    call(service, path, api, method, signature, values, result);
const locked = (path, api) => secretCall(path, 'org.freedesktop.DBus.Properties', 'Get',
    '(ss)', [api, 'Locked'], '(v)')[0].deep_unpack();
try {
    if (!GLib.getenv('DBUS_SESSION_BUS_ADDRESS') && !GLib.getenv('XDG_RUNTIME_DIR')) {
        reply({ kind: 'service-absent' });
    } else {
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, null);
        const names = call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'ListNames', null, [], '(as)')[0];
        const activatable = call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'ListActivatableNames', null, [], '(as)')[0];
        if (!names.includes(service) && !activatable.includes(service)) {
            reply({ kind: 'service-absent' });
        } else {
            // Activate an installed service without invoking any Secret Service prompt method.
            if (!names.includes(service)) call('org.freedesktop.DBus', '/org/freedesktop/DBus',
                'org.freedesktop.DBus', 'StartServiceByName', '(su)', [service, 0], '(u)');
            const attrs = { service: 'ferretry-vault', daemon: ARGV[1] };
            const [unlocked, held] = secretCall(root, iface, 'SearchItems', '(a{ss})', [attrs], '(aoao)');
            if (held.length) refuse('locked');
            if (unlocked.length > 1) refuse('duplicate-items');
            if (ARGV[0] === 'read' && !unlocked.length) {
                reply({ kind: 'empty' });
            } else {
                const [, session] = secretCall(root, iface, 'OpenSession', '(sv)',
                    ['plain', new GLib.Variant('s', '')], '(vo)');
                try {
                    if (ARGV[0] === 'read') {
                        if (locked(unlocked[0], 'org.freedesktop.Secret.Item')) refuse('locked');
                        const [secret] = secretCall(unlocked[0], 'org.freedesktop.Secret.Item',
                            'GetSecret', '(o)', [session], '((oayays))');
                        if (secret[0] !== session || secret[1].length !== 0) refuse('malformed');
                        reply({ kind: 'key', text: imports.byteArray.toString(secret[2]) });
                    } else if (ARGV[0] === 'create') {
                        if (unlocked.length) refuse('already-exists');
                        const [collection] = secretCall(root, iface, 'ReadAlias', '(s)', ['default'], '(o)');
                        if (collection === '/') refuse('no-default-collection');
                        if (locked(collection, 'org.freedesktop.Secret.Collection')) refuse('locked');
                        const input = new Gio.UnixInputStream({ fd: 0, close_fd: false });
                        const text = imports.byteArray.toString(input.read_bytes(128, null).get_data()).trim();
                        if (!/^[A-Za-z0-9+/]{43}=$/.test(text)) refuse('malformed');
                        const props = {
                            'org.freedesktop.Secret.Item.Label': new GLib.Variant('s', 'Ferretry vault key'),
                            'org.freedesktop.Secret.Item.Attributes': new GLib.Variant('a{ss}', attrs)
                        };
                        const [item, prompt] = secretCall(collection, 'org.freedesktop.Secret.Collection',
                            'CreateItem', '(a{sv}(oayays)b)',
                            [props, [session, [], Array.from(imports.byteArray.fromString(text)), 'text/plain'], false],
                            '(oo)');
                        if (prompt !== '/' || item === '/') refuse('prompt-required');
                        reply({ kind: 'stored' });
                    } else refuse('malformed');
                } finally {
                    secretCall(session, 'org.freedesktop.Secret.Session', 'Close', null, [], '()');
                }
            }
        }
    }
} catch (error) {
    // Never echo a D-Bus error (a service can include request bytes). Only our fixed reasons cross stdout.
    const known = ['locked', 'duplicate-items', 'malformed', 'already-exists', 'no-default-collection', 'prompt-required'];
    reply({ kind: 'unavailable', reason: known.includes(error.message) ? error.message : 'bus-or-service-refused' });
}
`;
