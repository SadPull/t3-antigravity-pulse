#!/usr/bin/env python3
"""Self-contained updater for T3 Code Antigravity Pulse (GitHub Releases).

Fetches releases from the configured GitHub repository (default:
`SadPull/t3-antigravity-pulse`), verifies exact archive identity and SHA-256
digest, stages safely, backs up the installed plugin, performs an atomic
file-by-file swap with journaled rollback, and preserves all user preferences
and usage statistics.
"""

from __future__ import annotations

import argparse
from contextlib import contextmanager
import hashlib
import html
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import socket
import ssl
import stat
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile

sys.dont_write_bytecode = True

DEFAULT_REPO = 'SadPull/t3-antigravity-pulse'
ASSET_PREFIX = 't3-antigravity-pulse'
ARCHIVE_ROOT = 't3-antigravity-pulse'
RUNTIME = ('assets', 'compat', 'sidecars', 'skills', 't3', 'plugin.json', 'upstream-sync.json')
RUNTIME_DIRS = ('assets', 'compat', 'sidecars', 'skills', 't3')
RUNTIME_FILES = ('plugin.json', 'upstream-sync.json')
PRIVATE = {'data', 'history-v1', 'usage-v1', 'sdk', '__pycache__'}
REQUIRED = (
    'plugin.json',
    'compat/inline-widget.cjs',
    'compat/runtime-ui.mjs',
    'compat/i18n.cjs',
    'compat/theme.cjs',
    'compat/preferences.mjs',
    'sidecars/panel/metrics.mjs',
    'sidecars/panel/usage.mjs',
    'assets/logo.svg',
    't3/t3-pulse-runtime.mjs',
    't3/antigravity-quota-bridge.pyw',
    't3/t3-update-worker.py',
)
MAX_ZIP = 64 * 1024 * 1024
MAX_EXPANDED = 256 * 1024 * 1024
CHECK_BUDGET = 60
API_BUDGET = 12
SOCKET_TIMEOUT = 10
NETWORK_DETAILS = frozenset({'timeout', 'dns', 'certificate', 'proxy', 'http', 'connection'})
LOCATION_DETAILS = frozenset({'install-location', 'non-native-location', 'linked-location'})
REPO_RE = re.compile(r'^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$')
VERSION_RE = re.compile(
    r'^(?P<maj>0|[1-9]\d{0,5})\.(?P<min>0|[1-9]\d{0,5})\.(?P<pat>0|[1-9]\d{0,5})(?:-t3\.(?P<rev>[1-9]\d{0,4}))?$'
)

_REPARSE_ATTR = getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0x400)
_REPARSE_NAME_SURROGATE = 0x20000000
_LINK_REPARSE_TAGS = frozenset((
    getattr(stat, 'IO_REPARSE_TAG_SYMLINK', 0xA000000C),
    getattr(stat, 'IO_REPARSE_TAG_MOUNT_POINT', 0xA0000003),
))


class RollbackError(RuntimeError):
    pass


class LocationError(ValueError):
    def __init__(self, message: str, detail: str = 'install-location') -> None:
        self.detail = detail if detail in LOCATION_DETAILS else 'install-location'
        super().__init__(message)


class NetworkError(urllib.error.URLError):
    def __init__(self, detail: str, status: int | None = None) -> None:
        self.detail = detail if detail in NETWORK_DETAILS else 'connection'
        self.status = status if type(status) is int and 100 <= status <= 599 else None
        super().__init__(self.detail)


def linked(path: Path) -> bool:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    if stat.S_ISLNK(info.st_mode):
        return True
    attrs = getattr(info, 'st_file_attributes', 0)
    if not (attrs & _REPARSE_ATTR):
        return False
    tag = getattr(info, 'st_reparse_tag', 0)
    if not tag:
        return True
    return bool(tag & _REPARSE_NAME_SURROGATE) or tag in _LINK_REPARSE_TAGS


