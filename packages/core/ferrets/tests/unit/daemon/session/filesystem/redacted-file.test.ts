import { describe, it } from 'bun:test';
import { FakeRedaction } from '@ferretry/core-vault/contract/testing';
import should from 'should';
import { redactedDiff } from '../../../../../daemon/lib/session/filesystem/redacted-diff.ts';
import {
  fileHoldsValue,
  redactedFile,
  redactedFileBase64,
  redactedFileText,
} from '../../../../../daemon/lib/session/filesystem/redacted-file.ts';

/** FAKE fixture values only. Assertions are booleans so a failure never prints them. */
const ONE_LINE = 'fixture-one-line-secret-0002';
const FIRST = 'fixture-first-row-0003';
const SECOND = 'fixture-second-row-0004';

for (const fake of [
  '0123456789abcdefABCDEF9876543210azQWERTYuiopASDFGHjklZXCVBNm',
  '4389fa6d1e0c5b8a7f3d2c1b0a9e8d7c6b5a4f3e',
  '0123456789abcdef'.repeat(4),
])
  it(`SEC-PF2 masks copied unnamed ${fake.length}-character runs even when no vault knows them`, async () => {
    await new FakeRedaction(new Map()).read(async scope => {
      const text = await redactedFile(`copied: ${fake}\npublic note`, scope);
      should(text.covered).be.true();
      should(text.text.includes(fake)).be.false();
      should(text.text.endsWith('\npublic note')).be.true();
      const encoded = await redactedFileBase64(Buffer.from(fake).toString('base64'), scope);
      should(encoded.covered).be.true();
      should(Buffer.from(encoded.base64, 'base64').includes(fake)).be.false();
      should(await fileHoldsValue(Buffer.from(fake), scope)).be.true();
    });
  });

const mask = async (bytes: Buffer, value: string): Promise<Buffer> =>
  Buffer.from(
    await new FakeRedaction(new Map([['V' as never, value]])).read(
      async scope => (await redactedFileBase64(bytes.toString('base64'), scope)).base64,
    ),
    'base64',
  );

