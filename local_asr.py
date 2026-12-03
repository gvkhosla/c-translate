"""Offline whisper.cpp decoding of short, single-channel 16 kHz PCM segments."""
import subprocess
import tempfile
import threading
import wave
from pathlib import Path

RATE = 16000
LIMIT = RATE * 2 * 20
BUSY = threading.Lock()


def transcribe(model, pcm, language='en'):
    if not pcm or len(pcm) % 2 or len(pcm) > LIMIT:
        raise ValueError('Expected up to 20 seconds of mono PCM16.')
    with tempfile.TemporaryDirectory() as work:
        path = Path(work) / 'segment.wav'
        with wave.open(str(path), 'wb') as wav:
            wav.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
            wav.writeframes(pcm)
        run = subprocess.run(['whisper-cli', '-m', str(model), '-f', str(path), '-l', language,
                              '-nt', '-np', '-nf', '-otxt', '-of', str(path)], cwd=work,
                             capture_output=True, timeout=90)
        if run.returncode or not path.with_suffix('.wav.txt').exists():
            raise RuntimeError('Whisper could not decode this segment. Check your model file and whisper-cli version.')
        return path.with_suffix('.wav.txt').read_text(encoding='utf-8').strip()
