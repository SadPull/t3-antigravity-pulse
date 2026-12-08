---
name: agy-handoff
description: 'Take over an Antigravity session in a fresh same-directory conversation using bounded transcript recovery, or compact the current conversation into a redacted temp handoff document with reference-only links and Suggested Skills. Inspired by mattpocock/skills/handoff (MIT).'
argument-hint: 'What will the next session be used for?'
---

# Antigravity Session Handoff (`agy-handoff`)

> Inspired by `mattpocock/skills/handoff` (MIT), adapted for Antigravity's dual-mode session takeover and bounded transcript recovery.

Supports two workflows cleanly:
- **Mode 1 — Incoming Session Takeover**: triggered when a new same-directory session starts with a source session ID, session link, task address, and transcript path.
- **Mode 2 — Manual Outgoing Export**: triggered when the user asks to compact the current conversation into a portable handoff doc in the OS temp directory (never inside the repo).

## Shared Discipline (Both Modes)

1. **Tailor to the handoff goal**: focus exclusively on what the next session needs for the stated goal (`argument` / `Handoff goal`). Drop unrelated detours and obsolete branches.
2. **Reference paths & Commit SHAs — never copy bodies (No Duplication)**: for existing specs, plans, ADRs, issues, PRs, commits, or diffs, cite exact file paths, line ranges, URLs, or commit SHAs instead of copying large code blocks or prose.
3. **Trust settled decisions, re-verify live runtime state**: treat explicitly settled user decisions and ruled-out dead ends as authoritative (do not re-ask the user or repeat dead ends). Before editing code, always re-verify live workspace claims (`git status --short`, current branch/worktree, key checks) directly.
4. **Redact strictly**: replace secrets/tokens/passwords with `[REDACTED]` and home directory prefixes (`/Users/<name>`, `/home/<name>`, `C:\Users\<name>`) with `~`.
5. **Include Suggested Skills**: name any relevant skills the next session should load so it does not rediscover workflows from scratch.

## Mode 1: Incoming Session Takeover

Use this mode when the initial prompt contains a **Source session ID** (`conversation://<source-cid>`), **Task address**, and **Transcript** path.

1. **Verify live workspace state first**:
   - Run lightweight read-only checks (`git status --short`, current branch/worktree path, `git log -n 5 --oneline`). Trust live git and filesystem state over older chat assumptions.
2. **Recover bounded context without bloating the fresh window**:
   - Start with the compact transcript `~/.gemini/antigravity/brain/<source-cid>/.system_generated/logs/transcript.jsonl` — **never read the entire file blindly**:
     - First locate the latest `<CONTEXT_SUMMARY>` block if the source session was compacted.
     - Otherwise read only the recent tail (last 20–30 lines: recent user requests and final assistant replies).
     - Only when a specific needed entry has `truncated_fields`, read that single corresponding line in `transcript_full.jsonl`.
   - Extract only goal-relevant items: settled user decisions, ruled-out dead ends, active files/commits/issue links, and the first open step.
3. **Continue directly with the handoff goal**:
   - Start with a concise 2–3 line confirmation of recovered context (source session ID, verified branch/worktree, active goal), then immediately execute the requested goal (`Continue` or custom goal) without redoing completed work.

## Mode 2: Manual Outgoing Export

Use this mode when invoked manually inside an existing high-context session to summarize before switching.

1. **Stop at a safe boundary & gather live metadata**:
   - Check `git status --short`, current repo/worktree directory, branch, recent commits, running background processes/ports (if any), and related Issue/PR URLs.
   - Never run `git push`, post external comments, or delete branches unless explicitly requested.
   - When `$ANTIGRAVITY_LS_ADDRESS` and `$ANTIGRAVITY_CSRF_TOKEN` are set, read `GetConversation` (`metadata.projectId`, `metadata.environmentId`, `annotations.title`) and `GetUserStatus` (`clientModelConfigs`).
2. **Write a redacted, reference-only handoff doc to the OS temp directory**:
   - Save to `$TMPDIR/agy-handoff-<YYYYMMDD>-<slug>.md` (fallback `/tmp/agy-handoff-<YYYYMMDD>-<slug>.md`, Windows `%TEMP%\agy-handoff-<YYYYMMDD>-<slug>.md`) — never inside the git workspace.
   - Structure cleanly around the stated goal:
     1. **Handoff Goal** (tailored to user argument)
     2. **Source Session & Task Links** (`Source Session ID`, `Session Link`, `Task Address / Workspace`, `Transcript Path`)
     3. **Settled Decisions & Ruled-Out Dead Ends** (so the next session never re-asks or retries them)
     4. **Verified Live State** (exact branch, commit SHAs, file paths, last verified commands & exit codes — no copied bodies)
     5. **Suggested Skills** (skills worth loading in the next session)
     6. **First Concrete Next Step**
3. **Show a copy-ready starter prompt & require explicit user click before creating a new session**:
   - Never call `CreateConversation` automatically before the user confirms via `ask_question` (with model options).
   - Once confirmed, call `POST http://$ANTIGRAVITY_LS_ADDRESS/product.v1.ConversationService/CreateConversation` with `projectId`, `environmentId` (when present), `title`, explicit `model`, and `prompt`, then return `[<title>](conversation://<new-cid>)`.
