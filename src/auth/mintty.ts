import { spawn } from 'child_process';

// Git Bash's MSYS runtime can open the controlling terminal even when native
// Windows programs see its standard streams as pipes. No secret is passed in
// the command line or environment. Refuse to read unless echo was disabled.
export const MINTTY_READ_SCRIPT = `
exec 3<>/dev/tty || exit 2
if [ "$2" = secret ]; then
  state=$(stty -g <&3) || exit 2
  trap 'stty "$state" <&3; printf "\\n" >&3' EXIT
  trap 'exit 130' INT TERM HUP
  stty -echo <&3 || exit 2
fi
printf '%s' "$1" >&3
IFS= read -r value <&3 || exit 130
printf '%s' "$value"
`;

export function isMintty(platform = process.platform, env = process.env): boolean {
  return platform === 'win32' && Boolean(env.MSYSTEM) && Boolean(env.TERM) && env.TERM !== 'dumb';
}

export function promptMintty(message: string, secret: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.BASH_ENV;
    const child = spawn('bash', ['--noprofile', '--norc', '-c', MINTTY_READ_SCRIPT, 'repair-prompt', message, secret ? 'secret' : 'confirm'], {
      stdio: ['inherit', 'pipe', 'ignore'],
      windowsHide: true,
      env,
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let failed = false;
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes <= 65536) chunks.push(chunk);
    });
    child.on('error', () => { failed = true; });
    child.on('close', (code) => {
      if (failed || code !== 0 || bytes > 65536) {
        reject(new Error('Interactive input failed or was cancelled. Use Windows Terminal or PowerShell if Git Bash cannot access its terminal.'));
      } else {
        resolve(Buffer.concat(chunks).toString('utf8'));
      }
    });
  });
}
