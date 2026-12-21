import { visibleText, visibleLine } from '../registry/render.ts';
import type { RegistryInstall, RegistryInstallPreview } from '../../../contract/wire/index.ts';
import { publicOriginWords, linkOriginWords } from '../../../contract/wire/provenance-words.ts';
import { AGE_UNKNOWN, ageWords, opensWords, stillWaiting } from '../../../contract/wire/safety-signals.ts';

const indent = (text: string, by: string): string =>
  text
    .split('\n')
    .map(line => `${by}${line}`)
    .join('\n');

/** The whole review, in words: nothing the item brings is left out or shortened. */
/** `now` is the host clock's time; without one, ages and waits are given as dates instead of "… ago". */
export const renderPreview = (preview: RegistryInstallPreview, now?: number): string => {
  const { provenance, publisher } = preview;
  const lines = [
    ...(provenance.source === 'public'
      ? [`${provenance.name} (${provenance.kind})`, publicOriginWords(provenance)]
      : provenance.source === 'link'
        ? [`${provenance.name} (${provenance.kind}, version ${provenance.version})`, linkOriginWords(provenance)]
        : [
            `${provenance.name} (${provenance.kind}, version ${provenance.version}) from ${provenance.registryName}`,
            ...(publisher === undefined
              ? []
              : [
                  `Published by ${publisher.name} (${publisher.daemonId})${publisher.firstSeen ? ' - first time you install from them; this fingerprint is pinned from now on' : ''}`,
                ]),
          ]),
    preview.publishedAt === undefined
      ? AGE_UNKNOWN
      : now === undefined
        ? `Published ${preview.publishedAt}`
        : ageWords(preview.publishedAt, now),
    `Digest ${provenance.digest}`,
    `Lands in: ${preview.destination}`,
  ];
  // A public item under 3 days old waits. No `fy` verb installs one yet; the app's Download now is the way past it.
  if (preview.waitsUntil !== undefined && now === undefined)
    lines.push(`This public item waits until ${preview.waitsUntil}.`);
  else if (preview.waitsUntil !== undefined && now !== undefined && stillWaiting(preview.waitsUntil, now))
    lines.push(`This public item waits. ${opensWords(preview.waitsUntil, now)}.`);
  if (preview.replaces !== undefined)
    lines.push(`Replaces the version ${preview.replaces.version} you installed there (${preview.replaces.installId})`);
  if (preview.warnings.length > 0) {
    lines.push('', 'Warnings:');
    for (const warning of preview.warnings) lines.push(`  ! ${warning.text}`);
  }
  lines.push('', 'What it brings:');
  for (const entry of preview.review)
    lines.push(
      entry.document
        ? `  ${visibleLine(entry.label)}:\n${indent(entry.text, '    | ')}`
        : `  ${visibleLine(entry.label)}: ${visibleLine(entry.text)}`,
    );
  if (preview.secrets.length > 0) {
    lines.push('', 'Secrets it asks for:');
    for (const secret of preview.secrets)
      lines.push(`  ${secret.placeholder}${secret.held ? ' (you hold a secret with this name)' : ''}`);
  }
  return visibleText(lines.join('\n'));
};

export const renderInstalls = (installs: readonly RegistryInstall[]): string => {
  if (installs.length === 0) return 'No registry items are installed.';
  return installs
    .map(install => {
      const { provenance } = install;
      const bound = Object.entries(install.secretBindings)
        .map(([placeholder, own]) => `${placeholder} -> ${own ?? 'unbound'}`)
        .join(', ');
      return [
        provenance.source === 'public'
          ? `${install.installId}  ${provenance.name} (${provenance.kind}) ${publicOriginWords(provenance)}`
          : provenance.source === 'link'
            ? `${install.installId}  ${provenance.name} v${provenance.version} (${provenance.kind}) ${linkOriginWords(provenance)}`
            : `${install.installId}  ${provenance.name} v${provenance.version} (${provenance.kind}) from ${provenance.registryName} by ${provenance.publisherName}`,
        `  in ${install.destination}${bound === '' ? '' : `; secrets: ${bound}`}`,
        ...(install.withdrawn === true
          ? [
              '  withdrawn by the publisher: it keeps working but gets no updates. Remove it with `fy registry uninstall`.',
            ]
          : []),
      ].join('\n');
    })
    .join('\n');
};
