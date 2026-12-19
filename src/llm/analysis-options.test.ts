import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fetch, { Response } from 'node-fetch';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../cli';
import { CredentialResolver } from '../credentials';
import { createLLMProvider } from '../llm';
import { AnalysisResponseSchemaError } from '../llm/prompt';
import { SecurityFilter } from '../security';
import { SessionStore } from '../session';
import { LLMProvider } from '../types';

vi.mock('node-fetch', async (importOriginal) => ({
  ...await importOriginal<typeof import('node-fetch')>(),
  default: vi.fn(),
}));

const mockedFetch = vi.mocked(fetch);
const request = { command: 'git stats --short', output: "git: 'stats' is not a git command." };
const response = { explanation: 'The subcommand is misspelled.', directFixes: ['git status --short'], debugSteps: [] };
const content = JSON.stringify(response);
const chat = {
  choices: [{ message: { content } }],
  usage: { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 },
};

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe('bounded provider analysis', () => {
  it.each<{ provider: LLMProvider; body: object; limit: string[] }>([
    { provider: 'openai', body: chat, limit: ['max_completion_tokens'] },
    { provider: 'openrouter', body: chat, limit: ['max_tokens'] },
    { provider: 'local', body: chat, limit: ['max_tokens'] },
    {
      provider: 'anthropic',
      body: { content: [{ text: content }], usage: { input_tokens: 200, output_tokens: 30 } },
      limit: ['max_tokens'],
    },
    {
      provider: 'google',
      body: {
        candidates: [{ content: { parts: [{ text: content }] } }],
        usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 20, thoughtsTokenCount: 10, totalTokenCount: 230 },
      },
      limit: ['generationConfig', 'maxOutputTokens'],
    },
  ])('uses normal prompt construction and limits for $provider', async ({ provider, body, limit }) => {
    mockedFetch.mockResolvedValueOnce(new Response(JSON.stringify(body)));
    vi.stubEnv('REPAIR_LOCAL_URL', 'http://localhost:11434/v1');
    const client = createLLMProvider({ provider, model: 'fixture-model', apiKey: 'fixture-key' });
    const signal = AbortSignal.timeout(20_000);
    const beforeRequest = vi.fn();
    const onUsage = vi.fn();

    await expect(client.analyze(request, {
      signal, beforeRequest, onUsage, maxResponseBytes: 65_536, requireStructuredResponse: true,
    })).resolves.toMatchObject(response);
    expect(mockedFetch).toHaveBeenCalledOnce();
    expect(beforeRequest).toHaveBeenCalledOnce();
    expect(onUsage).toHaveBeenCalledWith({ inputTokens: 200, outputTokens: 30, totalTokens: 230 });
    const fetchOptions = mockedFetch.mock.calls[0][1];
    expect(fetchOptions).toMatchObject({ signal, size: 65_536, redirect: 'error' });
    expect(String(fetchOptions?.body)).toContain('git stats --short');
    expect(String(mockedFetch.mock.calls[0][0]) + String(fetchOptions?.body)).toContain('fixture-model');
    expect(JSON.parse(String(fetchOptions?.body))).toHaveProperty(limit, 1000);
  });

  it.each([
    'plain text fallback',
    '{"explanation":"Missing lanes"}',
    '{"explanation":"Wrong lane type","directFixes":[],"debugSteps":[42]}',
  ])('fails structured evaluation when analysis would recover from %s', async (malformed) => {
    mockedFetch.mockImplementation(async () => new Response(JSON.stringify({
      choices: [{ message: { content: malformed } }],
    })));
    const client = createLLMProvider({ provider: 'openai', apiKey: 'fixture-key' });
    const beforeRequest = vi.fn();
    await expect(client.analyze(request, { requireStructuredResponse: true, beforeRequest }))
      .rejects.toBeInstanceOf(AnalysisResponseSchemaError);
    expect(mockedFetch).toHaveBeenCalledOnce();
    expect(beforeRequest).toHaveBeenCalledOnce();
    mockedFetch.mockClear();
    await expect(client.analyze(request)).resolves.toMatchObject({ explanation: expect.any(String) });
  });

  it.each<LLMProvider>(['openai', 'openrouter', 'local', 'anthropic', 'google'])(
    'consumes a %s HTTP 429 body and fails after one request',
    async (provider) => {
      const errorResponse = new Response('rate limited', { status: 429, statusText: 'Too Many Requests' });
      mockedFetch.mockResolvedValueOnce(errorResponse);
      vi.stubEnv('REPAIR_LOCAL_URL', 'http://localhost:11434/v1');
      const client = createLLMProvider({ provider, model: 'fixture-model', apiKey: 'fixture-key' });
      const beforeRequest = vi.fn();

      await expect(client.analyze(request, { requireStructuredResponse: true, beforeRequest }))
        .rejects.toMatchObject({ name: 'ProviderHttpError', status: 429, kind: 'rate-limit' });
      expect(mockedFetch).toHaveBeenCalledOnce();
      expect(beforeRequest).toHaveBeenCalledOnce();
      expect(errorResponse.bodyUsed).toBe(true);
    },
  );

  it('keeps the CLI smoke analysis on the capture, provider, and display path with the cache bypassed', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'repair-live-test-'));
    try {
      vi.stubEnv('XDG_CONFIG_HOME', join(directory, 'config'));
      vi.stubEnv('XDG_STATE_HOME', join(directory, 'state'));
      vi.stubEnv('XDG_CACHE_HOME', join(directory, 'cache'));
      vi.stubEnv('REPAIR_PROVIDER', 'local');
      vi.stubEnv('REPAIR_MODEL', 'fixture-model');
      vi.stubEnv('REPAIR_LOCAL_URL', 'http://localhost:11434/v1');
      await new SessionStore().capture({ ...request, exitCode: 1, timestamp: '2026-01-01T00:00:00Z' });
      mockedFetch.mockResolvedValueOnce(new Response(JSON.stringify(chat)));
      const output = { log: vi.fn(), error: vi.fn() };
      const cacheFactory = vi.fn(() => { throw new Error('cache should be bypassed'); });
      const onUsage = vi.fn();

      await runCli(['node', 'repair', '--no-cache'], { output, cacheFactory, analysisOptions: { onUsage } });
      expect(cacheFactory).not.toHaveBeenCalled();
      expect(output.error).not.toHaveBeenCalled();
      expect(onUsage).toHaveBeenCalledOnce();
      const stdout = new SecurityFilter().sanitizeForDisplay(output.log.mock.calls.flat().join('\n'));
      expect(stdout).toContain('Why:\nThe subcommand is misspelled.');
      expect(stdout).toContain('Run now:\n  1. git status --short');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('never queries the secure store for an environment-only evaluation credential', async () => {
    const store = {
      backend: { id: 'fixture', displayName: 'Fixture' },
      get: vi.fn(), exists: vi.fn(), preflight: vi.fn(), set: vi.fn(), remove: vi.fn(),
    };
    const resolver = new CredentialResolver(store, {});
    await expect(resolver.resolve('openai', { environmentOnly: true })).rejects.toMatchObject({ code: 'missing' });
    expect(store.get).not.toHaveBeenCalled();
  });
});
