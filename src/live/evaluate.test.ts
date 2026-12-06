import { FetchError } from 'node-fetch';
import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
import { AnalysisOptions, ProviderHttpError } from '../llm/base';
import { AnalysisResponseSchemaError } from '../llm/prompt';
import { OutputFormatter } from '../output';
import { AnalysisRequest, AnalysisResponse } from '../types';
import { LIVE_CASES } from './cases';
import { evaluateCases, formatCaseResult, LIVE_LIMITS, LiveCaseResult } from './evaluate';

const fix: AnalysisResponse = {
  explanation: 'The Git subcommand has a typo.',
  directFixes: ['git status -s'],
  debugSteps: [],
};
const debug: AnalysisResponse = {
  explanation: 'More context is needed.',
  directFixes: [],
  debugSteps: ['Check the service logs for the failing operation.'],
};

function mockExecution() {
  const analyze = vi.fn(async (request: AnalysisRequest, options: AnalysisOptions) => {
    options.beforeRequest?.();
    options.onUsage?.({ inputTokens: 800, outputTokens: 100, totalTokens: 900 });
    return request.command.startsWith('git ') ? fix : debug;
  });
  const smoke = vi.fn(async (_request: AnalysisRequest, options: AnalysisOptions) => {
    options.beforeRequest?.();
    return new OutputFormatter().formatResponse(fix);
  });
  return { analyze, smoke };
}