describe('the outbound file projection, base64 (R-0151)', () => {
  it('V-B37 binary previews carry the floor into the encoded provider and honor its refusal', async () => {
    const redaction = new FakeRedaction(new Map([['SHORT' as never, 'y']]));
    for (const holds of [false, true]) {
      const bytes = Buffer.from('\0y');
      let inspected = false;
      const result = await redaction.read(scope =>
        redactedFileBase64(
          bytes.toString('base64'),
          {
            ...scope,
            holdsEncodedValue: async (input, minimum, wideOnly) => {
              should(minimum).equal(8);
              should(wideOnly).equal(true);
              should(Buffer.from(input).equals(bytes)).be.true();
              inspected = true;
              return holds;
            },
          },
          true,
        ),
      );
      should(inspected).be.true();
      should(result.withheld === true).equal(holds);
      should(result.covered).equal(holds);
      should(holds ? result.base64 === '' : Buffer.from(result.base64, 'base64').equals(bytes)).be.true();
    }
  });

  it('R-0151 a value inside a file with a NUL byte is masked in the base64 read', async () => {
    const bytes = Buffer.concat([Buffer.from(`${FIRST}\n${SECOND}\n`), Buffer.from([0])]);
    const out = await mask(bytes, `${FIRST}\n${SECOND}`);
    should(out.includes(FIRST)).be.false();
    should(out.includes(SECOND)).be.false();
    should(out.length === bytes.length).be.true();
    should(out[out.length - 1] === 0).be.true();
  });

  it('R-0151 a one-line value in a file that is not valid UTF-8 is masked in the base64 read', async () => {
    const bytes = Buffer.concat([Buffer.from(`token: ${ONE_LINE}\n`), Buffer.from([0xff, 0xfe])]);
    const out = await mask(bytes, ONE_LINE);
    should(out.includes(ONE_LINE)).be.false();
    should(out.length === bytes.length).be.true();
    should(out.subarray(out.length - 2).equals(Buffer.from([0xff, 0xfe]))).be.true();
  });

  it('R-0151 a binary file with no vault value is served byte for byte', async () => {
    const bytes = Buffer.from([0, 1, 2, 0xff, 0xfe, 0x80]);
    should((await mask(bytes, ONE_LINE)).equals(bytes)).be.true();
  });

  it('R-0151 a UTF-8 text file with no vault value is served as the very base64 it came in, and reported as not covered', async () => {
    const base64 = Buffer.from('plain notes, nothing secret here\n', 'utf8').toString('base64');
    const out = await new FakeRedaction(new Map([['V' as never, ONE_LINE]])).read(scope =>
      redactedFileBase64(base64, scope),
    );
    should(out.covered).be.false();
    should(out.base64 === base64).be.true();
  });

  it('R-0151 a multi-line value in a CRLF file is masked, and the CRs and the length are kept', async () => {
    const text = `head\r\n${FIRST}\r\n${SECOND}\r\ntail\r\n`;
    const out = await new FakeRedaction(new Map([['V' as never, `${FIRST}\n${SECOND}`]])).read(scope =>
      redactedFileText(text, scope),
    );
    should(out.includes(FIRST)).be.false();
    should(out.includes(SECOND)).be.false();
    should(out.length === text.length).be.true();
    // one mask per original line: the line break inside the value is never starred, so no lines merge
    should(out === `head\r\n${'*'.repeat(FIRST.length)}\r\n${'*'.repeat(SECOND.length)}\r\ntail\r\n`).be.true();
  });

  const LINES = ['fixture-file-first-0009', 'fixture-file-second-0010', 'fixture-file-third-0011'];
  const SINGLE = 'fixture-file-token-0012';
  const cases: [string, string, string][] = [];
  for (const stored of ['\n', '\r\n']) {
    for (const served of ['\n', '\r\n']) {
      const value = LINES.join(stored);
      cases.push([
        `a 3-line value stored with ${JSON.stringify(stored)}`,
        value,
        `head${served}${LINES.join(served)}${served}tail${served}`,
      ]);
    }
  }
  cases.push(['a one-line value stored with a trailing CR', `${SINGLE}\r`, `KEY=${SINGLE}\r\nnext\r\n`]);
  cases.push(['a one-line value stored without a CR', SINGLE, `KEY=${SINGLE}\r\nnext\r\n`]);

  for (const [name, value, text] of cases) {
    it(`R-0151 ${name} is masked, kept at its length and line count, and reported, as text and as base64`, async () => {
      const redaction = new FakeRedaction(new Map([['V' as never, value]]));
      const viaText = await redaction.read(scope => redactedFile(text, scope));
      const viaBase64 = await redaction.read(scope => redactedFileBase64(Buffer.from(text).toString('base64'), scope));
      const decoded = Buffer.from(viaBase64.base64, 'base64').toString('utf8');
      const leaks = (out: string): boolean => [...LINES, SINGLE].some(part => out.includes(part));
      should(leaks(viaText.text)).be.false();
      should(leaks(decoded)).be.false();
      should(viaText.covered && viaBase64.covered).be.true();
      should(
        viaText.text.length === text.length && viaText.text.split('\n').length === text.split('\n').length,
      ).be.true();
      should(decoded === viaText.text).be.true();
    });
  }

  it('R-0151 a prefix of a value is not matched', async () => {
    const out = await new FakeRedaction(new Map([['V' as never, SINGLE]])).read(scope =>
      redactedFile(`ROW=${SINGLE.slice(0, -2)}\r\n`, scope),
    );
    should(out.covered).be.false();
  });

  const EOF_LINES = ['fixture-eof-first-0021', 'fixture-eof-second-0022', 'fixture-eof-third-0023'];
  const EOF_ONE = 'fixture-eof-token-0024';
  const eofCases: [string, string, string][] = [];
  for (const served of ['\n', '\r\n']) {
    eofCases.push([
      `tok\\r on a last line with no final newline, ${JSON.stringify(served)} file`,
      `${EOF_ONE}\r`,
      `head${served}KEY=${EOF_ONE}`,
    ]);
    eofCases.push([
      `a CRLF-stored 3-line value with a trailing CR as the last lines, ${JSON.stringify(served)} file`,
      `${EOF_LINES.join('\r\n')}\r`,
      `head${served}${EOF_LINES.join(served)}`,
    ]);
  }
  for (const [name, value, text] of eofCases) {
    it(`R-0151 ${name} is masked as text, base64 and with a NUL byte, and reported`, async () => {
      const redaction = new FakeRedaction(new Map([['V' as never, value]]));
      const leaks = (out: string): boolean => [...EOF_LINES, EOF_ONE].some(part => out.includes(part));
      const viaText = await redaction.read(scope => redactedFile(text, scope));
      const viaB64 = await redaction.read(scope => redactedFileBase64(Buffer.from(text).toString('base64'), scope));
      const withNul = Buffer.concat([Buffer.from([0, 10]), Buffer.from(text)]);
      const viaNul = await redaction.read(scope => redactedFileBase64(withNul.toString('base64'), scope));
      should(leaks(viaText.text)).be.false();
      should(leaks(Buffer.from(viaB64.base64, 'base64').toString('latin1'))).be.false();
      should(leaks(Buffer.from(viaNul.base64, 'base64').toString('latin1'))).be.false();
      should(viaText.covered && viaB64.covered && viaNul.covered).be.true();
      should(viaText.text.length === text.length).be.true();
    });
  }

  it('R-0151 a value that is only a line break masks nothing and reports nothing', async () => {
    const out = await new FakeRedaction(new Map([['V' as never, '\r']])).read(scope =>
      redactedFile('KEY=abc\r\nnext\r\n', scope),
    );
    should(out.covered).be.false();
    should(out.text === 'KEY=abc\r\nnext\r\n').be.true();
  });

  it('R-0151 valid UTF-8 that holds a NUL is masked as text, so a non-ASCII value in it is found', async () => {
    const value = 'fixture-é-💥-value-0014';
    const bytes = Buffer.from(`\0KEY=${value}\n`, 'utf8');
    const out = await new FakeRedaction(new Map([['V' as never, value]])).read(scope =>
      redactedFileBase64(bytes.toString('base64'), scope),
    );
    should(out.covered).be.true();
    should(Buffer.from(out.base64, 'base64').toString('utf8').includes(value)).be.false();
    should(Buffer.from(out.base64, 'base64')[0] === 0).be.true();
  });

  it('R-0151 bytes that are not UTF-8 mask ASCII in place and withhold a non-ASCII UTF-8 match', async () => {
    const ascii = Buffer.concat([Buffer.from([0xff, 0]), Buffer.from(`KEY=${ONE_LINE}\n`)]);
    const out = await new FakeRedaction(new Map([['V' as never, ONE_LINE]])).read(scope =>
      redactedFileBase64(ascii.toString('base64'), scope),
    );
    should(out.covered).be.true();
    should(Buffer.from(out.base64, 'base64').toString('latin1').includes(ONE_LINE)).be.false();
    const value = 'fixture-é-value-0015';
    const wide = Buffer.concat([Buffer.from([0xff, 0]), Buffer.from(`KEY=${value}\n`, 'utf8')]);
    const guarded = await new FakeRedaction(new Map([['V' as never, value]])).read(scope =>
      redactedFileBase64(wide.toString('base64'), scope),
    );
    should(guarded.covered && guarded.withheld).be.true();
    should(guarded.base64 === '').be.true();
  });

  it('R-0151 fileHoldsValue answers for UTF-8 text, text with a NUL, and bytes that are not UTF-8', async () => {
    const holds = async (bytes: Buffer, value: string): Promise<boolean> =>
      await new FakeRedaction(new Map([['V' as never, value]])).read(scope => fileHoldsValue(bytes, scope));
    should(await holds(Buffer.from(`x ${ONE_LINE}\n`), ONE_LINE)).be.true();
    should(await holds(Buffer.from(`\0x ${ONE_LINE}\n`), ONE_LINE)).be.true();
    should(await holds(Buffer.concat([Buffer.from([0xff]), Buffer.from(ONE_LINE)]), ONE_LINE)).be.true();
    should(await holds(Buffer.from('nothing here\n'), ONE_LINE)).be.false();
  });

  it('CORE-4 a file or diff over 64 KiB is masked through the sliced linesAsync of the scope, never the bounded sync lines', async () => {
    const big = `${'filler line of a large file\n'.repeat(5000)}KEY=${ONE_LINE}\n${'more filler\n'.repeat(5000)}`;
    should(big.length > 64 * 1024).be.true();
    const strict = async <T>(
      use: (scope: Parameters<Parameters<FakeRedaction['read']>[0]>[0]) => Promise<T>,
    ): Promise<T> =>
      await new FakeRedaction(new Map([['ONE' as never, ONE_LINE]])).read(async scope => {
        // As the vault's scope: the sync `lines` refuses a large text (it cannot hand the event loop back).
        const bounded = {
          ...scope,
          lines: (lines: readonly string[], minimum?: number) => {
            if (lines.join('').length > 64 * 1024) throw new Error('sync lines over 64 KiB');
            return scope.lines(lines, minimum);
          },
          linesAsync: async (lines: readonly string[], minimum?: number) => scope.lines(lines, minimum),
        };
        return await use(bounded);
      });
    const masked = await strict(scope => redactedFile(big, scope));
    should(masked.covered).be.true();
    should(masked.text.includes(ONE_LINE)).be.false();
    const diff = await strict(scope => redactedDiff(`@@ -1 +1 @@\n+${big.replaceAll('\n', '')}\n`, scope));
    should(diff.covered).be.true();
    should(await strict(scope => fileHoldsValue(Buffer.from(big), scope))).be.true();
  });

  it('CORE-4 r3 the media floor holds on linesAsync too: a 3-character value stays in invalid-UTF-8 media, and is starred in a file', async () => {
    // As the vault's scope: `linesAsync` exists, `scopeLines` prefers it, and `...original` copies it into the media wrapper.
    const bin = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe]),
      Buffer.from('xxbobxx'),
      Buffer.from([0xc3, 0x28]),
    ]);
    const run = async (media: boolean) =>
      await new FakeRedaction(new Map([['V' as never, 'bob']])).read(
        async scope =>
          await redactedFileBase64(
            bin.toString('base64'),
            { ...scope, linesAsync: async (lines, minimum) => scope.lines(lines, minimum) },
            media,
          ),
      );
    should(Buffer.from((await run(true)).base64, 'base64').equals(bin)).be.true();
    const file = await run(false);
    should(file.covered).be.true();
    should(Buffer.from(file.base64, 'base64').includes('bob')).be.false();
  });
});

