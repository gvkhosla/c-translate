import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  protocol,
  session as browserSession,
} from 'electron';
import { existsSync, constants } from 'node:fs';
import { access, readFile, writeFile, stat } from 'node:fs/promises';
import { basename, delimiter, join } from 'node:path';
import { homedir } from 'node:os';
import { createSession, type Session } from './session.js';
import { openWhisper } from './whisper.js';
import { makeSketch, type Provider } from './sketch.js';
import { downloadModel, defaultModel } from './model.js';

app.setName('Meeting Sketch');
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'studio',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);
// Finder-launched apps do not inherit an interactive shell's PATH.
process.env.PATH = [
  process.env.PATH,
  '/opt/homebrew/bin',
  '/usr/local/bin',
  join(homedir(), '.local/bin'),
  join(homedir(), '.npm-global/bin'),
]
  .filter(Boolean)
  .join(delimiter);
const root = app.getAppPath(),
  origin = 'studio://local';
let win: BrowserWindow | null = null,
  lifetime: AbortController | undefined,
  recorder: Session | undefined,
  allow = false,
  selecting = false,
  unsaved = false;
const shutdown = new AbortController();
const binary = app.isPackaged
  ? join(process.resourcesPath, 'meeting-asr')
  : join(root, '.native/build/out/meeting-asr');
const assets = join(root, 'desktop');
let picked = '',
  provider: Provider | null = null;
const preference = () => join(app.getPath('userData'), 'model-path.txt');
async function modelPath() {
  const candidates = [
    picked,
    process.env.MEETING_MODEL,
    join(app.getPath('userData'), 'models', defaultModel),
    ...(!app.isPackaged ? [join(root, 'models', defaultModel)] : []),
  ];
  for (const path of candidates) {
    if (path && (await stat(path).catch(() => null))?.isFile()) return path;
  }
  return '';
}
async function config() {
  const path = await modelPath();
  const problem = !existsSync(binary)
    ? 'Build the native worker with npm run native.'
    : !path
      ? 'Choose a Whisper model to start recording.'
      : '';
  return {
    model: path ? basename(path) : '',
    provider,
    ready: !problem,
    problem,
  };
}
function windowRef() {
  if (!win || win.isDestroyed()) throw Error('Studio window closed.');
  return win;
}
function handle(name: string, fn: (...args: any[]) => unknown) {
  ipcMain.handle('studio:' + name, (e, ...args) => {
    if (
      e.sender !== win?.webContents ||
      e.senderFrame !== win.webContents.mainFrame ||
      !e.senderFrame.url.startsWith(origin + '/')
    )
      throw Error('Unknown studio window.');
    return fn(...args);
  });
}
handle('config', config);
handle('chooseModel', async () => {
  if (lifetime || selecting)
    throw Error('Finish the current operation before choosing a model.');
  selecting = true;
  try {
    const w = windowRef();
    const { response } = await dialog.showMessageBox(w, {
      type: 'question',
      message: 'Choose your local speech model',
      detail:
        'Download Whisper large-v3-turbo Q5 (548 MiB), or use an existing whisper.cpp GGML .bin file. After setup, transcription works offline.',
      buttons: ['Download Whisper', 'Choose file…', 'Cancel'],
      cancelId: 2,
    });
    let path = '';
    if (response === 0)
      path = await downloadModel(
        join(app.getPath('userData'), 'models'),
        (v) => {
          if (!w.isDestroyed()) w.setProgressBar(v);
        },
        shutdown.signal,
      );
    if (response === 1) {
      const result = await dialog.showOpenDialog(w, {
        properties: ['openFile'],
        filters: [{ name: 'Whisper model', extensions: ['bin'] }],
      });
      path = result.filePaths[0] || '';
    }
    if (path) {
      await writeFile(preference(), path, { mode: 0o600 });
      picked = path;
    }
  } finally {
    selecting = false;
  }
});
handle('start', async () => {
  if (lifetime || selecting)
    throw Error('A session or model operation is already in progress.');
  const own = new AbortController();
  lifetime = own;
  try {
    const path = await modelPath();
    if (!path) throw Error('Choose a local Whisper model first.');
    const w = await openWhisper(binary, path, own.signal);
    own.signal.addEventListener('abort', w.dispose, { once: true });
    const next = await createSession({
      decode: w.decode,
      sketch: (notes, prior, signal) => {
        if (!provider) throw Error('Sketch provider unavailable.');
        return makeSketch(provider, notes, prior, signal);
      },
      onEvent: (event) => {
        if (lifetime === own && !win?.isDestroyed()) {
          if (event.type === 'sketchError') allow = false;
          if (event.type === 'line') unsaved = true;
          win?.webContents.send('studio:event', event);
        }
      },
    });
    if (lifetime !== own) {
      await next.discard();
      w.dispose();
      throw Error('Session discarded.');
    }
    recorder = next;
    await next.setSketch(allow);
  } catch (e) {
    if (lifetime === own) lifetime = undefined;
    own.abort();
    throw e;
  }
});
handle('push', (pcm: unknown, start: unknown, shareable: unknown) => {
  if (!recorder) throw Error('No active recording.');
  if (
    !(pcm instanceof Int16Array) ||
    !pcm.length ||
    pcm.length > 320000 ||
    typeof start !== 'number' ||
    !Number.isFinite(start) ||
    start < 0
  )
    throw Error('Invalid audio segment.');
  return recorder.push(pcm, start, shareable === true);
});
handle('setSketch', async (on: unknown) => {
  if (typeof on !== 'boolean' || (on && !provider))
    throw Error('Install and sign in to a supported sketch CLI first.');
  allow = on;
  await recorder?.setSketch(on);
});
handle('stop', async () => {
  const own = lifetime;
  try {
    await recorder?.stop();
  } finally {
    if (lifetime === own) {
      lifetime = undefined;
      recorder = undefined;
      allow = false;
    }
    own?.abort();
  }
});
async function discard() {
  const own = lifetime,
    old = recorder;
  lifetime = recorder = undefined;
  allow = false;
  unsaved = false;
  own?.abort();
  await old?.discard();
}
handle('discard', discard);
handle('exportText', async (text: unknown) => {
  if (typeof text !== 'string' || text.length > 16_000_000)
    throw Error('Invalid export.');
  const result = await dialog.showSaveDialog(windowRef(), {
    defaultPath: 'meeting-transcript.txt',
    filters: [{ name: 'Text', extensions: ['txt'] }],
  });
  if (result.canceled || !result.filePath) return false;
  await writeFile(result.filePath, text, { mode: 0o600 });
  unsaved = false;
  return true;
});

