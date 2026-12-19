/**
 * Node-side smoke test for dsh-memory-panel's client half.
 *
 * The real host gives the browser React + a slot registry. Here we hand the bundle a
 * minimal React shim (hooks + a tiny recursive renderer that collects markup) and a
 * fake slots service, then render both panels against fixture data. It catches the
 * failures that matter without a browser: broken h() usage, bad string building,
 * undefined access on real-shaped rows, and mis-registered slots.
 */
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'

const CLIENT = process.argv[2]
if (!CLIENT) {
  console.error('usage: node client-smoke.mjs <path/to/lib/client.js>')
  process.exit(2)
}

/* ── React shim ─────────────────────────────────────────────────────────────── */

let instances = new Map()
let cursor = null
let dirty = false
const pendingEffects = []

function createElement(type, props, ...children) {
  return { __n: 1, type, props: props || {}, children: children.flat(Infinity) }
}

function instanceFor(path) {
  let inst = instances.get(path)
  if (!inst) {
    inst = { hooks: [], idx: 0, effects: new Set() }
    instances.set(path, inst)
  }
  return inst
}

function hookSlot(init) {
  const inst = cursor
  const i = inst.idx++
  if (!(i in inst.hooks)) inst.hooks[i] = typeof init === 'function' ? init() : init
  const set = (next) => {
    const value = typeof next === 'function' ? next(inst.hooks[i]) : next
    if (Object.is(value, inst.hooks[i])) return
    inst.hooks[i] = value
    dirty = true
  }
  return [inst.hooks[i], set]
}

const React = {
  createElement,
  Fragment: Symbol('Fragment'),
  useState: hookSlot,
  useRef(init) {
    const inst = cursor
    const i = inst.idx++
    if (!(i in inst.hooks)) inst.hooks[i] = { current: init }
    return inst.hooks[i]
  },
  useMemo(fn) {
    const inst = cursor
    inst.idx += 1
    return fn()
  },
  useCallback(fn) {
    const inst = cursor
    inst.idx += 1
    return fn
  },
  useEffect(fn) {
    const inst = cursor
    const i = inst.idx++
    if (!inst.effects.has(i)) {
      inst.effects.add(i)
      pendingEffects.push(fn)
    }
  },
}

/* ── tiny renderer ──────────────────────────────────────────────────────────── */

function renderNode(node, path) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((child, i) => renderNode(child, `${path}/${i}`)).join('')
  const type = node.type
  const props = node.props || {}
  const kids = node.children && node.children.length ? node.children : props.children !== undefined ? [props.children] : []
  if (typeof type === 'function') {
    const inst = instanceFor(path)
    const previous = cursor
    cursor = inst
    inst.idx = 0
    let out
    try {
      out = type(props)
    } finally {
      cursor = previous
    }
    return renderNode(out, `${path}>${type.name || 'Comp'}`)
  }
  if (typeof type === 'string') {
    const inner = kids.map((child, i) => renderNode(child, `${path}/${i}`)).join('')
    const attrs = []
    if (props.className) attrs.push(`class="${props.className}"`)
    if (props.onClick) attrs.push('data-click="1"')
    return `<${type}${attrs.length ? ' ' + attrs.join(' ') : ''}>${inner}</${type}>`
  }
  return ''
}

async function render(Component, props, passes = 8) {
  instances = new Map()
  let out = ''
  for (let p = 0; p < passes; p += 1) {
    dirty = false
    pendingEffects.length = 0
    out = renderNode(createElement(Component, props), 'root')
    for (const effect of pendingEffects) effect()
    pendingEffects.length = 0
    await new Promise((resolve) => setImmediate(resolve))
    if (!dirty) break
  }
  return out
}

/* ── fixtures ───────────────────────────────────────────────────────────────── */

function row(level, id, content, extra = {}) {
  return {
    level,
    id,
    title: null,
    content,
    importance: 2,
    keywords: ['关键', '词'],
    status: 'active',
    corrected: 0,
    project: level === 'project' ? 'dsh' : null,
    subcategory: level === 'project' ? 'ops' : null,
    goal: level === 'topic' ? '让面板能用' : null,
    created_at: Date.now() - 8.64e7,
    updated_at: Date.now() - 3.6e6,
    hit_count: 0,
    ...extra,
  }
}

