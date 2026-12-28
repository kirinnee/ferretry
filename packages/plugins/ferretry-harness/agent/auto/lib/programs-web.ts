/** What reads a page and what sends something out. */
import type { AutoRule as Rule } from '../../../contract/index.ts';
import type { Arg } from './judge.ts';
import { UNKNOWN } from './places.ts';
import { apart, long, operands, type Check, type Run, valuesOf } from './run.ts';

/** This computer and its own network: what answers there may do more than show a page. */
const NEAR =
  /^(?:https?:\/\/)?(?:localhost(?:[:/?#]|$)|127\.|\[::1?\]|0\.0\.0\.0|0(?:[:/]|$)|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|\[f[cde]|metadata\.|[^/]*\.(?:internal|local|lan)(?:[:/]|$))/iu;

/** A page read from the web asks when its address holds what only the running shell knows (it can carry a key out), or when it lies on this computer or in its own network. */
export function readsPage(address: Arg, stop: (rule: Rule) => never): void {
  if (address.text.includes(UNKNOWN) || /\/\/[^/]*@/u.test(address.text)) stop('sends');
  if (NEAR.test(address.text)) stop('sends');
}

const loads = (run: Run, path: Arg): void => {
  run.judge.writes(path);
  run.judge.loaded.add(run.judge.path(path) ?? '');
};

export const curl: Check = given => {
  const run = { ...given, args: apart(given.args, 'oHAewmXrDcCdFTKuxbQEtyYzPUh') };
  const { judge } = run;
  const taking = [
    '-o',
    '--output',
    '-H',
    '--header',
    '-A',
    '--user-agent',
    '-e',
    '--referer',
    '-w',
    '--write-out',
    '-m',
    '--max-time',
    '--connect-timeout',
    '--retry',
    '--retry-delay',
    '-X',
    '--request',
    '-r',
    '--range',
    '--resolve',
    '-D',
    '--dump-header',
    '--url',
    '-c',
    '--cookie-jar',
    '--limit-rate',
    '--proto',
    '--output-dir',
    '-C',
    '--max-redirs',
    '--retry-max-time',
    '--cacert',
  ];
  for (const method of valuesOf(run.args, '-X', '--request'))
    if (!/^(?:GET|HEAD|OPTIONS)$/iu.test(method.text)) judge.stop('sends');
  for (const arg of run.args) {
    if (
      /^(?:--data.*|--json|--form.*|--upload-file|--url-query|--mail-.*|--quote|--config|--netrc.*|--user|--oauth2-bearer|--proxy.*|--unix-socket|--cookie|--cert|--key|--socks.*|--variable|--aws-.*)(?:=|$)/u.test(
        arg.text,
      )
    )
      judge.stop('sends');
    if (/^-[dFTKuxbQEnU]$/u.test(arg.text)) judge.stop('sends');
  }
  for (const header of valuesOf(run.args, '-H', '--header'))
    if (!header.known || /^(?:authorization|cookie|x-api-key|proxy-)/iu.test(header.text)) judge.stop('sends');
  for (const path of valuesOf(run.args, '-o', '--output', '-D', '--dump-header', '-c', '--cookie-jar', '--output-dir'))
    if (path.text !== '-') loads(run, path);
  if (run.args.some(arg => /^-[OJ]$|^--remote-(?:header-)?name/u.test(arg.text)))
    judge.writes({ text: './loaded', known: true });
  for (const address of [...operands(run.args, taking), ...valuesOf(run.args, '--url')])
    readsPage(address, rule => judge.stop(rule));
};

export const wget: Check = given => {
  const run = { ...given, args: apart(given.args, 'OPoaetTUiBlQADRXIwn') };
  const { judge } = run;
  if (
    long(
      run,
      '--post-data',
      '--post-file',
      '--method',
      '--body-data',
      '--body-file',
      '--header',
      '--config',
      '--user',
      '--password',
      '--use-askpass',
      '-e',
      '--execute',
      '-i',
      '--input-file',
    )
  )
    judge.stop('sends');
  const out = valuesOf(run.args, '-O', '--output-document', '-P', '--directory-prefix', '-o', '--output-file');
  for (const path of out) if (path.text !== '-' && !path.text.startsWith('-')) loads(run, path);
  if (out.length === 0) judge.writes({ text: './loaded', known: true });
  for (const address of operands(run.args, [
    '-O',
    '-P',
    '-o',
    '--tries',
    '-t',
    '-T',
    '--timeout',
    '-U',
    '-a',
    '-B',
    '-l',
    '-Q',
    '-A',
    '-D',
    '-R',
    '-X',
    '-I',
    '-w',
    '-n',
  ]))
    readsPage(address, rule => judge.stop(rule));
};

/** A name that is looked up goes out: it may carry a value with it. */
export const asksName: Check = run => {
  if (run.args.some(arg => arg.text.includes(UNKNOWN))) run.judge.stop('sends');
};
