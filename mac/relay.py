"""One locally configured TV, one command, no sockets or login item."""
import fcntl
import os
from pathlib import Path
import re
import secrets
import signal
import subprocess
import sys
import time

def read_file(folder, name):
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    except FileNotFoundError:
        return ''
    try:
        return os.read(fd, 256).decode('ascii', 'ignore').strip()
    finally:
        os.close(fd)

def write_file(folder, name, text):
    tmp = secrets.token_hex(16)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=folder)
    with os.fdopen(fd, 'w') as f:
        f.write(text)
    os.replace(tmp, name, src_dir_fd=folder, dst_dir_fd=folder)

def start(app, local):
    log = local / 'wake.txt'
    if log.exists() and time.time() - log.stat().st_mtime < 18:
        return False
    before = time.time()
    result = subprocess.run(['/usr/bin/open', '-n', str(app), '--args', 'wake'], timeout=3)
    if result.returncode:
        return False
    while time.time()-before < 3.8:
        if log.exists() and log.stat().st_mtime >= before:
            if any(line.endswith(' advertising') for line in log.read_text().splitlines()):
                return True
        time.sleep(0.1)
    return False

def validate(text, session):
    values = text.split()
    if len(values) != 4 or values[0] != session or values[3] != 'wake':
        return None
    if not re.fullmatch('[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}', values[1]):
        return None
    if not re.fullmatch('[0-9]{13}', values[2]) or not -1000 <= time.time()*1000-int(values[2]) <= 3500:
        return None
    return values[1]

def main():
    os.umask(0o077)
    home, tv_id, app = sys.argv[1:]
    if not re.fullmatch('[a-zA-Z0-9_-]{1,40}', tv_id):
        raise ValueError('Invalid TV id')
    app = Path(app).resolve(strict=True)
    local = app.parent / 'tv-wake-local'
    if not (local / 'television.json').is_file() or (local / 'stop').exists():
        raise RuntimeError('Missing or paused local profile')
    path = Path(home).resolve(strict=True) / ('.mitv-wake-' + tv_id)
    path.mkdir(mode=0o700, exist_ok=True)
    folder = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY)
    lock = os.open('lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600, dir_fd=folder)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    session = secrets.token_hex(16)
    def stop(*_):
        raise SystemExit
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    write_file(folder, 'ready', session)
    print('Mac wake relay ready', flush=True)
    try:
        previous = None
        while True:
            time.sleep(0.35)
            text = read_file(folder, 'request')
            if not text or text == previous:
                continue
            previous = text
            nonce = validate(text, session)
            if not nonce:
                continue
            try:
                ok = start(app, local)
            except (OSError, subprocess.SubprocessError):
                ok = False
            result = 'started' if ok else 'failed'
            write_file(folder, 'ack', nonce+' '+result)
            print('Bluetooth wake '+result, flush=True)
    finally:
        os.unlink('ready', dir_fd=folder)
        os.close(lock)
        os.close(folder)

if __name__ == '__main__':
    main()