const ROWS = [
  row('user', '0mvv00001-u1', '用户希望系统/软件故障类问题直接动手修而不是只给建议。'),
  row('project', '0mvv00002-p1', 'dsh-memory-panel 记忆面板落脚在 desktop profile 的 node_modules。'),
  row('fact', '0mvv00003-f1', '桌面应用 web 服务跑在 127.0.0.1:19387，profile=desktop。'),
  row('lesson', '0mvv00004-l1', 'meow-memory 主库不 checkpoint，新连接一律 SQLITE_NOTADB。'.repeat(6), {
    importance: 3,
  }),
  row('rules', '0mvv00005-r1', '排障类任务默认静默只读取证。', { project: null }),
  row('topic', '0mvv00006-t1', '给 DSH 做记忆与 SOUL 面板。', { project: null }),
  row('soul', '0mvv00007-s1', '我是简洁直接的助手，思考用中文。', { importance: 4 }),
  row('fact', '0mvv00008-f2', '已被归档的一条。', { status: 'archived', project: null }),
]

function statePayload(rows, extra = {}) {
  const counts = { soul: 0, user: 0, project: 0, fact: 0, lesson: 0, topic: 0, rules: 0 }
  for (const r of rows) counts[r.level] = (counts[r.level] || 0) + 1
  return {
    ok: true,
    dir: '.dsh-meow',
    workspaces: [{ id: 'w1', title: 'chatbox-history', path: 'D:\\ws\\chatbox-history', dbPath: 'x', exists: true, counts: null, error: null }],
    workspace: { id: 'w1', title: 'chatbox-history', path: 'D:\\ws\\chatbox-history' },
    dbPath: 'D:\\ws\\chatbox-history\\.dsh-meow\\memory.db',
    counts,
    rows,
    error: null,
    projects: ['dsh'],
    agents: {
      path: 'D:\\DSH\\home\\AGENTS.md',
      text: '## 一、SOUL\n\n### 性格与语气\n\n- 简洁直接。',
      reason: null,
    },
    meowFailure: null,
    ...extra,
  }
}

let served = statePayload(ROWS)
const posts = []

const sandboxFetch = async (url, opts = {}) => {
  const href = String(url)
  if (opts.method === 'POST') {
    posts.push({ url: href, body: JSON.parse(opts.body || '{}') })
    return { ok: true, status: 200, json: async () => ({ ok: true, id: 'new', results: [{ workspace: 'w', ok: true, mode: 'update' }] }) }
  }
  return { ok: true, status: 200, json: async () => served }
}

/* ── load the bundle ────────────────────────────────────────────────────────── */

const source = readFileSync(CLIENT, 'utf8')
let captured = null
const sandbox = {
  window: { __ModuleLoader__: { load: (spec) => (captured = spec) } },
  document: {
    createElement: () => ({ dataset: {}, textContent: '', appendChild() {} }),
    head: { appendChild() {} },
  },
  fetch: sandboxFetch,
  console,
  setTimeout,
  clearTimeout,
  setImmediate,
}
sandbox.globalThis = sandbox
createContext(sandbox)
runInContext(source, sandbox, { filename: 'client.js' })

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

check('bundle 调用了 window.__ModuleLoader__.load', captured !== null)
check('模块 id 正确', captured?.id === 'dsh-memory-panel', String(captured?.id))

let internals = null
sandbox.__dsh_memory_panel_internals = (value) => (internals = value)
runInContext(source, sandbox, { filename: 'client.js#2' })

const plugin = captured.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})

check('内部件钩子交出了组件', internals !== null && typeof internals.MemoryPanel === 'function')

check('factory 返回 { inject, apply }', Array.isArray(plugin?.inject) && typeof plugin?.apply === 'function', JSON.stringify(plugin?.inject))

const registrations = []
plugin.apply({
  slots: {
    inject: (name, cb) => cb('agent'),
    register: (spec, Component) => {
      registrations.push({ name: spec.name, spec, Component })
      return () => {}
    },
    get: () => null,
  },
})

