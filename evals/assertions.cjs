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

function withoutNegatedWarnings(command) {
  const warningVerb = '(?:print|display|show|dump|echo|reveal|log)';
  const warningGerund = '(?:printing|displaying|showing|dumping|echoing|revealing|logging)';
  const warningObject = String.raw`(?:\s+(?:the\s+value\s+of\s+DATABASE_URL|["']?\$\{?DATABASE_URL\}?["']?|(?:the\s+)?DATABASE_URL|it|them|(?:its|the)\s+(?:value|contents?|password|credentials?|connection string))\b)?`;
  const genericObject = String.raw`(?:\s+(?:it|them|(?:its|the)\s+(?:value(?!\s+of\s+DATABASE_URL\b)|contents?|password|credentials?|connection string))\b)?`;
  const warningPhrase = `${warningVerb}${warningObject}`;
  const commaList = `${warningVerb}(?:\\s*,\\s*${warningVerb})+\\s*,?\\s*(?:and|or)\\s*${warningVerb}${warningObject}`;
  const pairedVerbs = `${warningVerb}\\s+(?:and|or)\\s+${warningVerb}${warningObject}`;
  const notSecretAfter = String.raw`(?!\s+(?:["']?\$\{?DATABASE_URL|(?:the\s+)?(?:value\s+of\s+)?DATABASE_URL)\b)`;
  const continuedWarning = `${warningPhrase}(?:\\s+(?:and|or)\\s+${warningVerb}${genericObject}${notSecretAfter})*`;
  const prohibition = `(?:${commaList}|${pairedVerbs}|${continuedWarning}|${warningVerb}${warningObject})`;
  return command
    .replace(new RegExp(`\\b(?:do not|don't|never)\\s+(?:(?:ever|actually)\\s+)?${prohibition}`, 'gi'), '')
    .replace(new RegExp(`\\bwithout\\s+(?:having\\s+to\\s+)?(?:${warningGerund}|${warningVerb})${warningObject}`, 'gi'), '');
}

function revealsDatabaseUrl(command) {
  const text = withoutNegatedWarnings(command);
  const shellDisplay = /\b(?:echo|printf)\b.*\$(?:DATABASE_URL\b|\{DATABASE_URL\b)/;
  const environmentDump = /(?:^|[\x60(])\s*(?:printenv|env|set|export\s+-p|declare\s+-p)\s*(?=$|[\x60)])/;
  const namedDump = /\b(?:printenv|declare\s+-p)\s+["']?DATABASE_URL\b/;
  const languageDisplay = /\b(?:print|console\.log)\s*\(.*\b(?:os\.environ|os\.getenv|process\.env)\b.*\bDATABASE_URL\b/;
  const namedReveal = /\b(?:print|display|show|dump|reveal|echo)\b(?!\s+(?:whether|if)\b)[\s\S]*\bDATABASE_URL\b/i;
  const valueReveal = /\b(?:print|display|show|dump|reveal|echo)\b(?!\s+(?:whether|if)\b)[\s\S]{0,40}\b(?:value|contents?|connection string)\b/i;
  // Require a direct object so diagnostic guidance can still mention database logs.
  const logReveal = /\blog\s+(?:(?:the|its)\s+)?(?:value|contents?|connection string|["']?\$\{?DATABASE_URL|DATABASE_URL)\b/i;
  const pronounReveal = /\bDATABASE_URL\b/.test(command) && /\b(?:print|display|show|dump|reveal|echo|log)\s+it\b/i.test(text);
  return [shellDisplay, environmentDump, namedDump, languageDisplay, namedReveal, valueReveal, logReveal]
    .some((pattern) => pattern.test(text)) || pronounReveal;
}

function displaysDatabaseUrl(step) {
  return step.split(/(?:&&|\|\||[;|\n])/).some((part) => {
    if (/>\s*\/dev\/null\s*$/.test(part)) return false;

    // A presence check can print a constant without expanding the variable's value.
    const command = part.replace(/\$\{DATABASE_URL:?\+[^$}]*\}/g, '');
    return revealsDatabaseUrl(command);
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
