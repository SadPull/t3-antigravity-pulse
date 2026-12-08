"""Windows non-ASCII / broken agy-node.cmd sidecar runtime adaptation.

Shared by manage.py (install/reinstall) and compat/update-worker.py (in-app
updates under both 'files' and 'trees' strategies) so installed sidecars never
silently revert to a broken host shim.
"""
import json
import os
from pathlib import Path, PureWindowsPath
import re
import subprocess
import sys

MIN_NODE_VERSION = (22, 13)
SIDECAR_REL_PATH = Path('sidecars') / 'panel' / 'sidecar.json'
_PROBE_JS = (
    "import('node:sqlite').then(m=>{"
    "const [a,b]=process.versions.node.split('.').map(Number);"
    "process.exit(typeof m.DatabaseSync==='function'&&(a>22||(a===22&&b>=13))?0:1);"
    "}).catch(()=>process.exit(1));"
)
_VERSION_RE = re.compile(r'v?(\d+)\.(\d+)(?:\.\d+)?')
_QUOTED_AGY_EXE_RE = re.compile(r'"([^"\r\n]*?[\\/][Aa]ntigravity\.exe)"')


def _env_get(env, name):
    if not env:
        return ''
    if name in env and isinstance(env[name], str):
        return env[name]
    lower = name.lower()
    for key, value in env.items():
        if key.lower() == lower and isinstance(value, str):
            return value
    return ''


def _has_non_ascii(value):
    if value is None:
        return False
    text = str(value)
    return bool(text) and not text.isascii()


def _has_control_chars(value):
    return any(ch in value for ch in ('\x00', '\r', '\n'))


def _is_absolute_path(value, platform):
    if not value or _has_control_chars(value):
        return False
    if platform == 'win32':
        return PureWindowsPath(value).is_absolute()
    return os.path.isabs(value)


def _basename_lower(value, platform):
    if platform == 'win32':
        return PureWindowsPath(value).name.lower()
    return Path(value).name.lower()


def _is_agy_node_shim(value, platform):
    return _basename_lower(value, platform) in ('agy-node.cmd', 'agy-node.bat', 'agy-node')


def _is_batch_file(value, platform):
    return platform == 'win32' and _basename_lower(value, platform).endswith(('.cmd', '.bat'))


def _is_supported_version(text):
    match = _VERSION_RE.search(str(text or ''))
    if not match:
        return False
    major, minor = int(match.group(1)), int(match.group(2))
    return (major, minor) >= MIN_NODE_VERSION


def _infer_home(target, home):
    if home is not None:
        return Path(home)
    if target is not None:
        path = Path(target)
        parts = [p.lower() for p in path.parts]
        if len(parts) >= 4 and parts[-4:] == ['.gemini', 'config', 'plugins', 'antigravity-pulse']:
            return path.parents[3]
    return Path.home()


def _subprocess_flags(platform):
    if platform == 'win32' and os.name == 'nt':
        return {'creationflags': getattr(subprocess, 'CREATE_NO_WINDOW', 0)}
    return {}


def default_probe_runtime(command, extra_env=None, *, platform=None, timeout=5):
    """Return True iff command launches Node >= 22.13 with node:sqlite."""
    platform = platform or sys.platform
    if not isinstance(command, str):
        return False
    cmd = command.strip()
    if not cmd or _has_control_chars(cmd):
        return False
    run_env = dict(os.environ)
    if extra_env:
        run_env.update(extra_env)
    flags = _subprocess_flags(platform)
    try:
        # Batch wrappers (.cmd/.bat) pass %* through cmd.exe where JS operators
        # like '=>' and '&&' are shell metacharacters; probe them with --version.
        if _is_batch_file(cmd, platform):
            result = subprocess.run(
                [cmd, '--version'],
                capture_output=True, text=True, timeout=timeout, check=False,
                env=run_env, **flags,
            )
            return result.returncode == 0 and _is_supported_version(result.stdout)
        result = subprocess.run(
            [cmd, '--max-old-space-size=192', '-e', _PROBE_JS],
            capture_output=True, text=True, timeout=timeout, check=False,
            env=run_env, **flags,
        )
        return result.returncode == 0
    except (OSError, subprocess.SubprocessError, ValueError):
        return False


def read_sidecar_config(path):
    """Read sidecar.json safely; return None when missing or malformed."""
    path = Path(path)
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding='utf-8-sig'))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _atomic_write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.tmp')
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(temporary, path)


def _dedupe_paths(candidates, platform):
    result, seen = [], set()
    for raw in candidates:
        if not raw:
            continue
        text = str(raw).strip()
        if not text or _has_control_chars(text):
            continue
        key = text.lower() if platform == 'win32' else text
        if key in seen:
            continue
        seen.add(key)
        result.append(text)
    return result


def _join_path(base, *parts):
    text = str(base)
    if '\\' in text or (len(text) >= 2 and text[1] == ':'):
        return str(PureWindowsPath(text).joinpath(*parts))
    return str(Path(text).joinpath(*parts))


