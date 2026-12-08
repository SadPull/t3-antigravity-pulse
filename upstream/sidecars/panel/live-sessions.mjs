// Aggregates currently running Antigravity sessions and extracts lightweight
// tail activity (current tool/thinking, step checklist progress, background tasks,
// waiting blockers, and subagent rollup).

const cleanLine = (value, max = 120) =>
  String(value || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// Bounded projection for GetCascadeTrajectorySteps tail polls: keeps short
// snippets without throwing field-size budget errors on large write_file/run_command args.
export const LIVE_TAIL_PROJECTION = {
  steps: {
    '*': {
      type: 'scalar',
      status: 'scalar',
      metadata: {
        createdAt: 'scalar',
        startedAt: 'scalar',
        toolCall: { name: 'scalar', argumentsJson: 'snippet' },
      },
      runCommand: {
        commandLine: 'snippet',
        proposedCommandLine: 'snippet',
        waitMsBeforeAsync: 'scalar',
        blocking: 'scalar',
      },
      plannerResponse: {
        thinking: 'snippet',
        response: 'snippet',
        toolCalls: { '*': { name: 'scalar', argumentsJson: 'snippet' } },
      },
      generic: {
        args: {
          CommandLine: 'snippet',
          toolSummary: 'snippet',
          focus: 'snippet',
          Path: 'snippet',
          Role: 'snippet',
          TypeName: 'snippet',
          Prompt: 'snippet',
          IsDaemon: 'scalar',
        },
      },
    },
  },
};

function extractPartialJsonFields(raw) {
  const out = {};
  const keys = ['toolSummary', 'CommandLine', 'command', 'focus', 'Path', 'path', 'pattern', 'Role', 'TypeName', 'Prompt', 'question'];
  for (const key of keys) {
    const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(raw);
    if (!m) continue;
    try { out[key] = JSON.parse(`"${m[1]}"`); }
    catch { out[key] = m[1].replace(/\\n/g, ' ').replace(/\\"/g, '"'); }
  }
  if (/"IsDaemon"\s*:\s*true\b/.test(raw)) out.IsDaemon = true;
  return Object.keys(out).length ? out : null;
}

function parseToolArgs(tc) {
  if (!tc || typeof tc !== 'object') return null;
  if (tc.args && typeof tc.args === 'object') return tc.args;
  if (tc.arguments && typeof tc.arguments === 'object') return tc.arguments;
  const raw = tc.argumentsJson || tc.arguments || tc.argsJson;
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try { return JSON.parse(raw); }
    catch { return extractPartialJsonFields(raw); }
  }
  return null;
}

function classifyToolCall(name, args) {
  const n = String(name || '').toLowerCase();
  if (!n) return null;
  if (n === 'run_command' || n.includes('run_checks') || n.includes('terminal')) {
    const detail = cleanLine(args?.toolSummary || args?.CommandLine || args?.command || '', 96);
    return { kind: 'command', detail };
  }
  if (n === 'update_focus' || n === 'update_steps') {
    const detail = cleanLine(args?.focus || '', 96);
    return { kind: 'status', detail };
  }
  if (n === 'invoke_subagent') {
    const detail = cleanLine(args?.Role || args?.TypeName || args?.Prompt || '', 96);
    return { kind: 'tool', detail };
  }
  if (n === 'ask_question') {
    const q = Array.isArray(args?.questions) ? args.questions[0]?.question : args?.question;
    return { kind: 'waiting', detail: cleanLine(q || '', 96) };
  }
  if (n === 'schedule') {
    return { kind: 'command', detail: cleanLine(args?.Prompt || 'schedule', 96) };
  }
  const detail = cleanLine(args?.toolSummary || args?.Path || args?.path || args?.pattern || name, 96);
  return { kind: 'tool', detail };
}

function stepProgressFromCall(tc) {
  if (String(tc?.name || '').toLowerCase() !== 'update_steps') return null;
  const args = parseToolArgs(tc);
  const list = Array.isArray(args?.steps) ? args.steps : null;
  if (!list || !list.length) return null;
  const done = list.filter(item => item?.status === 'done').length;
  const active = list.find(item => item?.status === 'in_progress') || list.find(item => item?.status === 'pending') || list[list.length - 1];
  const current = cleanLine(active?.title || '', 80);
  return { done, total: list.length, current };
}

function extractStepProgressFromSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) return null;
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (!step || typeof step !== 'object') continue;
    const direct = stepProgressFromCall(step?.metadata?.toolCall);
    if (direct) return direct;
    const calls = Array.isArray(step?.plannerResponse?.toolCalls) ? step.plannerResponse.toolCalls : [];
    for (let j = calls.length - 1; j >= 0; j--) {
      const parsed = stepProgressFromCall(calls[j]);
      if (parsed) return parsed;
    }
  }
  return null;
}

