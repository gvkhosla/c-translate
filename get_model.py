"""Download the default quantized Whisper weights, verifying before installation."""
import hashlib
import tempfile
import urllib.request
from pathlib import Path

NAME = 'ggml-large-v3-turbo-q5_0.bin'
SHA = '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2'
URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/' + NAME

if __name__ == '__main__':
    dest = Path(__file__).parent / 'models' / NAME
    dest.parent.mkdir(exist_ok=True)
    print('Fetching Whisper large-v3-turbo Q5 (~560 MiB)…', flush=True)
    with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
        part = Path(tmp.name)
    try:
        digest = hashlib.sha256()
        with urllib.request.urlopen(URL, timeout=90) as response, part.open('wb') as out:
            while block := response.read(1024 * 1024):
                out.write(block)
                digest.update(block)
        if digest.hexdigest() != SHA: raise SystemExit('Model checksum mismatch; not installed.')
        part.replace(dest)
        print('Ready:', dest)
    finally: part.unlink(missing_ok=True)
