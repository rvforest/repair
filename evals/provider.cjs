const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { runCli } = require('../dist/cli');
const { ConfigManager } = require('../dist/config');
const { CredentialError, CredentialResolver } = require('../dist/credentials');
const { createLLMProvider, resolveProviderConfig } = require('../dist/llm');
const { ProviderHttpError } = require('../dist/llm/base');
const { ANALYSIS_PROMPT_VERSION, AnalysisResponseSchemaError } = require('../dist/llm/prompt');
const { SecurityFilter } = require('../dist/security');
const { SessionStore } = require('../dist/session');

const CASE_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const cliPath = require.resolve('../dist/cli');

module.exports = class RepairProvider {
  constructor({ config } = {}) {
    this.config = config;
    this.configManager = new ConfigManager();
    const resolver = new CredentialResolver();
    this.credentialResolver = {
      resolve: (provider) => resolver.resolve(provider, { environmentOnly: true }),
    };
    this.filter = new SecurityFilter();
  }

  id() {
    const provider = process.env.REPAIR_PROVIDER || 'openai';
    const model = createLLMProvider({ provider, model: process.env.REPAIR_MODEL }).modelName;
    const safeModel = /^[\w./:@-]{1,128}$/.test(model) && !model.includes('://')
      && this.filter.redactSecrets(model) === model ? model : '[redacted model ID]';
    return `repair:${provider}:${safeModel}:${ANALYSIS_PROMPT_VERSION}`;
  }

  async callApi(_prompt, { vars }) {
    const signal = AbortSignal.timeout(CASE_TIMEOUT_MS);
    let tokenUsage;
    let sent = false;
    const options = {
      signal,
      maxResponseBytes: MAX_RESPONSE_BYTES,
      requireStructuredResponse: true,
      beforeRequest() {
        if (sent) throw new Error('An evaluation case may send only one model request');
        signal.throwIfAborted();
        sent = true;
      },
      onUsage({ inputTokens, outputTokens, totalTokens }) {
        tokenUsage = { prompt: inputTokens, completion: outputTokens, total: totalTokens };
      },
    };

    try {
      const output = vars.mode === 'cli'
        ? await this.captureAndAnalyze(vars.request, options)
        : await this.analyze(vars.request, options);
      signal.throwIfAborted();
      if (!sent) return { error: 'Repair did not call the model' };
      return { output, tokenUsage };
    } catch (error) {
      if (error instanceof AnalysisResponseSchemaError) return { output: {}, tokenUsage };
      if (signal.aborted || error?.code === 'ETIMEDOUT') return { error: 'Repair case timed out', tokenUsage };
      if (error?.type === 'max-size') return { error: 'Model response exceeded 64 KiB', tokenUsage };
      if (error instanceof ProviderHttpError) {
        return {
          error: `Model returned HTTP ${error.status} (${error.kind})`,
          metadata: { rateLimitRetryable: false },
          tokenUsage,
        };
      }
      if (error instanceof CredentialError) return { error: 'Set REPAIR_API_KEY for the selected provider' };
      return { error: sent ? 'Could not read the model response' : 'Could not start the Repair case', tokenUsage };
    }
  }

  async analyze(request, options) {
    const config = await this.configManager.load({ requireApiKey: false });
    this.configManager.validate(config, { requireApiKey: false });
    const providerConfig = await resolveProviderConfig(config, this.credentialResolver);
    this.configManager.validate(providerConfig);
    const provider = createLLMProvider(providerConfig);
    const analysis = await provider.analyze(this.filter.sanitizeAnalysisRequest(request), options);
    return this.filter.sanitizeResponse(analysis);
  }

  async captureAndAnalyze(request, analysisOptions) {
    const stateDir = mkdtempSync(join(tmpdir(), 'repair-eval-case-'));
    try {
      // Pass synthetic stderr to the shell hook's capture entry point as data.
      const capture = spawnSync(process.execPath, [
        cliPath, '_capture-session', '--cmd', request.command,
        '--code', String(request.shellContext?.exitCode ?? 1),
        '--ts', '2026-01-01T00:00:00Z', '--shell', request.shellContext?.shell ?? 'bash',
      ], {
        env: { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, XDG_STATE_HOME: stateDir },
        input: request.output,
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: CASE_TIMEOUT_MS,
        killSignal: 'SIGKILL',
      });
      if (capture.error) throw capture.error;
      if (capture.status !== 0) throw new Error('Could not capture the fixture session');

      const stdout = [];
      await runCli([process.execPath, cliPath, '--no-cache'], {
        analysisOptions,
        credentialResolver: this.credentialResolver,
        sessionStore: new SessionStore(stateDir),
        output: { log: (message) => stdout.push(message), error: () => undefined },
      });
      return this.filter.sanitizeForDisplay(stdout.join('\n'));
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  }
};
