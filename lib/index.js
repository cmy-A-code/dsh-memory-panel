/**
 * dsh-memory-panel — Host half.
 *
 * Two jobs:
 *   1. Read / write the meow-memory SQLite store on behalf of the browser panels.
 *   2. Expose the global AGENTS.md soul section read-only, so the soul panel can
 *      show what the agent actually receives on every first turn.
 *
 * Why it goes through meow-memory's own `getDb()` instead of opening the database
 * itself: meow-memory keeps the main database file un-checkpointed (all pages live
 * in `memory.db-wal`), so a second connection — in this process or any other —
 * fails with SQLITE_NOTADB. Its module-level `getDb()` cache hands back the live
 * connection, which is the only one that can read the store. Importing the same
 * package from the same profile yields the same ES module instance, hence the
 * same cache.
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

export const name = 'dsh-memory-panel'

export const inject = ['webServer']

const LEVELS = ['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules']
const API = '/memory-panel/api'
const BODY_LIMIT = 4 * 1024 * 1024
const DEFAULT_DIR = '.dsh-meow'

/** SOUL 的单一源目录（Chatbox 侧 capture 目录；DSH 侧编辑的也是它）。 */
const DEFAULT_SOUL_DIR = process.env.CHATBOX_SOUL_DIR || ''
const TOOLS_DIR = process.env.DSH_TOOLS_DIR || ''
let soulDir = DEFAULT_SOUL_DIR

function soulFiles() {
  return {
    dir: soulDir,
    content: join(soulDir, 'soul-content.md'),
    meta: join(soulDir, 'capture-meta.json'),
  }
}

/**
 * 跑一个 tools 下的同步脚本。Electron 主进程里 process.execPath 是 electron.exe，
 * 直接 spawn 会把它当 app 启动；ELECTRON_RUN_AS_NODE=1 让它按纯 node 跑。
 */
function runToolsScript(name, args = [], timeout = 60000) {
  const script = join(TOOLS_DIR, name)
  if (!existsSync(script)) return { code: -1, stdout: '', stderr: `脚本不存在: ${script}`, error: null }
  try {
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    return {
      code: typeof result.status === 'number' ? result.status : -1,
      stdout: (result.stdout ?? '').trim(),
      stderr: (result.stderr ?? '').trim(),
      error: result.error !== undefined ? String(result.error.message ?? result.error) : null,
    }
  } catch (error) {
    return { code: -1, stdout: '', stderr: '', error: error instanceof Error ? error.message : String(error) }
  }
}

let meowPromise = null
let meowFailure = null

function loadMeow() {
  if (meowPromise === null) {
    meowPromise = import('meow-memory').then(
      (mod) => {
        if (typeof mod?.getDb !== 'function') throw new Error('meow-memory 没有导出 getDb（版本不匹配？）')
        return mod
      },
      (error) => {
        meowFailure = error instanceof Error ? error.message : String(error)
        throw new Error(meowFailure)
      },
    )
  }
  return meowPromise
}

function writeJson(res, status, body) {
  try {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  } catch {
    /* peer already gone */
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buf.length
      if (size > BODY_LIMIT) {
        reject(new Error('请求体过大'))
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => {
      if (chunks.length === 0) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
    req.on('error', (error) => reject(error instanceof Error ? error : new Error(String(error))))
  })
}

function queryOf(req) {
  try {
    return new URL(req.url ?? '/', 'http://localhost').searchParams
  } catch {
    return new URLSearchParams()
  }
}

function headerOf(headers, key) {
  if (headers === undefined || headers === null) return undefined
  if (typeof headers.get === 'function') {
    const value = headers.get(key)
    if (typeof value === 'string') return value
  }
  const value = headers[key]
  return typeof value === 'string' ? value : undefined
}

function isLoopback(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]' || hostname === '::1') return true
  const parts = hostname.split('.')
  return parts.length === 4 && parts[0] === '127' && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
}

/**
 * Same posture as meow-memory's own routes: ask the connection service to reject
 * the request, and fall back to a loopback/trusted-host fence when it has no
 * rejection hook. The memory store is private, so an unguarded route is not an
 * option.
 */
