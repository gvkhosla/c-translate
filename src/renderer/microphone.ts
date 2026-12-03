import { Deferred, Effect } from 'effect';
import { failure, io } from '../domain.js';

import type { Segment } from './segmenter.js';
export type { Segment } from './segmenter.js';
const stopTracks = (stream: MediaStream) =>
  stream.getTracks().forEach((track) => track.stop());

// getUserMedia has no cancellation API. If permission arrives after our scope closed,
// release the late grant in the promise callback without ever publishing the stream.
const microphoneStream = Effect.gen(function* () {
  let granted: MediaStream | undefined;
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (granted) stopTracks(granted);
    }),
  );
  return yield* io('microphone', (signal) =>
    navigator.mediaDevices
      .getUserMedia({ audio: { channelCount: 1 }, video: false })
      .then((stream) => {
        if (signal.aborted) {
          stopTracks(stream);
          throw Error('Microphone request cancelled.');
        }
        granted = stream;
        return stream;
      }),
  );
});
export const openMicrophone = (
  onSegment: (segment: Segment) => void,
  onDisconnect: (reason: string) => void,
) =>
  Effect.gen(function* () {
    const flushed = yield* Deferred.make<void>();
    const stream = yield* microphoneStream;
    const context = yield* Effect.acquireRelease(
      Effect.try({
        try: () => new AudioContext({ sampleRate: 16000 }),
        catch: () => failure('microphone', 'Cannot create audio context.'),
      }),
      (ctx) =>
        ctx.state === 'closed'
          ? Effect.void
          : io('microphone', () => ctx.close()).pipe(Effect.ignore),
    );
    yield* io('microphone', () =>
      context.audioWorklet.addModule('./capture.js'),
    );
    yield* io('microphone', () => context.resume());
    const node = yield* Effect.acquireRelease(
      Effect.try({
        try: () => new AudioWorkletNode(context, 'local-capture'),
        catch: () => failure('microphone', 'Cannot open audio worklet.'),
      }),
      (n) =>
        Effect.sync(() => {
          n.port.onmessage = null;
          n.port.close();
          n.disconnect();
        }),
    );
    node.port.onmessage = ({ data }) => {
      if (data.done) Effect.runSync(Deferred.succeed(flushed, undefined));
      else if (data.pcm instanceof Int16Array) onSegment(data);
    };
    node.onprocessorerror = () =>
      onDisconnect('Audio capture was interrupted.');
    const mute = context.createGain();
    mute.gain.value = 0;
    context
      .createMediaStreamSource(stream)
      .connect(node)
      .connect(mute)
      .connect(context.destination);
    stream.getAudioTracks()[0].onended = () =>
      onDisconnect('Microphone disconnected.');
    return {
      clock: () => context.currentTime,
      flush: Effect.gen(function* () {
        stopTracks(stream);
        yield* Effect.try({
          try: () => node.port.postMessage('flush'),
          catch: () =>
            failure('microphone', 'Could not flush the last phrase.'),
        });
        yield* Deferred.await(flushed).pipe(
          Effect.timeoutFail({
            duration: '2500 millis',
            onTimeout: () =>
              failure(
                'microphone',
                'Audio capture did not confirm the last phrase.',
              ),
          }),
        );
      }),
    };
  });
