#!/usr/bin/env node
/**
 * P3 · 每层条数上限 + cold 冷存（meow-memory 补丁）
 *
 * 目的：记忆不是无限热的。每层超过上限后，把「低重要 + 最久没更新」的 active 条目
 * 转成 cold=1：不再参与自动注入与 memory_project 段落，但 memory_search 仍能召回。
 * 不删除任何条目；写入内容会让条目自动复活（cold=0）。
 *
 * 为什么是补丁而不是配置：meow 的 hosted Config schema 是唯一允许的键集合，宿主会剥离
 * 未声明键（详见 patch-meow-memory.mjs 的说明），所以上限只能写进代码。
 *
 * 改动点（lib/index.js）：
 *   1. COMMON_COLS 增加 cold 列（新库直接带上）
 *   2. upgrade() 幂等补列（旧库 ALTER TABLE）
 *   3. list() 默认排除 cold（注入 / 项目段落自然变干净），includeCold 可显式包含
 *   4. listSearchable() 显式包含 cold —— 冷存条目的唯一召回通道
 *   5. fromRow() 回传 cold 字段
 *   6. update()：显式 patch.cold 生效；写 content 自动复活
 *   7. 新增 setCold() 与 enforceColdLimits()
 *   8. finalizeDream() 收尾时执行冷存限额
 *   9. buildReinjection() 加 12000 字符预算（P1 交接项）
 *  10. buildProjectSection() 末尾提示冷存条数
 *
 * 另外改 lib/prompts/zh/system-guide.md 加一句冷/热说明。
 *
 * 幂等：全部以标记判定，重跑不重复改。
 * 用法：node patch-meow-cold.mjs [meow-memory根目录] [--dry-run]
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const root = args.find((a) => !a.startsWith('--')) ?? (process.env.MEOW_MEMORY_DIR || 'node_modules/meow-memory')
const bundle = join(root, 'lib/index.js')
const guide = join(root, 'lib/prompts/zh/system-guide.md')

if (!existsSync(bundle)) {
  console.error(`bundle not found: ${bundle}`)
  process.exit(2)
}

const report = []
const misses = []
let src = readFileSync(bundle, 'utf8')
const original = src

/** marker 已存在=跳过；anchor 不存在=MISS（不写文件）；否则替换。 */
function patch(label, marker, anchor, replace) {
  if (src.includes(marker)) {
    report.push(`skip  ${label}`)
    return
  }
  if (!src.includes(anchor)) {
    misses.push(`${label}  (anchor: ${JSON.stringify(anchor.slice(0, 60))}…)`)
    return
  }
  src = src.replace(anchor, replace)
  report.push(`apply ${label}`)
}

// 1) COMMON_COLS
patch(
  'COMMON_COLS + cold',
  'cold INTEGER NOT NULL DEFAULT 0',
  '  last_accessed_at INTEGER\n`;',
  '  last_accessed_at INTEGER,\n  cold INTEGER NOT NULL DEFAULT 0\n`;',
)

// 2) upgrade() 补列
patch(
  'upgrade() add cold',
  '!cols.has("cold")',
  '      if (level === "project" && !cols.has("subcategory")) {',
  '      if (!cols.has("cold")) {\n        this.db.exec(`ALTER TABLE ${level} ADD COLUMN cold INTEGER NOT NULL DEFAULT 0`);\n      }\n      if (level === "project" && !cols.has("subcategory")) {',
)

// 3) list() 默认排除 cold
patch(
  'list() exclude cold',
  'COALESCE(cold, 0) = 0',
  '  list(level, opts = {}) {\n    const where = [];\n    const args = [];',
  '  list(level, opts = {}) {\n    const where = [];\n    const args = [];\n    if (opts.includeCold !== true) where.push("COALESCE(cold, 0) = 0");',
)

// 4) listSearchable() 含 cold
patch(
  'listSearchable() includeCold',
  'status: "active", includeCold: true',
  '    const active2 = this.list(level, { status: "active" });',
  '    const active2 = this.list(level, { status: "active", includeCold: true });',
)

// 5) fromRow 回传 cold
patch(
  'fromRow cold',
  'cold: Number(r.cold ?? 0)',
  '      last_accessed_at: r.last_accessed_at == null ? null : Number(r.last_accessed_at)\n    };',
  '      last_accessed_at: r.last_accessed_at == null ? null : Number(r.last_accessed_at),\n      cold: Number(r.cold ?? 0)\n    };',
)

// 6a) update() 显式 cold
patch(
  'update() patch.cold',
  'if (patch.cold !== void 0)',
  '    if (patch.status !== void 0) push("status", patch.status);',
  '    if (patch.status !== void 0) push("status", patch.status);\n    if (patch.cold !== void 0) push("cold", patch.cold ? 1 : 0);',
)

// 6b) 写 content 自动复活
patch(
  'update() content revive',
  'push("cold", 0)',
  '    if (patch.content !== void 0) push("content", patch.content);',
  '    if (patch.content !== void 0) {\n      push("content", patch.content);\n      push("cold", 0);\n    }',
)

// 7a) setCold()
patch(
  'setCold()',
  'setCold(level, id, cold)',
  '  bumpHit(level, id) {',
  '  setCold(level, id, cold) {\n    this.db.prepare(`UPDATE ${level} SET cold = ? WHERE id = ?`).run(cold ? 1 : 0, id);\n  }\n  bumpHit(level, id) {',
)

