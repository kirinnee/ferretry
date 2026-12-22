import { describe, it } from 'bun:test';
import should from 'should';
import { parseCsv } from '../../../../daemon/lib/import/csv.ts';
import {
  formatOfHeader,
  ImportFileRefused,
  readImportFile,
  UNKNOWN_FORMAT_WORDS,
} from '../../../../daemon/lib/import/formats.ts';

/** Each export's real header row and two logins: the format is told from the header alone and every column lands right. */
const FILES = {
  '1password': [
    'Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes',
    'GitHub,https://github.com/login,octo,pw-github-1234,otpauth://totp/GitHub:octo?secret=JBSWY3DPEHPK3PXP&issuer=GitHub,0,0,,"two\nlines"',
    'Plain,example.com,me@example.com,pw-plain-5678,,0,0,,',
  ],
  bitwarden: [
    'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp',
    ',,login,GitHub,"a note",,0,https://github.com/login,octo,pw-github-1234,JBSWY3DPEHPK3PXP',
    ',,login,Plain,,,0,example.com,me@example.com,pw-plain-5678,',
    ',,note,Only a note,secret words,,0,,,,',
  ],
  chrome: [
    'name,url,username,password,note',
    'github.com,https://github.com/login,octo,pw-github-1234,a note',
    'example.com,https://example.com/,me@example.com,pw-plain-5678,',
  ],
  apple: [
    'Title,URL,Username,Password,Notes,OTPAuth',
    'GitHub,https://github.com/login,octo,pw-github-1234,a note,otpauth://totp/GitHub:octo?secret=JBSWY3DPEHPK3PXP',
    'Plain,example.com,me@example.com,pw-plain-5678,,',
  ],
  keepass: [
    '"Group","Title","Username","Password","URL","Notes","TOTP"',
    '"Root","GitHub","octo","pw-github-1234","https://github.com/login","a note","otpauth://totp/GitHub:octo?secret=JBSWY3DPEHPK3PXP"',
    '"Root","Plain","me@example.com","pw-plain-5678","example.com","",""',
  ],
} as const;

describe('csv', () => {
  it('should read quoted cells with commas, doubled quotes and line breaks, and drop a byte-order mark', () => {
    should(parseCsv('\uFEFFa,"b,1","say ""hi""","x\r\ny"\r\n\r\nlast,,')).eql([
      ['a', 'b,1', 'say "hi"', 'x\r\ny'],
      ['last', '', ''],
    ]);
  });
  it('should refuse unclosed, embedded and trailing quotes without quoting a cell', () => {
    for (const text of ['a,b\n1,"private', 'a,b\n1,pri"vate', 'a,b\n1,"private"extra'])
      should(() => parseCsv(text)).throw(/quot/u);
    should(parseCsv('a,b\n1,""')).eql([
      ['a', 'b'],
      ['1', ''],
    ]);
  });
});