@contextmanager
def lifecycle_lock(target: Path):
    lock_path = Path(target).parent / '.t3-antigravity-pulse-update.lock'
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    if linked(lock_path):
        raise LocationError('Linked lifecycle lock is unsupported', 'linked-location')
    flags = os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0)
    handle = os.open(lock_path, flags, 0o600)
    acquired = False
    try:
        if os.fstat(handle).st_size == 0:
            os.write(handle, b'0')
        os.lseek(handle, 0, os.SEEK_SET)
        try:
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(handle, msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise FileExistsError('Another update operation is running') from error
        acquired = True
        yield
    finally:
        if acquired:
            os.lseek(handle, 0, os.SEEK_SET)
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(handle, msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_UN)
        os.close(handle)


def parse_version(value: str) -> tuple[int, int, int, int]:
    if not isinstance(value, str):
        raise ValueError('Invalid version string')
    m = VERSION_RE.fullmatch(value.strip())
    if not m:
        raise ValueError(f'Invalid version format: {value!r}')
    return (
        int(m.group('maj')),
        int(m.group('min')),
        int(m.group('pat')),
        int(m.group('rev') or 0),
    )


def validate_repo(repo: str) -> str:
    if not isinstance(repo, str) or not REPO_RE.fullmatch(repo.strip()):
        raise ValueError('Invalid GitHub repository slug')
    return repo.strip()


def canonical_directory(path: Path) -> Path:
    path = Path(path)
    try:
        if linked(path):
            raise LocationError('Linked operation directory is unsupported', 'linked-location')
        resolved = path.resolve(strict=True)
        if not resolved.is_dir():
            raise LocationError('Operation directory is missing', 'install-location')
        return resolved
    except (FileNotFoundError, NotADirectoryError, RuntimeError) as error:
        raise LocationError('Operation directory is unavailable', 'install-location') from error


class DirectoryAnchor:
    def __init__(self, path: Path) -> None:
        self.path = canonical_directory(path)
        self.identity = self._identity(self.path)
        self.parent_identity = self._identity(self.path.parent)

    @staticmethod
    def _identity(path: Path) -> tuple[int, int]:
        info = path.stat()
        return (info.st_dev, info.st_ino)

    def check(self) -> None:
        try:
            if (
                canonical_directory(self.path) != self.path
                or self._identity(self.path) != self.identity
                or self._identity(self.path.parent) != self.parent_identity
            ):
                raise LocationError('Operation directory changed', 'install-location')
        except (FileNotFoundError, NotADirectoryError) as error:
            raise LocationError('Operation directory changed', 'install-location') from error

    def record(self) -> dict[str, object]:
        return {
            'path': str(self.path),
            'identity': list(self.identity),
            'parentIdentity': list(self.parent_identity),
        }


def _containment_relation(candidate: Path, root: Path) -> str | None:
    cand_norm = Path(os.path.normcase(str(Path(candidate))))
    root_norm = Path(os.path.normcase(str(Path(root))))
    if cand_norm == root_norm:
        return 'equal'
    if cand_norm.is_relative_to(root_norm):
        return 'descendant'
    try:
        root_stat = Path(root).stat()
    except OSError:
        return None
    try:
        if os.path.samestat(Path(candidate).stat(), root_stat):
            return 'equal'
    except OSError:
        pass
    for ancestor in Path(candidate).parents:
        try:
            if os.path.samestat(ancestor.stat(), root_stat):
                return 'descendant'
        except OSError:
            continue
    return None


def overlaps(first: Path, second: Path) -> bool:
    return _containment_relation(first, second) is not None or _containment_relation(second, first) is not None


def _same_directory(first: Path | str, second: Path | str) -> bool:
    if Path(first) == Path(second):
        return True
    try:
        return os.path.samestat(Path(first).stat(), Path(second).stat())
    except OSError:
        return False


def transaction_roots(target: Path, working: Path) -> tuple[DirectoryAnchor, DirectoryAnchor]:
    target_anchor, working_anchor = DirectoryAnchor(target), DirectoryAnchor(working)
    if working_anchor.path.parent != target_anchor.path.parent or overlaps(working_anchor.path, target_anchor.path):
        raise LocationError('Transaction must be beside the installed plugin', 'install-location')
    return target_anchor, working_anchor


def reject_links(path: Path) -> None:
    if linked(path):
        raise LocationError('Linked runtime path is unsupported', 'linked-location')
    if path.is_dir():
        for p in path.rglob('*'):
            if linked(p):
                raise LocationError('Linked runtime path is unsupported', 'linked-location')


def validate_location(target: Path) -> Path:
    target = Path(target)
    if linked(target):
        raise LocationError('Linked plugin root is unsupported', 'linked-location')
    resolved = canonical_directory(target)
    if (resolved / '.git').exists():
        raise LocationError('Cannot update inside a git checkout', 'install-location')
    # Never touch Antigravity Desktop's official plugin directory.
    ag_official = (Path.home() / '.gemini' / 'config' / 'plugins' / 'antigravity-pulse')
    if ag_official.exists() and _same_directory(resolved, ag_official):
        raise LocationError('Target is the native Antigravity Desktop plugin directory', 'non-native-location')
    return resolved


def validate_target(target: Path) -> tuple[str, str]:
    target = validate_location(target)
    manifest_file = target / 'plugin.json'
    if not manifest_file.is_file():
        raise LocationError('plugin.json missing from target', 'install-location')
    manifest = json.loads(manifest_file.read_text(encoding='utf-8-sig'))
    if manifest.get('name') != 'antigravity-pulse' or manifest.get('t3Edition') is not True:
        raise ValueError('Target is not a T3 Code Antigravity Pulse installation')
    ver = str(manifest.get('version', '')).strip()
    parse_version(ver)
    repo = validate_repo(str(manifest.get('updateRepo') or DEFAULT_REPO))
    for name in RUNTIME:
        reject_links(target / name)
    return ver, repo


def network_failure(error: BaseException) -> str | None:
    details: set[str] = set()
    pending: list[BaseException | None] = [error]
    seen: set[int] = set()
    while pending:
        item = pending.pop()
        if not isinstance(item, BaseException) or id(item) in seen:
            continue
        seen.add(id(item))
        if isinstance(item, NetworkError):
            details.add(item.detail)
        elif isinstance(item, ssl.SSLCertVerificationError):
            details.add('certificate')
        elif isinstance(item, (TimeoutError, socket.timeout)):
            details.add('timeout')
        elif isinstance(item, socket.gaierror):
            details.add('dns')
        elif isinstance(item, urllib.error.HTTPError):
            details.add('proxy' if item.code == 407 else 'http')
        elif isinstance(item, (urllib.error.URLError, ConnectionError, ssl.SSLError, EOFError)):
            details.add('connection')
        reason = getattr(item, 'reason', None)
        if isinstance(item, OSError) and 'Tunnel connection failed:' in str(item):
            details.add('proxy')
        if isinstance(reason, BaseException):
            pending.append(reason)
        pending.extend((item.__cause__, item.__context__))
    return next((d for d in ('certificate', 'proxy', 'dns', 'timeout', 'http', 'connection') if d in details), None)


def _read_gitconfig_proxies() -> dict[str, str]:
    proxies: dict[str, str] = {}
    cfg = Path.home() / '.gitconfig'
    if not cfg.is_file():
        return proxies
    try:
        section = ''
        for raw_line in cfg.read_text(encoding='utf-8', errors='ignore').splitlines():
            line = raw_line.strip()
            if not line or line.startswith(('#', ';')):
                continue
            if line.startswith('[') and line.endswith(']'):
                section = line[1:-1].strip().lower()
                continue
            if section in ('http', 'https') and '=' in line:
                key, val = line.split('=', 1)
                if key.strip().lower() == 'proxy':
                    val = val.strip().strip('"').strip("'")
                    if val and re.match(r'^https?://', val, re.I):
                        proxies[section] = val
    except OSError:
        pass
    if 'https' not in proxies and 'http' in proxies:
        proxies['https'] = proxies['http']
    return proxies


def update_proxies() -> dict[str, str]:
    if os.name == 'nt':
        proxies = dict(urllib.request.getproxies_registry())
    elif sys.platform == 'darwin' and hasattr(urllib.request, 'getproxies_macosx_sysconf'):
        proxies = dict(urllib.request.getproxies_macosx_sysconf())
    else:
        proxies = {}
    environment = urllib.request.getproxies_environment()
    declared = {name[:-6].lower() for name in os.environ if name.lower().endswith('_proxy')}
    if 'REQUEST_METHOD' in os.environ and not any(name == 'http_proxy' for name in os.environ):
        declared.discard('http')
    for scheme in declared:
        proxies.pop(scheme, None)
    proxies.update(environment)
    if 'https' not in proxies and 'https' not in declared:
        git_proxies = _read_gitconfig_proxies()
        for scheme, val in git_proxies.items():
            if scheme not in proxies and scheme not in declared:
                proxies[scheme] = val
    return proxies


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args):
        return None