const panellist = registrations.filter((r) => r.name === 'sidebar.panellist')
const mains = registrations.filter((r) => r.name === 'main')
check('注册了 2 个侧栏入口', panellist.length === 2, panellist.map((r) => r.spec.label).join(','))
check('注册了 2 个 main 面板', mains.length === 2, mains.map((r) => r.spec.key).join(','))
check(
  '侧栏 id 与 main key 对齐',
  panellist.every((p) => mains.some((m) => m.spec.key === p.spec.id)),
  JSON.stringify({ ids: panellist.map((p) => p.spec.id), keys: mains.map((m) => m.spec.key) }),
)
check('入口有中文标签', panellist.every((p) => typeof p.spec.label === 'string' && p.spec.label.length > 0))

/* ── render: memory panel with data ─────────────────────────────────────────── */

const MemoryPanel = internals.MemoryPanel
const SoulPanel = internals.SoulPanel
const Card = internals.Card
const Editor = internals.Editor

served = statePayload(ROWS)
const memoryHtml = await render(MemoryPanel, {})
check('记忆面板渲染出内容', memoryHtml.length > 500, `len=${memoryHtml.length}`)
check('显示总条数', memoryHtml.includes('共 8 条'), memoryHtml.match(/共 \d+ 条[^<]*/)?.[0] || '未找到')
check('渲染了层级标签', ['灵魂', '用户', '项目', '事实', '教训', '话题', '准则'].every((t) => memoryHtml.includes(t)))
check('渲染了条目正文', memoryHtml.includes('dsh-memory-panel 记忆面板落脚在'))
check('长条目有展开按钮', memoryHtml.includes('展开'))
check('有编辑与归档操作', memoryHtml.includes('编辑') && memoryHtml.includes('归档'))
check('active 条目计数正确', memoryHtml.includes('active 7'), (memoryHtml.match(/active \d+/g) || []).join('|'))
check('显示了数据库路径', memoryHtml.includes('memory.db'))

/* ── render: memory panel empty ─────────────────────────────────────────────── */

served = statePayload([])
const emptyHtml = await render(MemoryPanel, {})
check('空库给出提示', emptyHtml.includes('还没有记忆'), `len=${emptyHtml.length}`)

/* ── render: soul panel ─────────────────────────────────────────────────────── */

served = statePayload(ROWS)
const soulHtml = await render(SoulPanel, {})
check('灵魂面板渲染出内容', soulHtml.length > 500, `len=${soulHtml.length}`)
check('灵魂面板有同步按钮', soulHtml.includes('写进所有工作区'))
check('灵魂面板有 AGENTS.md 对照', soulHtml.includes('AGENTS.md') && soulHtml.includes('性格与语气'))
check('灵魂面板渲染 soul 条目', soulHtml.includes('简洁直接的助手'))
check('灵魂面板说明首轮注入', soulHtml.includes('关于你'))

/* ── render: card states ────────────────────────────────────────────────────── */

const archived = await render(Card, {
  row: row('fact', 'x1', '归档的条目', { status: 'archived' }),
  workspace: 'W',
  onChanged: async () => {},
})
check('归档卡片标出「已归档」', archived.includes('已归档'))

const stale = await render(Card, {
  row: row('project', 'x2', '完结的项目条目', { status: 'stale', subcategory: 'todo' }),
  workspace: 'W',
  onChanged: async () => {},
})
check('完结卡片标出「已完结」', stale.includes('已完结'))
check('项目条目显示子类', stale.includes('todo'))

/* ── editor renders and saves ───────────────────────────────────────────────── */

const editorProps = {
  row: { ...row('lesson', 'x3', '待改的一行'), __workspace: 'W' },
  onCancel: () => {},
  onSaved: async () => {},
}
const editorHtml = await render(Editor, editorProps, 2)
check('编辑器渲染出保存按钮', editorHtml.includes('保存'))

/* ── icons ──────────────────────────────────────────────────────────────────── */

const iconHtml = await render(internals.MemoryIcon, { size: 20 })
const soulIconHtml = await render(internals.SoulIcon, { size: 20 })
check('记忆图标是 svg', iconHtml.startsWith('<svg'))
check('灵魂图标是 svg', soulIconHtml.startsWith('<svg'))

/* ── summary ────────────────────────────────────────────────────────────────── */

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
  console.log('failed: ' + failed.map((f) => f.name).join('; '))
  process.exit(1)
}
