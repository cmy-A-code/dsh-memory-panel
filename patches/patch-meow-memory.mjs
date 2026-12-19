#!/usr/bin/env node
/**
 * Patch meow-memory: add an `injectFirstTurn` switch (default true).
 *
 * Why a patch and not profile config: meow-memory's hosted Config schema is the only
 * allowed key set — keys it does not declare are stripped by the host, and the author's
 * own note in the bundle records that the cordis.patch.yml channel cannot carry extra
 * keys either. So the switch has to exist in the schema first.
 *
 * What it changes (4 spots in lib/index.js + 1 prompt line):
 *   1. CONFIG_DEFAULTS gains `injectFirstTurn: true`
 *   2. the schema gains `injectFirstTurn: z.boolean().default(true)`
 *   3. config validation accepts the key
 *   4. the first-turn injection call is skipped when the switch is off — skipped, not
 *      built-then-discarded, because buildInjection has a markInjected side effect
 *   5. the zh system guide stops claiming a first-turn block is always there
 *
 * Idempotent: re-running on an already patched bundle changes nothing.
 * Usage: node patch-meow-memory.mjs [path/to/meow-memory]
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.argv[2] ?? (process.env.MEOW_MEMORY_DIR || 'node_modules/meow-memory')
const bundle = join(root, 'lib/index.js')
const guide = join(root, 'lib/prompts/zh/system-guide.md')

if (!existsSync(bundle)) {
  console.error(`bundle not found: ${bundle}`)
  process.exit(2)
}

const report = []
let changed = 0

function applyIfMissing(label, text, marker, transform) {
  if (text.includes(marker)) {
    report.push(`skip  ${label}（已打过）`)
    return text
  }
  const next = transform(text)
  if (next === text) {
    report.push(`MISS  ${label}（锚点没匹配上，需要人工看一眼）`)
    return text
  }
  changed += 1
  report.push(`apply ${label}`)
  return next
}

let src = readFileSync(bundle, 'utf8')
const original = src

// 1) CONFIG_DEFAULTS
src = applyIfMissing('CONFIG_DEFAULTS', src, 'injectFirstTurn: true', (t) =>
  t.replace('var CONFIG_DEFAULTS = {\n  enabled: true,', 'var CONFIG_DEFAULTS = {\n  enabled: true,\n  injectFirstTurn: true,'),
)

// 2) Config schema
src = applyIfMissing('schema', src, 'injectFirstTurn: z2', (t) =>
  t.replace(
    '  enabled: z2.boolean().default(true),',
    '  enabled: z2.boolean().default(true),\n  /** 首轮是否注入长期记忆块（null 记忆指针）。false=按需读取：不注入、不 markInjected。 */\n  injectFirstTurn: z2.boolean().default(true),',
  ),
)
if (!src.includes('injectFirstTurn: z2')) {
  // z2 may be aliased differently in a future build
  src = src.replace(
    /(\benabled:\s*\w+\.boolean\(\)\.default\(true\),)/,
    '$1\n  injectFirstTurn: (typeof z2 !== "undefined" ? z2 : z).boolean().default(true),',
  )
}

// 3) validation
src = applyIfMissing('validate', src, 'reqBool("injectFirstTurn")', (t) =>
  t.replace('  reqBool("enabled");', '  reqBool("enabled");\n  reqBool("injectFirstTurn");'),
)

// 4) skip the first-turn injection entirely
src = applyIfMissing('first-turn call site', src, 'injectFirstTurn === false ? null', (t) =>
  t.replace(
    '          const injected = buildInjection(db, ws, sid, firstText, {',
    '          const injected = resolved.injectFirstTurn === false ? null : buildInjection(db, ws, sid, firstText, {',
  ),
)

if (src !== original) {
  copyFileSync(bundle, `${bundle}.bak-injectswitch`)
  writeFileSync(bundle, src, 'utf8')
}

// 5) prompt wording
if (existsSync(guide)) {
  let text = readFileSync(guide, 'utf8')
  const final =
    '- 记忆默认按需读取：首轮快照与每消息关键词命中都不再自动注入（省上下文）——需要记忆时自己调 memory_search 检索、memory_project 取项目全景、memory_read 看单条全文。'
  const legacy = '- 你会时常收到相关记忆的自动注入（首轮长期记忆 + 每消息关键词命中），无需操作；'
  if (text.includes(final)) {
    report.push('skip  system-guide 文案（已是最终版）')
  } else if (/^- 记忆默认按需读取：[^\n]*$/m.test(text)) {
    copyFileSync(guide, `${guide}.bak-injectswitch`)
    writeFileSync(guide, text.replace(/^- 记忆默认按需读取：[^\n]*$/m, final), 'utf8')
    changed += 1
    report.push('apply system-guide 文案（从中间态改为两条都关）')
  } else if (text.includes(legacy)) {
    copyFileSync(guide, `${guide}.bak-injectswitch`)
    writeFileSync(guide, text.replace(legacy, final), 'utf8')
    changed += 1
    report.push('apply system-guide 文案（从原文改）')
  } else {
    report.push('MISS  system-guide 文案（原文没匹配上）')
  }
}

console.log(report.join('\n'))
console.log(`\n${changed} change(s) written to ${root}`)