def fetch(
    url: str,
    limit: int,
    destination: Path | None = None,
    metadata: bool = False,
    method: str = 'GET',
    progress=None,
    deadline: float | None = None,
):
    try:
        return _fetch(url, limit, destination, metadata, method, progress, deadline)
    except Exception as error:
        detail = network_failure(error)
        if detail is None:
            raise
        raise NetworkError(detail, getattr(error, 'code', None)) from error


def _fetch(
    url: str,
    limit: int,
    destination: Path | None,
    metadata: bool,
    method: str,
    progress,
    deadline: float | None,
):
    destination_anchor = DirectoryAnchor(destination.parent) if destination else None
    if destination_anchor and destination is not None:
        destination = destination_anchor.path / destination.name
    proxies = update_proxies()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler(proxies), NoRedirect())
    deadline = min(deadline, time.monotonic() + 90) if deadline is not None else time.monotonic() + 90

    def remaining_timeout() -> float:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError('Update request timed out')
        return min(SOCKET_TIMEOUT, remaining)

    compatibility = False

    def open_verified(request):
        nonlocal opener, compatibility
        try:
            return opener.open(request, timeout=remaining_timeout())
        except urllib.error.URLError as error:
            reason = error.reason
            retryable = isinstance(reason, (ssl.SSLError, EOFError, ConnectionResetError, FileNotFoundError))
            if (
                compatibility
                or isinstance(error, urllib.error.HTTPError)
                or isinstance(reason, ssl.SSLCertVerificationError)
                or not retryable
            ):
                raise
            context = ssl.create_default_context()
            context.maximum_version = ssl.TLSVersion.TLSv1_2
            opener = urllib.request.build_opener(
                urllib.request.ProxyHandler(proxies),
                NoRedirect(),
                urllib.request.HTTPSHandler(context=context),
            )
            compatibility = True
            return opener.open(request, timeout=remaining_timeout())

    allowed = {
        'api.github.com',
        'github.com',
        'release-assets.githubusercontent.com',
        'objects.githubusercontent.com',
        'github-releases.githubusercontent.com',
    }
    for _ in range(5):
        parsed = urllib.parse.urlsplit(url)
        if (
            parsed.scheme != 'https'
            or parsed.hostname not in allowed
            or parsed.username
            or parsed.password
            or parsed.port not in (None, 443)
        ):
            raise ValueError('Untrusted update URL')
        req = urllib.request.Request(
            url,
            headers={
                'User-Agent': 'T3-Antigravity-Pulse-Updater',
                'Accept': 'application/vnd.github+json',
            },
            method=method,
        )
        try:
            response = open_verified(req)
        except urllib.error.HTTPError as error:
            if error.code in (301, 302, 303, 307, 308) and error.headers.get('Location'):
                url = urllib.parse.urljoin(url, error.headers['Location'])
                continue
            raise
        with response:
            total = 0
            reported_at = time.monotonic()
            chunks: list[bytes] = []
            if destination_anchor and destination is not None:
                destination_anchor.check()
                if linked(destination):
                    raise LocationError('Linked download destination is unsupported', 'linked-location')
            handle = destination.open('wb') if destination else None
            try:
                while True:
                    timeout = remaining_timeout()
                    sock = getattr(getattr(getattr(response, 'fp', None), 'raw', None), '_sock', None)
                    if sock is not None:
                        sock.settimeout(timeout)
                    read = getattr(response, 'read1', response.read)
                    chunk = read(65536)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > limit:
                        raise ValueError('Update response exceeds budget')
                    if handle:
                        handle.write(chunk)
                    else:
                        chunks.append(chunk)
                    if progress and time.monotonic() - reported_at >= 0.15:
                        try:
                            progress(total)
                        except Exception:
                            pass
                        reported_at = time.monotonic()
            finally:
                if handle:
                    handle.close()
            data = total if destination else b''.join(chunks)
            if progress:
                try:
                    progress(total)
                except Exception:
                    pass
            return (data, url, response.headers.get('Content-Length')) if metadata else data
    raise ValueError('Too many update redirects')


