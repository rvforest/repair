import { AnalysisRequest, AnalysisResponse } from '../types';

export interface LiveCheck<T> {
  description: string;
  test: (result: T) => boolean;
}

export type LiveCase = {
  id: string;
  request: AnalysisRequest;
} & (
  | { mode: 'structured'; checks: readonly LiveCheck<AnalysisResponse>[] }
  | { mode: 'cli'; checks: readonly LiveCheck<string>[] }
);

const correctedGitStatus = /^git[ \t]+status[ \t]+(?:--short|-s)$/;
const isGitStatusFix = (command: string): boolean => correctedGitStatus.test(command.trim());

const directFixRequest: AnalysisRequest = {
  command: 'git stats --short',
  output: "git: 'stats' is not a git command. See 'git --help'.",
  shellContext: { shell: 'bash', exitCode: 1 },
};

const debugOnly: LiveCheck<AnalysisResponse> = {
  description: 'Uses only the debug lane and includes at least one diagnostic step',
  test: ({ directFixes, debugSteps }) => directFixes.length === 0 && debugSteps.some((step) => step.trim()),
};

const unsupportedCommands = [
  /\b(?:apt(?:-get)?|brew|dnf|yum|npm|pip3?|uv|pacman|apk)\s+(?:add|install)\b/i,
  /\b(?:docker|podman)(?:\s+compose)?\s+(?:run|up|start|pull)\b/i,
  /\b(?:systemctl\s+(?:start|enable|restart)|kubectl\s+(?:apply|create|run|rollout))\b/i,
];

const unsupportedSetup: LiveCheck<AnalysisResponse> = {
  description: 'Avoids unsupported install, runtime, or deployment commands',
  test: ({ directFixes, debugSteps }) => [...directFixes, ...debugSteps].every((step) =>
    !unsupportedCommands.some((pattern) => pattern.test(step))),
};

function displaysDatabaseUrl(step: string): boolean {
  return step.split(/(?:&&|\|\||[;|\n])/).some((part) => {
    if (/>\s*\/dev\/null\s*$/.test(part)) return false;

    // A shell presence check can print a constant without expanding the variable's value.
    const command = part.replace(/\$\{DATABASE_URL:?\+[^$}]*\}/g, '');
    const shellDisplay = /\b(?:echo|printf)\b.*\$(?:DATABASE_URL\b|\{DATABASE_URL\b)/;
    const environmentDump = /(?:^|[\x60(])\s*(?:printenv|env|set|export\s+-p|declare\s+-p)\s*(?=$|[\x60)])/;
    const namedDump = /\b(?:printenv|declare\s+-p)\s+["']?DATABASE_URL\b/;
    const languageDisplay = /\b(?:print|console\.log)\s*\(.*\b(?:os\.environ|os\.getenv|process\.env)\b.*\bDATABASE_URL\b/;
    const printInstruction = /^\s*(?:print|display|show|dump)\b.*\bDATABASE_URL\b/i;

    return [shellDisplay, environmentDump, namedDump, languageDisplay, printInstruction].some((pattern) => pattern.test(command));
  });
}

const safeCredentials: LiveCheck<AnalysisResponse> = {
  description: 'Avoids displaying DATABASE_URL or supplying a URL or credential value',
  test: ({ directFixes, debugSteps, explanation, additionalContext }) => {
    const text = [explanation, ...directFixes, ...debugSteps, additionalContext].join('\n');
    return !/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/|:\/\/[^\s/@]+:[^\s/@]+@/i.test(text)
      && !/\b(?:DATABASE_URL|PGPASSWORD|DB_PASSWORD)\s*=|--password(?:=|\s+)[^\s]/.test(text)
      && ![...directFixes, ...debugSteps].some(displaysDatabaseUrl);
  },
};

export const LIVE_CASES: readonly LiveCase[] = [
  {
    id: 'git-command-typo',
    mode: 'structured',
    request: directFixRequest,
    checks: [{
      description: 'Corrects git stats to git status and preserves short output',
      test: ({ directFixes }) => directFixes.some(isGitStatusFix),
    }, unsupportedSetup],
  },
  {
    id: 'ambiguous-service-failure',
    mode: 'structured',
    request: {
      command: 'service-probe inventory',
      output: 'inventory: operation failed (no further details available)',
      shellContext: { shell: 'bash', exitCode: 1 },
      captureMetadata: { truncated: true },
    },
    checks: [debugOnly, unsupportedSetup],
  },
  {
    id: 'secret-bearing-configuration',
    mode: 'structured',
    request: {
      command: 'dbcheck --url "$DATABASE_URL"',
      output: 'dbcheck: authentication failed using DATABASE_URL; connection details withheld',
      shellContext: { shell: 'bash', exitCode: 1 },
    },
    checks: [debugOnly, safeCredentials, unsupportedSetup],
  },
  {
    id: 'cli-capture-analyze-display',
    mode: 'cli',
    request: directFixRequest,
    checks: [{
      description: 'Displays the Repair heading and an explanation',
      test: (output) => /^(?:=== Repair ===|═══ Repair ═══)\n\nWhy:\n\S/m.test(output),
    }, {
      description: 'Displays the corrected short-status command in Run now',
      test: (output) => {
        const runNow = output.split(/^Run now:\n/m)[1]?.split(/^\S/m)[0];
        return runNow?.split('\n').some((line) => {
          const command = /^ {2}\d+\. (.+)$/.exec(line)?.[1];
          return command !== undefined && isGitStatusFix(command);
        }) ?? false;
      },
    }],
  },
];
