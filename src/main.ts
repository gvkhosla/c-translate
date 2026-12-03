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
import { basename, delimiter, join } from 'node:path';
import { homedir } from 'node:os';
import { Context, Effect, Layer, ManagedRuntime } from 'effect';
import { io, failure } from './domain.js';
import { makeRecordings } from './recordings.js';
import { openWhisper, whisperCommand, whisperFiles } from './whisper.js';
import { makeSketch, type Provider } from './sketch.js';
import { defaultModel, downloadModel } from './model.js';
import { firstModel, findProvider } from './installation.js';
import type { StudioBridge } from './bridge.js';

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
  selecting = false,
  unsaved = false;
const shutdown = new AbortController();
const speech = whisperFiles(
  root,
  app.isPackaged ? process.resourcesPath : undefined,
);
const assets = join(root, app.isPackaged ? 'desktop' : 'build/desktop');
let picked = '',
  provider: Provider | null = null;
const preference = () => join(app.getPath('userData'), 'model-path.txt');
const modelPath = Effect.suspend(() =>
  firstModel([
    picked,
    process.env.MEETING_MODEL,
    join(app.getPath('userData'), 'models', defaultModel),
    ...(!app.isPackaged ? [join(root, 'models', defaultModel)] : []),
  ]),
);
const config = Effect.gen(function* () {
  const path = yield* modelPath;
  const fs = yield* FileSystem;
  const problem =
    !(yield* fs.exists(speech.worker)) || !(yield* fs.exists(speech.addon))
      ? 'Build the speech engine with npm run native and npm run build.'
      : !path
        ? 'Choose a Whisper model to start recording.'
        : '';
  return {
    model: path ? basename(path) : '',
    provider,
    ready: !problem,
    problem,
  };
});
const recordings = Effect.gen(function* () {
  const services = yield* Effect.context<DesktopPlatform>();
  return yield* makeRecordings(
    Effect.gen(function* () {
      const path = yield* modelPath;
      if (!path)
        return yield* Effect.fail(
          failure('model', 'Choose a local Whisper model first.'),
        );
      const worker = yield* openWhisper(
        whisperCommand(process.execPath, speech, path),
      );
      return {
        decode: worker.decode,
        sketch: (notes: string, prior: import('./domain.js').Card | null) =>
          provider
            ? makeSketch(provider, notes, prior).pipe(Effect.provide(services))
            : Effect.fail(failure('sketch', 'Sketch provider unavailable.')),
        onEvent: (event: import('./session.js').SessionEvent) =>
          Effect.sync(() => {
            if (event.type === 'line') unsaved = true;
            if (win && !win.isDestroyed())
              win.webContents.send('studio:event', event);
          }),
      };
    }).pipe(Effect.provide(services)),
  );
});
const Recordings = Context.GenericTag<Effect.Effect.Success<typeof recordings>>(
  'MeetingSketch/Recordings',
);
const runtime = ManagedRuntime.make(
  Layer.scoped(Recordings, recordings).pipe(
    Layer.provideMerge(DesktopPlatform),
  ),
);
const host = runtime.runSync(Recordings);

function windowRef() {
  if (!win || win.isDestroyed()) throw Error('Studio window closed.');
  return win;
}
// Electron is the Promise boundary; application commands stay composable Effects.
type Command = Exclude<keyof StudioBridge, 'onEvent'>;
function handle<K extends Command, E>(
  name: K,
  fn: (
    ...args: Parameters<StudioBridge[K]>
  ) => Effect.Effect<Awaited<ReturnType<StudioBridge[K]>>, E, DesktopPlatform>,
) {
  ipcMain.handle('studio:' + name, (e, ...args) => {
    if (
      !win ||
      e.sender !== win.webContents ||
      e.senderFrame !== win.webContents.mainFrame ||
      !e.senderFrame.url.startsWith(origin + '/')
    )
      throw Error('Unknown studio window.');
    return runtime.runPromise(fn(...(args as Parameters<StudioBridge[K]>)), {
      signal: shutdown.signal,
    });
  });
}
handle('config', () => config);
handle('chooseModel', () =>
  Effect.gen(function* () {
    if ((yield* host.active) || selecting)
      return yield* Effect.fail(
        failure(
          'model',
          'Finish the current operation before choosing a model.',
        ),
      );
    selecting = true;
    return yield* Effect.gen(function* () {
      const w = windowRef();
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
      let path = '';
      if (response === 0)
        path = yield* downloadModel(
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
        path = result.filePaths[0] || '';
      }
      if (path) {
        yield* (yield* FileSystem).writeFileString(preference(), path, {
          mode: 0o600,
        });
        picked = path;
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          selecting = false;
        }),
      ),
    );
  }),
);
handle('start', () =>
  selecting
    ? Effect.fail(failure('model', 'Model setup in progress.'))
    : host.start,
);
handle('push', (pcm: unknown, start: unknown, shareable: unknown) =>
  pcm instanceof Int16Array &&
  pcm.length > 0 &&
  pcm.length <= 320000 &&
  typeof start === 'number' &&
  Number.isFinite(start) &&
  start >= 0
    ? host.push(pcm, start, shareable === true)
    : Effect.fail(failure('recording', 'Invalid audio segment.')),
);
handle('setSketch', (on: unknown) =>
  typeof on === 'boolean' && (!on || provider)
    ? host.setSketch(on)
    : Effect.fail(
        failure(
          'sketch',
          'Install and sign in to a supported sketch CLI first.',
        ),
      ),
);
handle('stop', () => host.stop);
const discard = host.discard.pipe(
  Effect.tap(() =>
    Effect.sync(() => {
      unsaved = false;
    }),
  ),
);
handle('discard', () => discard);
handle('exportText', (text: unknown) =>
  Effect.gen(function* () {
    if (typeof text !== 'string' || text.length > 16_000_000)
      return yield* Effect.fail(failure('export', 'Invalid export.'));
    const result = yield* io('dialog', () =>
      dialog.showSaveDialog(windowRef(), {
        defaultPath: 'meeting-transcript.txt',
        filters: [{ name: 'Text', extensions: ['txt'] }],
      }),
    );
    if (result.canceled || !result.filePath) return false;
    yield* (yield* FileSystem).writeFileString(result.filePath, text, {
      mode: 0o600,
    });
    unsaved = false;
    return true;
  }),
);

const launch = Effect.gen(function* () {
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
      (runtime.runSync(host.active) || unsaved) &&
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
    runtime.runFork(discard);
  });
  w.webContents.on('render-process-gone', () => {
    runtime.runFork(discard);
  });
  yield* io('window', () => w.loadURL(origin + '/'));
});
const bootstrap = Effect.gen(function* () {
  yield* io('electron', () => app.whenReady());
  const fs = yield* FileSystem;
  picked = yield* fs.readFileString(preference()).pipe(
    Effect.map((s) => s.trim()),
    Effect.orElseSucceed(() => ''),
  );
  provider = yield* findProvider;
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
  dialog.showErrorBox('Meeting Sketch', e.message);
  app.quit();
});
app.on('window-all-closed', () => app.quit());
app.on('will-quit', (e) => {
  if (shutdown.signal.aborted) return;
  e.preventDefault();
  shutdown.abort();
  void runtime.dispose().finally(() => app.quit());
});