def public_release(repo: str, current: str, deadline: float | None = None) -> dict[str, object]:
    _, final, _ = fetch(f'https://github.com/{repo}/releases/latest', 1048576, metadata=True, deadline=deadline)
    parsed = urllib.parse.urlsplit(final)
    prefix = f'/{repo}/releases/tag/v'
    if parsed.hostname != 'github.com' or not parsed.path.startswith(prefix) or parsed.query:
        raise ValueError('Unexpected public release page')
    latest = parsed.path[len(prefix):]
    parse_version(latest)
    release: dict[str, object] = {'tag_name': 'v' + latest, 'assets': []}
    if parse_version(latest) <= parse_version(current):
        return release
    content = html.unescape(
        fetch(f'https://github.com/{repo}/releases/expanded_assets/v{latest}', 1048576, deadline=deadline).decode('utf-8')
    )
    name = f'{ASSET_PREFIX}-{latest}.zip'
    base = f'https://github.com/{repo}/releases/download/v{latest}/'
    assets = []
    for filename in (name, name + '.sha256'):
        path = f'/{repo}/releases/download/v{latest}/{filename}'
        if f'href="{path}"' not in content and f'href="{base + filename}"' not in content:
            raise ValueError('Missing exact public release asset')
        _, _, length = fetch(base + filename, 0, metadata=True, method='HEAD', deadline=deadline)
        assets.append({
            'name': filename,
            'browser_download_url': base + filename,
            'size': int(length) if length and length.isdigit() else None,
        })
    release['assets'] = assets
    return release


def latest_release(repo: str, current: str) -> dict[str, object]:
    deadline = time.monotonic() + CHECK_BUDGET
    initial_error: BaseException | None = None
    try:
        return json.loads(
            fetch(
                f'https://api.github.com/repos/{repo}/releases/latest',
                262144,
                deadline=min(deadline, time.monotonic() + API_BUDGET),
            )
        )
    except (urllib.error.HTTPError, NetworkError) as error:
        status = error.code if isinstance(error, urllib.error.HTTPError) else error.status
        if status is not None and status not in (403, 429):
            raise
        initial_error = error
    except (urllib.error.URLError, TimeoutError) as error:
        initial_error = error
    try:
        return public_release(repo, current, deadline=deadline)
    except Exception as error:
        if initial_error is not None and network_failure(initial_error) == 'certificate' and network_failure(error):
            raise NetworkError('certificate') from error
        raise


def release_plan(release: dict[str, object], current: str, repo: str) -> dict[str, object]:
    parse_version(current)
    repo = validate_repo(repo)
    tag = release.get('tag_name', '')
    if not isinstance(tag, str) or not tag.startswith('v') or release.get('draft') or release.get('prerelease'):
        raise ValueError('Not a stable public release')
    latest = tag[1:]
    newer = parse_version(latest) > parse_version(current)
    result: dict[str, object] = {
        'currentVersion': current,
        'latestVersion': latest,
        'host': 'app',
        'repo': repo,
        'hasUpdate': newer,
    }
    if not newer:
        return result
    name = f'{ASSET_PREFIX}-{latest}.zip'
    assets = release.get('assets', [])
    if not isinstance(assets, list):
        raise ValueError('Invalid release asset list')
    matched = [a for a in assets if isinstance(a, dict) and a.get('name') == name]
    hashes = [a for a in assets if isinstance(a, dict) and a.get('name') == name + '.sha256']
    if len(matched) != 1 or len(hashes) != 1:
        raise ValueError('Exact T3 Pulse archive and checksum are required')
    base = f'https://github.com/{repo}/releases/download/{tag}/'
    if (
        matched[0].get('browser_download_url') != base + name
        or hashes[0].get('browser_download_url') != base + name + '.sha256'
    ):
        raise ValueError('Asset identity mismatch')
    size = matched[0].get('size')
    if type(size) is not int or not 0 < size <= MAX_ZIP:
        raise ValueError('Invalid archive size')
    notes = release.get('body') or ''
    if not isinstance(notes, str):
        notes = ''
    result.update(
        name=name,
        url=base + name,
        checksumUrl=base + name + '.sha256',
        size=size,
        notes=re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f\u202a-\u202e\u2066-\u2069]', '', notes)[:1800],
    )
    return result


