#!/usr/bin/env python3
"""Check wycocoyu/agy-context-dashboard for a newer stable release and sync upstream/."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import urllib.error
import urllib.request
import zipfile

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parent.parent
SYNC_FILE = ROOT / 'upstream-sync.json'
UPSTREAM_DIR = ROOT / 'upstream'
DEFAULT_UPSTREAM_REPO = 'wycocoyu/agy-context-dashboard'
RUNTIME_ENTRIES = ('assets', 'compat', 'sidecars', 'skills', 'plugin.json')
SEMVER_RE = re.compile(r'^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$')


def parse_semver(ver: str) -> tuple[int, int, int]:
    m = SEMVER_RE.fullmatch(str(ver or '').strip())
    if not m:
        raise ValueError(f'Invalid semver: {ver!r}')
    return int(m.group(1)), int(m.group(2)), int(m.group(3))


def build_opener():
    proxies = urllib.request.getproxies()
    if not proxies.get('https'):
        cfg = Path.home() / '.gitconfig'
        if cfg.is_file():
            sec = ''
            for line in cfg.read_text(encoding='utf-8', errors='ignore').splitlines():
                t = line.strip()
                if t.startswith('[') and t.endswith(']'):
                    sec = t[1:-1].strip().lower()
                elif sec in ('http', 'https') and '=' in t:
                    k, v = t.split('=', 1)
                    if k.strip().lower() == 'proxy':
                        v = v.strip().strip('"').strip("'")
                        if v.startswith(('http://', 'https://')):
                            proxies[sec] = v
            if 'https' not in proxies and 'http' in proxies:
                proxies['https'] = proxies['http']
    return urllib.request.build_opener(urllib.request.ProxyHandler(proxies))


def http_get(url: str, accept: str = 'application/vnd.github+json') -> bytes:
    headers = {'User-Agent': 't3-antigravity-pulse-sync', 'Accept': accept}
    token = os.environ.get('GITHUB_TOKEN') or os.environ.get('GH_TOKEN')
    if token and url.startswith('https://api.github.com/'):
        headers['Authorization'] = f'Bearer {token}'
    req = urllib.request.Request(url, headers=headers)
    with build_opener().open(req, timeout=30) as resp:
        return resp.read()


def set_github_output(pairs: dict[str, str]) -> None:
    out_file = os.environ.get('GITHUB_OUTPUT')
    if not out_file:
        return
    with open(out_file, 'a', encoding='utf-8') as f:
        for k, v in pairs.items():
            f.write(f'{k}={v}\n')


def main() -> int:
    parser = argparse.ArgumentParser(description='Sync upstream wycocoyu/agy-context-dashboard release')
    parser.add_argument('--upstream-repo', default=DEFAULT_UPSTREAM_REPO)
    parser.add_argument('--force', action='store_true', help='Re-sync even if version matches upstream-sync.json')
    parser.add_argument('--notes-out', type=Path, default=ROOT / '_upstream_release_notes.md')
    args = parser.parse_args()

    current_meta = {}
    if SYNC_FILE.is_file():
        current_meta = json.loads(SYNC_FILE.read_text(encoding='utf-8-sig'))
    current_ver = str(current_meta.get('version') or '0.0.0')

    rel = json.loads(http_get(f'https://api.github.com/repos/{args.upstream_repo}/releases/latest').decode('utf-8'))
    tag = str(rel.get('tag_name') or '')
    if not tag.startswith('v') or rel.get('draft') or rel.get('prerelease'):
        raise RuntimeError(f'Latest upstream release is not a stable tag: {tag!r}')
    latest_ver = tag[1:]
    latest_tuple = parse_semver(latest_ver)
    current_tuple = parse_semver(current_ver) if current_ver != '0.0.0' else (0, 0, 0)

    print(f'Upstream latest: v{latest_ver} | Local synced: v{current_ver}')
    if not args.force and latest_tuple <= current_tuple:
        print('Already up to date with upstream.')
        set_github_output({
            'updated': 'false',
            'version': current_ver,
            'tag': f'v{current_ver}',
            'upstream_url': str(rel.get('html_url') or ''),
        })
        return 0

    asset_name = f'antigrative-dashboard-{latest_ver}.zip'
    sha_name = f'{asset_name}.sha256'
    assets = rel.get('assets') or []
    zip_asset = next((a for a in assets if a.get('name') == asset_name), None)
    sha_asset = next((a for a in assets if a.get('name') == sha_name), None)
    if not zip_asset or not sha_asset:
        raise RuntimeError(f'Upstream release {tag} is missing {asset_name} or {sha_name}')

    with tempfile.TemporaryDirectory(prefix='t3-sync-') as tmp:
        tmp_dir = Path(tmp)
        zip_path = tmp_dir / asset_name
        sha_text = http_get(sha_asset['browser_download_url'], accept='application/octet-stream').decode('utf-8')
        expected_sha = sha_text.strip().split()[0].lower()
        if not re.fullmatch(r'[a-f0-9]{64}', expected_sha):
            raise RuntimeError(f'Invalid upstream sha256 file: {sha_text!r}')

        zip_bytes = http_get(zip_asset['browser_download_url'], accept='application/octet-stream')
        zip_path.write_bytes(zip_bytes)
        actual_sha = hashlib.sha256(zip_bytes).hexdigest().lower()
        if actual_sha != expected_sha:
            raise RuntimeError(f'Upstream SHA-256 mismatch: expected {expected_sha}, got {actual_sha}')
        print(f'Verified {asset_name} SHA-256: {actual_sha}')

        extract_dir = tmp_dir / 'extracted'
        with zipfile.ZipFile(zip_path) as zf:
            zf.extractall(extract_dir)

        src_root = extract_dir / 'antigrative-dashboard'
        if not (src_root / 'plugin.json').is_file():
            raise RuntimeError('Upstream archive missing antigrative-dashboard/plugin.json')

        staged = tmp_dir / 'upstream-new'
        staged.mkdir()
        for entry in RUNTIME_ENTRIES:
            src = src_root / entry
            if not src.exists():
                continue
            dst = staged / entry
            if src.is_dir():
                shutil.copytree(src, dst, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
            else:
                shutil.copy2(src, dst)

        if UPSTREAM_DIR.exists():
            shutil.rmtree(UPSTREAM_DIR)
        shutil.copytree(staged, UPSTREAM_DIR)

    meta = {
        'upstreamRepo': args.upstream_repo,
        'tag': tag,
        'version': latest_ver,
        'assetName': asset_name,
        'assetSha256': actual_sha,
        'publishedAt': rel.get('published_at') or '',
        'releaseUrl': rel.get('html_url') or f'https://github.com/{args.upstream_repo}/releases/tag/{tag}',
        'syncedAt': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
    }
    SYNC_FILE.write_text(json.dumps(meta, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    if args.notes_out:
        args.notes_out.write_text(str(rel.get('body') or ''), encoding='utf-8')

    set_github_output({
        'updated': 'true',
        'version': latest_ver,
        'tag': tag,
        'upstream_url': meta['releaseUrl'],
    })
    print(f'Synced upstream/ to {tag}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
