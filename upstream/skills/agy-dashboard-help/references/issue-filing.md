# Filing an issue

Repository: https://github.com/wycocoyu/agy-context-dashboard (templates: Bug Report and Feature Request in `.github/ISSUE_TEMPLATE/`).

## Steps

1. Ask what happened, what the user expected, and how to reproduce it. For a feature request, ask for the problem it solves.
2. Search existing issues first: `gh issue list -R wycocoyu/agy-context-dashboard --search "<keywords>" --state all`. If a matching issue exists, show it instead of opening a duplicate.
3. Collect environment details:
   - OS and whether Remote SSH is in use
   - Surface: desktop App, IDE extension, CLI status line, or installer/updater
   - Sanitized runtime snapshot from `node "<pluginRoot>/compat/dashboard-cli.mjs" status` (includes `pluginVersion`, `hostVersion`, `platform`, `debugPortAvailable`, `inlineIntegration`, and `conflictingPluginDirectories`)
   - Optionally, if a local source checkout or unpacked release exists and CLI status line or launcher details are relevant, run `python3 manage.py status` / `status-cli`
4. Sanitize everything before including it in the draft:
   - Remove emails, tokens, account names, remote hostnames, prompts, and conversation content.
   - Verify all home-directory paths are replaced with `~` (especially `pluginDirectory`, `directory`, `settings`, `path`, and `remoteEndpoints` if using `manage.py status`).
5. Draft the issue matching the repository template, show the full text to the user, and wait for explicit approval.
6. Only after approval, and only if the user wants it submitted from this machine, run `gh issue create -R wycocoyu/agy-context-dashboard --title "..." --body-file <file>`. Otherwise provide the text for the user to paste.
