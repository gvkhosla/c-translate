import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  protocol,
  session as browserSession,
} from 'electron';
import { FileSystem } from '@effect/platform/FileSystem';
import { DesktopPlatform } from './platform.js';
import { delimiter, join } from 'node:path';
import { homedir } from 'node:os';
import { Context, Effect, Layer, ManagedRuntime } from 'effect';
import { io, failure } from './domain.js';
import { makeStudio } from './studio.js';
import { makeStudioSettings } from './studio-settings.js';
import { openWhisper, whisperCommand, whisperFiles } from './whisper.js';
import { defaultModel, downloadModel } from './model.js';
import { findProvider } from './installation.js';
import type { StudioBridge } from './bridge.js';

app.setName('c-translate');
// A display rename must not strand an installed model or a saved model path.
if (!app.commandLine.hasSwitch('user-data-dir'))
  app.setPath('userData', join(app.getPath('appData'), 'Meeting Sketch'));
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
let win: BrowserWindow | null = null;
const shutdown = new AbortController();
const speech = whisperFiles(
  root,
  app.isPackaged ? process.resourcesPath : undefined,
);
const assets = join(root, app.isPackaged ? 'desktop' : 'build/desktop');
const studio = Effect.gen(function* () {
  yield* io('electron', () => app.whenReady());
  const settings = yield* makeStudioSettings(
    [speech.worker, speech.addon],
    join(app.getPath('userData'), 'model-path.txt'),
    () => [
      process.env.MEETING_MODEL,
      join(app.getPath('userData'), 'models', defaultModel),
      ...(!app.isPackaged ? [join(root, 'models', defaultModel)] : []),
    ],
    yield* findProvider,
  );
  return yield* makeStudio(
    settings,
    (path) => openWhisper(whisperCommand(process.execPath, speech, path)),
    (event) =>
      Effect.sync(() => {
        if (win && !win.isDestroyed())
          win.webContents.send('studio:event', event);
      }),
  );
});
const Studio = Context.GenericTag<Effect.Effect.Success<typeof studio>>(
  'MeetingSketch/Studio',
);
const runtime = ManagedRuntime.make(
  Layer.scoped(Studio, studio).pipe(Layer.provideMerge(DesktopPlatform)),
);
const windowRef = Effect.suspend(() =>
  win && !win.isDestroyed()
    ? Effect.succeed(win)
    : Effect.fail(failure('window', 'Studio window closed.')),
);
const pickModel = Effect.gen(function* () {
  const w = yield* windowRef;
  const { response } = yield* io('dialog', () =>
    dialog.showMessageBox(w, {
      type: 'question',
      message: 'Choose your local speech model',
      detail:
        'Download Whisper large-v3-turbo Q5 (548 MiB), or use an existing whisper.cpp GGML .bin file. After setup, transcription works offline.',
      buttons: ['Download Whisper', 'Choose file…', 'Cancel'],
      cancelId: 2,
    }),
  );
  if (response === 0)
    return yield* downloadModel(
      join(app.getPath('userData'), 'models'),
      (v) => {
        if (!w.isDestroyed()) w.setProgressBar(v);
      },
    );
  if (response === 1) {
    const result = yield* io('dialog', () =>
      dialog.showOpenDialog(w, {
        properties: ['openFile'],
        filters: [{ name: 'Whisper model', extensions: ['bin'] }],
      }),
    );
    return result.filePaths[0] || '';
  }
  return '';
});
const exportDestination = Effect.gen(function* () {
  const w = yield* windowRef;
  const result = yield* io('dialog', () =>
    dialog.showSaveDialog(w, {
      defaultPath: 'meeting-transcript.txt',
      filters: [{ name: 'Text', extensions: ['txt'] }],
    }),
  );
  return result.canceled ? undefined : result.filePath;
});
// Electron is the Promise boundary. Arguments are still untrusted after sender validation.
type Command = Exclude<keyof StudioBridge, 'onEvent'>;
function handle<K extends Command, E>(
  name: K,
  fn: (
    ...args: unknown[]
  ) => Effect.Effect<Awaited<ReturnType<StudioBridge[K]>>, E, DesktopPlatform>,
) {
  ipcMain.handle('studio:' + name, (e, ...args) => {
    if (
      !win ||
      e.sender !== win.webContents ||
      e.senderFrame !== win.webContents.mainFrame ||
      !e.senderFrame.url.startsWith(origin + '/')
    )
      throw failure('window', 'Unknown studio window.');
    return runtime.runPromise(fn(...args), { signal: shutdown.signal });
  });
}
const launch = Effect.gen(function* () {
  const host = yield* Studio;
  const w = new BrowserWindow({
    title: 'c-translate',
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
      runtime.runSync(host.confirmClose) &&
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
    runtime.runFork(host.discard);
  });
  w.webContents.on('render-process-gone', () => {
    runtime.runFork(host.discard);
  });
  yield* io('window', () => w.loadURL(origin + '/'));
});
const bootstrap = Effect.gen(function* () {
  const host = yield* Studio;
  handle('config', () => host.config);
  handle('chooseModel', () => host.chooseModel(pickModel));
  handle('start', () => host.start);
  handle('push', host.push);
  handle('setSketch', host.setSketch);
  handle('stop', () => host.stop);
  handle('discard', () => host.discard);
  handle('exportText', (text) => host.exportText(text, exportDestination));
  const fs = yield* FileSystem;
  const types: Record<string, string> = {
    '/': 'text/html',
    '/style.css': 'text/css',
    '/app.js': 'text/javascript',
    '/capture.js': 'text/javascript',
    '/fonts/inter-latin.woff2': 'font/woff2',
  };
  protocol.handle('studio', (req) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const u = new URL(req.url);
        if (u.host !== 'local' || !(u.pathname in types))
          return new Response(null, { status: 404 });
        const body = yield* fs.readFile(
          join(assets, u.pathname === '/' ? 'index.html' : u.pathname.slice(1)),
        );
        return new Response(new Uint8Array(body), {
          headers: {
            'Content-Type': types[u.pathname],
            'Content-Security-Policy':
              "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; worker-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'",
          },
        });
      }).pipe(
        Effect.catchAll(() =>
          Effect.succeed(new Response(null, { status: 404 })),
        ),
      ),
    ),
  );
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
  yield* launch;
  app.on('activate', () => {
    if (!win) runtime.runFork(launch);
  });
});
runtime.runPromise(bootstrap).catch((e) => {
  dialog.showErrorBox('c-translate', e.message);
  app.quit();
});
app.on('window-all-closed', () => app.quit());
app.on('will-quit', (e) => {
  if (shutdown.signal.aborted) return;
  e.preventDefault();
  shutdown.abort();
  void runtime.dispose().finally(() => app.quit());
});
