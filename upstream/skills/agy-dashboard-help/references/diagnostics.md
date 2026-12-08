# Diagnostics

Start with the bundled read-only runtime check. It works from any installed plugin directory without a local source checkout and automatically redacts the home directory path to `~`.

```bash
node "<pluginRoot>/compat/dashboard-cli.mjs" status
```

If `node` is not in `PATH`, use the runtime command configured in `<pluginRoot>/sidecars/panel/sidecar.json`.

## Key fields in `status`

| Field | Meaning |
| --- | --- |
| `pluginVersion`, `installed`, `enabled` | Installed version and whether the plugin is enabled in Antigravity config |
| `integrationMode`, `inlineEnabled` | Runtime vs legacy mode and whether the inline bar is enabled |
| `debugPortAvailable` | Whether `DevToolsActivePort` exists; `false` prevents the inline bar from attaching |
| `hostVersion`, `inlineIntegration` | Live sidecar state from `integration-state.json` (`state`, `reason`, `message`, `launchConfigured`, `windows`) |
| `conflictingPluginDirectories` | Other plugin folders in `.gemini/config/plugins/` claiming `antigravity-pulse` |
| `preferencesError` | Present only if `preferences.json` is malformed or unreadable |
| `handoffSkillActive`, `helpSkillActive` | Whether the bundled skills are currently enabled |

## Common cases

- **Bar missing and `debugPortAvailable: false` (or `inlineIntegration.reason: "debug-port-disabled"`)**: Antigravity was started without the loopback debug flags. Explain the cause and let the user choose to relaunch via the dashboard button, or run `manage.py install-launcher` / `manage.py launch --relaunch` from a checkout or unpacked release.
- **`conflictingPluginDirectories` is non-empty**: Report the duplicate folder names and ask the user to quit Antigravity and remove or move the duplicate folder(s). Do not delete or move folders yourself.
- **`enabled: false`**: The plugin is disabled in Antigravity plugin settings; ask before enabling.
- **`preferencesError` present**: Tell the user `preferences.json` cannot be parsed and ask whether to inspect or reset it.

## Optional full check (only if a local source checkout or unpacked release exists)

If the user still has the repository checkout or unpacked release folder containing `manage.py`, you may also run these read-only checks there for desktop launcher and CLI status-line details:

```bash
python3 manage.py status       # use `python` on Windows
python3 manage.py status-cli   # CLI status line state, including `stale`
```

Anything that changes install or launcher state (`install`, `enable`, `disable`, `uninstall`, `install-launcher`, `launch`) requires explicit user confirmation after explaining its effect.
