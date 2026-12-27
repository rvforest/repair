import { spawnSync } from 'child_process';
import { describe, expect, it } from 'vitest';
import { isMintty, MINTTY_READ_SCRIPT } from './mintty';

describe('Git Bash terminal detection', () => {
  it('only selects the fallback for a Windows MSYS terminal', () => {
    expect(isMintty('win32', { MSYSTEM: 'MINGW64', TERM: 'xterm' })).toBe(true);
    expect(isMintty('linux', { MSYSTEM: 'MINGW64', TERM: 'xterm' })).toBe(false);
    expect(isMintty('win32', { MSYSTEM: 'MINGW64', TERM: 'dumb' })).toBe(false);
    expect(isMintty('win32', { TERM: 'xterm' })).toBe(false);
  });
});

describe.skipIf(process.platform !== 'linux')('terminal helper', () => {
  const harness = String.raw`
import os, pty, select, sys, termios
script, mode = sys.argv[1:]
read_fd, write_fd = os.pipe()
pid, tty = pty.fork()
if pid == 0:
    os.close(read_fd)
    os.dup2(write_fd, 1)
    os.close(write_fd)
    os.execvp('bash', ['bash', '--noprofile', '--norc', '-c', script, 'test', 'Credential: ', 'confirm' if mode == 'confirm' else 'secret'])
os.close(write_fd)
ready, _, _ = select.select([tty], [], [], 5)
if not ready: raise RuntimeError('prompt timed out')
prompt = os.read(tty, 4096)
if b'Credential: ' not in prompt: raise RuntimeError('missing prompt')
if mode != 'confirm' and termios.tcgetattr(tty)[3] & termios.ECHO: raise RuntimeError('echo was not disabled')
os.write(tty, b'\x03' if mode == 'cancel' else b'test-secret\n')
_, status = os.waitpid(pid, 0)
if not termios.tcgetattr(tty)[3] & termios.ECHO: raise RuntimeError('echo was not restored')
output = os.read(read_fd, 65536)
if mode == 'cancel':
    if os.waitstatus_to_exitcode(status) == 0 or output: raise RuntimeError('cancellation returned a value')
else:
    if os.waitstatus_to_exitcode(status) != 0 or output != b'test-secret': raise RuntimeError('unexpected value')
    ready, _, _ = select.select([tty], [], [], 0)
    if ready and mode != 'confirm':
        try: visible = os.read(tty, 4096)
        except OSError: visible = b''
        if b'test-secret' in visible: raise RuntimeError('secret echoed to terminal')
`;
  it.each(['success', 'cancel', 'confirm'])('hides input and restores echo on %s', (mode) => {
    const result = spawnSync('python3', ['-c', harness, MINTTY_READ_SCRIPT, mode], { encoding: 'utf8', timeout: 10000 });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});