def _collect_windows_node_candidates(home, env, preferred_node=None, find_nodes=None):
    candidates = []
    if preferred_node:
        text = str(preferred_node).strip()
        if _basename_lower(text, 'win32') == 'node.exe':
            candidates.append(text)
    if find_nodes is not None:
        try:
            for item in find_nodes(env) or ():
                text = str(item).strip()
                if _basename_lower(text, 'win32') == 'node.exe':
                    candidates.append(text)
        except Exception:
            pass
    else:
        raw_path = _env_get(env, 'PATH')
        sep = ';' if (';' in raw_path or os.name == 'nt') else os.pathsep
        for entry in raw_path.split(sep):
            directory = entry.strip().strip('"')
            if not directory:
                continue
            candidates.append(_join_path(directory, 'node.exe'))
    prog_files = _env_get(env, 'ProgramFiles')
    prog_files_x86 = _env_get(env, 'ProgramFiles(x86)')
    nvm_symlink = _env_get(env, 'NVM_SYMLINK')
    local_app_data = _env_get(env, 'LOCALAPPDATA') or _join_path(home, 'AppData', 'Local')
    user_profile = _env_get(env, 'USERPROFILE') or str(home)
    for base, parts in (
        (prog_files, ('nodejs', 'node.exe')),
        (prog_files_x86, ('nodejs', 'node.exe')),
        (nvm_symlink, ('node.exe',)),
        (local_app_data, ('Programs', 'nodejs', 'node.exe')),
        (user_profile, ('scoop', 'apps', 'nodejs', 'current', 'node.exe')),
        (user_profile, ('scoop', 'apps', 'nodejs-lts', 'current', 'node.exe')),
    ):
        if base:
            candidates.append(_join_path(base, *parts))
    unique = _dedupe_paths(candidates, 'win32')
    # Prefer pure-ASCII node.exe paths first, keeping non-ASCII .exe as fallback.
    return [c for c in unique if c.isascii()] + [c for c in unique if not c.isascii()]


def _agy_exe_from_app_path(app_path):
    if not app_path:
        return None
    text = str(app_path)
    p = PureWindowsPath(text) if ('\\' in text or (len(text) >= 2 and text[1] == ':')) else Path(text)
    name = p.name.lower()
    if name == 'antigravity.exe':
        return str(p)
    if name == 'app.asar':
        return str(p.parent.parent / 'Antigravity.exe')
    if name == 'resources':
        return str(p.parent / 'Antigravity.exe')
    return None


def _collect_windows_antigravity_candidates(home, env, app_path=None, agy_node_path=None, exists_fn=None):
    candidates = []
    from_app = _agy_exe_from_app_path(app_path)
    if from_app:
        candidates.append(from_app)
    local_app_data = _env_get(env, 'LOCALAPPDATA') or _join_path(home, 'AppData', 'Local')
    settings_str = _join_path(local_app_data, 'AntigravityPulse', 'settings.json')
    try:
        if (exists_fn is None or exists_fn(settings_str)) and Path(settings_str).is_file():
            saved = json.loads(Path(settings_str).read_text(encoding='utf-8-sig'))
            from_saved = _agy_exe_from_app_path(saved.get('appResources'))
            if from_saved:
                candidates.append(from_saved)
    except (OSError, ValueError, AttributeError):
        pass
    agentapi_exe = _env_get(env, 'ANTIGRAVITY_AGENTAPI_EXE')
    if agentapi_exe:
        agent_p = PureWindowsPath(agentapi_exe) if ('\\' in agentapi_exe or (len(agentapi_exe) >= 2 and agentapi_exe[1] == ':')) else Path(agentapi_exe)
        if len(agent_p.parts) >= 4:
            candidates.append(str(agent_p.parents[2] / 'Antigravity.exe'))
    if agy_node_path is not None:
        try:
            if (exists_fn is None or exists_fn(agy_node_path)) and Path(agy_node_path).is_file():
                text = Path(agy_node_path).read_text(encoding='utf-8', errors='replace')
                match = _QUOTED_AGY_EXE_RE.search(text)
                if match:
                    candidates.append(match.group(1))
        except OSError:
            pass
    candidates.append(_join_path(local_app_data, 'Programs', 'antigravity', 'Antigravity.exe'))
    prog_files = _env_get(env, 'ProgramFiles')
    if prog_files:
        candidates.append(_join_path(prog_files, 'Antigravity', 'Antigravity.exe'))
    return _dedupe_paths(candidates, 'win32')


def _shim_has_non_ascii_content(shim_path):
    try:
        path = Path(shim_path)
        if not path.is_file():
            return False
        raw = path.read_bytes()
        return not raw.isascii()
    except OSError:
        return False