const isStepRunning = status => /\bRUNNING\b|STATUS_RUNNING/i.test(String(status || ''));
const isStepWaiting = status => /WAITING|PENDING_APPROVAL|NEEDS_APPROVAL|AWAITING/i.test(String(status || ''));

function extractWaitingBlocker(steps) {
  if (!Array.isArray(steps) || !steps.length) return null;
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (!step || typeof step !== 'object') continue;
    const type = String(step.type || '').replace(/^CORTEX_STEP_TYPE_/, '');
    if (type === 'USER_INPUT') break;
    const status = String(step.status || '');
    const tc = step?.metadata?.toolCall || null;
    const toolName = String(tc?.name || '').toLowerCase();
    const args = parseToolArgs(tc) || step?.generic?.args || null;
    if (isStepWaiting(status)) {
      const q = Array.isArray(args?.questions) ? args.questions[0]?.question : args?.question;
      const detail = cleanLine(q || step?.runCommand?.proposedCommandLine || step?.runCommand?.commandLine || args?.toolSummary || args?.CommandLine || toolName || '', 96);
      return {
        kind: toolName === 'ask_question' ? 'question' : 'approval',
        detail,
        since: step?.metadata?.startedAt || step?.metadata?.createdAt || null,
      };
    }
    if (toolName === 'ask_question' && isStepRunning(status)) {
      const q = Array.isArray(args?.questions) ? args.questions[0]?.question : args?.question;
      return {
        kind: 'question',
        detail: cleanLine(q || '', 96),
        since: step?.metadata?.startedAt || step?.metadata?.createdAt || null,
      };
    }
  }
  return null;
}

function extractBackgroundProcesses(steps) {
  if (!Array.isArray(steps) || !steps.length) return [];
  const items = [];
  const seen = new Set();
  for (let i = steps.length - 1; i >= 0 && items.length < 4; i--) {
    const step = steps[i];
    if (!step || typeof step !== 'object' || !isStepRunning(step.status)) continue;
    const type = String(step.type || '').replace(/^CORTEX_STEP_TYPE_/, '');
    const tc = step?.metadata?.toolCall || null;
    const toolName = String(tc?.name || '').toLowerCase();
    const args = parseToolArgs(tc) || step?.generic?.args || null;
    if (type === 'RUN_COMMAND' || toolName === 'run_command' || toolName.includes('run_checks')) {
      const label = cleanLine(args?.toolSummary || step?.runCommand?.commandLine || step?.runCommand?.proposedCommandLine || args?.CommandLine || 'command', 80);
      if (seen.has(label)) continue;
      seen.add(label);
      const isDaemon = args?.IsDaemon === true || step?.runCommand?.blocking === false;
      items.push({ kind: isDaemon ? 'daemon' : 'command', label, startedAt: step?.metadata?.startedAt || step?.metadata?.createdAt || null });
    } else if (toolName === 'schedule') {
      const label = cleanLine(args?.CronExpression ? `${args.CronExpression} · ${args?.Prompt || 'timer'}` : (args?.Prompt || 'timer'), 80);
      if (seen.has(label)) continue;
      seen.add(label);
      items.push({ kind: 'schedule', label, startedAt: step?.metadata?.startedAt || step?.metadata?.createdAt || null });
    }
  }
  return items;
}