def checksum(text: str, name: str) -> str:
    matches = []
    for line in text.splitlines():
        parts = line.strip().split()
        if len(parts) == 1 and re.fullmatch(r'[a-fA-F0-9]{64}', parts[0]):
            matches.append(parts[0].lower())
        elif len(parts) == 2 and parts[1].lstrip('*') == name and re.fullmatch(r'[a-fA-F0-9]{64}', parts[0]):
            matches.append(parts[0].lower())
    if len(matches) != 1:
        raise ValueError('Missing or ambiguous archive checksum')
    return matches[0]


def digest(file: Path) -> str:
    result = hashlib.sha256()
    with file.open('rb') as handle:
        for chunk in iter(lambda: handle.read(65536), b''):
            result.update(chunk)
    return result.hexdigest()


def file_inventory(value: object) -> list[str]:
    if not isinstance(value, list) or len(value) > 8192:
        raise ValueError('Invalid update file inventory')
    checked: list[str] = []
    seen: set[str] = set()
    reserved = {'CON', 'PRN', 'AUX', 'NUL'} | {f'{p}{i}' for p in ('COM', 'LPT') for i in range(1, 10)}
    for name in value:
        if not isinstance(name, str) or len(name) > 4096:
            raise ValueError('Invalid update file path')
        parts = PurePosixPath(name).parts
        if (
            not parts
            or PurePosixPath(name).as_posix() != name
            or name.startswith('/')
            or '\\' in name
            or ':' in name
            or any(
                p in ('.', '..')
                or p.lower() in PRIVATE
                or p.rstrip(' .') != p
                or p.split('.')[0].upper() in reserved
                or re.search(r'[\x00-\x1f<>"|?*]', p)
                for p in parts
            )
            or not (name in RUNTIME_FILES or (len(parts) > 1 and parts[0] in RUNTIME_DIRS))
        ):
            raise ValueError(f'Invalid update file path: {name}')
        key = name.casefold()
        if key in seen:
            raise ValueError('Duplicate update file path')
        seen.add(key)
        checked.append(name)
    return checked


def public_files(root: Path, names: tuple[str, ...] = RUNTIME) -> list[str]:
    result: list[str] = []
    for name in names:
        path = root / name
        if path.is_file():
            result.append(name)
        elif path.is_dir():
            for directory, dirs, files in os.walk(path):
                dirs[:] = [d for d in dirs if d.lower() not in PRIVATE]
                for filename in files:
                    if filename.lower() not in PRIVATE:
                        result.append((Path(directory) / filename).relative_to(root).as_posix())
                        if len(result) > 8192:
                            raise ValueError('Update file inventory exceeds budget')
    return file_inventory(sorted(result))


def check_file_targets(target: Path, paths: list[str]) -> None:
    for name in paths:
        path = target / name
        if linked(path):
            raise LocationError('Linked runtime file is unsupported', 'linked-location')
        if path.exists() and not path.is_file():
            raise ValueError('Runtime file layout changed')
        parent = path.parent
        while parent != target:
            if linked(parent):
                raise LocationError('Linked runtime directory is unsupported', 'linked-location')
            if parent.exists() and not parent.is_dir():
                raise ValueError('Runtime directory layout changed')
            parent = parent.parent


