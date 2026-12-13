"""Resolve only built-in distro release feeds. No operator-supplied outbound URLs."""
import contextlib
import hashlib
import re
import shutil
from urllib.parse import urljoin, urlsplit

import requests

from ubuntu_build import LTS_SERIES


CATALOG = {
    **{f'ubuntu-{series}':(f'Ubuntu Server {series} LTS','https://releases.ubuntu.com/'+series+'/SHA256SUMS',
                           rf'ubuntu-{re.escape(series)}(?:\.\d+)?-live-server-amd64\.iso')
       for series in reversed(LTS_SERIES)},
    'debian-netinst':('Debian 13 · Network installer','https://cdimage.debian.org/debian-cd/current/amd64/iso-cd/SHA256SUMS',
                      r'debian-13(?:\.\d+){0,2}-amd64-netinst\.iso'),
    'rocky-minimal':('Rocky Linux 10 · Minimal','https://download.rockylinux.org/pub/rocky/10/isos/x86_64/CHECKSUM',
                     r'Rocky-10(?:\.\d+)*(?:-\d{8}\.\d+)?-x86_64-minimal\.iso'),
    'virtio':('VirtIO Windows drivers · Stable','https://fedorapeople.org/groups/virt/virtio-win/direct-downloads/stable-virtio/',
              r'virtio-win-\d+\.\d+\.\d+\.iso'),
}

MAX_ISO = 16 * 1024**3
RESERVE = 512 * 1024**2
SERVER_EVAL = 'windows-server-2025-eval'
EVALUATION_PAGE = 'https://www.microsoft.com/en-us/evalcenter/evaluate-windows-server-2025'
EVALUATION_LINK = 'https://aka.ms/WinServ2025iso-enus'
EVALUATION_HOST = 'software-static.download.prss.microsoft.com'
EVALUATION_PATH = re.compile(r'/dbazure/[a-zA-Z0-9-]{36}/(26100\.\d+\.\d{6}-\d{4})\.[a-zA-Z0-9_.-]+_SERVER_EVAL_x64FRE_en-us\.iso')


def choices():
    return [dict(id=k,label=label,origin=urlsplit(url).hostname,published_sha256=k!='virtio')
            for k,(label,url,_) in CATALOG.items()] + [
        dict(id=SERVER_EVAL,label='Windows Server 2025 Evaluation · English (US)',origin='Microsoft',
             published_sha256=False,evaluation_page=EVALUATION_PAGE)]


def evaluation_image(url):
    parts = urlsplit(url)
    if parts.scheme=='https' and parts.netloc==EVALUATION_HOST and not parts.query and not parts.fragment:
        return EVALUATION_PATH.fullmatch(parts.path)


def resolve_evaluation(expected):
    # The public Evaluation Center alias leads straight to a versioned ISO.
    # Review headers only. Pin that exact image for the approved download.
    try:
        with requests.head(EVALUATION_LINK,allow_redirects=False,timeout=(8,15)) as alias:
            url = alias.headers.get('Location','')
            match = evaluation_image(url)
            if not alias.is_redirect or not match:
                raise ValueError('Microsoft changed its installer link. Download from the Evaluation Center and upload the ISO.')
        with requests.head(url,allow_redirects=False,timeout=(8,15)) as image:
            size = int(image.headers.get('Content-Length') or 0)
            if image.status_code!=200 or not 32774<=size<=MAX_ISO:
                raise ValueError('Could not verify the evaluation ISO size. Try the Microsoft download page.')
    except requests.RequestException:
        raise ValueError('Could not reach Microsoft. Retry later or upload your own ISO.') from None
    return dict(source=SERVER_EVAL,filename='Windows-Server-2025-Evaluation-en-US-'+match[1]+'.iso',
                url=url,size=size,sha256=expected,published_sha256=False,evaluation_page=EVALUATION_PAGE)


def checked_hash(value):
    if value in (None,''):
        return None
    if not isinstance(value,str) or not re.fullmatch(r'[a-fA-F0-9]{64}',value):
        raise ValueError('Enter the full SHA-256 value, 64 hexadecimal characters.')
    return value.lower()


