#!/usr/bin/env python3
"""Unit tests for t3/t3-update-worker.py."""

from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parent.parent
WORKER_PATH = ROOT / 't3' / 't3-update-worker.py'


def load_worker():
    spec = importlib.util.spec_from_file_location('t3_update_worker_test', WORKER_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


WORKER = load_worker()


def make_fake_install(target: Path, version: str, repo: str = 'SadPull/t3-antigravity-pulse') -> None:
    target.mkdir(parents=True, exist_ok=True)
    for rel in WORKER.REQUIRED:
        p = target / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        if rel == 'plugin.json':
            p.write_text(
                json.dumps({
                    'name': 'antigravity-pulse',
                    'version': version,
                    't3Edition': True,
                    'updateRepo': repo,
                }),
                encoding='utf-8',
            )
        else:
            p.write_text(f'// {rel} @ {version}\n', encoding='utf-8')


def make_fake_zip(zip_path: Path, version: str, repo: str = 'SadPull/t3-antigravity-pulse') -> None:
    with zipfile.ZipFile(zip_path, 'w') as zf:
        for rel in WORKER.REQUIRED:
            if rel == 'plugin.json':
                payload = json.dumps({
                    'name': 'antigravity-pulse',
                    'version': version,
                    't3Edition': True,
                    'updateRepo': repo,
                })
            else:
                payload = f'// {rel} @ {version}\n'
            zf.writestr(f'{WORKER.ARCHIVE_ROOT}/{rel}', payload)
        zf.writestr(f'{WORKER.ARCHIVE_ROOT}/upstream-sync.json', json.dumps({'version': version}))


class TestT3Updater(unittest.TestCase):
    def test_version_ordering(self):
        self.assertLess(WORKER.parse_version('1.0.23'), WORKER.parse_version('1.0.24'))
        self.assertLess(WORKER.parse_version('1.0.24'), WORKER.parse_version('1.0.24-t3.1'))
        self.assertLess(WORKER.parse_version('1.0.24-t3.1'), WORKER.parse_version('1.0.24-t3.2'))
        self.assertLess(WORKER.parse_version('1.0.24-t3.9'), WORKER.parse_version('1.0.25'))
        with self.assertRaises(ValueError):
            WORKER.parse_version('1.0')
        with self.assertRaises(ValueError):
            WORKER.parse_version('1.0.24-beta.1')

    def test_release_plan_validation(self):
        repo = 'SadPull/t3-antigravity-pulse'
        rel = {
            'tag_name': 'v1.0.25',
            'body': '## What changed\n- Great update',
            'assets': [
                {
                    'name': 't3-antigravity-pulse-1.0.25.zip',
                    'browser_download_url': f'https://github.com/{repo}/releases/download/v1.0.25/t3-antigravity-pulse-1.0.25.zip',
                    'size': 123456,
                },
                {
                    'name': 't3-antigravity-pulse-1.0.25.zip.sha256',
                    'browser_download_url': f'https://github.com/{repo}/releases/download/v1.0.25/t3-antigravity-pulse-1.0.25.zip.sha256',
                    'size': 96,
                },
            ],
        }
        plan = WORKER.release_plan(rel, '1.0.24', repo)
        self.assertTrue(plan['hasUpdate'])
        self.assertEqual(plan['latestVersion'], '1.0.25')
        self.assertEqual(plan['name'], 't3-antigravity-pulse-1.0.25.zip')

        same = WORKER.release_plan(rel, '1.0.25', repo)
        self.assertFalse(same['hasUpdate'])

    def test_checksum_parsing(self):
        h = hashlib.sha256(b'hello').hexdigest()
        self.assertEqual(WORKER.checksum(f'{h}  t3-antigravity-pulse-1.0.25.zip\n', 't3-antigravity-pulse-1.0.25.zip'), h)
        self.assertEqual(WORKER.checksum(f'{h}\n', 't3-antigravity-pulse-1.0.25.zip'), h)
        with self.assertRaises(ValueError):
            WORKER.checksum(f'{h}  wrong-name.zip\n', 't3-antigravity-pulse-1.0.25.zip')

    def test_stage_install_and_rollback(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / 't3-antigravity-pulse'
            working = root / '.t3-antigravity-pulse-update-transaction'
            updates = root / 'updates'
            make_fake_install(target, '1.0.24')
            (target / 'compat' / 'obsolete.cjs').write_text('// old\n', encoding='utf-8')

            zip_path = root / 't3-antigravity-pulse-1.0.25.zip'
            make_fake_zip(zip_path, '1.0.25')

            # 1. Fault-injected install rolls back cleanly to 1.0.24
            working.mkdir()
            stage_fail = working / 'stage'
            WORKER.stage_archive(zip_path, stage_fail, '1.0.25')

            def boom(name):
                if name == 't3':
                    raise RuntimeError('simulated mid-install crash')

            with self.assertRaises(RuntimeError):
                WORKER.install_staged(stage_fail, target, updates / 'backup-fail', '1.0.24', '1.0.25', fault=boom)

            self.assertEqual(json.loads((target / 'plugin.json').read_text(encoding='utf-8'))['version'], '1.0.24')
            self.assertTrue((target / 'compat' / 'obsolete.cjs').is_file())

            # 2. Clean install swaps to 1.0.25 and removes obsolete files
            working.mkdir(exist_ok=True)
            stage_ok = working / 'stage'
            WORKER.stage_archive(zip_path, stage_ok, '1.0.25')
            WORKER.install_staged(stage_ok, target, updates / 'backup-ok', '1.0.24', '1.0.25')

            self.assertEqual(json.loads((target / 'plugin.json').read_text(encoding='utf-8'))['version'], '1.0.25')
            self.assertFalse((target / 'compat' / 'obsolete.cjs').exists())
            self.assertIn('@ 1.0.25', (target / 't3' / 't3-pulse-runtime.mjs').read_text(encoding='utf-8'))

    def test_rejects_git_checkout(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / 'repo'
            make_fake_install(target, '1.0.24')
            (target / '.git').mkdir()
            with self.assertRaises(WORKER.LocationError):
                WORKER.validate_location(target)


if __name__ == '__main__':
    unittest.main()