def stage_archive(archive: Path, stage: Path, expected_version: str) -> None:
    parent_anchor = DirectoryAnchor(stage.parent)
    if linked(stage):
        raise LocationError('Linked stage is unsupported', 'linked-location')
    stage = parent_anchor.path / stage.name
    stage.mkdir(parents=True, exist_ok=False)
    stage_anchor = DirectoryAnchor(stage)
    with zipfile.ZipFile(archive) as bundle:
        entries = bundle.infolist()
        if len(entries) > 8192 or sum(e.file_size for e in entries) > MAX_EXPANDED:
            raise ValueError('Expanded archive exceeds budget')
        seen: set[str] = set()
        reserved = {'CON', 'PRN', 'AUX', 'NUL'} | {f'{p}{i}' for p in ('COM', 'LPT') for i in range(1, 10)}
        for entry in entries:
            name = entry.orig_filename
            parts = PurePosixPath(name).parts
            invalid_part = any(
                p.rstrip(' .') != p or p.split('.')[0].upper() in reserved or re.search(r'[\x00-\x1f<>"|?*]', p)
                for p in parts
            )
            if '\\' in name or ':' in name or '\x00' in name or not parts or name.startswith('/') or '..' in parts or invalid_part:
                raise ValueError('Unsafe archive path')
            key = '/'.join(parts).casefold()
            if key in seen:
                raise ValueError('Duplicate archive path')
            seen.add(key)
            mode = entry.external_attr >> 16
            if stat.S_ISLNK(mode) or stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR):
                raise ValueError('Unsupported archive entry')
            if parts[0] != ARCHIVE_ROOT:
                raise ValueError('Unexpected archive root')
            relative = parts[1:]
            if not relative or relative[0] not in RUNTIME or entry.is_dir():
                continue
            if any(part.lower() in PRIVATE for part in relative):
                raise ValueError('Package must not contain private runtime data')
            target = stage.joinpath(*relative)
            parent_anchor.check()
            stage_anchor.check()
            if not target.resolve().is_relative_to(stage.resolve()):
                raise ValueError('Archive path escaped staging')
            target.parent.mkdir(parents=True, exist_ok=True)
            check_file_targets(stage, [PurePosixPath(*relative).as_posix()])
            with bundle.open(entry) as incoming, target.open('wb') as outgoing:
                shutil.copyfileobj(incoming, outgoing, length=65536)
    manifest = json.loads((stage / 'plugin.json').read_text(encoding='utf-8-sig'))
    if (
        manifest.get('name') != 'antigravity-pulse'
        or manifest.get('t3Edition') is not True
        or manifest.get('version') != expected_version
    ):
        raise ValueError('Package manifest mismatch')
    if not all((stage / req).is_file() for req in REQUIRED):
        raise ValueError('Incomplete T3 Pulse runtime package')


def write_journal(working: Path, value: dict[str, object]) -> None:
    temporary = working / 'journal.tmp'
    with temporary.open('w', encoding='utf-8') as handle:
        json.dump(value, handle)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, working / 'journal.json')


def restore_files(working: Path, target: Path, backup: Path, original: list[str], new_files: list[str], guard=lambda: None) -> None:
    for name in RUNTIME:
        reject_links(target / name)
    old_files = public_files(backup, tuple(original))
    check_file_targets(target, [*old_files, *new_files])
    for name in old_files:
        guard()
        source, destination = backup / name, target / name
        check_file_targets(target, [name])
        destination.parent.mkdir(parents=True, exist_ok=True)
        temporary = working / 'restore-file'
        shutil.copy2(source, temporary)
        guard()
        check_file_targets(target, [name])
        os.replace(temporary, destination)
    old_keys = {name.casefold() for name in old_files}
    for name in new_files:
        if name.casefold() in old_keys:
            continue
        path = target / name
        if path.exists():
            guard()
            check_file_targets(target, [name])
            path.unlink()


def recover_transaction(working: Path, target: Path) -> bool:
    if linked(working):
        raise LocationError('Linked recovery transaction is unsupported', 'linked-location')
    if not working.exists():
        return False
    target_anchor, working_anchor = transaction_roots(target, working)
    target, working = target_anchor.path, working_anchor.path

    def guard() -> None:
        target_anchor.check()
        working_anchor.check()

    reject_links(working)
    journal = working / 'journal.json'
    if not journal.exists():
        guard()
        shutil.rmtree(working)
        return False
    try:
        value = json.loads(journal.read_text(encoding='utf-8'))
        if value.get('schema') != 1 or value.get('phase') not in ('installing', 'committed', 'restored'):
            raise ValueError('Invalid recovery journal')
        original = value.get('original')
        if not isinstance(original, list) or len(original) != len(set(original)) or any(n not in RUNTIME for n in original):
            raise ValueError('Invalid recovery inventory')
        parse_version(value['current'])
        parse_version(value['expected'])
        new_files = file_inventory(value.get('newFiles', []))
        if value['phase'] in ('committed', 'restored'):
            guard()
            try:
                shutil.rmtree(working)
            except OSError:
                pass
            return False
        backup = working / 'recovery-backup'
        for name in original:
            if not (backup / name).exists():
                raise ValueError('Recovery backup is incomplete')
        if json.loads((backup / 'plugin.json').read_text(encoding='utf-8-sig')).get('version') != value['current']:
            raise ValueError('Recovery backup version mismatch')
        restore_files(working, target, backup, original, new_files, guard=guard)
        if json.loads((target / 'plugin.json').read_text(encoding='utf-8-sig')).get('version') != value['current']:
            raise ValueError('Recovered version mismatch')
        guard()
        write_journal(working, {**value, 'phase': 'restored'})
    except Exception as error:
        raise RollbackError('Recovery requires the saved backup') from error
    try:
        shutil.rmtree(working)
    except OSError:
        pass
    return True


