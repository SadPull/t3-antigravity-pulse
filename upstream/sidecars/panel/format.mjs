export function percent(fraction) {
  return typeof fraction === 'number' && Number.isFinite(fraction) ? `${(fraction * 100).toFixed(1)}%` : '—';
}
export function rate(number) {
  return typeof number === 'number' && Number.isFinite(number) ? number.toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 }) : '—';
}
export function count(number) {
  return typeof number === 'number' && Number.isFinite(number) ? number.toLocaleString('en-US') : '—';
}
export function smallCount(number) {
  return typeof number === 'number' && Number.isFinite(number) ? (Math.abs(number) < 10000 ? String(number) : number.toLocaleString('en-US')) : '—';
}
export function elapsed(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '—';
  if (seconds < 60) return `${seconds.toFixed(2)} 秒`;
  const whole = Math.round(seconds), h = Math.floor(whole / 3600), m = Math.floor(whole % 3600 / 60), s = whole % 60;
  return `${h ? `${h}小时` : ''}${m}分${s}秒`;
}
export function countdown(resetAt, now = Date.now(), compact = false) {
  const end = Date.parse(resetAt);
  if (!Number.isFinite(end)) return '—';
  if (end <= now) return '等待刷新';
  const left = Math.ceil((end - now) / 1000), d = Math.floor(left / 86400), h = Math.floor(left % 86400 / 3600), m = Math.floor(left % 3600 / 60), s = left % 60;
  const pad = n => String(n).padStart(2, '0');
  return `${d ? `${d}天 ` : ''}${pad(h)}:${pad(m)}${compact && d ? '' : `:${pad(s)}`}`;
}
export function resetDate(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Shanghai' }).format(date) : '—';
}
export function heatmapLevel(value, max) {
  const v = Number(value), m = Number(max);
  if (!Number.isFinite(v) || v <= 0 || !Number.isFinite(m) || m <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil(Math.sqrt(Math.min(1, v / m)) * 4)));
}
export function apportionContextCells(segments, totalCells = 100) {
  if (!Array.isArray(segments) || !Number.isInteger(totalCells) || totalCells <= 0) return [];
  const visible = segments.filter(s => s && typeof s.id === 'string' && Number.isFinite(s.fraction) && s.fraction > 0 && Number.isFinite(s.tokens) && s.tokens > 0);
  if (!visible.length) return [];
  const fracSum = visible.reduce((sum, s) => sum + s.fraction, 0);
  if (fracSum <= 0) return [];
  const rows = visible.map((s, index) => {
    const exact = (s.fraction / fracSum) * totalCells;
    const base = Math.floor(exact);
    return { id: s.id, tokens: s.tokens, fraction: s.fraction, exact, cells: base, rem: exact - base, index };
  });
  // Guarantee every positive non-remaining category occupies at least 1 cell when budget permits.
  if (rows.length <= totalCells) {
    for (const r of rows) {
      if (r.id !== 'remaining' && r.cells === 0) {
        r.cells = 1;
        r.rem = -1;
      }
    }
  }
  let assigned = rows.reduce((sum, r) => sum + r.cells, 0);
  if (assigned < totalCells) {
    const order = [...rows].sort((a, b) => (b.rem - a.rem) || (b.exact - a.exact) || (a.index - b.index));
    for (let i = 0; i < totalCells - assigned; i++) order[i % order.length].cells += 1;
  } else if (assigned > totalCells) {
    const order = [...rows].sort((a, b) => {
      const aRem = a.id === 'remaining' ? 1 : 0, bRem = b.id === 'remaining' ? 1 : 0;
      return (bRem - aRem) || (b.cells - a.cells) || (a.rem - b.rem) || (a.index - b.index);
    });
    let excess = assigned - totalCells;
    for (const r of order) {
      if (excess <= 0) break;
      const minKeep = r.id === 'remaining' ? 0 : 1;
      const cut = Math.min(excess, Math.max(0, r.cells - minKeep));
      r.cells -= cut;
      excess -= cut;
    }
  }
  return rows.map(({ id, tokens, fraction, cells }) => ({ id, tokens, fraction, cells }));
}
export function adjustCompositionWidths(segments, minPct = 1.6) {
  if (!Array.isArray(segments)) return [];
  const visible = segments.filter(s => s && Number.isFinite(s.fraction) && s.fraction > 0 && Number.isFinite(s.tokens) && s.tokens > 0);
  if (!visible.length) return [];
  const widths = visible.map(s => Math.min(100, s.fraction * 100));
  if (visible.length === 1) return widths;
  const floor = Math.max(0, Math.min(minPct, 100 / visible.length));
  let deficit = 0;
  for (let i = 0; i < visible.length; i++) {
    if (visible[i].id !== 'remaining' && widths[i] > 0 && widths[i] < floor) {
      deficit += floor - widths[i];
      widths[i] = floor;
    }
  }
  if (deficit > 0) {
    // Prefer deducting from remaining space first, then largest segments above floor.
    const remIdx = visible.findIndex(s => s.id === 'remaining');
    if (remIdx >= 0 && widths[remIdx] > 0) {
      const take = Math.min(deficit, widths[remIdx]);
      widths[remIdx] -= take;
      deficit -= take;
    }
    if (deficit > 0) {
      const donors = widths
        .map((w, i) => ({ i, spare: Math.max(0, w - floor) }))
        .filter(d => d.spare > 0 && visible[d.i].id !== 'remaining');
      const totalSpare = donors.reduce((s, d) => s + d.spare, 0);
      if (totalSpare > 0) {
        const ratio = Math.min(1, deficit / totalSpare);
        for (const d of donors) widths[d.i] -= d.spare * ratio;
      }
    }
  }
  const sum = widths.reduce((s, w) => s + w, 0);
  if (sum > 100) {
    const scale = 100 / sum;
    for (let i = 0; i < widths.length; i++) widths[i] *= scale;
  }
  return widths;
}
export function extractTopContextItems(composition, limit = 5) {
  const drilldown = composition?.customization?.drilldown;
  if (!Array.isArray(drilldown) || !drilldown.length || limit <= 0) return [];
  const maxTokens = Number.isFinite(composition?.maxTokens) && composition.maxTokens > 0 ? composition.maxTokens : 0;
  const sanitizePath = value => {
    const raw = String(value || '').trim();
    const m = raw.match(/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)([\\/].*)$/);
    return m ? `~${m[1]}` : raw;
  };
  const items = [];
  for (const grp of drilldown) {
    const groupId = String(grp?.id || grp?.name || 'other');
    const children = Array.isArray(grp?.children) ? grp.children : [];
    for (const child of children) {
      if (!child || !Number.isFinite(child.tokens) || child.tokens <= 0) continue;
      const display = sanitizePath(child.name);
      const base = display.split(/[\\/]/).filter(Boolean).at(-1) || display;
      items.push({
        name: base,
        path: display,
        groupId,
        tokens: child.tokens,
        share: maxTokens > 0 ? child.tokens / maxTokens : 0,
      });
    }
  }
  items.sort((a, b) => (b.tokens - a.tokens) || a.name.localeCompare(b.name));
  return items.slice(0, limit);
}
export function buildContextReport({ composition, model = '', labels = {} } = {}) {
  if (!composition || !Number.isFinite(composition.maxTokens) || composition.maxTokens <= 0) return '';
  const used = Number.isFinite(composition.usedTokens) ? composition.usedTokens : 0;
  const max = composition.maxTokens;
  const pct = ((used / max) * 100).toFixed(1);
  const free = Math.max(0, max - used);
  const fmt = n => Number(n).toLocaleString('en-US');
  const lines = [];
  const header = model ? `Context Report · ${String(model).replace(/[\r\n]+/g, ' ').trim()}` : 'Context Report';
  lines.push(header);
  lines.push(`Window: ${fmt(used)} / ${fmt(max)} tokens (${pct}% used · ${fmt(free)} free)`);
  const segs = Array.isArray(composition.segments) ? composition.segments.filter(s => s && s.id !== 'remaining' && s.tokens > 0) : [];
  if (segs.length) {
    lines.push('Breakdown:');
    for (const s of segs) {
      const label = labels[s.id] || s.id;
      const sp = s.fraction > 0 ? `${(s.fraction * 100).toFixed(1)}%` : '<0.1%';
      lines.push(`- ${label}: ${fmt(s.tokens)} (${sp})`);
    }
  }
  const top = extractTopContextItems(composition, 5);
  if (top.length) {
    lines.push('Top config items:');
    for (const item of top) {
      const grp = labels[item.groupId] || item.groupId;
      lines.push(`- [${grp}] ${item.name}: ${fmt(item.tokens)}`);
    }
  }
  return lines.join('\n');
}

