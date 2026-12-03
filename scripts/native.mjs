import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
const archive = resolve('.native/whisper-v1.9.6.tar.gz');
execFileSync(
  'cmake',
  [
    '-S',
    'native',
    '-B',
    '.native/build',
    '-DCMAKE_BUILD_TYPE=Release',
    ...(process.platform === 'darwin'
      ? ['-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0']
      : []),
    ...(existsSync(archive) ? ['-DWHISPER_URL=' + archive] : []),
  ],
  { stdio: 'inherit' },
);
execFileSync(
  'cmake',
  [
    '--build',
    '.native/build',
    '--target',
    'meeting-asr',
    '--config',
    'Release',
    '--parallel',
    '6',
  ],
  { stdio: 'inherit' },
);