export function extractLiveActivity(steps) {
  const stepProgress = extractStepProgressFromSteps(steps);
  const waitingBlocker = extractWaitingBlocker(steps);
  const backgroundProcesses = extractBackgroundProcesses(steps);
  if (waitingBlocker) {
    return { activity: { kind: 'waiting', detail: waitingBlocker.detail }, stepProgress, waitingBlocker, backgroundProcesses };
  }
  if (!Array.isArray(steps) || !steps.length) {
    return { activity: { kind: 'running', detail: '' }, stepProgress, waitingBlocker, backgroundProcesses };
  }
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (!step || typeof step !== 'object') continue;
    const type = String(step.type || '').replace(/^CORTEX_STEP_TYPE_/, '');
    if (type === 'SYSTEM_MESSAGE' || type === 'EPHEMERAL_MESSAGE') continue;
    if (type === 'RUN_COMMAND') {
      const args = parseToolArgs(step?.metadata?.toolCall) || step?.generic?.args || null;
      const cmd = cleanLine(args?.toolSummary || step?.runCommand?.commandLine || step?.runCommand?.proposedCommandLine || args?.CommandLine || step?.metadata?.toolCall?.name || '', 96);
      return { activity: { kind: 'command', detail: cmd }, stepProgress, waitingBlocker, backgroundProcesses };
    }
    if (type === 'PLANNER_RESPONSE') {
      const calls = Array.isArray(step?.plannerResponse?.toolCalls) ? step.plannerResponse.toolCalls : [];
      if (calls.length) {
        for (let j = calls.length - 1; j >= 0; j--) {
          const parsed = classifyToolCall(calls[j]?.name, parseToolArgs(calls[j]));
          if (parsed) return { activity: parsed, stepProgress, waitingBlocker, backgroundProcesses };
        }
      }
      const thought = cleanLine(step?.plannerResponse?.thinking || step?.plannerResponse?.response || '', 96);
      return { activity: { kind: 'thinking', detail: thought }, stepProgress, waitingBlocker, backgroundProcesses };
    }
    const toolName = cleanLine(step?.metadata?.toolCall?.name || '', 48);
    if (toolName) {
      const args = parseToolArgs(step?.metadata?.toolCall) || step?.generic?.args || null;
      const parsed = classifyToolCall(toolName, args);
      if (parsed) return { activity: parsed, stepProgress, waitingBlocker, backgroundProcesses };
    }
  }
  return { activity: { kind: 'running', detail: '' }, stepProgress, waitingBlocker, backgroundProcesses };
}

export function isRunningStatus(status) {
  return String(status || '').toUpperCase().includes('RUNNING');
}

export function buildRunningSessions({ summaries = [], sessions = null, tailCache = null, now = Date.now(), limit = 12 } = {}) {
  if (!Array.isArray(summaries) || !summaries.length) return [];
  const subByParent = new Map();
  for (const s of summaries) {
    if (!s?.isSubagent) continue;
    const parentId = (s.parentConversationId || s.rootConversationId || '').toLowerCase();
    if (!parentId) continue;
    let bucket = subByParent.get(parentId);
    if (!bucket) { bucket = []; subByParent.set(parentId, bucket); }
    bucket.push(s);
  }
  const roots = summaries
    .filter(s => s && !s.isSubagent && !s.isSidecar && !s.hideFromList && isRunningStatus(s.status))
    .slice(0, limit);

  return roots.map(s => {
    const key = String(s.id || '').toLowerCase();
    const cachedSession = sessions?.get?.(key)?.data || null;
    const tail = tailCache?.get?.(key) || null;
    const subs = subByParent.get(key) || [];
    const runningSubs = subs.filter(item => isRunningStatus(item.status));
    const startedMs = Date.parse(s.createdAt || s.modifiedAt || '');
    const durationSec = Number.isFinite(startedMs) ? Math.max(0, Math.floor((now - startedMs) / 1000)) : null;
    const tpsRaw = cachedSession?.latest?.tps ?? cachedSession?.tps ?? null;
    const tps = typeof tpsRaw === 'number' && Number.isFinite(tpsRaw) && tpsRaw > 0 ? Number(tpsRaw.toFixed(1)) : null;
    const ctxPctRaw = cachedSession?.context?.percent ?? null;
    const contextPercent = typeof ctxPctRaw === 'number' && Number.isFinite(ctxPctRaw) ? Math.round(ctxPctRaw) : null;
    return {
      id: s.id,
      title: cleanLine(s.title || '', 80) || 'Untitled',
      startedAt: s.createdAt || s.modifiedAt || null,
      modifiedAt: s.modifiedAt || null,
      durationSec,
      stepCount: Number.isFinite(s.stepCount) ? s.stepCount : 0,
      tps,
      contextPercent,
      activity: tail?.activity || { kind: 'running', detail: '' },
      stepProgress: tail?.stepProgress || null,
      waitingBlocker: tail?.waitingBlocker || null,
      backgroundProcesses: Array.isArray(tail?.backgroundProcesses) ? tail.backgroundProcesses : [],
      subagentTotal: subs.length,
      subagentRunning: runningSubs.length,
      subagents: subs.slice(0, 8).map(sub => ({
        id: sub.id,
        title: cleanLine(sub.title || '', 64) || 'Subagent',
        role: sub.agentRole || 'worker',
        running: isRunningStatus(sub.status),
        stepCount: Number.isFinite(sub.stepCount) ? sub.stepCount : 0,
      })),
    };
  });
}