describe('ordinary import paths are shown, secret-shaped values are not', () => {
  const GO = [
    'import (',
    '\t"github.com/spf13/cobra"',
    '\t"golang.org/x/sync/errgroup"',
    '\t"github.com/kirinnee/ferretry/internal/platform/daemon/session"',
    '\t"github.com/aws/aws-sdk-go-v2/service/s3/types"',
    ')',
  ].join('\n');
  const TS = [
    'import x from "@scope/pkg/sub";',
    'import { serve } from "https://deno.land/x/std/http/server_with_a_long_name/mod.ts";',
    'import y from "../../../shared/components/very-long-directory-name/index.ts";',
  ].join('\n');
  const GO_MOD = [
    'module github.com/kirinnee/ferretry',
    '',
    'require (',
    '\tgithub.com/aws/aws-sdk-go-v2/service/s3 v1.40.0',
    '\tgithub.com/kirinnee/ferretry/internal/platform/daemon v0.0.0',
    '\tgolang.org/x/sync v0.3.0',
    ')',
  ].join('\n');
  const TOKEN = 'Zk3pQ9xW2mV7bN4cL8dF1gH6jR5tY0sA';

  for (const [name, source] of [
    ['a Go import block', GO],
    ['TS imports', TS],
    ['a go.mod require block', GO_MOD],
  ] as const)
    it(`leaves ${name} readable`, async () => {
      await new FakeRedaction(new Map()).read(async scope => {
        const text = await redactedFile(source, scope);
        should(text.covered).be.false();
        should(text.text === source).be.true();
      });
    });

  it('still masks a token written next to a path, and only the token', async () => {
    await new FakeRedaction(new Map()).read(async scope => {
      const line = `import "github.com/kirinnee/ferretry/internal/platform/daemon" // key ${TOKEN}`;
      const text = await redactedFile(line, scope);
      should(text.covered).be.true();
      should(text.text.includes(TOKEN)).be.false();
      should(text.text.startsWith('import "github.com/kirinnee/ferretry/internal/platform/daemon" // key ')).be.true();
    });
  });

  it('still masks a token glued onto a path', async () => {
    await new FakeRedaction(new Map()).read(async scope => {
      const glued = `com/kirinnee/ferretry/internal/${TOKEN}`;
      const text = await redactedFile(`url: github.${glued}`, scope);
      should(text.covered).be.true();
      should(text.text.includes(TOKEN)).be.false();
    });
  });

  const HEX64 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const HEX32 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const B36 = 'k3j9x2m7q1w5e8r4t6y0u2i5o9';
  for (const [name, line, secret] of [
    ['a webhook path', `https://api.example.com/webhook/${HEX64}`, HEX64],
    ['a PagerDuty integration path', `https://events.pagerduty.com/integration/${HEX32}/enqueue`, HEX32],
    ['a Mattermost hook path', `https://mm.example.com/hooks/${B36}`, B36],
    ['a token path', `https://git.example.com/api/v4/tokens/${HEX64}`, HEX64],
    ['KEY=hex/hex', `export KEY=${HEX32.slice(0, 16)}/${HEX64.slice(0, 48)}`, HEX64.slice(0, 48)],
    ['an AKIA id in a path', '"com/org/repo/keys/AKIAIOSFODNN7EXAMPLE"', 'AKIAIOSFODNN7EXAMPLE'],
  ] as const)
    it(`still masks a real token shape in ${name}`, async () => {
      await new FakeRedaction(new Map()).read(async scope => {
        const text = await redactedFile(line, scope);
        should(text.covered).be.true();
        should(text.text.includes(secret)).be.false();
      });
    });
});

