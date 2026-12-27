import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), remove: vi.fn() }));
vi.mock('@napi-rs/keyring', () => ({
  AsyncEntry: class {
    getPassword = mocks.get;
    setPassword = mocks.set;
    deleteCredential = mocks.remove;
  },
}));
import { NativeCredentialStore } from './index';

describe('native credential error handling', () => {
  beforeEach(() => vi.resetAllMocks());
  it('treats an empty credential as missing', async () => {
    mocks.get.mockResolvedValue('');
    expect(await new NativeCredentialStore('darwin').exists('openai')).toBe(false);
  });
  it.each([
    ['User canceled the operation', 'cancelled'],
    ['Keychain is locked', 'backend-unavailable'],
    ['unexpected failure with secret-value', 'backend-failure'],
  ])('classifies native errors without exposing their details', async (message, code) => {
    mocks.get.mockRejectedValue(new Error(message));
    await expect(new NativeCredentialStore('darwin').get('openai')).rejects.toMatchObject({ code });
    await expect(new NativeCredentialStore('darwin').get('openai')).rejects.not.toThrow('secret-value');
  });
});
