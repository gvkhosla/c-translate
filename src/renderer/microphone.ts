import { Deferred, Effect } from 'effect';
import { failure, io } from '../domain.js';

export interface Segment {
  start: number;
  pcm: Int16Array;
}
/** Resolves even when a dismissed permission request completes after scope closure. */
export const openMicrophone = (
  onSegment: (segment: Segment) => void,
  onDisconnect: (reason: string) => void,
) =>
  Effect.gen(function* () {
    let stream: MediaStream | undefined,
      context: AudioContext | undefined,
      node: AudioWorkletNode | undefined;
    const flushed = yield* Deferred.make<void>();
    const stopTracks = () => stream?.getTracks().forEach((t) => t.stop());
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        stopTracks();
        if (node) {
          node.port.onmessage = null;
          node.port.close();
          node.disconnect();
        }
        if (context && context.state !== 'closed')
          await context.close().catch(() => {});
      }),
    );
    yield* io('microphone', async (signal) => {
      const granted = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1 },
        video: false,
      });
      if (signal.aborted) {
        granted.getTracks().forEach((t) => t.stop());
        throw Error('Microphone request cancelled.');
      }
      stream = granted;
      context = new AudioContext({ sampleRate: 16000 });
      await context.audioWorklet.addModule('./capture.js');
      signal.throwIfAborted();
      await context.resume();
      signal.throwIfAborted();
      node = new AudioWorkletNode(context, 'local-capture');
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
    });
    return {
      clock: () => context!.currentTime,
      flush: Effect.gen(function* () {
        stopTracks();
        yield* Effect.try({
          try: () => node!.port.postMessage('flush'),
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
