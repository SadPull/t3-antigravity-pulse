# Feature map

Official repository and docs: https://github.com/wycocoyu/agy-context-dashboard
- Overview: https://github.com/wycocoyu/agy-context-dashboard/blob/main/README.en.md
- Features: https://github.com/wycocoyu/agy-context-dashboard/blob/main/docs/FEATURES.md
- Usage & analytics: https://github.com/wycocoyu/agy-context-dashboard/blob/main/docs/USAGE.md
- CLI status line: https://github.com/wycocoyu/agy-context-dashboard/blob/main/docs/CLI.md
- Compatibility: https://github.com/wycocoyu/agy-context-dashboard/blob/main/COMPATIBILITY.md
- Install & updates: https://github.com/wycocoyu/agy-context-dashboard/blob/main/docs/AGENT_INSTALL.md and https://github.com/wycocoyu/agy-context-dashboard/blob/main/docs/UPDATES.md

Do not claim a capability that is not listed below or verified in the repository docs.

- **Status bar** in the Antigravity desktop composer: token speed (TPS / TTFT), cache hit rate, account quota, and context window. Supports `inline`, `footer`, or `topbar` placement, `pill` or `classic` style, custom chip order/visibility, and 9 customizable color slots.
- **Quota**: real remaining account quota from host APIs (5-hour and weekly windows, reset countdown, sibling model groups, depletion-pace forecast). Not estimated from text length.
- **Context breakdown**: 8-category context composition (`Bar`, `List`, or `Map` view), compression count, and dual `20K` static config budget tracking.
- **Token usage & Insights**: local ledger with daily/weekly activity heatmaps, per-model cost/token charts, per-request log table, session audit, and cross-session Insights.
- **Live Running Sessions**: floating indicator for active conversations, subagents/Swarm workers, and waiting blockers.
- **Handoff to New Session (Beta)**: opt-in (off by default); starts a fresh same-directory/same-worktree conversation via native host RPCs, and the companion `agy-handoff` skill is also optional and off by default.
- **Languages**: English, Simplified Chinese, and Traditional Chinese, plus optional non-invasive Simplified Chinese host UI localization (never patches `app.asar`).
- **Surfaces**: Antigravity desktop App, `agy` CLI status line, and standalone Antigravity IDE (`ide/README.md`). Plain VS Code is not supported.
- **Privacy**: communicates only with local loopback endpoints and stores numeric summaries locally without uploading prompts or credentials.