function makeGate(ctx) {
  return (handler) => (req, res) => {
    let connection = null
    try {
      connection = ctx.get?.('connection') ?? null
    } catch {
      connection = null
    }
    const reject = connection?.requestRejection
    if (typeof reject === 'function') {
      try {
        const rejection = reject.call(connection, req)
        if (rejection !== undefined && rejection !== null) {
          res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
          res.end(rejection === 401 ? 'unauthorized' : 'forbidden')
          return
        }
      } catch {
        res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('connection service failed')
        return
      }
      handler(req, res)
      return
    }
    const hostHeader = headerOf(req?.headers, 'host')
    if (typeof hostHeader !== 'string' || hostHeader.length === 0) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('forbidden')
      return
    }
    const hostname = hostHeader.startsWith('[') ? hostHeader.slice(0, hostHeader.indexOf(']') + 1) : hostHeader.split(':')[0]
    if (!isLoopback(hostname)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('forbidden')
      return
    }
    if (headerOf(req?.headers, 'sec-fetch-site') === 'cross-site') {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('forbidden')
      return
    }
    handler(req, res)
  }
}

/** Every workspace the registry knows, normalised. */
function workspacesOf(ctx) {
  const out = []
  const seen = new Set()
  const push = (raw) => {
    const path = raw?.path ?? raw?.root ?? raw?.cwd ?? raw?.rootPath ?? raw?.directory
    if (typeof path !== 'string' || path.length === 0) return
    const key = path.replace(/[\\/]+$/, '').toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      id: String(raw?.id ?? path),
      title: String(raw?.title ?? raw?.name ?? ''),
      path: path.replace(/[\\/]+$/, ''),
    })
  }
  let registry = null
  try {
    registry = ctx.get?.('workspaceRegistry') ?? null
  } catch {
    registry = null
  }
  if (registry !== null && typeof registry.list === 'function') {
    try {
      for (const raw of registry.list() ?? []) push(raw)
    } catch {
      /* registry not ready */
    }
  }
  return out
}

function normalizePath(value) {
  return typeof value === 'string' ? value.replace(/[\\/]+$/, '') : ''
}

function mkdirSafe(dir) {
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  } catch {
    /* caller surfaces the write error */
  }
}

/** 读 SOUL 源状态：内容、长度、是否 DSH 侧改过还没推回。 */
function soulSourceState(options = {}) {
  const withContent = options.withContent !== false
  const f = soulFiles()
  const exists = existsSync(f.content)
  const content = exists ? readFileSync(f.content, 'utf8') : ''
  let meta = null
  try {
    meta = existsSync(f.meta) ? JSON.parse(readFileSync(f.meta, 'utf8')) : null
  } catch {
    meta = null
  }
  let soulMtime = 0
  let metaMtime = 0
  try {
    soulMtime = exists ? statSync(f.content).mtimeMs : 0
    metaMtime = existsSync(f.meta) ? statSync(f.meta).mtimeMs : 0
  } catch {
    /* fall through with zeros */
  }
  return {
    ok: true,
    dir: f.dir,
    path: f.content,
    exists,
    chars: content.length,
    ...(withContent ? { content } : {}),
    meta,
    unpushed: soulMtime > metaMtime + 1500,
    chatboxOnline: false,
  }
}

function findWorkspace(ctx, requested) {
  const all = workspacesOf(ctx)
  const want = normalizePath(requested).toLowerCase()
  if (want.length === 0) return all[0] ?? null
  return all.find((ws) => ws.path.toLowerCase() === want) ?? null
}

function dbPathOf(meow, workspace, dir) {
  try {
    return meow.memoryDbPath(workspace, dir)
  } catch {
    return join(workspace, dir, 'memory.db')
  }
}

function normalizeKeywords(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter((v) => v.length > 0)
  if (typeof value === 'string') {
    return value
      .split(/[,，、;；\s]+/)
      .map((v) => v.trim())
      .filter((v) => v.length > 0)
  }
  return []
}

function shapeRow(level, row) {
  return {
    level,
    id: String(row.id),
    title: row.title ?? null,
    content: String(row.content ?? ''),
    importance: Number(row.importance ?? 1),
    keywords: Array.isArray(row.keywords) ? row.keywords : [],
    status: String(row.status ?? 'active'),
    corrected: Number(row.corrected ?? 0),
    project: row.project ?? null,
    subcategory: row.subcategory ?? null,
    goal: row.goal ?? null,
    created_at: Number(row.created_at ?? 0),
    updated_at: Number(row.updated_at ?? 0),
    hit_count: Number(row.hit_count ?? 0),
  }
}

