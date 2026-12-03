(function meetingSketchRenderer() {
  'use strict';
  const studio = window.studio;
  const $ = (id) => document.getElementById(id);
  const transcript = [];
  let config = { ready: false, model: '', provider: null, problem: '' };
  let phase = studio ? 'loading' : 'demo';
  let session = null,
    turn = 0,
    modelBusy = false,
    exporting = false;
  let sketchEnabled = false,
    sketchBusy = false,
    sketchMessage = '';

  const sample = [
    {
      start: 0,
      text: 'Canceling a plan should stop the next renewal. We shouldn’t charge them again.',
      card: {
        read: 'Cancellation stops the next charge.',
        steps: ['Cancel plan', 'Turn off renewal'],
        check: 'Does access end immediately, or at the end of the paid period?',
      },
    },
    {
      start: 7,
      text: 'Right, but keep their access until the end of the period they’ve already paid for.',
      card: {
        read: 'Renewal stops now. Access continues through the paid period.',
        steps: [
          'Cancel plan',
          'Keep paid access',
          'End access at period close',
        ],
        check: '',
      },
    },
  ];
  const stamp = (seconds) =>
    [Math.floor(seconds / 60), Math.floor(seconds % 60)]
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
  function notice(message = '') {
    $('notice').textContent = message;
    $('notice').hidden = !message;
  }
  let presenting = false;
  function present(on) {
    presenting = on && !$('card').hidden;
    document.body.classList.toggle('presenting', presenting);
    $('transcriptPane').hidden = presenting;
    $('present').textContent = presenting
      ? 'Return to transcript'
      : 'Present sketch';
    $('present').setAttribute('aria-pressed', String(presenting));
  }
  $('present').onclick = () => present(!presenting);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && presenting && !$('dialog').open) present(false);
  });
  function draw(card) {
    $('card').hidden = !card;
    $('sketchEmpty').hidden = Boolean(card);
    $('reading').textContent = card?.read || '';
    $('steps').replaceChildren(
      ...(card?.steps || []).map((step) => {
        const li = document.createElement('li');
        li.textContent = step;
        return li;
      }),
    );
    $('check').textContent = card?.check || '';
    $('question').hidden = !card?.check;
    $('present').hidden = !card;
    if (!card) present(false);
  }
  function append(start, text) {
    if (!text?.trim() || !Number.isFinite(start)) return;
    const lines = $('lines'),
      follow = lines.scrollHeight - lines.clientHeight - lines.scrollTop < 50;
    const row = document.createElement('p'),
      time = document.createElement('time'),
      words = document.createElement('span');
    row.className = 'phrase';
    time.dateTime = `PT${Math.max(start, 0)}S`;
    time.textContent = stamp(start);
    words.textContent = text;
    row.append(time, words);
    lines.append(row);
    transcript.push(`[${time.textContent}] ${text}`);
    $('empty').hidden = true;
    lines.hidden = false;
    if (follow) lines.scrollTop = lines.scrollHeight;
    render();
  }
  function clearNotebook() {
    transcript.length = turn = 0;
    $('lines').replaceChildren();
    $('lines').hidden = true;
    $('empty').hidden = false;
    sketchEnabled = sketchBusy = false;
    sketchMessage = '';
    draw(null);
    notice();
  }
  function render() {
    const demo = phase === 'demo',
      recording = phase === 'recording',
      idle = phase === 'idle';
    const labels = {
      loading: ['Local setup', 'Checking local configuration…', 'Please wait'],
      idle: [
        config.ready ? 'Record a meeting' : 'Set up local transcription',
        config.ready
          ? 'Get a timestamped transcript on this Mac. No account needed.'
          : config.problem || 'Choose a local speech model before recording.',
        config.ready ? 'Start recording' : 'Choose model',
      ],
      warming: [
        'Preparing model',
        'Warming up local transcription. The microphone is off.',
        'Preparing…',
      ],
      permission: [
        'Microphone permission',
        'Allow microphone access on this device to begin.',
        'Opening microphone…',
      ],
      recording: [
        'Recording',
        'Listening on this device. Phrases appear after a pause.',
        'Stop recording',
      ],
      finishing: [
        'Finishing transcript',
        'Microphone off. Processing the remaining phrases locally.',
        'Finishing…',
      ],
      finished: [
        'Session ended',
        'Microphone off. Export your transcript before starting again.',
        transcript.length ? 'Export transcript' : 'New session',
      ],
      discarding: [
        'Discarding session',
        'Microphone off. Clearing this notebook…',
        'Discarding…',
      ],
      demo: [
        'Scripted demo',
        turn === 0
          ? 'Read a two-turn example. No microphone or model is used.'
          : `Turn ${turn} of 2 · ${turn === 1 ? 'Read the correction to revise the sketch.' : 'The correction is reflected in the sketch.'}`,
        ['Try example', 'Show correction', 'Replay example'][turn],
      ],
    };
    const [state, detail, action] = modelBusy
      ? ['Model setup', 'Waiting for model setup to finish…', 'Model setup…']
      : labels[phase];
    $('state').textContent = state;
    $('state').classList.toggle('active', recording);
    if ($('status').textContent !== detail) $('status').textContent = detail;
    $('primaryLabel').textContent = action;
    const startScreen = ['idle', 'loading', 'warming', 'permission'].includes(
      phase,
    );
    document.body.dataset.phase = phase;
    document.body.classList.toggle('start', startScreen);
    $('workspace').hidden = startScreen;
    const hasSketch = !$('card').hidden || sketchEnabled;
    $('workspace').classList.toggle('with-sketch', hasSketch);
    $('sketchPane').hidden = !hasSketch;
    $('tools').hidden = startScreen || (phase === 'finished' && !sketchMessage);
    $('primary').disabled =
      modelBusy || !(idle || recording || demo || phase === 'finished');
    const secondary = idle
      ? 'Try demo'
      : demo && studio
        ? 'Exit demo'
        : ['warming', 'permission'].includes(phase)
          ? 'Cancel'
          : ['recording', 'finishing'].includes(phase)
            ? 'Discard'
            : phase === 'finished' && transcript.length
              ? 'New session'
              : '';
    $('secondary').hidden = !secondary;
    $('secondary').textContent = secondary;
    $('secondary').disabled = modelBusy;
    $('settings').hidden = !studio;
    $('settings').disabled = modelBusy || !(idle || phase === 'finished');
    $('modelLabel').textContent = modelBusy ? 'Model setup…' : 'Local model';
    $('settings').title = config.model
      ? `Current model: ${config.model}`
      : 'Configure a local speech model';
    $('environment').textContent = demo
      ? 'Scripted workspace'
      : 'On-device transcription';
    $('count').textContent =
      `${transcript.length} ${transcript.length === 1 ? 'phrase' : 'phrases'}`;
    $('export').disabled =
      exporting || !transcript.length || !(phase === 'finished' || demo);
    $('emptyTitle').textContent =
      phase === 'finished'
        ? 'No phrases captured.'
        : recording
          ? 'Listening for a phrase.'
          : 'Waiting for speech';
    $('emptyCopy').textContent = demo
      ? 'Read the first turn to see how a spoken idea becomes a working sketch.'
      : phase === 'finished'
        ? 'This session ended without a transcript.'
        : 'When someone finishes a phrase, their words will appear here with a timestamp.';
    const provider = config.provider === 'claude' ? 'Claude' : 'Codex';
    $('export').hidden = !demo;
    $('sketchIntro').textContent = sketchEnabled
      ? 'A sketch will appear when there’s a proposal to interpret.'
      : 'A second reading of the conversation, separate from the transcript.';
    $('sketchNote').textContent = demo
      ? 'Scripted interpretation. Nothing is sent to a provider.'
      : sketchMessage ||
        (!config.provider
          ? 'No sketch provider configured. Transcription works without one.'
          : sketchEnabled
            ? `New transcript text goes to ${provider}. Audio stays on this device.`
            : `Optional · ${provider}. New text is shared only if everyone agrees.`);
    $('toggle').hidden = !recording || !config.provider;
    $('toggle').disabled = sketchBusy;
    $('toggle').textContent = sketchEnabled
      ? 'Turn sketches off'
      : 'Enable sketches';
  }
  let answerDialog;
  function closeDialog(accepted = false) {
    if (!$('dialog').open) return;
    $('dialog').close();
    answerDialog?.(accepted);
    answerDialog = null;
  }
  function ask(label, title, body, accept, destructive = false) {
    const dialog = $('dialog');
    if (dialog.open) return Promise.resolve(false);
    $('dialogLabel').textContent = label;
    $('dialogTitle').textContent = title;
    $('dialogBody').textContent = body;
    $('agree').textContent = accept;
    $('agree').classList.toggle('danger', destructive);
    dialog.showModal();
    return new Promise((resolve) => {
      answerDialog = resolve;
    });
  }
  $('agree').onclick = () => closeDialog(true);
  $('cancel').onclick = () => closeDialog();
  $('dialog').oncancel = (event) => {
    event.preventDefault();
    closeDialog();
  };

  async function loadConfig() {
    try {
      config = await studio.config();
    } catch (error) {
      config = {
        model: '',
        provider: null,
        ready: false,
        problem: `Local setup unavailable: ${error.message}`,
      };
    }
  }
  async function chooseModel() {
    if (modelBusy || !['idle', 'finished'].includes(phase)) return;
    modelBusy = true;
    notice();
    render();
    try {
      await studio.chooseModel();
      await loadConfig();
    } catch (error) {
      notice(`Could not select the model: ${error.message}`);
    } finally {
      modelBusy = false;
      render();
    }
  }
  $('settings').onclick = chooseModel;

  function stopTracks(s) {
    s.stream?.getTracks().forEach((track) => track.stop());
  }
  function closeAudio(s) {
    stopTracks(s);
    if (s.node) {
      s.node.port.onmessage = null;
      s.node.port.close();
      s.node.disconnect();
    }
    s.source?.disconnect();
    s.mute?.disconnect();
    if (s.context && s.context.state !== 'closed')
      s.context.close().catch(() => {});
    s.node = s.source = s.mute = s.context = null;
  }
  function handleEvent(s, event) {
    if (session !== s || s.invalid || phase === 'finished') return;
    switch (event.type) {
      case 'line':
        append(event.start, event.text);
        break;
      case 'card':
        if (sketchEnabled) draw(event.card);
        break;
      case 'sketchError':
        sketchEnabled = false;
        sketchMessage = `Sketches paused: ${event.message} Local transcription is unaffected.`;
        render();
        break;
      case 'error':
        notice(`Transcription interrupted: ${event.message}`);
        if (phase === 'recording') finish(s);
        else if (['warming', 'permission'].includes(phase))
          discardSession(s, `Could not start transcription: ${event.message}`);
        break;
    }
  }
  function acceptSegment(s, data) {
    if (session !== s || !['recording', 'finishing'].includes(phase)) return;
    if (data.done) {
      s.flushed?.();
      return;
    }
    if (!(data.pcm instanceof Int16Array)) return;
    s.pending++;
    s.pushes = s.pushes
      .then(async () => {
        if (session === s && !s.invalid)
          await studio.push(
            data.pcm,
            data.start,
            sketchEnabled &&
              Number.isFinite(s.consentFrom) &&
              data.start >= s.consentFrom,
          );
      })
      .catch((error) => {
        if (session !== s || phase === 'discarding') return;
        notice(`A phrase could not be transcribed: ${error.message}`);
        if (phase === 'recording') finish(s);
      })
      .finally(() => {
        s.pending--;
      });
    if (s.pending >= 5 && phase === 'recording') {
      notice(
        'Capture stopped so the local model can catch up. Finishing accepted phrases.',
      );
      finish(s);
    }
  }
  async function begin() {
    if (
      !(await ask(
        'Room consent',
        'Start recording?',
        'Ask everyone in the room before turning on the microphone. Speech is transcribed on this device. Optional sketches stay off unless you enable them separately.',
        'Everyone agrees',
      ))
    )
      return;
    if (phase !== 'idle') return;
    clearNotebook();
    const s = { pending: 0, pushes: Promise.resolve() };
    session = s;
    const current = () => session === s && !s.invalid;
    phase = 'warming';
    render();
    try {
      s.unsubscribe = studio.onEvent((event) => handleEvent(s, event));
      s.starting = studio.start();
      await s.starting;
      if (!current()) return;
      phase = 'permission';
      render();
      if (!navigator.mediaDevices?.getUserMedia)
        throw Error('Microphone capture is unavailable on this device.');
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1 },
        video: false,
      });
      if (!current()) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      s.stream = stream;
      const context = new AudioContext({ sampleRate: 16000 });
      s.context = context;
      await context.audioWorklet.addModule('./capture.js');
      if (!current()) return;
      await context.resume();
      if (!current()) return;
      s.node = new AudioWorkletNode(context, 'local-capture');
      s.node.port.onmessage = ({ data }) => acceptSegment(s, data);
      s.node.onprocessorerror = () => {
        if (current() && phase === 'recording') {
          notice('Audio capture was interrupted.');
          finish(s);
        }
      };
      s.mute = context.createGain();
      s.mute.gain.value = 0;
      s.source = context.createMediaStreamSource(stream);
      s.source.connect(s.node).connect(s.mute).connect(context.destination);
      stream.getAudioTracks()[0].onended = () => {
        if (current() && phase === 'recording') {
          notice('Microphone disconnected. Finishing this transcript.');
          finish(s);
        }
      };
      phase = 'recording';
      render();
    } catch (error) {
      if (!current()) return;
      const message =
        error.name === 'NotAllowedError'
          ? 'Microphone access was denied. Allow access in your device’s privacy settings, then try again.'
          : `Could not start recording: ${error.message}`;
      await discardSession(s, message);
    }
  }
  async function finish(s) {
    if (session !== s || phase !== 'recording') return;
    phase = 'finishing';
    closeDialog();
    const flushed = new Promise((resolve) => {
      s.flushed = resolve;
    });
    let timeout;
    try {
      stopTracks(s);
      render();
      try {
        s.node.port.postMessage('flush');
      } catch {
        notice(
          'Audio capture could not flush the last phrase. Finishing the phrases received.',
        );
        s.flushed();
      }
      // A disconnected or failed processor must not strand the notebook in Finishing.
      timeout = setTimeout(() => {
        if (session === s && phase === 'finishing')
          notice(
            'Audio capture did not confirm the last phrase. Finishing the phrases received.',
          );
        s.flushed?.();
      }, 2500);
      await flushed;
      clearTimeout(timeout);
      if (session !== s || s.invalid) return;
      closeAudio(s);
      await s.pushes;
      if (session !== s || s.invalid) return;
      s.stopping = studio.stop();
      await s.stopping;
    } catch (error) {
      if (session === s && phase !== 'discarding')
        notice(`Could not finish transcription: ${error.message}`);
    } finally {
      clearTimeout(timeout);
      if (session === s && phase === 'finishing') {
        closeAudio(s);
        s.unsubscribe?.();
        sketchEnabled = false;
        phase = 'finished';
        render();
      }
    }
  }
  async function discardSession(s, message = '') {
    if (session !== s || phase === 'discarding') return;
    phase = 'discarding';
    s.invalid = true;
    s.unsubscribe?.();
    s.flushed?.();
    closeAudio(s);
    render();
    try {
      // Discard invalidates native jobs. Fence pending calls before another session may start.
      const result = studio.discard();
      await Promise.all([
        result,
        Promise.allSettled([s.starting, s.pushes, s.stopping, s.settingSketch]),
      ]);
      session = null;
      clearNotebook();
      phase = 'idle';
      notice(message);
    } catch (error) {
      phase = 'finished';
      notice(
        `Could not discard the session: ${error.message}. Try clearing the session again.`,
      );
    }
    render();
  }
  async function confirmDiscard() {
    const s = session;
    if (
      !s ||
      !(await ask(
        'Session notebook',
        'Discard this session?',
        'The microphone will be off and the transcript and sketch will be cleared. To keep a copy, cancel and export after recording stops. This cannot be undone.',
        'Discard session',
        true,
      ))
    )
      return;
    await discardSession(s);
  }
  async function toggleSketch() {
    const s = session,
      enable = !sketchEnabled;
    if (!s || phase !== 'recording' || sketchBusy) return;
    if (
      enable &&
      !(await ask(
        'Separate consent',
        'Enable cloud sketches?',
        `With everyone’s agreement, new transcript text and the previous sketch will be sent to ${config.provider}. Audio is never sent. Turning this off cannot recall text already shared.`,
        'Agree and enable',
      ))
    )
      return;
    if (s !== session || phase !== 'recording') return;
    sketchBusy = true;
    render();
    try {
      s.settingSketch = studio.setSketch(enable);
      await s.settingSketch;
      if (
        s !== session ||
        s.invalid ||
        !['recording', 'finishing'].includes(phase)
      )
        return;
      // A phrase can straddle the consent click. Keep it local, even if it is
      // delivered after opt-in. The audio context clock starts before capture.
      s.consentFrom = enable ? s.context?.currentTime : undefined;
      sketchEnabled = enable;
      sketchMessage = enable
        ? ''
        : 'Sketches are off. Previously shared text cannot be recalled.';
    } catch (error) {
      if (s === session)
        sketchMessage = `Could not change sketch settings: ${error.message}`;
    } finally {
      if (s === session) {
        sketchBusy = false;
        render();
      }
    }
  }
  $('toggle').onclick = toggleSketch;
  function nextTurn() {
    if (turn === sample.length) clearNotebook();
    const next = sample[turn++];
    append(next.start, next.text);
    draw(next.card);
    render();
  }
  $('primary').onclick = () => {
    if (phase === 'demo') nextTurn();
    else if (phase === 'idle') config.ready ? begin() : chooseModel();
    else if (phase === 'recording') finish(session);
    else if (phase === 'finished')
      transcript.length ? $('export').click() : confirmDiscard();
  };
  $('secondary').onclick = () => {
    if (phase === 'idle' || phase === 'demo') {
      clearNotebook();
      phase = phase === 'idle' ? 'demo' : 'idle';
      if (phase === 'demo') nextTurn();
      else render();
    } else if (phase === 'warming' || phase === 'permission')
      discardSession(session);
    else confirmDiscard();
  };
  $('export').onclick = async () => {
    if ($('export').disabled) return;
    const text = transcript.join('\n') + '\n';
    exporting = true;
    render();
    try {
      if (studio) {
        if (await studio.exportText(text))
          $('status').textContent = 'Transcript exported as plain text.';
      } else {
        const url = URL.createObjectURL(
          new Blob([text], { type: 'text/plain' }),
        );
        const link = document.createElement('a');
        link.href = url;
        link.download = 'meeting-sketch-demo.txt';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      }
    } catch (error) {
      notice(`Could not export the transcript: ${error.message}`);
    } finally {
      exporting = false;
      $('export').disabled =
        !transcript.length || !['finished', 'demo'].includes(phase);
    }
  };
  window.addEventListener('pagehide', () => {
    if (session) {
      session.unsubscribe?.();
      closeAudio(session);
      session = null;
    }
  });
  if (!studio) nextTurn();
  else render();
  if (studio)
    loadConfig().then(() => {
      phase = 'idle';
      render();
    });
})();
