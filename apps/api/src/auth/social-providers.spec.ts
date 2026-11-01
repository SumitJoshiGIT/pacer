import { configuredSocialProviders, unconfiguredSocialProviders } from './social-providers';

describe('social providers', () => {
  it('registers a provider that has both credentials', () => {
    const env = { GITHUB_CLIENT_ID: 'id', GITHUB_SECRET: 'secret' };

    expect(configuredSocialProviders(env)).toEqual({ github: { clientId: 'id', clientSecret: 'secret' } });
    expect(unconfiguredSocialProviders(env)).toEqual(['google']);
  });

  it('treats blank or partial credentials as unconfigured', () => {
    const env = { GOOGLE_CLIENT_ID: '', GOOGLE_SECRET: '', GITHUB_CLIENT_ID: 'id', GITHUB_SECRET: '' };

    expect(configuredSocialProviders(env)).toEqual({});
    expect(unconfiguredSocialProviders(env)).toEqual(['google', 'github']);
  });
});