describe('a real Go file with a CamelCase organisation stays readable (Files view, round 2)', () => {
  const TIN_MAIN = [
    'package main',
    '',
    'import (',
    '\t"github.com/AtomiCloud/nitroso-tin/cmds"',
    '\t"github.com/AtomiCloud/nitroso-tin/lib/auth"',
    '\t"github.com/AtomiCloud/nitroso-tin/lib/buyer"',
    '\t"github.com/AtomiCloud/nitroso-tin/lib/encryptor"',
    '\t"github.com/AtomiCloud/nitroso-tin/lib/enricher"',
    '\t"github.com/AtomiCloud/nitroso-tin/lib/otelredis"',
    '\t"github.com/AtomiCloud/nitroso-tin/lib/zinc"',
    '\t"github.com/AtomiCloud/nitroso-tin/system/config"',
    '\t"github.com/AtomiCloud/nitroso-tin/system/telemetry"',
    '\t"github.com/google/uuid"',
    '\t"github.com/urfave/cli/v2"',
    '\t"go.opentelemetry.io/otel"',
    ')',
  ].join('\n');

  it('shows all twelve import lines unmasked', async () => {
    await new FakeRedaction(new Map()).read(async scope => {
      const text = await redactedFile(TIN_MAIN, scope);
      should(text.covered).be.false();
      should(text.text === TIN_MAIN).be.true();
    });
  });

  it('still masks a token glued onto a Go import-shaped path', async () => {
    const fake = `ghp_${'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD1fH3jL5'}`;
    await new FakeRedaction(new Map()).read(async scope => {
      const text = await redactedFile(`\t"github.com/org/repo/${fake}"`, scope);
      should(text.covered).be.true();
      should(text.text.includes(fake)).be.false();
    });
  });
});

