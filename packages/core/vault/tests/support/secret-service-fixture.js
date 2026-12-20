// A private D-Bus service for the REAL gjs/Gio adapter. No real user's session or keyring is touched.
const { Gio, GLib } = imports.gi;
const mode = ARGV[0];
const root = '/org/freedesktop/secrets';
const collection = root + '/collection/test';
const item = collection + '/item';
const session = root + '/session/test';
const loop = new GLib.MainLoop(null, false);
const exports = [];
let kept = mode === 'key' ? 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=' : undefined;
const exportAt = (bus, path, xml, impl) => {
  const object = Gio.DBusExportedObject.wrapJSObject(xml, impl);
  object.export(bus, path);
  exports.push(object);
};
const forbidden = () => {
  printerr('FORBIDDEN interactive method');
  imports.system.exit(70);
};
Gio.bus_own_name(
  Gio.BusType.SESSION,
  'org.freedesktop.secrets',
  Gio.BusNameOwnerFlags.NONE,
  bus => {
    exportAt(
      bus,
      root,
      `<node><interface name="org.freedesktop.Secret.Service">
      <method name="SearchItems"><arg type="a{ss}" direction="in"/><arg type="ao" direction="out"/><arg type="ao" direction="out"/></method>
      <method name="OpenSession"><arg type="s" direction="in"/><arg type="v" direction="in"/><arg type="v" direction="out"/><arg type="o" direction="out"/></method>
      <method name="ReadAlias"><arg type="s" direction="in"/><arg type="o" direction="out"/></method>
      <method name="Unlock"><arg type="ao" direction="in"/><arg type="ao" direction="out"/><arg type="o" direction="out"/></method>
    </interface></node>`,
      {
        SearchItems: () => (mode === 'locked' ? [[], [item]] : [kept === undefined ? [] : [item], []]),
        OpenSession: () => [new GLib.Variant('s', ''), session],
        ReadAlias: () => collection,
        Unlock: forbidden,
      },
    );
    exportAt(
      bus,
      item,
      `<node><interface name="org.freedesktop.Secret.Item">
      <property name="Locked" type="b" access="read"/>
      <method name="GetSecret"><arg type="o" direction="in"/><arg type="(oayays)" direction="out"/></method>
    </interface></node>`,
      {
        get Locked() {
          return mode === 'locked';
        },
        GetSecret: () => [[session, [], Array.from(imports.byteArray.fromString(kept || '')), 'text/plain']],
      },
    );
    exportAt(
      bus,
      collection,
      `<node><interface name="org.freedesktop.Secret.Collection">
      <property name="Locked" type="b" access="read"/>
      <method name="CreateItem"><arg type="a{sv}" direction="in"/><arg type="(oayays)" direction="in"/><arg type="b" direction="in"/><arg type="o" direction="out"/><arg type="o" direction="out"/></method>
    </interface></node>`,
      {
        get Locked() {
          return mode === 'collection-locked';
        },
        CreateItem: (_props, secret, replace) => {
          if (replace) {
            printerr('FORBIDDEN replacement');
            imports.system.exit(71);
          }
          if (mode === 'dismissed') return ['/', root + '/prompt/dismissed'];
          if (kept === undefined) kept = imports.byteArray.toString(secret[2]);
          return [item, '/'];
        },
      },
    );
    exportAt(
      bus,
      session,
      `<node><interface name="org.freedesktop.Secret.Session"><method name="Close"/></interface></node>`,
      { Close: () => undefined },
    );
    exportAt(
      bus,
      root + '/prompt/dismissed',
      `<node><interface name="org.freedesktop.Secret.Prompt">
      <method name="Prompt"><arg type="s" direction="in"/></method><method name="Dismiss"/>
    </interface></node>`,
      { Prompt: forbidden, Dismiss: () => undefined },
    );
  },
  () => print('READY'),
  () => {
    printerr('name lost');
    imports.system.exit(72);
  },
);
loop.run();
