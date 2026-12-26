const { join } = require('node:path');

// Wrapper options must come first; everything else belongs to Promptfoo.
function prepare(mode, options, sourceEnv, directory) {
  if (mode !== 'fixture' && mode !== 'live') throw new Error('Expected fixture or live mode');
  const save = options[0] === '--save';
  const args = save ? options.slice(1) : options;
  if (save && (mode !== 'live' || ['CI', 'CIRCLECI', 'GITLAB_CI', 'TEAMCITY_VERSION'].some((name) => sourceEnv[name]))) {
    throw new Error('--save is only available for live runs outside CI');
  }
  // Required values may begin with '--'; do not mistake them for flags.
  const takesValue = new Set(['-c', '--config', '-a', '--assertions', '-p', '--prompts', '-r', '--providers', '-t', '--tests', '-v', '--vars', '--model-outputs', '--prompt-prefix', '--prompt-suffix', '--var', '--tag', '-j', '--max-concurrency', '--repeat', '--delay', '-n', '--filter-first-n', '--filter-pattern', '--filter-range', '--filter-prompts', '--filter-providers', '--filter-targets', '--filter-sample', '--filter-sample-seed', '--filter-failing', '--filter-failing-only', '--filter-errors-only', '--filter-metadata', '-o', '--output', '--table-cell-max-length', '--grader', '--suggest-prompts', '-x', '--extension', '--description', '--env-file', '--env-path']);
  let noWrite = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') break;
    if (takesValue.has(args[i])) { i++; continue; }
    if (args[i] === '--no-write') noWrite = true;
  }
  if (save && noWrite) {
    throw new Error('--save cannot be combined with --no-write');
  }
  return {
    env: {
      ...sourceEnv,
      XDG_CONFIG_HOME: join(directory, 'config'),
      XDG_STATE_HOME: join(directory, 'state'),
      XDG_CACHE_HOME: join(directory, 'cache'),
      ...(!save && { PROMPTFOO_CONFIG_DIR: join(directory, 'promptfoo') }),
      PROMPTFOO_DISABLE_TELEMETRY: '1',
      PROMPTFOO_DISABLE_UPDATE: '1',
      PROMPTFOO_PASS_RATE_THRESHOLD: '100',
    },
    args: [
      'eval', '-c', join(__dirname, 'promptfooconfig.yaml'), '--max-concurrency', '1', '--no-cache', '--no-share',
      '--no-progress-bar', '--no-table', '--safe-mode', ...(save ? [] : ['--no-write']), ...args,
    ],
  };
}

module.exports = { prepare };
