// THROWAWAY: lower numbers in the rig's own build only, so that everything is let in on 4 GB and can be measured.
const f = 'packages/plugins/voice/daemon/lib/room/room-keeper.ts'; let s = await Bun.file(f).text();
for (const [a, b] of [[/^( {2}native: )[\d.]+( \* GB)/mu, '0.5'], [/^( {2}'google-small': )[\d.]+( \* GB)/mu, '0.4'], [/^( {2}'reply-native': )[\d.]+( \* GB)/mu, '0.3'], [/^( {2}speaker: )[\d.]+( \* GB)/mu, '0.2']] as const) { if (!a.test(s)) throw new Error(String(a)); s = s.replace(a, `$1${b}$2`); }
await Bun.write(f, s); console.log('NUMBERS LOWERED: ' + [...s.matchAll(/^ {2}('?[a-z-]+'?): ([\d.]+) \* GB/gmu)].map(m => m[1] + ' ' + m[2]).join(', '));
