import { spawn } from 'node:child_process';
import path from 'node:path';

const npxCmd = process.platform === 'win32'
  ? path.join(path.dirname(process.execPath), 'npx.cmd')
  : 'npx';

const procs = [
  spawn(npxCmd, ['tsx', 'watch', 'src/server/index.ts'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, DESKTOP_MODE: '0' },
  }),
  spawn(npxCmd, ['vite'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  }),
];

const cleanup = () => {
  for (const p of procs) {
    if (!p.killed) p.kill();
  }
};

process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanup();
  process.exit(0);
});