function countsOf(db) {
  const counts = {}
  for (const level of LEVELS) {
    try {
      counts[level] = db.count(level)
    } catch {
      counts[level] = 0
    }
  }
  return counts
}

function rowsOf(db) {
  const rows = []
  for (const level of LEVELS) {
    let list = []
    try {
      list = db.list(level, {})
    } catch {
      list = []
    }
    for (const row of list) rows.push(shapeRow(level, row))
  }
  rows.sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0))
  return rows
}

function safeProjects(db) {
  if (db === null) return []
  try {
    return db.listProjectNames()
  } catch {
    return []
  }
}

/** The soul block of the generated AGENTS.md, verbatim, when it exists. */
function agentsSoulOf(meow) {
  let home = ''
  try {
    home = typeof meow?.dshHomeDir === 'function' ? meow.dshHomeDir() : ''
  } catch {
    home = ''
  }
  if (home.length === 0) home = process.env.DSH_HOME ?? ''
  if (home.length === 0) return { path: null, text: null, reason: '找不到 DSH_HOME' }
  const file = join(home, 'AGENTS.md')
  if (!existsSync(file)) return { path: file, text: null, reason: 'AGENTS.md 不存在' }
  try {
    const text = readFileSync(file, 'utf8')
    const start = text.indexOf('## 一、SOUL')
    const from = start >= 0 ? start : text.indexOf('## ')
    if (from < 0) return { path: file, text: null, reason: 'AGENTS.md 里没有 SOUL 段' }
    const rest = text.slice(from)
    const next = rest.indexOf('\n## ', 1)
    return { path: file, text: (next >= 0 ? rest.slice(0, next) : rest).trim(), reason: null }
  } catch (error) {
    return { path: file, text: null, reason: error instanceof Error ? error.message : String(error) }
  }
}

