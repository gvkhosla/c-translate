// Optional packaged-app smoke. Chromium uses a fake device for the permission
// check; the recording itself only receives the synthesized speech below.
import * as Command from '@effect/platform/Command';
import * as FileSystem from '@effect/platform/FileSystem';
import { Console, Deferred, Effect, Encoding, Stream } from 'effect';
import { join, resolve } from 'node:path';
import { runCommand, runMain } from './cli.js';

runMain(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const app = resolve(
      `release/c-translate-darwin-${process.arch}/c-translate.app`,
    );
    const model = resolve(
      process.env.MEETING_MODEL || 'models/ggml-large-v3-turbo-q5_0.bin',
    );
    const provider = process.env.QA_PROVIDER || 'off';
    if (!(yield* fs.exists(model)) || (yield* fs.stat(model)).type !== 'File')
      return yield* Effect.fail(
        new Error('Set MEETING_MODEL to a local GGML .bin'),
      );
    const tmp = yield* fs.makeTempDirectoryScoped({
      prefix: 'meeting-sketch-qa-',
    });
    const aiff = join(tmp, 'test.aiff'),
      wav = join(tmp, 'test.wav');
    yield* runCommand(
      Command.make(
        'say',
        '-o',
        aiff,
        'Canceling the plan stops the next renewal. Keep workspace access until the paid period ends.',
      ),
    );
    yield* runCommand(
      Command.make('afconvert', '-f', 'WAVE', '-d', 'LEI16@16000', aiff, wav),
    );
    yield* runCommand(
      Command.make('codesign', '--verify', '--deep', '--strict', app),
    );

    const browser = (...args: string[]) =>
      Command.make(
        'agent-browser',
        '--session',
        `qa-meeting-${process.pid}`,
        ...args,
      );
    const ab = (...args: string[]) => runCommand(browser(...args));
    yield* Effect.addFinalizer(() => ab('close').pipe(Effect.ignoreLogged));
    const electron = yield* Effect.acquireRelease(
      Command.make(
        join(app, 'Contents/MacOS/c-translate'),
        '--remote-debugging-port=0',
        '--use-fake-device-for-media-stream',
        `--user-data-dir=${join(tmp, 'profile')}`,
      ).pipe(
        Command.env({
          MEETING_MODEL: model,
          MEETING_SKETCH_PROVIDER: provider,
        }),
        Command.stdout('inherit'),
        Command.start,
      ),
      // The app may show a native discard confirmation on TERM. Only this test's
      // private process group can be force-closed; never leave its profile behind.
      (child) =>
        child.kill('SIGTERM').pipe(
          Effect.interruptible,
          Effect.timeout('2 seconds'),
          Effect.catchTag('TimeoutException', () => child.kill('SIGKILL')),
          Effect.whenEffect(child.isRunning),
          Effect.ignore,
        ),
    );
    // Use the OS-assigned port from this process, never an existing browser/profile.
    const listening = yield* Deferred.make<string>();
    yield* electron.stderr.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) => {
        const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(
          line,
        )?.[1];
        return port ? Deferred.succeed(listening, port) : Console.error(line);
      }),
      Effect.forkScoped,
    );
    const port = yield* Deferred.await(listening).pipe(
      Effect.raceFirst(
        electron.exitCode.pipe(
          Effect.flatMap((code) =>
            Effect.fail(
              new Error(`Electron exited (${code}) before CDP was ready`),
            ),
          ),
        ),
      ),
      Effect.timeoutFail({
        duration: '10 seconds',
        onTimeout: () =>
          new Error('Electron did not publish a local DevTools port'),
      }),
    );
    yield* ab('connect', port);
    yield* ab('wait', '--text', 'Try demo', '--timeout', '20000');
    yield* ab('click', '#secondary');
    yield* ab('wait', '--text', 'Stop renewal but keep paid access');
    yield* ab('click', '#pinQuestion');
    yield* ab('eval', 'if (document.activeElement?.id !== "roomWording") throw Error("Pin did not focus the answer field")');
    yield* ab('click', '#primary');
    yield* ab('wait', '--text', 'Access continues through the paid period');
    yield* ab('wait', '#followUp:not([hidden])');
    yield* ab('eval', 'if (!document.querySelector("#followUpSubject").textContent.startsWith("Does access end immediately")) throw Error("Pinned question was replaced")');
    yield* ab('fill', '#roomWording', 'Billing stops renewal; Support keeps the account open.');
    yield* ab('click', '#roomClarifier button[type="submit"]');
    yield* ab('wait', '--text', 'Billing stops renewal; Support keeps the account open.');
    if (process.env.QA_SCREENSHOT)
      yield* ab('screenshot', process.env.QA_SCREENSHOT);
    yield* ab('click', '#present');
    yield* ab(
      'eval',
      'if(!document.querySelector("#transcriptPane").hidden)throw Error("Transcript visible in presentation mode")',
    );
    yield* ab('eval', 'if(!document.querySelector("#roomClarifier").hidden || document.querySelector("#followUp").hidden) throw Error("Presentation leaked the editor or lost room wording")');
    yield* ab('click', '#present');
    yield* ab('click', '#secondary');

    yield* ab(
      'eval',
      `(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    try {
      const label = stream.getAudioTracks()[0].label;
      if (!/fake/i.test(label)) throw Error('Expected a simulated input');
      return label;
    } finally { stream.getTracks().forEach(track => track.stop()); }
  })()`,
    );
    const speech = Encoding.encodeBase64(yield* fs.readFile(wav));
    yield* runCommand(
      browser('eval', '--stdin').pipe(
        Command.feed(`
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext({ sampleRate: 16000 });
      const dest = context.createMediaStreamDestination();
      window.speakTest = async () => {
        const source = context.createBufferSource();
        source.buffer = await context.decodeAudioData(Uint8Array.from(atob('${speech}'), x => x.charCodeAt(0)).buffer);
        source.connect(dest);
        source.start();
      };
      await context.resume();
      return dest.stream;
    }; true`),
      ),
    );
    yield* ab('click', '#primary');
    yield* ab('wait', '#dialog[open]');
    yield* ab('eval', 'if (document.activeElement?.id !== "cancel" || document.querySelector("#dialogTitle").textContent !== "Start recording?") throw Error("Consent dialog lost its title or cancel focus")');
    yield* ab('click', '#agree');
    yield* ab(
      'wait',
      '--text',
      'Listening on this device',
      '--timeout',
      '20000',
    );
    if (provider !== 'off') {
      yield* ab('click', '#toggle');
      yield* ab('click', '#agree');
      yield* Effect.sleep('1 second');
    }
    yield* ab('eval', 'window.speakTest()');
    yield* ab('wait', '#lines .phrase', '--timeout', '30000');
    if (provider !== 'off') {
      yield* ab('wait', '#card:not([hidden])', '--timeout', '60000');
      yield* ab('eval', 'document.querySelector("#card").innerText');
    }
    yield* ab('eval', 'window.speakTest()');
    yield* Effect.sleep('2 seconds');
    yield* ab('click', '#primary');
    yield* ab('wait', '--text', 'Session ended', '--timeout', '30000');
    yield* ab(
      'eval',
      `if (document.querySelectorAll('.phrase').length < 2 ||
    document.querySelector('#primaryLabel').textContent !== 'Export transcript' || document.querySelector('#export').disabled)
    throw Error('Final phrase missing or export unavailable'); document.querySelector('#lines').innerText`,
    );
  }),
);
