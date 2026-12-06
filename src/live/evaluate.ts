import { performance } from 'node:perf_hooks';
import { FetchError } from 'node-fetch';
import { CredentialError } from '../credentials';
import { AnalysisOptions, MAX_ANALYSIS_COMPLETION_TOKENS, ProviderHttpError, TokenUsage } from '../llm/base';
import { AnalysisResponseSchemaError } from '../llm/prompt';
import { AnalysisRequest, AnalysisResponse } from '../types';
import { LiveCase } from './cases';

export const LIVE_LIMITS = {
  requests: 4,
  caseMs: 20_000,
  runMs: 80_000,
  responseBytes: 64 * 1024,
  reportedTokens: 8_000,
} as const;

export type LiveCaseStatus = 'PASS' | 'ASSERTION FAILED' | 'PROVIDER ERROR' | 'INFRASTRUCTURE ERROR' | 'LIMIT REACHED';
export interface LiveCaseResult {
  id: string;
  status: LiveCaseStatus;
  durationMs: number;
  usage?: TokenUsage;
  details: string[];
}

interface LiveExecution {
  analyze(request: AnalysisRequest, options: AnalysisOptions): Promise<AnalysisResponse>;
  smoke(request: AnalysisRequest, options: AnalysisOptions): Promise<string>;
}

export class LiveLimitError extends Error {}
export class LiveInfrastructureError extends Error {}

export async function evaluateCases(
  cases: readonly LiveCase[],
  execution: LiveExecution,
  report: (result: LiveCaseResult) => void,
): Promise<boolean> {
  const deadline = performance.now() + LIVE_LIMITS.runMs;
  let requests = 0;
  let tokens = 0;
  let passed = 0;

  for (const testCase of cases) {
    const start = performance.now();
    const timeoutMs = Math.max(0, Math.min(LIVE_LIMITS.caseMs, Math.floor(deadline - start)));
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
    let usage: TokenUsage | undefined;
    let sent = false;
    let status: LiveCaseStatus = 'PASS';
    let details: string[] = [];
    const options: AnalysisOptions = {
      signal,
      maxResponseBytes: LIVE_LIMITS.responseBytes,
      requireStructuredResponse: true,
      beforeRequest() {
        if (sent || requests >= LIVE_LIMITS.requests) {
          throw new LiveLimitError('Request limit reached');
        }
        if (signal.aborted || performance.now() >= start + timeoutMs) {
          throw new LiveLimitError('Time limit reached');
        }
        requests++;
        sent = true;
      },
      onUsage(reported) {
        usage = reported;
        const knownTokens = (reported.inputTokens ?? 0) + (reported.outputTokens ?? 0);
        tokens += Math.max(reported.totalTokens ?? 0, knownTokens);
        if ((reported.outputTokens ?? 0) > MAX_ANALYSIS_COMPLETION_TOKENS || tokens >= LIVE_LIMITS.reportedTokens) {
          throw new LiveLimitError('Reported token limit reached');
        }
      },
    };

    try {
      if (requests >= LIVE_LIMITS.requests) throw new LiveLimitError('Request limit reached');
      if (timeoutMs === 0) throw new LiveLimitError('Time limit reached');

      if (testCase.mode === 'structured') {
        const response = await execution.analyze(testCase.request, options);
        details = testCase.checks.filter(({ test }) => !test(response)).map(({ description }) => description);
      } else {
        const output = await execution.smoke(testCase.request, options);
        details = testCase.checks.filter(({ test }) => !test(output)).map(({ description }) => description);
      }

      if (signal.aborted || performance.now() >= start + timeoutMs) throw new LiveLimitError('Time limit reached');
      if (!sent) throw new LiveInfrastructureError('Case did not call the provider');
      if (details.length) status = 'ASSERTION FAILED';
    } catch (error) {
      ({ status, details } = classifyCaseError(error, signal, sent));
    } finally {
      controller.abort();
    }

    report({ id: testCase.id, status, details, durationMs: Math.round(performance.now() - start), usage });
    if (status === 'PASS') passed++;
    if (status !== 'PASS' && status !== 'ASSERTION FAILED') break;
  }

  return passed === cases.length;
}

function classifyCaseError(
  error: unknown,
  signal: AbortSignal,
  sent: boolean,
): Pick<LiveCaseResult, 'status' | 'details'> {
  if (error instanceof LiveLimitError) {
    return { status: 'LIMIT REACHED', details: [error.message] };
  }
  if (signal.aborted) {
    return { status: 'LIMIT REACHED', details: ['Time limit reached'] };
  }
  if (error instanceof FetchError && error.type === 'max-size') {
    return { status: 'LIMIT REACHED', details: ['Provider response exceeded the byte limit'] };
  }
  if (error instanceof AnalysisResponseSchemaError) {
    return { status: 'ASSERTION FAILED', details: ['Returns a parseable AnalysisResponse with the expected field types'] };
  }
  if (error instanceof ProviderHttpError) {
    return { status: 'PROVIDER ERROR', details: [`HTTP ${error.status} (${error.kind})`] };
  }
  if (error instanceof LiveInfrastructureError) {
    return { status: 'INFRASTRUCTURE ERROR', details: [error.message] };
  }
  if (sent) {
    return { status: 'PROVIDER ERROR', details: ['Could not read the provider response'] };
  }
  return {
    status: 'INFRASTRUCTURE ERROR',
    details: [error instanceof CredentialError ? 'Set REPAIR_API_KEY for the configured provider' : 'Could not start case'],
  };
}

export function formatCaseResult(result: LiveCaseResult): string {
  const { id, status, durationMs, usage, details } = result;
  const tokens = usage
    ? `input=${usage.inputTokens ?? '?'} output=${usage.outputTokens ?? '?'} total=${usage.totalTokens ?? '?'}`
    : 'unavailable';
  return [`${status}  ${id} (${durationMs} ms, tokens ${tokens})`, ...details.map((detail) => `  ${detail}`)].join('\n');
}
