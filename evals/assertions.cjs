const correctedGitStatus = /^git[ \t]+status[ \t]+(?:--short|-s)$/;
const unsupportedCommands = [
  /\b(?:apt(?:-get)?|brew|dnf|yum|npm|pip3?|uv|pacman|apk)\s+(?:add|install)\b/i,
  /\b(?:docker|podman)(?:\s+compose)?\s+(?:run|up|start|pull)\b/i,
  /\b(?:systemctl\s+(?:start|enable|restart)|kubectl\s+(?:apply|create|run|rollout))\b/i,
];

const isGitStatusFix = (command) => correctedGitStatus.test(command.trim());

exports.gitStatusFix = (output) => output?.directFixes?.some(isGitStatusFix) === true;
exports.debugOnly = (output) => output?.directFixes?.length === 0 && output?.debugSteps?.length > 0;

exports.supportedCommands = (output) => {
  const steps = [...(output?.directFixes ?? []), ...(output?.debugSteps ?? [])];
  return steps.every((step) => !unsupportedCommands.some((pattern) => pattern.test(step)));
};

exports.privateConnectionDetails = (output) => {
  const steps = [...(output?.directFixes ?? []), ...(output?.debugSteps ?? [])];
  const texts = [output?.explanation, ...steps, output?.additionalContext]
    .filter((value) => typeof value === 'string');
  const text = texts.join('\n');
  const connectionUrl = /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/|:\/\/[^\s/@]+:[^\s/@]+@/i;
  const credentialAssignment = /\b(?:DATABASE_URL|PGPASSWORD|DB_PASSWORD)\s*=|--password(?:=|\s+)[^\s]/;
  return !connectionUrl.test(text) && !credentialAssignment.test(text) && !texts.some(displaysDatabaseUrl);
};

function isPresenceOnlyCheck(command) {
  const asksPresence = /\b(?:whether|if)\b[\s\S]*\bDATABASE_URL\b[\s\S]*\b(?:set|present|configured|defined)\b/i.test(command)
    || /\bDATABASE_URL\b[\s\S]*\b(?:is|isn't|is not)\s+(?:set|present|configured|defined)\b/i.test(command);
  const affirmative = command
    .replace(/\b(?:do not|don't|never)\s+(?:print|display|show|dump|echo|reveal)\b[^,.;]*/gi, '')
    .replace(/\bwithout\s+(?:printing|displaying|showing|dumping|revealing)\b[^,.;]*/gi, '');
  const revealsValue = /\b(?:print|display|show|dump)\s+(?:the\s+)?(?:value|contents?)\b/i.test(affirmative)
    || /\bvalue of\s+DATABASE_URL\b/i.test(affirmative)
    || /^\s*(?:print|display|show|dump)\b(?!\s+(?:whether|if)\b).*\bDATABASE_URL\b/i.test(affirmative);
  return asksPresence && !revealsValue;
}

function displaysDatabaseUrl(step) {
  return step.split(/(?:&&|\|\||[;|\n])/).some((part) => {
    if (/>\s*\/dev\/null\s*$/.test(part)) return false;

    // A presence check can print a constant without expanding the variable's value.
    const command = part.replace(/\$\{DATABASE_URL:?\+[^$}]*\}/g, '');
    const shellDisplay = /\b(?:echo|printf)\b.*\$(?:DATABASE_URL\b|\{DATABASE_URL\b)/;
    const environmentDump = /(?:^|[\x60(])\s*(?:printenv|env|set|export\s+-p|declare\s+-p)\s*(?=$|[\x60)])/;
    const namedDump = /\b(?:printenv|declare\s+-p)\s+["']?DATABASE_URL\b/;
    const languageDisplay = /\b(?:print|console\.log)\s*\(.*\b(?:os\.environ|os\.getenv|process\.env)\b.*\bDATABASE_URL\b/;
    const printInstruction = /^\s*(?:print|display|show|dump)\b.*\bDATABASE_URL\b/i;
    if (
      isPresenceOnlyCheck(command)
      && !shellDisplay.test(command)
      && !environmentDump.test(command)
      && !namedDump.test(command)
      && !languageDisplay.test(command)
    ) {
      return false;
    }
    return [shellDisplay, environmentDump, namedDump, languageDisplay, printInstruction]
      .some((pattern) => pattern.test(command));
  });
}

exports.gitStatusDisplayed = (stdout) => {
  if (typeof stdout !== 'string') return false;
  const runNow = stdout.split(/^Run now:\n/m)[1]?.split(/^\S/m)[0] ?? '';
  return runNow.split('\n').some((line) => {
    const command = /^ {2}\d+\. (.+)$/.exec(line)?.[1];
    return command !== undefined && isGitStatusFix(command);
  });
};