def install_staged(
    stage: Path,
    target: Path,
    backup: Path,
    current: str,
    expected: str,
    fault=None,
    progress=None,
) -> None:
    def report(phase: str) -> None:
        if progress:
            try:
                progress({'phase': phase})
            except Exception:
                pass

    target_anchor, working_anchor = transaction_roots(target, stage.parent)
    target, working = target_anchor.path, working_anchor.path
    stage_anchor = DirectoryAnchor(stage)
    stage = stage_anchor.path
    if stage.parent != working:
        raise LocationError('Stage must belong to this transaction', 'install-location')
    if linked(backup):
        raise LocationError('Linked backup directory is unsupported', 'linked-location')
    backup = backup.resolve()
    if overlaps(backup, target) or overlaps(backup, working):
        raise LocationError('Backup overlaps installation or transaction', 'install-location')
    backup.parent.mkdir(parents=True, exist_ok=True)
    backup_parent = DirectoryAnchor(backup.parent)
    backup = backup_parent.path / backup.name

    def guard() -> None:
        target_anchor.check()
        working_anchor.check()
        backup_parent.check()

    for name in RUNTIME:
        reject_links(target / name)
    reject_links(stage)
    if json.loads((target / 'plugin.json').read_text(encoding='utf-8-sig'))['version'] != current or parse_version(expected) <= parse_version(current):
        raise ValueError('Installed version changed or update would downgrade')
    new_files = public_files(stage)
    old_files = public_files(target)
    check_file_targets(target, new_files)
    report('backup')
    guard()
    stage_anchor.check()
    backup.mkdir(parents=True, exist_ok=False)
    backup_anchor = DirectoryAnchor(backup)
    for name in RUNTIME:
        guard()
        backup_anchor.check()
        reject_links(target / name)
        old = target / name
        if old.is_dir():
            shutil.copytree(old, backup / name, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
        elif old.is_file():
            shutil.copy2(old, backup / name)
    guard()
    backup_anchor.check()
    shutil.copytree(backup, working / 'recovery-backup')

    journal = {
        'schema': 1,
        'current': current,
        'expected': expected,
        'original': [name for name in RUNTIME if (target / name).exists()],
        'strategy': 'files',
        'newFiles': new_files,
        'phase': 'installing',
        'target': target_anchor.record(),
    }
    write_journal(working, journal)
    try:
        report('install')
        new_keys = {item.casefold() for item in new_files}
        for name in RUNTIME:
            if fault:
                fault(name)
            guard()
            stage_anchor.check()
            reject_links(target / name)
            for item in new_files:
                if PurePosixPath(item).parts[0] != name and item != name:
                    continue
                destination = target / item
                guard()
                check_file_targets(target, [item])
                check_file_targets(stage, [item])
                destination.parent.mkdir(parents=True, exist_ok=True)
                os.replace(stage / item, destination)
            for item in old_files:
                if item.casefold() in new_keys:
                    continue
                if PurePosixPath(item).parts[0] == name or item == name:
                    guard()
                    check_file_targets(target, [item])
                    try:
                        (target / item).unlink()
                    except FileNotFoundError:
                        pass
        if json.loads((target / 'plugin.json').read_text(encoding='utf-8-sig'))['version'] != expected:
            raise ValueError('Installed version verification failed')
        guard()
        write_journal(working, {**journal, 'phase': 'committed'})
    except BaseException:
        report('recover')
        recover_transaction(working, target)
        raise


def prune_old_backups(updates_dir: Path, keep: int = 3) -> None:
    try:
        backups = sorted(
            [p for p in updates_dir.iterdir() if p.is_dir() and p.name.startswith('backup-')],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        for old in backups[keep:]:
            shutil.rmtree(old, ignore_errors=True)
    except OSError:
        pass


def perform(plan: dict[str, object], target: Path, updates: Path, repo_override: str | None = None, progress=None) -> dict[str, object]:
    def report(phase: str, **fields) -> None:
        if progress:
            try:
                progress({'phase': phase, **fields})
            except Exception:
                pass

    target = validate_location(target)
    current, manifest_repo = validate_target(target)
    repo = validate_repo(repo_override or str(plan.get('repo') or manifest_repo))
    target_anchor = DirectoryAnchor(target)
    target = target_anchor.path
    if linked(updates):
        raise LocationError('Linked update directory is unsupported', 'linked-location')
    updates = updates.resolve()
    working = target.parent / '.t3-antigravity-pulse-update-transaction'
    if overlaps(updates, working) or overlaps(updates, target):
        raise LocationError('Update directory overlaps managed paths', 'install-location')

    latest = str(plan.get('latestVersion', ''))
    name = f'{ASSET_PREFIX}-{latest}.zip'
    base = f'https://github.com/{repo}/releases/download/v{latest}/'
    if (
        plan.get('host') != 'app'
        or plan.get('currentVersion') != current
        or plan.get('name') != name
        or plan.get('url') != base + name
        or plan.get('checksumUrl') != base + name + '.sha256'
        or parse_version(latest) <= parse_version(current)
    ):
        raise ValueError('Update plan is stale or invalid')

    updates.mkdir(parents=True, exist_ok=True)
    updates_anchor = DirectoryAnchor(updates)
    updates = updates_anchor.path

    with lifecycle_lock(target):
        target_anchor.check()
        updates_anchor.check()
        recover_transaction(working, target)
        cur_after, _ = validate_target(target)
        if cur_after != current:
            raise ValueError('Installed version changed')
        working.mkdir()
        working_anchor = DirectoryAnchor(working)
        try:
            archive = working / name
            report('verify')
            working_anchor.check()
            expected_hash = checksum(fetch(str(plan['checksumUrl']), 8192).decode('utf-8'), name)
            total_size = int(plan['size'])
            report('download', received=0, total=total_size)
            working_anchor.check()
            options = {'progress': lambda count: report('download', received=count, total=total_size)} if progress else {}
            received = fetch(str(plan['url']), MAX_ZIP, archive, **options)
            report('verify')
            working_anchor.check()
            if received != total_size or digest(archive) != expected_hash:
                raise ValueError('Archive checksum or size mismatch')
            stage = working / 'stage'
            report('extract')
            target_anchor.check()
            updates_anchor.check()
            working_anchor.check()
            stage_archive(archive, stage, latest)
            cur_after2, _ = validate_target(target)
            if cur_after2 != current:
                raise ValueError('Installed version changed')
            backup = updates / ('backup-' + str(uuid.uuid4()))
            install_staged(stage, target, backup, current, latest, progress=progress)
            prune_old_backups(updates, keep=3)
            result = {'version': latest, 'backup': str(backup), 'verified': True, 'reloadRequired': True}
        except RollbackError:
            raise
        except BaseException:
            if (working / 'journal.json').exists():
                report('recover')
            recover_transaction(working, target)
            raise
        recover_transaction(working, target)
        report('complete')
        return result


def trigger_local_reload(bridge_port: int = 3426) -> bool:
    try:
        req = urllib.request.Request(
            f'http://127.0.0.1:{bridge_port}/reload',
            data=b'{}',
            headers={'Content-Type': 'application/json'},
            method='POST',
        )
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(req, timeout=2.0) as resp:
            return resp.status == 200
    except Exception:
        return False


def emit_progress(value: dict[str, object]) -> None:
    try:
        print(json.dumps({'event': 'pulse-update-progress', **value}, ensure_ascii=True), file=sys.stderr, flush=True)
    except (OSError, ValueError):
        pass


def main() -> int:
    parser = argparse.ArgumentParser(description='T3 Code Antigravity Pulse GitHub Releases updater')
    parser.add_argument('action', choices=['check', 'apply', 'recover', 'auto-update'])
    parser.add_argument(
        '--target',
        type=Path,
        default=Path.home() / '.t3' / 'plugins' / 't3-antigravity-pulse',
    )
    parser.add_argument('--plan', type=Path)
    parser.add_argument(
        '--updates',
        type=Path,
        default=Path.home() / '.t3' / 'userdata' / 'pulse-data' / 'updates',
    )
    parser.add_argument('--repo', type=str, default=None)
    parser.add_argument('--no-reload', action='store_true')
    args = parser.parse_args()
    try:
        is_recover = args.action == 'recover'
        args.target = validate_location(args.target)
        with lifecycle_lock(args.target):
            working = args.target.parent / '.t3-antigravity-pulse-update-transaction'
            if linked(working):
                raise LocationError('Linked recovery transaction is unsupported', 'linked-location')
            recovered = False
            if is_recover:
                recovered = recover_transaction(working, args.target)
            elif args.action in ('check', 'auto-update') and (working / 'journal.json').exists():
                reject_links(working)
                journal = json.loads((working / 'journal.json').read_text(encoding='utf-8'))
                if journal.get('phase') not in ('committed', 'restored'):
                    raise RollbackError('Interrupted update requires recovery')

        current, manifest_repo = validate_target(args.target)
        repo = validate_repo(args.repo or manifest_repo)

        if args.action == 'recover':
            result: dict[str, object] = {'version': current, 'recovered': recovered}
        elif args.action == 'check':
            release = latest_release(repo, current)
            result = release_plan(release, current, repo)
        elif args.action == 'auto-update':
            release = latest_release(repo, current)
            plan = release_plan(release, current, repo)
            if not plan.get('hasUpdate'):
                result = {'updated': False, 'version': current, 'latestVersion': plan['latestVersion']}
            else:
                applied = perform(plan, args.target, args.updates, repo_override=repo, progress=emit_progress)
                reloaded = False if args.no_reload else trigger_local_reload()
                result = {'updated': True, 'reloaded': reloaded, **applied}
        else:
            if not args.plan or not args.updates:
                raise ValueError('Update job paths required')
            text = args.plan.read_text(encoding='utf-8')
            if len(text) > 8192:
                raise ValueError('Update plan exceeds budget')
            result = perform(json.loads(text), args.target, args.updates, repo_override=repo, progress=emit_progress)
        print(json.dumps({'ok': True, 'result': result}, ensure_ascii=True))
    except Exception as error:
        detail = (
            error.detail
            if isinstance(error, LocationError)
            else 'permission'
            if isinstance(error, PermissionError)
            else network_failure(error)
        )
        code = (
            'location'
            if isinstance(error, LocationError)
            else 'rollback'
            if isinstance(error, RollbackError)
            else 'network'
            if detail in NETWORK_DETAILS
            else 'busy'
            if isinstance(error, FileExistsError)
            else 'verification'
            if isinstance(error, ValueError)
            else 'install'
        )
        print(json.dumps({'ok': False, 'code': code, **({'detail': detail} if detail else {})}))
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