const DRILLDOWN_ALIAS = new Map([
  ['group-rules', 'rules'],
  ['group-skills', 'skills'],
  ['group-subagents', 'subagents'],
  ['group-mcp', 'mcpTools'],
]);

export function compositionDrilldownItems(composition, categoryId) {
  if (!composition || typeof composition !== 'object' || !categoryId) return null;
  const canonicalId = DRILLDOWN_ALIAS.get(categoryId) || categoryId;
  const drilldown = composition.customization?.drilldown;
  if (Array.isArray(drilldown)) {
    const group = drilldown.find(g => g && g.id === canonicalId && Array.isArray(g.children) && g.children.length > 0);
    if (group) {
      const totalTokens = group.tokens > 0
        ? group.tokens
        : group.children.reduce((sum, item) => sum + (item.tokens || 0), 0);
      const items = group.children.map(item => {
        const cleanName = typeof item?.name === 'string' ? item.name.trim().slice(0, 200) : '';
        const parts = cleanName.split(/[\\/]/).filter(Boolean);
        const displayName = parts.length ? parts.at(-1) : cleanName;
        const childCount = Array.isArray(item?.children) ? item.children.length : 0;
        const tokens = Number.isFinite(item?.tokens) ? item.tokens : 0;
        return {
          name: cleanName,
          displayName,
          tokens,
          share: totalTokens > 0 ? tokens / totalTokens : 0,
          childCount,
          ...(childCount ? { children: item.children } : {}),
        };
      });
      return { kind: 'items', id: canonicalId, totalTokens, items };
    }
  }
  if (canonicalId === 'chatMessages' && Array.isArray(composition.chatBreakdown) && composition.chatBreakdown.length > 0) {
    const totalTokens = composition.chatBreakdown.reduce((sum, b) => sum + (b.tokens || 0), 0);
    return {
      kind: 'breakdown',
      id: canonicalId,
      totalTokens,
      items: composition.chatBreakdown.map(b => ({
        id: b.id,
        tokens: b.tokens,
        share: b.share,
      })),
    };
  }
  return null;
}

