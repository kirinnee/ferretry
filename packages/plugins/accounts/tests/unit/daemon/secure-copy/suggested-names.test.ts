import { describe, it } from 'bun:test';
import { SecretNameSchema } from '@ferretry/core-vault/contract';
import should from 'should';
import { hostOfOrigin, suggestedSecretName } from '../../../../daemon/lib/secure-copy/suggested-names.ts';

describe('the name a copied key is usually saved as', () => {
  it('should suggest the usual variable for a known site and its subdomains', () => {
    should(suggestedSecretName('https://platform.openai.com')).equal('OPENAI_API_KEY');
    should(suggestedSecretName('https://vercel.com')).equal('VERCEL_TOKEN');
    should(suggestedSecretName('https://github.com')).equal('GITHUB_TOKEN');
    should(suggestedSecretName('https://www.github.com:8443')).equal('GITHUB_TOKEN');
    should(suggestedSecretName('https://dash.cloudflare.com')).equal('CLOUDFLARE_API_TOKEN');
  });

  it('should suggest nothing for a site it does not know, a lookalike, a command copy or a bad origin', () => {
    should(suggestedSecretName('https://notgithub.com')).be.undefined();
    should(suggestedSecretName('https://github.com.evil.example')).be.undefined();
    should(suggestedSecretName('https://example.test')).be.undefined();
    should(suggestedSecretName(undefined)).be.undefined();
    should(suggestedSecretName('not a url')).be.undefined();
  });

  it('should read the host of an origin, lowercased, and nothing from a bad one', () => {
    should(hostOfOrigin('https://Platform.OpenAI.com:443')).equal('platform.openai.com');
    should(hostOfOrigin('nope')).be.undefined();
    should(hostOfOrigin(undefined)).be.undefined();
  });

  it('should only ever suggest a name the machine accepts', () => {
    for (const site of [
      'platform.openai.com',
      'vercel.com',
      'github.com',
      'gitlab.com',
      'cloudflare.com',
      'supabase.com',
      'stripe.com',
      'npmjs.com',
      'netlify.com',
      'fly.io',
      'huggingface.co',
      'replicate.com',
      'sentry.io',
    ]) {
      const name = suggestedSecretName(`https://${site}`);
      should(SecretNameSchema.safeParse(name).success).be.true();
    }
  });
});