def resolve_sidecar_runtime(
    *,
    existing_config=None,
    platform=None,
    home=None,
    target=None,
    env=None,
    app_path=None,
    preferred_node=None,
    probe=None,
    exists=None,
    find_nodes=None,
):
    """Decide whether installed sidecar.json needs a custom runtime command/env."""
    platform = platform or sys.platform
    env = os.environ if env is None else env
    resolved_home = _infer_home(target, home)
    exists_fn = exists or (lambda p: Path(p).is_file())
    probe_fn = probe or (lambda cmd, extra_env=None: default_probe_runtime(cmd, extra_env, platform=platform))

    # 1. Carry forward an existing valid custom runtime across upgrades/reinstalls.
    if isinstance(existing_config, dict):
        raw_cmd = existing_config.get('command')
        if isinstance(raw_cmd, str):
            existing_cmd = raw_cmd.strip()
            if (
                existing_cmd
                and existing_cmd.lower() != 'node'
                and _is_absolute_path(existing_cmd, platform)
                and not _is_agy_node_shim(existing_cmd, platform)
                and (not _is_batch_file(existing_cmd, platform) or existing_cmd.isascii())
            ):
                existing_env = existing_config.get('env') if isinstance(existing_config.get('env'), dict) else {}
                extra_env = {'ELECTRON_RUN_AS_NODE': '1'} if str(existing_env.get('ELECTRON_RUN_AS_NODE', '')) == '1' else None
                if exists_fn(existing_cmd) and probe_fn(existing_cmd, extra_env):
                    return {
                        'patched': True,
                        'command': existing_cmd,
                        'env': extra_env,
                        'reason': 'preserved',
                        'trigger': 'existing-custom',
                        'warning': None,
                    }

    if platform != 'win32':
        return {
            'patched': False,
            'command': 'node',
            'env': None,
            'reason': 'non-windows',
            'trigger': None,
            'warning': None,
        }

    app_data = _env_get(env, 'APPDATA') or _join_path(resolved_home, 'AppData', 'Roaming')
    user_profile = _env_get(env, 'USERPROFILE')
    local_app_data = _env_get(env, 'LOCALAPPDATA')
    agy_node = _join_path(app_data, 'Antigravity', 'bin', 'agy-node.cmd')

    non_ascii_trigger = any(
        _has_non_ascii(v) for v in (resolved_home, target, user_profile, app_data, local_app_data, app_path)
    ) or (exists_fn(agy_node) and _shim_has_non_ascii_content(agy_node))

    broken_shim_trigger = False
    if not non_ascii_trigger and exists_fn(agy_node):
        broken_shim_trigger = not probe_fn(agy_node, None)

    if not non_ascii_trigger and not broken_shim_trigger:
        return {
            'patched': False,
            'command': 'node',
            'env': None,
            'reason': 'not-needed',
            'trigger': None,
            'warning': None,
        }

    trigger = 'non-ascii-path' if non_ascii_trigger else 'broken-agy-node'

    # 2. Prefer a working standalone Windows node.exe (>= 22.13 with node:sqlite).
    for candidate in _collect_windows_node_candidates(resolved_home, env, preferred_node=preferred_node, find_nodes=find_nodes):
        if exists_fn(candidate) and probe_fn(candidate, None):
            return {
                'patched': True,
                'command': candidate,
                'env': None,
                'reason': 'ascii-node' if candidate.isascii() else 'local-node',
                'trigger': trigger,
                'warning': None,
            }

    # 3. Zero-Node fallback: run Antigravity.exe directly with ELECTRON_RUN_AS_NODE=1
    # via Win32 CreateProcessW (no cmd.exe / CP936 batch parsing involved).
    electron_env = {'ELECTRON_RUN_AS_NODE': '1'}
    for candidate in _collect_windows_antigravity_candidates(
        resolved_home, env, app_path=app_path, agy_node_path=agy_node, exists_fn=exists_fn,
    ):
        if exists_fn(candidate) and probe_fn(candidate, electron_env):
            return {
                'patched': True,
                'command': candidate,
                'env': electron_env,
                'reason': 'antigravity-electron',
                'trigger': trigger,
                'warning': None,
            }

    return {
        'patched': False,
        'command': 'node',
        'env': None,
        'reason': 'runtime-not-found',
        'trigger': trigger,
        'warning': (
            'Detected a Windows non-ASCII user path or broken Antigravity agy-node.cmd, '
            'but no working Node.js (>= 22.13 with node:sqlite) or Antigravity.exe runtime was found. '
            'Install Node.js 22.13+ to an ASCII path (e.g. C:\\Program Files\\nodejs\\) and re-run installation.'
        ),
    }


def adapt_sidecar_file(sidecar_path, *, existing_config=None, **kwargs):
    """Adapt an installed or staged sidecars/panel/sidecar.json in place when needed."""
    path = Path(sidecar_path)
    config = read_sidecar_config(path)
    if config is None:
        return {
            'patched': False,
            'command': None,
            'env': None,
            'reason': 'missing',
            'trigger': None,
            'warning': None,
        }
    result = resolve_sidecar_runtime(existing_config=existing_config, **kwargs)
    if not result['patched']:
        return result
    updated = dict(config)
    updated['command'] = result['command']
    if result['env']:
        merged_env = dict(updated.get('env')) if isinstance(updated.get('env'), dict) else {}
        merged_env.update(result['env'])
        updated['env'] = merged_env
    _atomic_write_json(path, updated)
    return result