function redactHandoffText(raw) {
  return String(raw || '')
    .replace(/(\b(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/g, '[REDACTED]')
    .replace(/(\b(?:api[_-]?key|token|secret|password|passwd|authorization)\s*[:=]\s*["']?)[^\s"';,&]{6,}/gi, '$1[REDACTED]')
    .replace(/(?:\/Users\/[^/\s"']+|\/home\/[^/\s"']+|[A-Za-z]:\\Users\\[^\\\s"']+)/g, '~');
}

export function buildHandoffSkillPrompt({ conversationId = '', goal = '', model = '', taskUrl = '', locale = 'en' } = {}) {
  const isTw = locale === 'zh-TW', isZh = locale === 'zh-CN' || isTw, isTr = locale === 'tr';
  const pick = (cn, en, tw, tr) => (isTr && tr ? tr : (isTw && tw ? tw : (isZh ? cn : en)));
  const rawGoal = redactHandoffText(String(goal || '').replace(/[\r\n]+/g, ' ').trim()).slice(0, 320);
  const cleanGoal = rawGoal || pick('继续', 'Continue', '繼續', 'Devam et');
  const cleanModel = String(model || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
  const cleanTaskUrl = redactHandoffText(String(taskUrl || '').replace(/[\r\n]+/g, ' ').trim()).slice(0, 320);
  const cid = typeof conversationId === 'string' && /^[0-9a-f-]{8,64}$/i.test(conversationId.trim()) ? conversationId.trim() : '';
  const parts = [
    pick(
      '请加载并使用内置 `agy-handoff` Skill：核对实时状态并把脱敏交接单写入系统临时目录（不污染本仓 Git），交接单和接盘引导语必须包含原会话 ID、会话链接与任务地址（当前工作目录、分支及关联 Issue/PR 链接），先输出可直接复制的接盘引导语，再用 ask_question 弹出确认框（含模型选择），等我点击确认后再发往同目录新会话（未点击前不要自动发送）。',
      'Use the bundled `agy-handoff` skill: inspect live workspace state, write a concise redacted handoff doc to the OS temp directory (without dirtying git) including the source session ID, session link, and task URL/workspace (directory, branch, and any related issue/PR link), show a copy-ready starter prompt, and call ask_question with model options so I click to confirm before sending to a new same-directory session (do not launch automatically before I click).',
      '請載入並使用內建 `agy-handoff` Skill：核對即時狀態並將去敏交接單寫入系統暫存目錄（不污染本倉 Git），交接單和接手引導語必須包含原工作階段 ID、工作階段連結與任務位址（工作目錄、分支及關聯 Issue/PR 連結），先輸出可直接複製的接手引導語，再用 ask_question 彈出確認框（含模型選擇），等我點擊確認後再送往同目錄新工作階段（未點擊前不要自動送出）。',
    ),
  ];
  parts.push(`${pick('交接目的', 'Handoff goal', '交接目的')}: ${cleanGoal}`);
  if (cleanModel) parts.push(`${pick('当前模型', 'Current model', '目前模型')}: ${cleanModel}`);
  if (cid) {
    parts.push(`${pick('原会话 ID', 'Source session ID', '原工作階段 ID')}: ${cid}`);
    parts.push(`${pick('会话链接', 'Session link', '工作階段連結')}: conversation://${cid}`);
  }
  if (cleanTaskUrl) parts.push(`${pick('任务地址', 'Task URL', '任務位址')}: ${cleanTaskUrl}`);
  if (cid) {
    parts.push(`${pick('对话记录', 'Transcript', '對話紀錄')}: ~/.gemini/antigravity/brain/${cid}/.system_generated/logs/transcript.jsonl`);
  }
  return parts.join('\n');
}
