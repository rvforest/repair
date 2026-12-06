import { spawn } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../cli';
import { ConfigManager } from '../config';
import { CredentialError, CredentialResolver } from '../credentials';
import { createLLMProvider, resolveProviderConfig } from '../llm';
import { ANALYSIS_PROMPT_VERSION } from '../llm/prompt';
import { SecurityFilter } from '../security';
import { LIVE_CASES } from './cases';
import { evaluateCases, formatCaseResult, LiveCaseStatus, LiveInfrastructureError } from './evaluate';

async function run(): Promise<number> {
  const directory = mkdtempSync(join(tmpdir(), 'repair-live-'));
  try {
    const storageEnv = {
      XDG_CONFIG_HOME: join(directory, 'config'),
      XDG_STATE_HOME: join(directory, 'state'),
      XDG_CACHE_HOME: join(directory, 'cache'),
    };
    Object.assign(process.env, storageEnv);

    const configManager = new ConfigManager();
    const config = await configManager.load({ requireApiKey: false });
    configManager.validate(config, { requireApiKey: false });
    const model = createLLMProvider(config).modelName;
    console.log(`Live evaluation — provider=${config.provider} model=${displayModel(model)} prompt=${ANALYSIS_PROMPT_VERSION}`);

    const resolver = new CredentialResolver();
    const credentialResolver = { resolve: (provider: typeof config.provider) => resolver.resolve(provider, { environmentOnly: true }) };
    const providerConfig = await resolveProviderConfig(config, credentialResolver);
    configManager.validate(providerConfig);
    const provider = createLLMProvider(providerConfig);
    const filter = new SecurityFilter();
    const counts: Record<LiveCaseStatus, number> = {
      PASS: 0,
      'ASSERTION FAILED': 0,
      'PROVIDER ERROR': 0,
      'INFRASTRUCTURE ERROR': 0,
      'LIMIT REACHED': 0,
    };

    const passed = await evaluateCases(LIVE_CASES, {
      analyze: async (request, options) => filter.sanitizeResponse(
        await provider.analyze(filter.sanitizeAnalysisRequest(request), options),
      ),
      smoke: async (request, options) => {
        const cliPath = join(__dirname, '..', 'cli.js');
        // Feed a fixture to the capture entry point used by shell hooks. No shell command is executed.
        const fixturePath = join(directory, 'fixture-stderr');
        writeFileSync(fixturePath, request.output, { mode: 0o600 });
        const input = openSync(fixturePath, 'r');
        try {
          await new Promise<void>((resolve, reject) => {
            const capture = spawn(process.execPath, [
              cliPath, '_capture-session', '--cmd', request.command,
              '--code', String(request.shellContext?.exitCode ?? 1),
              '--ts', '2026-01-01T00:00:00Z', '--shell', request.shellContext?.shell ?? 'bash',
            ], {
              cwd: directory,
              env: storageEnv,
              stdio: [input, 'ignore', 'ignore'],
              signal: options.signal,
              killSignal: 'SIGKILL',
            });
            let failed = false;
            capture.on('error', () => { failed = true; });
            capture.once('close', (code) => {
              if (failed || code !== 0) reject(new LiveInfrastructureError('CLI session capture failed'));
              else resolve();
            });
          });
        } finally {
          closeSync(input);
        }

        let stdout = '';
        await runCli([process.execPath, cliPath, '--no-cache'], {
          credentialResolver,
          analysisOptions: options,
          output: { log: (message: string) => { stdout += message; }, error: () => undefined },
        });
        return filter.sanitizeForDisplay(stdout);
      },
    }, (result) => {
      counts[result.status]++;
      console.log(formatCaseResult(result));
    });

    const skipped = LIVE_CASES.length - Object.values(counts).reduce((sum, value) => sum + value, 0);
    console.log(`Summary — ${counts.PASS} passed, ${counts['ASSERTION FAILED']} assertion failures, ${counts['PROVIDER ERROR']} provider errors, ${counts['INFRASTRUCTURE ERROR']} infrastructure errors, ${counts['LIMIT REACHED']} limits reached, ${skipped} skipped`);
    return passed ? 0 : 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function displayModel(model: string): string {
  // Model IDs are report metadata. Exclude URLs, control characters, and recognizable credential prefixes.
  return /^[\w./:@-]{1,128}$/.test(model) && !model.includes('://') && !/(?:^|[/:@])(?:sk-|gh[pousr]_|AIza|AKIA)/.test(model)
    ? model
    : '[redacted model ID]';
}

if (require.main === module) {
  void run().then((status) => { process.exitCode = status; }).catch((error) => {
    const detail = error instanceof CredentialError
      ? 'Set REPAIR_API_KEY for the configured provider.'
      : 'Check the provider/model configuration and temporary directory.';
    console.error(`INFRASTRUCTURE ERROR — ${detail}`);
    process.exitCode = 1;
  });
}