@contextlib.contextmanager
def official(url):
    original = urlsplit(url)
    host = original.netloc
    if host not in {urlsplit(row[1]).netloc for row in CATALOG.values()} and not evaluation_image(url):
        raise ValueError('Unrecognized installer publisher.')
    try:
        for _ in range(4):
            parsed = urlsplit(url)
            # Permit only the same netinst path on Debian's Umeå mirrors.
            mirror = (host=='cdimage.debian.org' and original.path.endswith('.iso') and
                      parsed.path==original.path and re.fullmatch(r'[a-z0-9-]+\.ftp\.acc\.umu\.se',parsed.netloc))
            if parsed.scheme!='https' or (parsed.netloc!=host and not mirror) or parsed.username or parsed.fragment:
                raise ValueError('The publisher redirected away from its HTTPS site. Choose a local ISO instead.')
            with requests.get(url,stream=True,allow_redirects=False,timeout=(8,45),
                              headers={'Accept-Encoding':'identity'}) as response:
                if response.is_redirect:
                    if host==EVALUATION_HOST:
                        raise ValueError('The reviewed Microsoft image moved. Review a new download.')
                    url = urljoin(url,response.headers['Location'])
                    # The stable Fedora alias may emit an HTTP archive Location.
                    # Always request the archive on the original host over TLS.
                    redirect = urlsplit(url)
                    if (host=='fedorapeople.org' and redirect.netloc==host and redirect.scheme=='http' and
                            redirect.path.startswith('/groups/virt/virtio-win/direct-downloads/archive-virtio/')):
                        url = redirect._replace(scheme='https').geturl()
                    continue
                if response.status_code!=200:
                    raise ValueError(f'The publisher returned HTTP {response.status_code}. Retry later or upload a local ISO.')
                yield response,url
                return
        raise ValueError('Too many redirects from the publisher.')
    except requests.RequestException:
        raise ValueError('Could not contact the publisher over HTTPS. Retry later or upload a local ISO.') from None


def parse(source, content):
    pattern = CATALOG[source][2]
    candidates = {}
    if source=='virtio':
        for filename in re.findall(r'href="([^"]+\.iso)"',content):
            if re.fullmatch(pattern,filename):
                candidates[filename] = None
    else:
        for line in content.splitlines():
            gnu = re.fullmatch(r'([a-fA-F0-9]{64})\s+\*?([^/ ]+\.iso)',line.strip())
            bsd = re.fullmatch(r'SHA256 \(([^/ ]+\.iso)\) = ([a-fA-F0-9]{64})',line.strip())
            if not (gnu or bsd):
                continue
            filename,digest = (gnu[2],gnu[1]) if gnu else (bsd[1],bsd[2])
            if not re.fullmatch(pattern,filename):
                continue
            if filename in candidates and candidates[filename]!=digest.lower():
                raise ValueError('Conflicting publisher checksums. Review the release manually.')
            candidates[filename]=digest.lower()
    if not candidates:
        raise ValueError('No matching release in the publisher list. Retry later or upload your own ISO.')
    def release(filename):
        version = re.split(r'-(?:live-server|amd64|x86_64)',filename)[0]
        return tuple(map(int,re.findall(r'\d+',version)))
    filename = max(candidates,key=release)
    return filename,candidates[filename]


def resolve(source, expected=None):
    if source==SERVER_EVAL:
        return resolve_evaluation(expected)
    if not isinstance(source,str) or source not in CATALOG:
        raise ValueError('Choose a supported installer or VirtIO release.')
    with official(CATALOG[source][1]) as (response,base):
        content = bytearray()
        for chunk in response.iter_content(65536):
            content.extend(chunk)
            if len(content)>1024**2:
                raise ValueError('The publisher file list was unexpectedly large.')
    filename,digest = parse(source,content.decode('utf-8',errors='replace'))
    if digest and expected and digest!=expected:
        raise ValueError('The supplied SHA-256 does not match this release.')
    return dict(source=source, filename=filename, url=urljoin(base,filename),
                sha256=digest or expected, published_sha256=bool(digest))


def check_image(path):
    with path.open('rb') as stream:
        check_header(stream)


def check_header(stream):
    stream.seek(32769)
    if stream.read(5) not in (b'CD001',b'BEA01',b'NSR02',b'NSR03'):
        raise ValueError('The file does not have a recognized ISO or UDF volume header.')
    stream.seek(0)


def fetch(plan, destination, log):
    digest = hashlib.sha256()
    total = 0
    with official(plan['url']) as (response,_):
        size = int(response.headers.get('Content-Length') or 0)
        if size and not 32774<=size<=MAX_ISO:
            raise ValueError('The publisher returned an invalid image size.')
        free = shutil.disk_usage(destination.parent).free - RESERVE
        if size>free:
            raise ValueError('Not enough temporary space on the dashboard to download the ISO.')
        with destination.open('xb') as stream:
            for chunk in response.iter_content(1024**2):
                before = total
                total += len(chunk)
                if total>min(MAX_ISO,free):
                    raise ValueError('The download is too large for the dashboard.')
                if before//(64*1024**2)!=total//(64*1024**2):
                    if shutil.disk_usage(destination.parent).free<RESERVE:
                        raise ValueError('The dashboard is low on temporary space.')
                    log(f'Downloaded {total//1024**2} MiB'+(f' of {size//1024**2} MiB.' if size else '.'))
                stream.write(chunk)
                digest.update(chunk)
    if (size and size!=total) or (plan.get('size') and total!=plan['size']):
        raise ValueError('Incomplete download. No media was published.')
    check_image(destination)
    actual = digest.hexdigest()
    if plan['sha256'] and actual!=plan['sha256']:
        raise ValueError('SHA-256 mismatch. The download was discarded before upload.')
    log('SHA-256 '+actual+(' · verified' if plan['sha256'] else ' · calculated only'))