describe('readImportFile', () => {
  it('should reject malformed quoting, duplicate normalized headers and short or wide rows before mapping', () => {
    for (const text of [
      'name,url,username,password\nMail,a.example,u,"private',
      'name,url,username,password, Password \nMail,a.example,u,private,other',
      'name,url,username,password\nMail,a.example,u',
      'name,url,username,password\nMail,a.example,u,private,extra',
      'name,url,username,password,\nMail,a.example,u,private,x',
    ]) {
      try {
        readImportFile(text, 10);
        should.fail('accepted', 'refused');
      } catch (error) {
        should(error).be.instanceOf(ImportFileRefused);
        should((error as ImportFileRefused).code).equal('malformed_import');
        should((error as Error).message).not.containEql('private');
      }
    }
  });

  it('should narrow the advertised format to KeePassXC and refuse the unsupported KeePass 1.x header', () => {
    should(UNKNOWN_FORMAT_WORDS).containEql('KeePassXC CSV');
    should(() => readImportFile('Account,Login Name,Password,Web Site,Comments\nMail,u,private,a.example,n', 10)).throw(
      ImportFileRefused,
    );
  });
  for (const [format, lines] of Object.entries(FILES)) {
    it(`should tell a ${format} export by its header and map two logins`, () => {
      const file = readImportFile(lines.join('\n'), 100);
      should(file.format).equal(format);
      should(file.rows.length).equal(2);
      const [github, plain] = file.rows;
      should(github).match({ host: 'github.com', username: 'octo', password: 'pw-github-1234' });
      should(plain).match({ host: 'example.com', username: 'me@example.com', password: 'pw-plain-5678' });
      should(plain?.note).be.undefined();
    });
  }

  it('should keep a note, and a code seed only where the format has one', () => {
    should(readImportFile(FILES['1password'].join('\n'), 100).rows[0]).match({
      note: 'two\nlines',
      totp: 'otpauth://totp/GitHub:octo?secret=JBSWY3DPEHPK3PXP&issuer=GitHub',
    });
    should(readImportFile(FILES.bitwarden.join('\n'), 100).rows[0]?.totp).equal('JBSWY3DPEHPK3PXP');
    should(readImportFile(FILES.chrome.join('\n'), 100).rows[0]?.totp).be.undefined();
  });

  it('should leave out what is not a login, and name a row by its host when it has no title', () => {
    should(readImportFile(FILES.bitwarden.join('\n'), 100).rows.map(row => row.name)).eql(['GitHub', 'Plain']);
    should(
      readImportFile('name,url,username,password\n,https://a.example.org/x,u,pw-long-enough', 5).rows[0]?.name,
    ).equal('a.example.org');
  });

  it('should read the username cell raw: edge whitespace, whitespace-only and hidden characters survive to be judged', () => {
    const username = (cell: string): string | undefined =>
      readImportFile(`name,url,username,password\nMail,a.example,"${cell}",pw-long-enough`, 5).rows[0]?.username;
    should(username('  octo ')).equal('  octo ');
    should(username('   ')).equal('   ');
    should(username('\t')).equal('\t');
    should(username('oc\u0007to')).equal('oc\u0007to');
    should(username('octo\u200B')).equal('octo\u200B');
    should(username('a  b')).equal('a  b');
    should(username('')).be.undefined();
  });

  it('should refuse an unknown header in words naming the formats read, without quoting the file', () => {
    const error = (() => {
      try {
        readImportFile('colour,size\nred-secret-1,big', 10);
      } catch (thrown) {
        return thrown as ImportFileRefused;
      }
    })();
    should(error).be.instanceOf(ImportFileRefused);
    should(error?.code).equal('unknown_import_format');
    should(error?.message).equal(UNKNOWN_FORMAT_WORDS);
    for (const word of ['1Password CSV (logins only)', 'Bitwarden CSV', 'Chrome', 'Apple Passwords', 'KeePass'])
      should(error?.message).containEql(word);
    should(error?.message).not.containEql('red-secret-1');
  });

  it('should refuse a file with no logins and one with more rows than the cap', () => {
    const code = (text: string, max: number): string | undefined => {
      try {
        readImportFile(text, max);
      } catch (thrown) {
        return (thrown as ImportFileRefused).code;
      }
    };
    should(code('name,url,username,password\n', 10)).equal('import_empty');
    should(code('name,url,username,password\na,b.c,u,pw-long-enough\nd,e.f,u,pw-long-enough', 1)).equal(
      'import_too_many_rows',
    );
  });

  it('should tell the headers apart: Apple has no favorite column and 1Password does', () => {
    should(formatOfHeader(['title', 'url', 'username', 'password', 'notes', 'otpauth'])).equal('apple');
    should(formatOfHeader(['title', 'url', 'username', 'password', 'otpauth', 'favorite', 'archived'])).equal(
      '1password',
    );
    should(formatOfHeader(['title', 'website', 'username', 'password', 'notes', 'type'])).equal('1password');
    should(formatOfHeader(['a', 'b'])).be.undefined();
  });
});