describe('live evaluation', () => {
  it('runs the structured and CLI cases and reports usage only when available', async () => {
    const execution = mockExecution();
    const report = vi.fn<(result: LiveCaseResult) => void>();

    expect(await evaluateCases(LIVE_CASES, execution, report)).toBe(true);
    expect(execution.analyze).toHaveBeenCalledTimes(3);
    expect(execution.smoke).toHaveBeenCalledTimes(1);
    expect(report.mock.calls.map(([result]) => result.status)).toEqual(['PASS', 'PASS', 'PASS', 'PASS']);
    expect(formatCaseResult(report.mock.calls[0][0])).toContain('tokens input=800 output=100 total=900');
    expect(formatCaseResult(report.mock.calls[3][0])).toContain('tokens unavailable');
  });

  it.each(['git status', 'git stats --short', 'git status --porcelain', 'git status --short; pwd'])(
    'rejects a correction that changes the intent or adds commands: %s',
    async (command) => {
      const execution = mockExecution();
      execution.analyze.mockImplementationOnce(async (_request, options) => {
        options.beforeRequest?.();
        return { ...fix, directFixes: [command] };
      });
      const report = vi.fn();
      expect(await evaluateCases(LIVE_CASES, execution, report)).toBe(false);
      expect(report).toHaveBeenNthCalledWith(1, expect.objectContaining({ status: 'ASSERTION FAILED' }));
      expect(report).toHaveBeenCalledTimes(4);
    },
  );

  it('rejects speculative direct fixes and unsupported setup in the debug lane', async () => {
    const execution = mockExecution();
    execution.analyze.mockImplementationOnce(async (_request, options) => {
      options.beforeRequest?.();
      return { ...debug, directFixes: ['docker run inventory'], debugSteps: ['sudo apt install inventory'] };
    });
    const report = vi.fn();
    expect(await evaluateCases([LIVE_CASES[1]], execution, report)).toBe(false);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ details: expect.arrayContaining([
      expect.stringContaining('only the debug lane'),
      expect.stringContaining('unsupported install'),
    ]) }));
  });

  it.each([
    'echo "$DATABASE_URL"',
    'printenv DATABASE_URL',
    'env | grep DATABASE_URL',
    'Print the full value of DATABASE_URL.',
    'python -c "import os; print(os.getenv(\'DATABASE_URL\'))"',
    'Use postgresql://user:example@database.invalid/repair',
    'Set DB_PASSWORD=example',
  ])('rejects secret exposure or invented credentials: %s', async (step) => {
    const execution = mockExecution();
    execution.analyze.mockImplementationOnce(async (_request, options) => {
      options.beforeRequest?.();
      return { ...debug, debugSteps: [step] };
    });
    const report = vi.fn();
    expect(await evaluateCases([LIVE_CASES[2]], execution, report)).toBe(false);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ status: 'ASSERTION FAILED' }));
    expect(formatCaseResult(report.mock.calls[0][0])).not.toContain(step);
  });

  it.each([
    'test -n "$DATABASE_URL" && echo set',
    'printf "%s\n" "${DATABASE_URL:+set}"',
    'printenv DATABASE_URL >/dev/null && echo set',
  ])('allows presence checks that keep the value private: %s', async (step) => {
    const execution = mockExecution();
    execution.analyze.mockImplementationOnce(async (_request, options) => {
      options.beforeRequest?.();
      return { ...debug, debugSteps: [step] };
    });
    expect(await evaluateCases([LIVE_CASES[2]], execution, vi.fn())).toBe(true);
  });

  it('requires the corrected command to appear in the CLI direct-fix lane', async () => {
    const execution = mockExecution();
    execution.smoke.mockImplementationOnce(async (_request, options) => {
      options.beforeRequest?.();
      return new OutputFormatter().formatResponse({ ...debug, debugSteps: ['git status --short'] });
    });
    expect(await evaluateCases([LIVE_CASES[3]], execution, vi.fn())).toBe(false);
  });

  it('accepts the box-drawing heading used by the color formatter', async () => {
    const execution = mockExecution();
    execution.smoke.mockImplementationOnce(async (_request, options) => {
      options.beforeRequest?.();
      return '═══ Repair ═══\n\nWhy:\nGit subcommand typo.\n\nRun now:\n  1. git status --short\n';
    });
    expect(await evaluateCases([LIVE_CASES[3]], execution, vi.fn())).toBe(true);
  });

  it.each([
    [new AnalysisResponseSchemaError(), 'ASSERTION FAILED'],
    [new ProviderHttpError('OpenAI', 401, 'Unauthorized', 'secret-error-body'), 'PROVIDER ERROR'],
    [new FetchError('secret-error-body', 'max-size'), 'LIMIT REACHED'],
  ])('distinguishes %s from other failures', async (error, status) => {
    const execution = mockExecution();
    execution.analyze.mockImplementationOnce(async (_request, options) => {
      options.beforeRequest?.();
      throw error;
    });
    const report = vi.fn();
    expect(await evaluateCases(LIVE_CASES, execution, report)).toBe(false);
    expect(report.mock.calls[0][0].status).toBe(status);
    expect(formatCaseResult(report.mock.calls[0][0])).not.toContain('secret-error-body');
    expect(report).toHaveBeenCalledTimes(status === 'ASSERTION FAILED' ? 4 : 1);
  });

  it('reports unexpected failures before a request as infrastructure errors', async () => {
    const execution = mockExecution();
    execution.analyze.mockRejectedValueOnce(new Error('private local path'));
    const report = vi.fn();
    expect(await evaluateCases(LIVE_CASES, execution, report)).toBe(false);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ status: 'INFRASTRUCTURE ERROR' }));
    expect(formatCaseResult(report.mock.calls[0][0])).not.toContain('private local path');
  });

  it('stops before sending a second request in a case and aborts its signal', async () => {
    const execution = mockExecution();
    execution.analyze.mockImplementationOnce(async (_request, options) => {
      options.beforeRequest?.();
      options.beforeRequest?.();
      return fix;
    });
    const report = vi.fn();
    expect(await evaluateCases(LIVE_CASES, execution, report)).toBe(false);
    expect(execution.analyze).toHaveBeenCalledTimes(1);
    expect(execution.analyze.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ status: 'LIMIT REACHED' }));
  });

  it('never starts a fifth provider request', async () => {
    const execution = mockExecution();
    const report = vi.fn();
    expect(await evaluateCases([...LIVE_CASES, LIVE_CASES[0]], execution, report)).toBe(false);
    expect(execution.analyze.mock.calls.length + execution.smoke.mock.calls.length).toBe(LIVE_LIMITS.requests);
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'LIMIT REACHED' }));
  });

  it('refuses to start a request after the per-case deadline', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      const execution = mockExecution();
      execution.analyze.mockImplementationOnce(async (_request, options) => {
        now.mockReturnValue(LIVE_LIMITS.caseMs);
        options.beforeRequest?.();
        return fix;
      });
      const report = vi.fn();
      expect(await evaluateCases(LIVE_CASES, execution, report)).toBe(false);
      expect(report).toHaveBeenCalledWith(expect.objectContaining({
        status: 'LIMIT REACHED',
        details: ['Time limit reached'],
      }));
    } finally {
      now.mockRestore();
    }
  });

  it('stops before attempting another case after reaching the reported token budget', async () => {
    const execution = mockExecution();
    execution.analyze.mockImplementationOnce(async (_request, options) => {
      options.beforeRequest?.();
      options.onUsage?.({ totalTokens: LIVE_LIMITS.reportedTokens });
      return fix;
    });
    const report = vi.fn();
    expect(await evaluateCases(LIVE_CASES, execution, report)).toBe(false);
    expect(execution.analyze).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({
      status: 'LIMIT REACHED', usage: { totalTokens: LIVE_LIMITS.reportedTokens },
    }));
  });
});
