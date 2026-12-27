import { describe, expect, it } from 'vitest';
import { createCredentialStore, CredentialResolver } from './index';

// This test writes real credentials and is enabled only on disposable CI runners.
describe.skipIf(process.env.REPAIR_NATIVE_CI !== '1')('native credential store', () => {
  it('stores, retrieves, isolates, reports and removes credentials', async () => {
    const store = createCredentialStore();
    const resolver = new CredentialResolver(store, {});
    const secret = 'repair-ci-test-secret';
    try {
      await store.remove('openai');
      await store.remove('anthropic');
      expect(await store.get('openai')).toBeNull();
      await store.set('openai', secret);
      expect(await store.get('openai')).toBe(secret);
      expect(await store.get('anthropic')).toBeNull();
      expect((await resolver.status('openai')).source).toBe('secure-store');
      expect((await new CredentialResolver(store, { REPAIR_API_KEY: 'override' }).resolve('openai'))?.value).toBe('override');
      expect(await store.remove('openai')).toBe(true);
      expect(await store.remove('openai')).toBe(false);
    } finally {
      await store.remove('openai');
      await store.remove('anthropic');
    }
  }, 60000);
});
