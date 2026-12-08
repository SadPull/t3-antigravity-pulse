---
name: agy-dashboard-help
description: 'Help with Antigravity Dashboard: change settings, colors, or bar layout, explain features, diagnose setup issues, or draft a sanitized GitHub issue.'
---

# Antigravity Dashboard Help (`agy-dashboard-help`)

Route the request to one workflow, read only that reference file, and do not load the others. Resolve `<pluginRoot>` as two directories above this `SKILL.md` file.

| User wants | Read |
| --- | --- |
| Change language, colors, bar placement/order/hidden chips, quota display, or any setting | `references/preferences.md` |
| Know what the plugin can do | `references/features.md` |
| Fix a missing bar, debug-port error, plugin conflict, or broken CLI status line | `references/diagnostics.md` |
| Report a bug or request a feature | `references/issue-filing.md` |

## Rules

1. Answer feature questions only from `references/features.md` and the official repository docs it links. If something is not documented there, say so instead of guessing.
2. Before changing settings, state which keys and values you will change. Apply changes via `compat/dashboard-cli.mjs` instead of hand-editing `preferences.json`.
3. Run only the read-only commands listed in the references unless the user explicitly asks for a setting update or lifecycle action (`install`, `uninstall`, `disable`, `package`, `launch --relaunch`).
4. Never print or copy emails, tokens, conversation text, prompts, or raw home-directory paths. Replace `/home/<name>`, `/Users/<name>`, and `C:\Users\<name>` with `~`.
5. Never open a GitHub issue or post anywhere without the user's explicit confirmation of the final text.
