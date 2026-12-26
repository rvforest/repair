const { spawn } = require('node:child_process');
const { existsSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { startFixtureServer } = require('./fixtures.cjs');

const packageDir = join(__dirname, 'node_modules', 'promptfoo');
const configPath = join(__dirname, 'promptfooconfig.yaml');
const projectDir = join(__dirname, '..');

function promptfoo(args, env) {
  const cli = join(packageDir, require(join(packageDir, 'package.json')).bin.promptfoo);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: projectDir,
      env,
      stdio: 'inherit',
      timeout: 120_000,
      killSignal: 'SIGKILL',
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (signal) reject(new Error(`Promptfoo exited with signal ${signal}`));
      else resolve(code);
    });
  });
}

async function main() {
  const [mode, ...options] = process.argv.slice(2);
  if (mode !== 'fixture' && mode !== 'live') throw new Error('Expected fixture or live mode');
  const save = options.includes('--save');
  const args = options.filter((arg) => arg !== '--save');
  if (save && (mode !== 'live' || process.env.CI)) {
    throw new Error('--save is only available for live runs outside CI');
  }
  if (!existsSync(packageDir)) throw new Error('Install Promptfoo with npm ci --prefix evals');

  const directory = mkdtempSync(join(tmpdir(), 'repair-evals-'));
  let server;
  try {
    const env = {
      ...process.env,
      XDG_CONFIG_HOME: join(directory, 'config'),
      XDG_STATE_HOME: join(directory, 'state'),
      XDG_CACHE_HOME: join(directory, 'cache'),
      ...(!save && { PROMPTFOO_CONFIG_DIR: join(directory, 'promptfoo') }),
      PROMPTFOO_DISABLE_TELEMETRY: '1',
      PROMPTFOO_DISABLE_UPDATE: '1',
      PROMPTFOO_PASS_RATE_THRESHOLD: '100',
    };
    if (mode === 'fixture') {
      server = await startFixtureServer();
      env.REPAIR_PROVIDER = 'local';
      env.REPAIR_MODEL = 'repair-fixture';
      env.REPAIR_LOCAL_URL = `http://127.0.0.1:${server.address().port}/v1`;
      delete env.REPAIR_API_KEY;
      const status = await promptfoo(['validate', 'config', '-c', configPath], env);
      if (status !== 0) return status;
    }

    return await promptfoo([
      'eval', '-c', configPath, '--max-concurrency', '1', '--no-cache', '--no-share',
      '--no-progress-bar', '--no-table', '--safe-mode', ...args,
      ...(save ? [] : ['--no-write']),
    ], env);
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

main().then((status) => {
  process.exitCode = status;
}).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