async function findProvider(): Promise<Provider | null> {
  const pref = process.env.MEETING_SKETCH_PROVIDER;
  if (pref === 'off') return null;
  const candidates: Provider[] =
    pref === 'claude'
      ? ['claude']
      : pref === 'codex'
        ? ['codex']
        : ['codex', 'claude'];
  for (const p of candidates)
    for (const d of process.env.PATH!.split(delimiter)) {
      try {
        await access(join(d, p), constants.X_OK);
        return p;
      } catch {}
    }
  return null;
}
async function launch() {
  const w = new BrowserWindow({
    title: 'Meeting Sketch',
    width: 1240,
    height: 860,
    minWidth: 720,
    minHeight: 560,
    backgroundColor: '#f6f5f0',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win = w;
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e, url) => {
    if (url !== origin + '/') e.preventDefault();
  });
  w.on('close', (e) => {
    if (
      (lifetime || unsaved) &&
      dialog.showMessageBoxSync(w, {
        type: 'warning',
        message: 'Close without keeping this session?',
        detail:
          'The notebook is not saved automatically. To keep it, stop recording and export the transcript.',
        buttons: ['Keep notebook open', 'Discard & close'],
        cancelId: 0,
        defaultId: 0,
      }) === 0
    )
      e.preventDefault();
  });
  w.on('closed', () => {
    win = null;
    void discard();
  });
  w.webContents.on('render-process-gone', () => {
    void discard();
  });
  await w.loadURL(origin + '/');
}
app
  .whenReady()
  .then(async () => {
    try {
      picked = (await readFile(preference(), 'utf8')).trim();
    } catch {}
    provider = await findProvider();
    const types: Record<string, string> = {
      '/': 'text/html',
      '/style.css': 'text/css',
      '/app.js': 'text/javascript',
      '/capture.js': 'text/javascript',
    };
    protocol.handle('studio', async (req) => {
      const u = new URL(req.url);
      if (u.host !== 'local' || !(u.pathname in types))
        return new Response(null, { status: 404 });
      const body = await readFile(
        join(assets, u.pathname === '/' ? 'index.html' : u.pathname.slice(1)),
      );
      return new Response(new Uint8Array(body), {
        headers: {
          'Content-Type': types[u.pathname] + '; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; worker-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'",
        },
      });
    });
    browserSession.defaultSession.setPermissionRequestHandler((wc, p, cb, d) =>
      cb(
        wc === win?.webContents &&
          p === 'media' &&
          d.requestingUrl.startsWith(origin + '/') &&
          'mediaTypes' in d &&
          d.mediaTypes?.every((type) => type === 'audio') === true,
      ),
    );
    browserSession.defaultSession.setPermissionCheckHandler(
      (wc, p, o, d) =>
        wc === win?.webContents &&
        p === 'media' &&
        (o === origin || o === origin + '/') &&
        d.mediaType === 'audio',
    );
    await launch();
    app.on('activate', () => {
      if (!win) void launch();
    });
  })
  .catch((e) => {
    dialog.showErrorBox('Meeting Sketch', e.message);
    app.quit();
  });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  shutdown.abort();
  lifetime?.abort();
});