describe('camelCase path words do not open a hole for mixed-case noise', () => {
  for (const [name, line, secret] of [
    [
      'letters-only noise glued to a path',
      '"github.com/AtomiCloud/nitroso-tin/lib/kQzXrWpLmNbVcDfGhJtYuIoPaSeRtYuIk"',
      'kQzXrWpLmNbVcDfGhJtYuIoPaSeRtYuIk',
    ],
    [
      'an AWS secret in a path',
      '"github.com/AtomiCloud/wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"',
      'bPxRfiCYEXAMPLEKEY',
    ],
  ] as const)
    it(`still masks ${name}`, async () => {
      await new FakeRedaction(new Map()).read(async scope => {
        const text = await redactedFile(line, scope);
        should(text.covered).be.true();
        should(text.text.includes(secret)).be.false();
      });
    });
});

describe('long code identifiers stay readable in the Files view (round 3)', () => {
  const GO_LINE_227 = [
    'package main',
    '',
    'func call(ctx context.Context, client *zinc.Client, id string, body io.Reader) error {',
    '\tresp, err := client.PostApiVVersionBookingCompleteIdWithBody(ctx, id, "application/json", body)',
    '\tr, err := zinc.PostApiVVersionBookingCompleteIdWithResponse(ctx, &zinc.PostApiVVersionBookingCompleteIdParams{})',
    '\treturn err',
    '}',
  ].join('\n');

  const IDENTIFIERS = [
    'PostApiVVersionBookingCompleteIdWithBody',
    'PostApiVVersionBookingCompleteIdWithResponse',
    'PostApiVVersionBookingCompleteIdParams',
    'useGetApiV1OrganizationsOrganizationIdMembersQuery',
    'AbstractSingletonProxyFactoryBeanDefinitionRegistry',
    'HTTPServerResponseWriterInterfaceFactory',
    'XMLHttpRequestEventTargetListenerOptions',
    'getElementsByTagNameNSAndLocalNameFilter',
    'MAX_CONCURRENT_STREAMS_PER_CONNECTION',
    'max_concurrent_streams_per_connection_limit',
    'Oauth2TokenExchangeV1Beta2RequestPayload',
    'S3PutObjectInputV2WithServerSideEncryption',
  ] as const;

  it('shows a Go file with line-227-style generated client calls unmasked', async () => {
    await new FakeRedaction(new Map()).read(async scope => {
      const text = await redactedFile(GO_LINE_227, scope);
      should(text.covered).be.false();
      should(text.text === GO_LINE_227).be.true();
    });
  });

  for (const identifier of IDENTIFIERS)
    it(`shows ${identifier.length}-character identifier ${identifier.slice(0, 18)}… unmasked`, async () => {
      const line = `const x = ${identifier}(ctx, id)`;
      await new FakeRedaction(new Map()).read(async scope => {
        const text = await redactedFile(line, scope);
        should(text.covered).be.false();
        should(text.text === line).be.true();
      });
    });

  // Fake, random-looking values that are shaped like an identifier or sit where one would: all must stay masked.
  const FAKE_ALNUM = 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD1fH3jL5';
  for (const [name, value] of [
    ['random mixed-case letters', 'aBcDeFgHiJkLmNoPqRsTuVwXyZaBcDeF'],
    ['random mixed-case with digits', 'xK9mPq2RtY7wZ3nB8vC4xL6hJ1dF5gS0'],
    ['a base64 string', 'QmFzZTY0RW5jb2RlZFRoaXNJc0FMb25nU3RyaW5n'],
    ['an AWS-secret-shaped 40-character value', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'],
    ['a github_pat_ token', `github_pat_${FAKE_ALNUM}`],
    ['a ghp_ token', `ghp_${FAKE_ALNUM}`],
    ['an sk_live_ key', `sk_live_${FAKE_ALNUM}`],
    ['an rk_live_ key', `rk_live_${FAKE_ALNUM}`],
    ['an xoxb- token', `xoxb-${FAKE_ALNUM}`],
    ['random snake-cased letters', 'qzx_brtk_vwpl_mnbv_cxzk_ghjf_ytrq'],
    ['upper-case random letters', 'QZXBRTKVWPLMNBVCXZKGHJFYTRQWPSDF'],
  ] as const) {
    it(`still masks ${name} on its own`, async () => {
      await new FakeRedaction(new Map()).read(async scope => {
        const text = await redactedFile(`x = ${value}`, scope);
        should(text.covered).be.true();
        should(text.text.includes(value)).be.false();
      });
    });
    it(`still masks ${name} assigned to an identifier`, async () => {
      await new FakeRedaction(new Map()).read(async scope => {
        const text = await redactedFile(`token := "${value}"`, scope);
        should(text.covered).be.true();
        should(text.text.includes(value)).be.false();
      });
    });
    it(`still masks ${name} glued onto a long identifier`, async () => {
      await new FakeRedaction(new Map()).read(async scope => {
        const text = await redactedFile(`PostApiVVersionBooking${value}`, scope);
        should(text.covered).be.true();
        should(text.text.includes(value)).be.false();
      });
    });
  }
});

describe('a word passphrase assigned to a credential name stays masked (round 3 fix 1)', () => {
  // Fake passphrases of 32+ characters that read as words: identifier-shaped, but the key says they are secrets.
  const PASSPHRASES = [
    'CorrectHorseBatteryStapleSunrise',
    'correct_horse_battery_staple_sunrise',
    'CORRECT_HORSE_BATTERY_STAPLE_SUNRISE',
    'MySuperSecretPasswordForProduction',
    'TroubadourElephantMarmaladeCanyon',
    'quartz_jumbo_flask_vexing_nymph_dog',
  ] as const;

  const LINES: readonly (readonly [string, (value: string) => string])[] = [
    ['an assignment with spaces', value => `password = "${value}"`],
    ['password="…" without spaces', value => `password="${value}"`],
    ['an upper-case .env key', value => `DB_PASSWORD=${value}`],
    ['an exported .env key', value => `export SECRET_KEY=${value}`],
    ['a YAML key', value => `password: ${value}`],
    ['a quoted YAML key', value => `password: "${value}"`],
    ['a JSON key', value => `{ "apiKey": "${value}" }`],
    ['a Go struct field', value => `\tPassword: "${value}",`],
    ['a dotted key', value => `cfg.secret := "${value}"`],
  ];

  for (const [shape, line] of LINES)
    for (const value of PASSPHRASES)
      it(`masks ${value.slice(0, 14)}… in ${shape}`, async () => {
        await new FakeRedaction(new Map()).read(async scope => {
          const text = await redactedFile(line(value), scope);
          should(text.covered).be.true();
          should(text.text.includes(value)).be.false();
        });
      });

  // The same words under a name that is no credential's stay readable: only the key decides.
  for (const line of [
    'const x = CorrectHorseBatteryStapleSunrise(ctx)',
    'MAX_CONCURRENT_STREAMS_PER_CONNECTION = 100',
    'x := MAX_CONCURRENT_STREAMS_PER_CONNECTION',
    'handler = useGetApiV1OrganizationsOrganizationIdMembersQuery()',
    'client.PostApiVVersionBookingCompleteIdWithBody(',
  ])
    it(`keeps ${line.slice(0, 32)}… readable`, async () => {
      await new FakeRedaction(new Map()).read(async scope => {
        const text = await redactedFile(line, scope);
        should(text.covered).be.false();
        should(text.text === line).be.true();
      });
    });
});

describe('the file body net in an fs/file read (fix1 of the live Files masking)', () => {
  const LAST = 'QyNTUxOQAAACDx';
  const BODY = 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW';
  const read = async (text: string): Promise<string> =>
    await new FakeRedaction(new Map()).read(async scope => (await redactedFile(text, scope)).text);

  it('masks a PEM private key whole, short last line included, with BEGIN and END kept', async () => {
    const pem = `-----BEGIN OPENSSH PRIVATE KEY-----\n${BODY}\n${LAST}\n-----END OPENSSH PRIVATE KEY-----\n`;
    const out = await read(pem);
    should(out.includes(LAST)).be.false();
    should(out.includes(BODY)).be.false();
    should(out.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----\n')).be.true();
    should(out.endsWith('-----END OPENSSH PRIVATE KEY-----\n')).be.true();
    should(out.length === pem.length).be.true();
  });

  it('does not cut a stretch inside a PEM private key that spans a stretch boundary', async () => {
    const filler = `${'x '.repeat(60 * 1024)}\n`;
    const pem = `-----BEGIN PRIVATE KEY-----\n${`${BODY}\n`.repeat(800)}${LAST}\n-----END PRIVATE KEY-----\n`;
    const out = await read(filler + pem);
    should(out.includes(LAST)).be.false();
    should(out.includes(BODY)).be.false();
  });

  it('masks a .netrc password and a DB_PASS value', async () => {
    const out = await read('machine github.com login kirin password s3cretPassw0rd99\nDB_PASS=s3cretPassw0rd98\n');
    should(out.includes('s3cretPassw0rd99')).be.false();
    should(out.includes('s3cretPassw0rd98')).be.false();
  });
});