function stateOf(ctx, meow, dir, requested) {
  const workspaces = workspacesOf(ctx)
  const selected = findWorkspace(ctx, requested)
  // Only touch the selected workspace's database: opening another workspace would
  // create a connection whose store may not be checkpointed yet.
  const enriched = workspaces.map((ws) => {
    const dbPath = dbPathOf(meow, ws.path, dir)
    return { ...ws, dbPath, exists: existsSync(dbPath), counts: null, error: null }
  })
  const target = selected ?? workspaces[0] ?? null
  let db = null
  let rows = []
  let counts = null
  let error = null
  let dbPath = null
  if (target !== null) {
    dbPath = dbPathOf(meow, target.path, dir)
    try {
      db = meow.getDb(target.path, dir)
      rows = rowsOf(db)
      counts = countsOf(db)
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
  }
  return {
    ok: error === null,
    dir,
    workspaces: enriched,
    workspace: target,
    dbPath,
    counts,
    rows,
    error,
    agents: agentsSoulOf(meow),
    projects: safeProjects(db),
    meowFailure,
  }
}

function mountRoutes(ctx, ws, routeDisposers, dir) {
  const gate = makeGate(ctx)
  const register = (path, handler) => {
    try {
      routeDisposers.push(ctx.effect(() => ws.register({ kind: 'exact', path, handler: gate(handler) })))
    } catch (error) {
      ctx.logger?.warn?.(`dsh-memory-panel: 路由 ${path} 注册失败: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  register(`${API}/state`, (req, res) => {
    void (async () => {
      try {
        const meow = await loadMeow()
        writeJson(res, 200, stateOf(ctx, meow, dir, queryOf(req).get('workspace') ?? ''))
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error), meowFailure })
      }
    })()
  })

  register(`${API}/update`, (req, res) => {
    void (async () => {
      try {
        const body = await readJsonBody(req)
        const meow = await loadMeow()
        const target = findWorkspace(ctx, body.workspace)
        if (target === null) return writeJson(res, 404, { ok: false, error: '未知工作区' })
        const level = String(body.level ?? '')
        if (!LEVELS.includes(level)) return writeJson(res, 400, { ok: false, error: '非法层级' })
        const id = String(body.id ?? '')
        if (id.length === 0) return writeJson(res, 400, { ok: false, error: '缺少 id' })
        const src = body.patch ?? {}
        const patch = {}
        if (typeof src.content === 'string') patch.content = src.content
        if (typeof src.title === 'string') patch.title = src.title.length > 0 ? src.title : null
        if (src.importance !== undefined) patch.importance = Math.max(1, Number(src.importance) || 1)
        if (src.keywords !== undefined) patch.keywords = normalizeKeywords(src.keywords)
        if (typeof src.status === 'string' && ['active', 'stale', 'archived'].includes(src.status)) patch.status = src.status
        if (typeof src.project === 'string') patch.project = src.project
        if (typeof src.subcategory === 'string') patch.subcategory = src.subcategory
        if (typeof src.goal === 'string') patch.goal = src.goal
        const changed = meow.getDb(target.path, dir).update(level, id, patch)
        if (!changed) return writeJson(res, 409, { ok: false, error: '没写进去（id 不唯一或无需改动）' })
        writeJson(res, 200, { ok: true })
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    })()
  })

  register(`${API}/create`, (req, res) => {
    void (async () => {
      try {
        const body = await readJsonBody(req)
        const meow = await loadMeow()
        const target = findWorkspace(ctx, body.workspace)
        if (target === null) return writeJson(res, 404, { ok: false, error: '未知工作区' })
        const level = String(body.level ?? '')
        if (!LEVELS.includes(level)) return writeJson(res, 400, { ok: false, error: '非法层级' })
        const content = String(body.content ?? '').trim()
        if (content.length === 0) return writeJson(res, 400, { ok: false, error: '内容不能为空' })
        const db = meow.getDb(target.path, dir)
        const row = db.insert({
          level,
          content,
          title: typeof body.title === 'string' && body.title.length > 0 ? body.title : null,
          importance: Math.max(1, Number(body.importance) || 1),
          keywords: normalizeKeywords(body.keywords),
          status: 'active',
          project: typeof body.project === 'string' && body.project.length > 0 ? body.project : level === 'project' ? '未命名项目' : null,
          subcategory:
            typeof body.subcategory === 'string' && body.subcategory.length > 0 ? body.subcategory : level === 'project' ? 'overview' : null,
          goal: typeof body.goal === 'string' && body.goal.length > 0 ? body.goal : null,
        })
        writeJson(res, 200, { ok: true, id: row.id, level })
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    })()
  })

  // Push one soul text into every workspace that runs meow-memory. The store itself
  // is per-workspace, so this is what makes the soul panel "global".
  register(`${API}/soul-sync`, (req, res) => {
    void (async () => {
      try {
        const body = await readJsonBody(req)
        const meow = await loadMeow()
        const content = String(body.content ?? '').trim()
        if (content.length === 0) return writeJson(res, 400, { ok: false, error: '内容不能为空' })
        const all = workspacesOf(ctx)
        const wanted = Array.isArray(body.workspaces) ? body.workspaces.map((p) => normalizePath(String(p)).toLowerCase()) : []
        const targets = wanted.length > 0 ? all.filter((ws) => wanted.includes(ws.path.toLowerCase())) : all
        const results = []
        for (const wsTarget of targets) {
          try {
            const db = meow.getDb(wsTarget.path, dir)
            const existing = db.list('soul', { status: 'active' })
            if (existing.length > 0) {
              results.push({ workspace: wsTarget.path, ok: db.update('soul', existing[0].id, { content }), id: existing[0].id, mode: 'update' })
            } else {
              const row = db.insert({ level: 'soul', content, importance: 4, keywords: [], status: 'active' })
              results.push({ workspace: wsTarget.path, ok: true, id: row.id, mode: 'create' })
            }
          } catch (error) {
            results.push({ workspace: wsTarget.path, ok: false, error: error instanceof Error ? error.message : String(error) })
          }
        }
        writeJson(res, 200, { ok: results.every((r) => r.ok), results })
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    })()
  })

  // ── 全局 SOUL 源（soul-content.md）────────────────────────────────────────
  // Chatbox 与 DSH 的共同源：Chatbox 侧有 capture（Chatbox→文件），这里补上 DSH 侧的
  // 读写权 + 推回 Chatbox，以及重新生成 AGENTS.md。
  register(`${API}/soul-source`, (req, res) => {
    if (req.method === 'POST') {
      void (async () => {
        try {
          const body = await readJsonBody(req)
          const content = String(body.content ?? '')
          if (content.trim().length === 0) return writeJson(res, 400, { ok: false, error: '内容不能为空' })
          const f = soulFiles()
          mkdirSafe(f.dir)
          if (existsSync(f.content)) {
            try {
              writeFileSync(`${f.content}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`, readFileSync(f.content, 'utf8'), 'utf8')
            } catch {
              /* backup is best effort */
            }
          }
          writeFileSync(f.content, content, 'utf8')
          writeJson(res, 200, { ok: true, ...soulSourceState() })
        } catch (error) {
          writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      })()
      return
    }
    void (async () => {
      try {
        const state = soulSourceState()
        try {
          const probe = await fetch('http://127.0.0.1:9222/json/list', { signal: AbortSignal.timeout(2500) })
          state.chatboxOnline = probe.ok
        } catch {
          state.chatboxOnline = false
        }
        writeJson(res, 200, state)
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    })()
  })

  // DSH 侧改完 soul-content.md 后：重新生成 AGENTS.md（下一个会话生效）
  register(`${API}/soul-regen`, (req, res) => {
    void (async () => {
      try {
        const out = runToolsScript('sync-agents-md.mjs', ['--no-capture'], 90000)
        writeJson(res, out.code === 0 ? 200 : 500, {
          ok: out.code === 0,
          script: 'sync-agents-md.mjs',
          code: out.code,
          out: `${out.stdout}\n${out.stderr}`.trim().slice(0, 4000),
          ...soulSourceState({ withContent: false }),
        })
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    })()
  })

  // DSH 侧改完 soul-content.md 后：推回 Chatbox（写 IndexedDB + 刷新其页面）
  register(`${API}/soul-push`, (req, res) => {
    void (async () => {
      try {
        const body = await readJsonBody(req)
        const args = body.dryRun === true ? ['--dry-run'] : []
        const out = runToolsScript('push-chatbox-soul.mjs', args, 90000)
        writeJson(res, out.code === 0 ? 200 : out.code === 3 ? 409 : 500, {
          ok: out.code === 0,
          script: 'push-chatbox-soul.mjs',
          code: out.code,
          out: `${out.stdout}\n${out.stderr}`.trim().slice(0, 4000),
          ...soulSourceState({ withContent: false }),
        })
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    })()
  })

  ctx.logger?.info?.('dsh-memory-panel: /memory-panel/api 路由已注册')
}

export function apply(ctx, config) {
  const dir = typeof config?.projectDir === 'string' && config.projectDir.length > 0 ? config.projectDir : DEFAULT_DIR
  soulDir = typeof config?.soulDir === 'string' && config.soulDir.length > 0 ? config.soulDir : DEFAULT_SOUL_DIR
  const routeDisposers = []
  let timer = 0
  const tryMount = (attempt) => {
    let ws = null
    try {
      ws = ctx.get?.('webServer') ?? null
    } catch {
      ws = null
    }
    if (ws !== null && typeof ws.register === 'function') {
      mountRoutes(ctx, ws, routeDisposers, dir)
      if (config?.selfTest === true) void runSelfTest(ctx, dir)
      return
    }
    if (attempt < 20) timer = setTimeout(() => tryMount(attempt + 1), 1_000)
    else ctx.logger?.warn?.('dsh-memory-panel: webServer 20s 内未就绪，面板 API 未注册')
  }
  tryMount(0)
  ctx.on('dispose', () => {
    if (timer !== 0) clearTimeout(timer)
    for (const dispose of routeDisposers) {
      try {
        dispose()
      } catch {
        /* already gone */
      }
    }
  })
}

/** Development aid: write one JSON snapshot of the host side to the temp dir so it
 *  can be inspected without going through the browser auth gate. */
async function runSelfTest(ctx, dir) {
  const file = join(tmpdir(), 'dsh-memory-panel-selftest.json')
  const out = { at: new Date().toISOString(), dir, results: [] }
  try {
    const meow = await loadMeow()
    out.meowLoaded = true
    const all = workspacesOf(ctx)
    out.workspaces = all.map((w) => w.path)
    for (const ws of all.slice(0, 8)) {
      try {
        const state = stateOf(ctx, meow, dir, ws.path)
        out.results.push({
          workspace: ws.path,
          ok: state.ok,
          error: state.error,
          counts: state.counts,
          rows: state.rows.length,
          dbPath: state.dbPath,
        })
      } catch (error) {
        out.results.push({ workspace: ws.path, crash: error instanceof Error ? error.message : String(error) })
      }
    }
  } catch (error) {
    out.meowLoaded = false
    out.error = error instanceof Error ? error.message : String(error)
  }
  try {
    writeFileSync(file, JSON.stringify(out, null, 2), 'utf8')
  } catch {
    /* best effort */
  }
}
