# Changing preferences

Use the bundled runtime CLI under `<pluginRoot>/compat/dashboard-cli.mjs` (two directories above `SKILL.md`). It works from any installed plugin without a source checkout, validates every key through `PreferencesStore.set()`, bumps `revision` so the running sidecar hot-syncs the inline bar and sidebar panel within seconds (no Antigravity restart needed), and automatically toggles `skills/agy-handoff/SKILL.md` when `handoffSkill` changes.

```bash
node "<pluginRoot>/compat/dashboard-cli.mjs" prefs get
node "<pluginRoot>/compat/dashboard-cli.mjs" prefs set '{"language":"zh-CN"}'
```

On Windows PowerShell or for multi-key JSON payloads, pipe JSON via stdin to avoid shell quoting issues:

```bash
printf '%s' '{"barPlacement":"topbar","barHidden":["speed"]}' | node "<pluginRoot>/compat/dashboard-cli.mjs" prefs set -
```

If `node` is not in `PATH`, use the runtime command configured in `<pluginRoot>/sidecars/panel/sidecar.json`.

## Workflow

1. Read current preferences with `prefs get` if you need context before changing a setting.
2. Tell the user which keys and values you will update, then call `prefs set` with only those keys.
3. Confirm the returned JSON. If the UI has not refreshed after a few seconds, tell the user to reopen the dashboard panel.
4. Never hand-edit `preferences.json` unless `prefs get` reports the file is corrupted and the user asks to repair it.

The standalone IDE extension stores its own copy in its own data directory; ask which surface the user means if unclear.

## Keys and allowed values

| Key | Values | Meaning |
| --- | --- | --- |
| `language` | `"en"`, `"zh-CN"`, `"zh-TW"`, `"fr"`, `"ja"`, `"ko"`, `"de"`, `"es"`, `"ru"`, `"vi"`, `"pt-BR"`, `"tr"` | Dashboard language |
| `hostUiLocalization` | `true`, `false` | Simplified Chinese overlay for the host UI |
| `barPlacement` | `"inline"`, `"footer"`, `"topbar"` | Status bar position |
| `barVisualStyle` | `"pill"`, `"classic"` | Status bar visual style |
| `barGithub` | `true`, `false` | Show GitHub repository icon on hover cards (default `true`) |
| `stripMode` | `"full"`, `"minimal"` | Full or minimal inline strip |
| `speedStyle` | `"minimal"`, `"bolt"` | Speed card style |
| `quotaDisplay` | `"both"`, `"auto"`, `"compact"`, `"weekly"` | Quota windows shown on bar |
| `quotaFetch` | `true`, `false` | `false` stops host quota requests |
| `quotaForecast` | `true`, `false` | Depletion-pace forecast badge |
| `themeMode` | `"auto"`, `"light"`, `"dark"` | Dashboard theme |
| `panelTheme` | `"host"`, `"tokyo-night"`, `"catppuccin"`, `"nord"`, `"warm-paper"`, `"matcha"` | Side-panel color palette preset |
| `panelWallpaper` | `{type, id?, scrim?, blur?, cardOpacity?, rev?}` | Side-panel lightweight wallpaper & frost settings (`type`: `"none"`, `"preset"`, `"custom"`; `id`: `"aurora"`, `"dawn"`, `"nebula"`, `"paper-grain"`) |
| `contextChipMode` | `"rounds"`, `"label"`, `"compact"` | Context chip text |
| `cacheChipMode` | `"both"`, `"tokens"`, `"hit"` | Cache chip text |
| `inlineCacheHit` | `true`, `false` | Legacy boolean synced with `cacheChipMode` |
| `cacheHitTone` | `"accent"`, `"semantic"` | High cache-hit color tone |
| `cacheHitTiers` | `true`, `false` | Tiered cache-hit coloring |
| `usageScope` | `"local"`, `"account"` | Token usage aggregation scope |
| `autoRelaunchDebug` | `true`, `false` | Auto-relaunch host when debug port is off |
| `liveSessions` | `true`, `false` | Live Running Sessions chip |
| `turnFooter` | `true`, `false` | Per-turn reply telemetry footer |
| `sidebarDashboard` | `true`, `false` | Sidebar dashboard entry |
| `handoff` | `true`, `false` | Handoff to New Session (Beta) button & 80% waterline tip (opt-in, default `false`) |
| `handoffSkill` | `true`, `false` | Bundled `agy-handoff` skill (opt-in, default `false`) |
| `accountSwitcher` | `true`, `false` | Opt-in local manual account switcher (Experimental, default `false`) |

## Bar layout and custom colors

- `barOrder`: array listing all four chips (`"speed"`, `"cache"`, `"quota"`, `"context"`) exactly once.
- `barHidden`: array of 0 to 3 chips from `"speed"`, `"cache"`, `"quota"`, `"context"` (at least one chip must remain visible).
- `barColors`: object mapping any of the 9 color slots (`speed`, `token`, `quota`, `context`, `cacheHit`, `cacheHitHigh`, `cacheHitMid`, `cacheHitLow`, `cacheHitCold`) to `#rgb` or `#rrggbb` hex values, or `null` to clear a single slot. Partial objects passed to `prefs set` merge with existing custom colors; pass `{"barColors":{}}` to reset all custom colors.

## Examples

- Switch to Chinese: `{"language":"zh-CN"}`
- Minimal top bar showing only context and cache with custom colors: `{"barPlacement":"topbar","barHidden":["speed","quota"],"barColors":{"context":"#a855f7","cacheHit":"#00d4ff"}}`
- Reorder chips: `{"barOrder":["context","cache","quota","speed"]}`
- Reset custom colors: `{"barColors":{}}`

CLI status line language and display flags are set at install time (`manage.py install-cli --language ... --hide-claude --show-model --reset-time exact`); see `https://github.com/wycocoyu/agy-context-dashboard/blob/main/docs/CLI.md`. Do not run `install-cli` without user confirmation.
