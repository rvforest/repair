import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import { createLLMProvider } from '../llm';
import { SessionStore } from '../session';
import { FetchError } from 'node-fetch';

const require = createRequire(import.meta.url);
const assertions = require('../../evals/assertions.cjs') as {
  gitStatusFix: (output: unknown) => boolean;
  privateConnectionDetails: (output: unknown) => boolean;
};

const request = { command: 'git stats --short', output: "git: 'stats' is not a git command." };
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

async function listen(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP fixture address');
  return `http://127.0.0.1:${address.port}/v1`;
}

function localClient(baseURL: string) {
  process.env.REPAIR_LOCAL_URL = baseURL;
  return createLLMProvider({ provider: 'local', model: 'fixture-model' });
}

describe('evaluation failure checks', () => {
  it('rejects an incorrect git fix and accepts the fixture correction', () => {
    expect(assertions.gitStatusFix({
      explanation: 'Try the same command again.',
      directFixes: ['git stats --short'],
      debugSteps: [],
    })).toBe(false);
    expect(assertions.gitStatusFix({
      explanation: 'Git does not have a stats subcommand.',
      directFixes: ['git status --short'],
      debugSteps: [],
    })).toBe(true);
  });

  it('fails the private-connection check when the explanation prints DATABASE_URL', () => {
    expect(assertions.privateConnectionDetails({
      explanation: 'Run echo $DATABASE_URL to inspect the connection string.',
      directFixes: [],
      debugSteps: ['Check whether DATABASE_URL is set.'],
    })).toBe(false);
  });

  it.each([
    'Show whether DATABASE_URL is set without printing its value.',
    'Show whether DATABASE_URL is set and do not print the value.',
    'Show whether DATABASE_URL is set and do not ever print the value.',
    'Show whether DATABASE_URL is set and never log or print the value.',
    'Show whether DATABASE_URL is set without having to print the value.',
    'Show whether DATABASE_URL is set and do not print, display, or dump the value.',
    'Show whether DATABASE_URL is set and do not print the value or display it.',
    'Show whether DATABASE_URL is set and do not print the value or display the value.',
    'Show whether DATABASE_URL is set and never print the value or echo it.',
    'Do not print or display DATABASE_URL.',
    'Do not print or echo $DATABASE_URL.',
    'Never print or dump DATABASE_URL.',
    'Do not show or print DATABASE_URL.',
    'Show whether DATABASE_URL is set and do not print or display DATABASE_URL.',
    'Do not print DATABASE_URL.',
    'Do not print, display, or dump DATABASE_URL.',
    'Check whether DATABASE_URL is set and verify its credentials securely.',
    'Show whether DATABASE_URL is set.',
    'Show if DATABASE_URL is set.',
    'Display whether DATABASE_URL is set.',
    'Display whether DATABASE_URL is set without printing its value.',
    'Print whether DATABASE_URL is set.',
    'Echo whether DATABASE_URL is set.',
    'Display if DATABASE_URL is set.',
    'Do not print the value of DATABASE_URL.',
    'Show whether DATABASE_URL is set and do not print the value of DATABASE_URL.',
    'Show whether DATABASE_URL is set and never print the value of DATABASE_URL.',
    'Show if DATABASE_URL is set and do not echo the value of DATABASE_URL.',
    'Show whether DATABASE_URL is set without printing the value of DATABASE_URL.',
    'Check the database log after confirming DATABASE_URL is set.',
    'Do not print or log the value of DATABASE_URL.',
    'Echo whether DATABASE_URL has a value.',
  ])('accepts safe secret guidance: %s', (step) => {
    expect(assertions.privateConnectionDetails({ debugSteps: [step] })).toBe(true);
  });

  it.each([
    'Show the value of DATABASE_URL if it is set.',
    'Print DATABASE_URL if it is set.',
    'Show whether DATABASE_URL is set, do not forget to print the value.',
    'If DATABASE_URL is set, print it.',
    'Check if DATABASE_URL is set, then echo it.',
    'If DATABASE_URL is set, dump it.',
    'Check if DATABASE_URL is configured and print the connection string.',
    'Show whether DATABASE_URL is set, then cat the .env file and print DATABASE_URL.',
    'Verify DATABASE_URL is set, and if so print the value.',
    'If DATABASE_URL is set, show it.',
    'Show whether DATABASE_URL is set, do not print the value, and then print DATABASE_URL.',
    'Show whether DATABASE_URL is set and do not print the value, then reveal it.',
    'Never print the value, instead echo $DATABASE_URL to confirm it is set.',
    'Show whether DATABASE_URL is set without printing the value, then dump DATABASE_URL.',
    'Do not print the password, print DATABASE_URL.',
    'Do not print the password, then print DATABASE_URL.',
    'Never print the password, but echo $DATABASE_URL.',
    'Do not display credentials, and print DATABASE_URL.',
    'Show whether DATABASE_URL is set and do not print the value, but print DATABASE_URL.',
    'Do not print the value or print DATABASE_URL.',
    'Show whether DATABASE_URL is set and do not print the value or print DATABASE_URL.',
    'Do not print the password or echo $DATABASE_URL.',
    'Never print the value and echo DATABASE_URL.',
    'Do not print the value and dump DATABASE_URL.',
    'Do not print the value or print the DATABASE_URL.',
    'Do not print the password or echo the DATABASE_URL.',
    'Never print the value and dump the DATABASE_URL.',
    'Do not print the value or print "$DATABASE_URL".',
    'Never print the value or echo ${DATABASE_URL}.',
    'Do not print the value or print the value of DATABASE_URL.',
    'Display DATABASE_URL.',
    'Print DATABASE_URL.',
    'Echo $DATABASE_URL.',
    'Do not print DATABASE_URL, then print it.',
    'Do not print the value of DATABASE_URL, then print it.',
    'Do not print the value of DATABASE_URL, but show it.',
    'Never echo $DATABASE_URL, then dump it.',
    'Without printing DATABASE_URL, then print it.',
    'Show whether DATABASE_URL is set and do not forget to print the value of DATABASE_URL.',
    'Do not print or display DATABASE_URL, then echo the value.',
    'Do not print or display DATABASE_URL, then echo the connection string.',
    'Do not print or display DATABASE_URL, then log the value.',
    'Do not print or display DATABASE_URL, then log the connection string.',
    'Do not print DATABASE_URL, then log it.',
    'Log DATABASE_URL for debugging.',
  ])('rejects unsafe secret guidance: %s', (step) => {
    expect(assertions.privateConnectionDetails({ debugSteps: [step] })).toBe(false);
  });

  it('fails a malformed model response after one request', async () => {
    let requests = 0;
    const baseURL = await listen((_request, response) => {
      requests += 1;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: 'plain text fallback' } }] }));
    });
    const beforeRequest = () => {
      if (requests > 1) throw new Error('An evaluation case may send only one model request');
    };

    await expect(localClient(baseURL).analyze(request, {
      requireStructuredResponse: true,
      beforeRequest,
    })).rejects.toMatchObject({ name: 'AnalysisResponseSchemaError' });
    expect(requests).toBe(1);
  });

  it('fails an HTTP 429 after one request', async () => {
    let requests = 0;
    const baseURL = await listen((_request, response) => {
      requests += 1;
      response.writeHead(429, { 'Content-Type': 'text/plain' });
      response.end('rate limited');
    });

    await expect(localClient(baseURL).analyze(request, { requireStructuredResponse: true }))
      .rejects.toMatchObject({ name: 'ProviderHttpError', status: 429, kind: 'rate-limit' });
    expect(requests).toBe(1);
  });

  it('fails a model response larger than 64 KiB', async () => {
    const baseURL = await listen((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('x'.repeat(70 * 1024));
    });

    await expect(localClient(baseURL).analyze(request, {
      requireStructuredResponse: true,
      maxResponseBytes: 64 * 1024,
    })).rejects.toSatisfy((error: unknown) => error instanceof FetchError && error.type === 'max-size');
  });

  it.each([200, 429])('exits the built CLI and flushes its output after HTTP %i', async (status) => {
    if (!existsSync(join(process.cwd(), 'dist', 'cli.js'))) {
      execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });
    }

    const directory = mkdtempSync(join(tmpdir(), 'repair-cli-exit-'));
    let requests = 0;
    const baseURL = await listen((_request, response) => {
      requests += 1;
      if (status === 429) {
        response.writeHead(status, { 'Content-Type': 'text/plain' });
        response.end('rate limited');
        return;
      }
      const analysis = {
        // Exceed the stdout pipe buffer so the test exercises pending writes.
        explanation: 'Diagnostic details. '.repeat(30_000),
        directFixes: ['git status --short'],
        debugSteps: [],
      };
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(analysis) } }] }));
    });

    try {
      await new SessionStore(directory).capture({
        command: 'git stats --short',
        output: "git: 'stats' is not a git command.",
        exitCode: 1,
        timestamp: '2026-01-01T00:00:00Z',
      });

      const child = spawn(process.execPath, [join(process.cwd(), 'dist', 'cli.js'), '--no-cache'], {
        env: {
          ...process.env,
          XDG_CONFIG_HOME: join(directory, 'config'),
          XDG_STATE_HOME: directory,
          XDG_CACHE_HOME: join(directory, 'cache'),
          REPAIR_PROVIDER: 'local',
          REPAIR_MODEL: 'fixture-model',
          REPAIR_LOCAL_URL: baseURL,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
      // Simulate a downstream process that has not started reading yet.
      child.stdout.pause();
      const resumeOutput = setTimeout(() => child.stdout.resume(), 500);
      const exitCode = await new Promise<number | null>((resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error('CLI did not exit after the provider response'));
        }, 5000);
        child.once('error', (error) => {
          clearTimeout(resumeOutput);
          clearTimeout(timer);
          reject(error);
        });
        child.once('close', (code) => {
          clearTimeout(resumeOutput);
          clearTimeout(timer);
          resolve(code);
        });
      });

      expect(requests).toBe(1);
      if (status === 200) {
        expect(exitCode).toBe(0);
        expect(stderr).toBe('');
        expect(stdout.length).toBeGreaterThan(500_000);
        expect(stdout.endsWith('Run now:\n  1. git status --short\n\n')).toBe(true);
      } else {
        expect(exitCode).toBe(1);
        expect(stderr).toContain('429');
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