// 7b) COLD_LIMITS + enforceColdLimits()
patch(
  'enforceColdLimits()',
  'function enforceColdLimits',
  'var dbCache = /* @__PURE__ */ new Map();',
  `var COLD_LIMITS = { soul: 20, user: 60, rules: 150, project: 200, fact: 400, lesson: 500, topic: 200 };
function enforceColdLimits(db, workspace, dir) {
  const applied = [];
  for (const level of LEVELS) {
    const cap = COLD_LIMITS[level];
    if (!cap || cap <= 0) continue;
    const hot = db.list(level, { status: "active" });
    if (hot.length <= cap) continue;
    const ranked = [...hot].sort(
      (a, b) => a.importance - b.importance || (a.updated_at || 0) - (b.updated_at || 0) || (a.last_accessed_at || 0) - (b.last_accessed_at || 0)
    );
    const toCold = ranked.slice(0, hot.length - cap);
    for (const r of toCold) db.setCold(level, r.id, 1);
    applied.push(\`\${level}: \${hot.length}->\${cap} (cold \${toCold.length})\`);
  }
  return applied;
}
var dbCache = /* @__PURE__ */ new Map();`,
)

// 8) finalizeDream 收尾执行
patch(
  'finalizeDream() cold sweep',
  'cold limits applied',
  '    const stamped = db.stampDream(sessionId, T2);\n    db.finishDream(sessionId, Date.now());',
  '    const stamped = db.stampDream(sessionId, T2);\n    db.finishDream(sessionId, Date.now());\n    try {\n      const coldApplied = enforceColdLimits(db, workspace, dir);\n      if (coldApplied.length > 0) dreamLog(workspace, dir, `cold limits applied: ${coldApplied.join("; ")}`);\n    } catch (e) {\n      dreamLog(workspace, dir, `cold limits error: ${String(e)}`);\n    }',
)

// 9) buildReinjection 字符预算
patch(
  'buildReinjection() char budget',
  'MAX_REINJECT_CHARS',
  '  const text = lines.join("\\n").trimEnd();\n  const replayedIds',
  '  let text = lines.join("\\n").trimEnd();\n  const MAX_REINJECT_CHARS = 12e3;\n  if (text.length > MAX_REINJECT_CHARS) {\n    text = text.slice(0, MAX_REINJECT_CHARS);\n    const cut = text.lastIndexOf("\\n");\n    if (cut > MAX_REINJECT_CHARS * 0.8) text = text.slice(0, cut);\n    text += "\\n\\n…（重注入超出 12000 字，已截断；完整内容用 memory_search / memory_project 查）";\n  }\n  const replayedIds',
)

// 10) buildProjectSection 冷存提示
patch(
  'buildProjectSection() cold hint',
  '条冷存条目未显示',
  '  return { text, ids };\n}\nfunction buildProjectSectionText',
  '  const coldN = db.list("project", { status: "active", includeCold: true }).filter((r) => r.cold === 1 && projectList(r.project).includes(project)).length;\n  const finalText = coldN > 0 ? `${text}\\n（另有 ${coldN} 条冷存条目未显示，memory_search 可召回）` : text;\n  return { text: finalText, ids };\n}\nfunction buildProjectSectionText',
)

// 11) 导出 enforceColdLimits（便于自测与排查）
patch(
  'export enforceColdLimits',
  '  enforceColdLimits,',
  '  MAX_REINJECT_WRITTEN,\n  MemoryDb,',
  '  MAX_REINJECT_WRITTEN,\n  MemoryDb,\n  enforceColdLimits,',
)

if (misses.length > 0) {
  console.error('[FAIL] 以下锚点没匹配上，未写入任何改动：')
  for (const m of misses) console.error('  - ' + m)
  console.error('\n（此时源文件保持原样；请核对 meow-memory 版本或锚点文本）')
  process.exit(3)
}

if (src !== original) {
  if (dryRun) {
    report.push('DRY-RUN：未写入 index.js')
  } else {
    copyFileSync(bundle, `${bundle}.bak-p3cold`)
    writeFileSync(bundle, src, 'utf8')
  }
}

// 11) system-guide 冷/热说明
const GUIDE_LINE =
  '- 记忆分热/冷：热条目参与自动注入与项目段落；超过每层上限的低优先条目转为「冷存」，不进自动注入但 memory_search 仍可召回，写入内容即自动复活。'
let guideNote = ''
if (existsSync(guide)) {
  const text = readFileSync(guide, 'utf8')
  if (text.includes(GUIDE_LINE)) {
    guideNote = 'skip  system-guide 冷/热说明（已存在）'
  } else if (!dryRun) {
    copyFileSync(guide, `${guide}.bak-p3cold`)
    writeFileSync(guide, text.trimEnd() + '\n' + GUIDE_LINE + '\n', 'utf8')
    guideNote = 'apply system-guide 冷/热说明'
  } else {
    guideNote = 'DRY-RUN system-guide 冷/热说明'
  }
} else {
  guideNote = `MISS  system-guide 不存在: ${guide}`
}

console.log(report.join('\n'))
console.log(guideNote)
console.log(`\n${src === original ? 0 : 1} change(s) to index.js in ${root}${dryRun ? '（dry-run）' : ''}`)
