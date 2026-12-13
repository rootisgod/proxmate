"""Bounded, temporary ISO uploads. Only a confirmed media job can publish a file."""
from contextlib import contextmanager
from dataclasses import dataclass, field
import hashlib
import shutil
import tempfile
import threading
import time
import uuid
from typing import BinaryIO

from flask import jsonify, request

import iso_downloads
import operations
import vm_hardware

CHUNK = 4 * 1024**2


@dataclass
class Upload:
    server_id: str
    filename: str
    size: int
    expected: str | None
    file: BinaryIO = field(default_factory=lambda:tempfile.TemporaryFile('w+b'))
    ident: str = field(default_factory=lambda:uuid.uuid4().hex)
    offset: int = 0
    digest: object = field(default_factory=hashlib.sha256)
    seen: float = field(default_factory=time.monotonic)
    queued: bool = False

    def state(self):
        return dict(upload_id=self.ident, filename=self.filename, size=self.size, offset=self.offset,
                    chunk_size=CHUNK, sha256=self.digest.hexdigest() if self.offset==self.size else None)


class Uploads:
    def __init__(self):
        self.lock = threading.Lock()
        self.items = {}

    def reap(self):
        with self.lock:
            for item in list(self.items.values()):
                if not item.queued and time.monotonic()-item.seen>1800:
                    self.discard(item)

    def discard(self, item):
        self.items.pop(item.ident,None)
        item.file.close()

    def begin(self, data):
        name = operations.upload_iso_name(data.get('filename'))
        if len(name)>180 or not name[0].isalnum() or any(p in name.lower() for p in vm_hardware.GENERATED):
            raise ValueError('Choose a regular ISO filename beginning with a letter or digit.')
        size = data.get('size')
        if type(size) is not int or not 32774<=size<=iso_downloads.MAX_ISO:
            raise ValueError('Choose an ISO image up to 16 GiB.')
        expected = iso_downloads.checked_hash(data.get('sha256'))
        self.reap()
        with self.lock:
            if len(self.items)>=2:
                raise ValueError('Two uploads are pending. Finish one before adding another.')
            reserved = sum(i.size-i.offset for i in self.items.values())
            if shutil.disk_usage(tempfile.gettempdir()).free < size+reserved+iso_downloads.RESERVE:
                raise ValueError('Not enough temporary disk space on the dashboard for this ISO.')
            item = Upload(operations.connection_provider.current()['id'],name,size,expected)
            self.items[item.ident] = item
            return item.state()

    def get(self, ident, *, complete=False, queued=False):
        item = self.items.get(ident) if isinstance(ident,str) else None
        if (not item or item.server_id!=operations.connection_provider.current()['id'] or item.queued!=queued):
            raise ValueError('The upload expired or was already submitted. Check Activity before starting again.')
        if complete and item.offset!=item.size:
            raise ValueError('Finish uploading the ISO before reviewing it.')
        item.seen = time.monotonic()
        return item

    def append(self, ident, offset, data):
        if not data or len(data)>CHUNK:
            raise ValueError('Use a nonempty ISO chunk up to 4 MiB.')
        with self.lock:
            item = self.get(ident)
            if offset!=item.offset:
                if offset>=0 and offset+len(data)==item.offset:
                    item.file.seek(offset)
                    if item.file.read(len(data))==data:
                        return item.state()
                raise ValueError(f'Upload offset changed. Next byte is {item.offset}.')
            if offset+len(data)>item.size:
                raise ValueError('Chunk exceeds the reviewed file size.')
            try:
                if shutil.disk_usage(tempfile.gettempdir()).free<len(data)+iso_downloads.RESERVE:
                    raise ValueError('Insufficient temporary disk space.')
                item.file.seek(offset)
                item.file.write(data)
                item.digest.update(data)
                item.offset+=len(data)
                if offset<32774<=item.offset:
                    iso_downloads.check_header(item.file)
                if item.offset==item.size:
                    item.file.flush()
                    if item.expected and item.expected!=item.digest.hexdigest():
                        raise ValueError('SHA-256 mismatch. The upload was discarded.')
                return item.state()
            except Exception:
                self.discard(item)
                raise

    def review(self, ident):
        with self.lock:
            item = self.get(ident,complete=True)
            return dict(filename=item.filename,size=item.size,sha256=item.digest.hexdigest(),upload_id=item.ident,
                        supplied_sha256=bool(item.expected))

    def cancel(self, ident):
        with self.lock:
            self.discard(self.get(ident))

    @contextmanager
    def claim(self, ident):
        with self.lock:
            item = self.get(ident,complete=True)
            item.queued = True
            try:
                yield
            except Exception:
                item.queued = False
                raise

    @contextmanager
    def stream(self, plan):
        with self.lock:
            item = self.get(plan['upload_id'],complete=True,queued=True)
        try:
            if item.digest.hexdigest()!=plan['sha256'] or item.filename!=plan['filename'] or item.size!=plan['size']:
                raise ValueError('The uploaded file changed. Review it again.')
            item.file.seek(0)
            yield item.file
        finally:
            with self.lock:
                self.discard(item)


def register(app):
    uploads = Uploads()

    @app.post('/api/simple/media/uploads')
    def iso_upload():
        return jsonify(uploads.begin(request.get_json())),201

    @app.post('/api/simple/media/uploads/<ident>/chunk')
    def iso_chunk(ident):
        offset = request.headers.get('X-Upload-Offset','')
        if not offset.isdigit() or len(offset)>12:
            raise ValueError('Specify the next ISO byte in X-Upload-Offset.')
        return jsonify(uploads.append(ident,int(offset),request.get_data(cache=False)))

    @app.post('/api/simple/media/uploads/<ident>/cancel')
    def iso_abort(ident):
        uploads.cancel(ident)
        return jsonify(cancelled=True)

    return uploads
