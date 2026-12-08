#!/usr/bin/env python3
"""Build self-contained release archive t3-antigravity-pulse-<ver>.zip + .sha256."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import zipfile

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parent.parent
UPSTREAM_DIR = ROOT / 'upstream'
T3_DIR = ROOT / 't3'
SYNC_FILE = ROOT / 'upstream-sync.json'
DIST_DIR = ROOT / 'dist'
DEFAULT_UPDATE_REPO = 'SadPull/t3-antigravity-pulse'
ARCHIVE_ROOT = 't3-antigravity-pulse'
ASSET_PREFIX = 't3-antigravity-pulse'
UPSTREAM_TREES = ('assets', 'compat', 'sidecars', 'skills')
T3_FILES = (
    't3-pulse-runtime.mjs',
    'antigravity-quota-bridge.pyw',
    't3-pulse-launcher.pyw',
    't3-update-worker.py',
    'relaunch-t3-pulse.cmd',
    'install.ps1',
)


def load_updater_module():
    spec = importlib.util.spec_from_file_location('t3_update_worker', T3_DIR / 't3-update-worker.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def add_dir_to_zip(zf: zipfile.ZipFile, src_dir: Path, zip_prefix: str, exclude_dirs: set[str] | None = None) -> None:
    exclude_dirs = exclude_dirs or set()
    for root, dirs, files in os.walk(src_dir):
        dirs[:] = sorted(d for d in dirs if d not in exclude_dirs and d != '__pycache__')
        for filename in sorted(files):
            if filename.endswith('.pyc'):
                continue
            full = Path(root) / filename
            rel = full.relative_to(src_dir).as_posix()
            zf.write(full, f'{zip_prefix}/{rel}')


def main() -> int:
    parser = argparse.ArgumentParser(description='Build T3 Code Antigravity Pulse release bundle')
    parser.add_argument('--version', default=None, help='Override release version (default: upstream version)')
    parser.add_argument('--repo', default=DEFAULT_UPDATE_REPO, help='GitHub repo slug embedded in plugin.json')
    parser.add_argument('--notes-file', type=Path, default=None, help='Optional upstream release notes markdown')
    args = parser.parse_args()

    updater = load_updater_module()
    upstream_manifest = json.loads((UPSTREAM_DIR / 'plugin.json').read_text(encoding='utf-8-sig'))
    upstream_ver = str(upstream_manifest['version']).strip()
    release_ver = str(args.version or upstream_ver).strip()
    updater.parse_version(release_ver)
    repo = updater.validate_repo(args.repo)

    sync_meta = json.loads(SYNC_FILE.read_text(encoding='utf-8-sig')) if SYNC_FILE.is_file() else {}
    t3_manifest = {
        **upstream_manifest,
        'name': 'antigravity-pulse',
        'display_name': 'T3 Code Antigravity Pulse',
        'version': release_ver,
        't3Edition': True,
        'updateRepo': repo,
        'upstreamRepo': sync_meta.get('upstreamRepo', 'wycocoyu/agy-context-dashboard'),
        'upstreamVersion': upstream_ver,
    }

    DIST_DIR.mkdir(parents=True, exist_ok=True)
    zip_name = f'{ASSET_PREFIX}-{release_ver}.zip'
    zip_path = DIST_DIR / zip_name
    sha_path = DIST_DIR / f'{zip_name}.sha256'
    notes_path = DIST_DIR / 'RELEASE_NOTES.md'

    if zip_path.exists():
        zip_path.unlink()

    with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        zf.writestr(f'{ARCHIVE_ROOT}/plugin.json', json.dumps(t3_manifest, indent=2, ensure_ascii=False) + '\n')
        if SYNC_FILE.is_file():
            zf.write(SYNC_FILE, f'{ARCHIVE_ROOT}/upstream-sync.json')
        for tree in UPSTREAM_TREES:
            src_tree = UPSTREAM_DIR / tree
            if src_tree.is_dir():
                exclude = {'tests'} if tree == 'sidecars' else set()
                add_dir_to_zip(zf, src_tree, f'{ARCHIVE_ROOT}/{tree}', exclude_dirs=exclude)
        for fname in T3_FILES:
            fpath = T3_DIR / fname
            if not fpath.is_file():
                raise FileNotFoundError(f'Missing T3 adapter file: {fpath}')
            zf.write(fpath, f'{ARCHIVE_ROOT}/t3/{fname}')

    digest = hashlib.sha256(zip_path.read_bytes()).hexdigest().lower()
    sha_path.write_text(f'{digest}  {zip_name}\n', encoding='utf-8')

    # Self-verify with our own t3-update-worker.py stage_archive()!
    with tempfile.TemporaryDirectory(prefix='t3-verify-zip-') as tmp:
        stage_dir = Path(tmp) / 'stage'
        updater.stage_archive(zip_path, stage_dir, release_ver)

    upstream_notes = ''
    if args.notes_file and args.notes_file.is_file():
        upstream_notes = args.notes_file.read_text(encoding='utf-8').strip()

    upstream_repo = sync_meta.get('upstreamRepo', 'wycocoyu/agy-context-dashboard')
    upstream_tag = sync_meta.get('tag', f'v{upstream_ver}')
    upstream_url = sync_meta.get('releaseUrl', f'https://github.com/{upstream_repo}/releases/tag/{upstream_tag}')

    lines = [
        f'# T3 Code Antigravity Pulse v{release_ver}',
        '',
        f'- **同步自上游 / Upstream**: [`{upstream_repo}@{upstream_tag}`]({upstream_url})',
        f'- **更新源 / Update Source**: `https://github.com/{repo}/releases`',
        '- **T3 Code 自动升级**: 在 T3 Code 状态栏展开卡片后点击 **检查更新 / Check for updates** 即可一键校验并热更新，无需重启 T3 Code。',
        '- **首次安装 / 手动安装 (Windows PowerShell)**:',
        '  ```powershell',
        f'  irm https://raw.githubusercontent.com/{repo}/main/t3/install.ps1 | iex',
        '  ```',
    ]
    if upstream_notes:
        lines.extend(['', '---', '', '## 上游更新内容 / Upstream Release Notes', '', upstream_notes])

    notes_path.write_text('\n'.join(lines) + '\n', encoding='utf-8')

    print(f'Built {zip_path} ({zip_path.stat().st_size} bytes)')
    print(f'SHA-256: {digest}')
    print('Verified archive with t3-update-worker.stage_archive()')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
