// dsh-memory-panel — Client half.
//
// 注册契约（与本机 0.2.0-rc.2 核对过）：
//   · 入口由 package.json 的 exports["./client"] 指到这里，宿主用 /plugins 路由发给浏览器；
//   · 本文件只做一件事：window.__ModuleLoader__.load() 登记工厂，工厂返回 { inject, apply }；
//   · 模块表只有 react / react/jsx-runtime / react-dom / react-dom/client / @deepseek-ai/cordis /
//     dsh-client-store / dsh-client-ui-slots / dsh-client-ui-primitives / dsh-client-ui-dockkit。
//     这里只用 react。
//
// 占的座位：
//   · sidebar.panellist —— 左栏两个入口（记忆 / 灵魂），点它由 layout 切到对应 main 面板；
//   · main（keyed）—— 两块中央面板，key 与 panellist 的 id 一致。
//
// 数据全部来自 Host 半：GET /memory-panel/api/state、POST .../update、.../create、.../soul-sync。
window.__ModuleLoader__.load({
  id: 'dsh-memory-panel',
  factory(require) {
    const React = require('react');
    const { useState, useEffect, useMemo, useCallback, useRef } = React;

    /** hyperscript：`h('div.card', props, ...kids)`（tag.class 语法，函数组件原样透传）。 */
    function h(sel, props, ...kids) {
      if (typeof sel !== 'string') return React.createElement(sel, props, ...kids);
      const parts = String(sel).split('.');
      const tag = parts[0] || 'div';
      const classes = parts.slice(1);
      if (!classes.length) return React.createElement(tag, props, ...kids);
      const merged = Object.assign({}, props);
      merged.className = [classes.join(' '), props && props.className].filter(Boolean).join(' ');
      return React.createElement(tag, merged, ...kids);
    }

    const API = '/memory-panel/api';
    const MEMORY_PANEL = 'memory-panel';
    const SOUL_PANEL = 'memory-soul';

    const LEVELS = [
      { id: 'soul', label: '灵魂', hint: 'AI 自身设定' },
      { id: 'user', label: '用户', hint: '用户信息与基础偏好' },
      { id: 'project', label: '项目', hint: '项目信息（含子类）' },
      { id: 'fact', label: '事实', hint: '细碎原子事实' },
      { id: 'lesson', label: '教训', hint: '经验与被纠正的地方' },
      { id: 'topic', label: '话题', hint: '一件事的前因后果' },
      { id: 'rules', label: '准则', hint: '设计原则与行为准则' },
    ];
    const LEVEL_LABEL = Object.fromEntries(LEVELS.map((l) => [l.id, l.label]));
    const LEVEL_TINT = {
      soul: 'var(--dsw-alias-brand-primary)',
      user: 'var(--dsw-alias-state-success-primary)',
      project: 'var(--dsw-alias-state-warn-primary)',
      fact: 'var(--dsw-alias-label-secondary)',
      lesson: 'var(--dsw-alias-state-error-primary)',
      topic: 'var(--dsw-alias-brand-primary)',
      rules: 'var(--dsw-alias-state-warn-primary)',
    };
    const SUBCATS = ['overview', 'structure', 'decisions', 'quotes', 'ops', 'todo'];

    const CSS = `
.dmp-root{display:flex;flex-direction:column;height:100%;min-height:320px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;overflow:hidden}
.dmp-head{flex:0 0 auto;padding:12px 16px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:8px}
.dmp-head-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dmp-title{font-size:14px;font-weight:600;letter-spacing:.2px;margin-right:6px}
.dmp-sub{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}
.dmp-body{flex:1 1 auto;overflow-y:auto;padding:12px 16px 64px;display:flex;flex-direction:column;gap:8px}
.dmp-chip{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px;border-radius:13px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);cursor:pointer;font-size:12px;white-space:nowrap;user-select:none}
.dmp-chip:hover{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
.dmp-chip.dmp-on{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,transparent);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary)}
.dmp-chip-n{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dmp-input,.dmp-select,.dmp-area{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-primary);border-radius:7px;padding:5px 8px;font-size:12px;font-family:inherit;outline:none}
.dmp-input:focus,.dmp-select:focus,.dmp-area:focus{border-color:var(--dsw-alias-brand-primary)}
.dmp-area{width:100%;resize:vertical;min-height:72px;line-height:1.6;font-size:13px}
.dmp-search{flex:1 1 200px;min-width:140px}
.dmp-btn{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);cursor:pointer;font-size:12px;font-family:inherit}
.dmp-btn:hover{border-color:var(--dsw-alias-border-l2)}
.dmp-btn.dmp-primary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:#fff}
.dmp-btn.dmp-danger:hover{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.dmp-btn[disabled]{opacity:.5;cursor:default}
.dmp-card{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:7px}
.dmp-card.dmp-editing{border-color:var(--dsw-alias-brand-primary)}
.dmp-card-top{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.dmp-badge{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:9px;font-size:11px;font-weight:600;color:#fff}
.dmp-meta{color:var(--dsw-alias-label-secondary);font-size:11px;font-variant-numeric:tabular-nums}
.dmp-dot{width:6px;height:6px;border-radius:3px;display:inline-block}
.dmp-content{white-space:pre-wrap;word-break:break-word;line-height:1.65}
.dmp-content.dmp-clamp{display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.dmp-kw{display:flex;flex-wrap:wrap;gap:4px}
.dmp-kw-i{font-size:11px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border-radius:5px;padding:1px 6px}
.dmp-actions{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.dmp-empty{color:var(--dsw-alias-label-secondary);text-align:center;padding:40px 0;font-size:12px}
.dmp-pre{white-space:pre-wrap;word-break:break-word;line-height:1.6;font-size:12px;font-family:ui-monospace,Consolas,monospace;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:10px;max-height:46vh;overflow:auto}
.dmp-note{font-size:12px;color:var(--dsw-alias-label-secondary);line-height:1.6;background:var(--dsw-alias-bg-layer-2);border-left:3px solid var(--dsw-alias-brand-primary);border-radius:6px;padding:8px 10px}
.dmp-warn{color:var(--dsw-alias-state-warn-primary)}
.dmp-err{color:var(--dsw-alias-state-error-primary);font-size:12px;white-space:pre-wrap}
.dmp-new{border:1px dashed var(--dsw-alias-border-l2);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;background:var(--dsw-alias-bg-layer-1)}
.dmp-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dmp-grow{flex:1 1 auto}
.dmp-sticky{position:sticky;bottom:0}
`;

    let stylesInjected = false;
    function injectStyles() {
      if (stylesInjected) return;
      stylesInjected = true;
      try {
        const style = document.createElement('style');
        style.dataset.dshMemoryPanel = '1';
        style.textContent = CSS;
        document.head.appendChild(style);
      } catch {
        /* head may be unavailable in tests */
      }
    }

    function fmtTime(ms) {
      if (!ms) return '';
      const d = new Date(Number(ms));
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function ago(ms) {
      if (!ms) return '';
      const diff = Date.now() - Number(ms);
      if (diff < 60_000) return '刚刚';
      if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
      if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
      return `${Math.floor(diff / 86_400_000)} 天前`;
    }

    async function fetchState(workspace) {
      const url = workspace ? `${API}/state?workspace=${encodeURIComponent(workspace)}` : `${API}/state`;
      const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
      const body = await res.json().catch(() => null);
      if (!body) throw new Error(`服务端没有返回 JSON（HTTP ${res.status}）`);
      if (!res.ok || body.ok === false) throw new Error(body.error || body.meowFailure || `HTTP ${res.status}`);
      return body;
    }

    async function postJson(path, payload) {
      const res = await fetch(`${API}/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => null);
      if (!body) throw new Error(`服务端没有返回 JSON（HTTP ${res.status}）`);
      if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`);
      return body;
    }

    /* ── 公共部件 ─────────────────────────────────────────────────────────── */

    function Badge({ level, subcategory }) {
      const text = (LEVEL_LABEL[level] || level) + (subcategory ? ` · ${subcategory}` : '');
      return h('span.dmp-badge', { style: { background: LEVEL_TINT[level] || 'var(--dsw-alias-label-secondary)' } }, text);
    }

    function Importance({ value }) {
      const dots = [];
      for (let i = 1; i <= 4; i += 1) {
        dots.push(
          h('span.dmp-dot', {
            key: i,
            style: { background: i <= value ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)' },
          }),
        );
      }
      return h('span.dmp-actions', { title: `重要性 ${value}/4` }, dots);
    }

    function StatusTag({ status }) {
      if (status === 'active') return null;
      const map = { stale: '已完结', archived: '已归档' };
      return h('span.dmp-meta', { style: status === 'archived' ? { opacity: 0.7 } : undefined }, map[status] || status);
    }

    /* ── 编辑块 ───────────────────────────────────────────────────────────── */

    function Editor({ row, onCancel, onSaved }) {
      const [content, setContent] = useState(row.content);
      const [keywords, setKeywords] = useState((row.keywords || []).join(', '));
      const [importance, setImportance] = useState(row.importance || 1);
      const [status, setStatus] = useState(row.status || 'active');
      const [title, setTitle] = useState(row.title || '');
      const [subcategory, setSubcategory] = useState(row.subcategory || '');
      const [goal, setGoal] = useState(row.goal || '');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');

      const save = async () => {
        setBusy(true);
        setError('');
        try {
          await postJson('update', {
            workspace: row.__workspace,
            level: row.level,
            id: row.id,
            patch: {
              content,
              title,
              keywords,
              importance: Number(importance) || 1,
              status,
              ...(row.level === 'project' ? { subcategory } : {}),
              ...(row.level === 'topic' ? { goal } : {}),
            },
          });
          await onSaved();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      };

      return h(
        'div.dmp-card.dmp-editing',
        null,
        h('div.dmp-card-top', null, h(Badge, { level: row.level, subcategory }), h('span.dmp-meta', null, row.id)),
        h('textarea.dmp-area', { value: content, rows: 8, onChange: (e) => setContent(e.target.value) }),
        h(
          'div.dmp-row',
          null,
          h('input.dmp-input.dmp-grow', {
            value: keywords,
            placeholder: '关键词，逗号分隔（8-13 个最好检索）',
            onChange: (e) => setKeywords(e.target.value),
          }),
        ),
        h(
          'div.dmp-row',
          null,
          h('input.dmp-input', { value: title, placeholder: '标题（可空）', onChange: (e) => setTitle(e.target.value) }),
          h(
            'select.dmp-select',
            { value: importance, onChange: (e) => setImportance(Number(e.target.value)) },
            [1, 2, 3, 4].map((n) => h('option', { key: n, value: n }, `重要性 ${n}`)),
          ),
          h(
            'select.dmp-select',
            { value: status, onChange: (e) => setStatus(e.target.value) },
            h('option', { value: 'active' }, 'active'),
            h('option', { value: 'stale' }, 'stale（完结）'),
            h('option', { value: 'archived' }, 'archived（归档）'),
          ),
          row.level === 'project'
            ? h(
                'select.dmp-select',
                { value: subcategory, onChange: (e) => setSubcategory(e.target.value) },
                h('option', { value: '' }, '（无子类）'),
                SUBCATS.map((s) => h('option', { key: s, value: s }, s)),
              )
            : null,
        ),
        row.level === 'topic'
          ? h('input.dmp-input', { value: goal, placeholder: '话题目标句（一句话）', onChange: (e) => setGoal(e.target.value) })
          : null,
        error ? h('div.dmp-err', null, error) : null,
        h(
          'div.dmp-actions',
          null,
          h('button.dmp-btn.dmp-primary', { onClick: save, disabled: busy }, busy ? '保存中…' : '保存'),
          h('button.dmp-btn', { onClick: onCancel, disabled: busy }, '取消'),
        ),
      );
    }

    /* ── 条目卡片 ─────────────────────────────────────────────────────────── */

    function Card({ row, workspace, onChanged, startEditing }) {
      const [editing, setEditing] = useState(Boolean(startEditing));
      const [expanded, setExpanded] = useState(false);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');

      const setStatus = async (status) => {
        setBusy(true);
        setError('');
        try {
          await postJson('update', { workspace, level: row.level, id: row.id, patch: { status } });
          await onChanged();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      };

      if (editing) {
        return h(Editor, {
          row: Object.assign({}, row, { __workspace: workspace }),
          onCancel: () => setEditing(false),
          onSaved: async () => {
            setEditing(false);
            await onChanged();
          },
        });
      }

      const long = row.content.length > 260;
      return h(
        'div.dmp-card',
        null,
        h(
          'div.dmp-card-top',
          null,
          h(Badge, { level: row.level, subcategory: row.subcategory }),
          row.project ? h('span.dmp-meta', null, row.project) : null,
          h(Importance, { value: row.importance }),
          h('span.dmp-grow'),
          h(StatusTag, { status: row.status }),
          h('span.dmp-meta', { title: fmtTime(row.updated_at) }, ago(row.updated_at)),
        ),
        h('div.dmp-content' + (long && !expanded ? '.dmp-clamp' : ''), null, row.content),
        row.keywords && row.keywords.length
          ? h('div.dmp-kw', null, row.keywords.map((k, i) => h('span.dmp-kw-i', { key: i }, k)))
          : null,
        error ? h('div.dmp-err', null, error) : null,
        h(
          'div.dmp-actions',
          null,
          long ? h('button.dmp-btn', { onClick: () => setExpanded(!expanded) }, expanded ? '收起' : '展开') : null,
          h('button.dmp-btn', { onClick: () => setEditing(true), disabled: busy }, '编辑'),
          row.status === 'active'
            ? h('button.dmp-btn', { onClick: () => setStatus('stale'), disabled: busy }, '标记完结')
            : h('button.dmp-btn', { onClick: () => setStatus('active'), disabled: busy }, '恢复 active'),
          row.status !== 'archived'
            ? h('button.dmp-btn.dmp-danger', { onClick: () => setStatus('archived'), disabled: busy }, '归档')
            : null,
        ),
      );
    }

    /* ── 新建块 ───────────────────────────────────────────────────────────── */

    function Creator({ workspace, defaultLevel, projects, onCreated, onCancel }) {
      const [level, setLevel] = useState(defaultLevel || 'fact');
      const [content, setContent] = useState('');
      const [keywords, setKeywords] = useState('');
      const [importance, setImportance] = useState(1);
      const [project, setProject] = useState('');
      const [subcategory, setSubcategory] = useState('overview');
      const [goal, setGoal] = useState('');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');

      const create = async () => {
        setBusy(true);
        setError('');
        try {
          await postJson('create', {
            workspace,
            level,
            content,
            keywords,
            importance: Number(importance) || 1,
            project: level === 'project' || level === 'fact' || level === 'lesson' || level === 'rules' || level === 'topic' ? project : '',
            subcategory: level === 'project' ? subcategory : '',
            goal: level === 'topic' ? goal : '',
          });
          await onCreated();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      };

      const needsProject = level === 'project' || level === 'fact' || level === 'lesson' || level === 'rules' || level === 'topic';
      return h(
        'div.dmp-new',
        null,
        h(
          'div.dmp-row',
          null,
          h(
            'select.dmp-select',
            { value: level, onChange: (e) => setLevel(e.target.value) },
            LEVELS.map((l) => h('option', { key: l.id, value: l.id }, `${l.label}（${l.id}）`)),
          ),
          needsProject
            ? h('input.dmp-input.dmp-grow', {
                value: project,
                placeholder: level === 'project' ? '项目名（必填）' : '项目归属（留空=全局）',
                list: 'dmp-projects',
                onChange: (e) => setProject(e.target.value),
              })
            : null,
          level === 'project'
            ? h(
                'select.dmp-select',
                { value: subcategory, onChange: (e) => setSubcategory(e.target.value) },
                SUBCATS.map((s) => h('option', { key: s, value: s }, s)),
              )
            : null,
        ),
        h('datalist', { id: 'dmp-projects' }, (projects || []).map((p) => h('option', { key: p, value: p }))),
        h('textarea.dmp-area', { value: content, rows: 4, placeholder: '内容（一条只写一件事）', onChange: (e) => setContent(e.target.value) }),
        level === 'topic' ? h('input.dmp-input', { value: goal, placeholder: '话题目标句', onChange: (e) => setGoal(e.target.value) }) : null,
        h(
          'div.dmp-row',
          null,
          h('input.dmp-input.dmp-grow', { value: keywords, placeholder: '关键词，逗号分隔', onChange: (e) => setKeywords(e.target.value) }),
          h(
            'select.dmp-select',
            { value: importance, onChange: (e) => setImportance(Number(e.target.value)) },
            [1, 2, 3, 4].map((n) => h('option', { key: n, value: n }, `重要性 ${n}`)),
          ),
        ),
        error ? h('div.dmp-err', null, error) : null,
        h(
          'div.dmp-actions',
          null,
          h('button.dmp-btn.dmp-primary', { onClick: create, disabled: busy || content.trim().length === 0 }, busy ? '写入中…' : '写入'),
          h('button.dmp-btn', { onClick: onCancel, disabled: busy }, '取消'),
        ),
      );
    }

    /* ── 记忆面板 ─────────────────────────────────────────────────────────── */

    function MemoryPanel() {
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [loading, setLoading] = useState(true);
      const [workspace, setWorkspace] = useState('');
      const [level, setLevel] = useState('all');
      const [status, setStatus] = useState('active');
      const [query, setQuery] = useState('');
      const [creating, setCreating] = useState(false);

      const load = useCallback(
        async (ws) => {
          setLoading(true);
          try {
            const next = await fetchState(ws || workspace);
            setState(next);
            setError('');
            if (next.workspace) setWorkspace(next.workspace.path);
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setLoading(false);
          }
        },
        [workspace],
      );

      useEffect(() => {
        void load('');
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);

      const rows = state?.rows ?? [];
      const counts = state?.counts ?? {};

      const byLevel = useMemo(() => {
        const map = { all: 0 };
        for (const l of LEVELS) map[l.id] = 0;
        for (const r of rows) {
          map[r.level] = (map[r.level] || 0) + 1;
          if (r.status === 'active') map.all += 1;
        }
        map.all = rows.filter((r) => r.status === 'active').length;
        return map;
      }, [rows]);

      const visible = useMemo(() => {
        const q = query.trim().toLowerCase();
        return rows.filter((r) => {
          if (level !== 'all' && r.level !== level) return false;
          if (status !== 'all' && r.status !== status) return false;
          if (q.length > 0) {
            const hay = `${r.content}\n${(r.keywords || []).join(' ')}\n${r.project || ''}\n${r.title || ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
      }, [rows, level, status, query]);

      const totals = useMemo(() => {
        const active = rows.filter((r) => r.status === 'active').length;
        return { active, total: rows.length };
      }, [rows]);

      return h(
        'div.dmp-root',
        null,
        h(
          'div.dmp-head',
          null,
          h(
            'div.dmp-head-row',
            null,
            h('span.dmp-title', null, '记忆'),
            h('span.dmp-meta', null, `共 ${totals.total} 条 · active ${totals.active}`),
            h('span.dmp-grow'),
            state?.workspaces?.length > 1
              ? h(
                  'select.dmp-select',
                  {
                    value: workspace,
                    onChange: (e) => {
                      setWorkspace(e.target.value);
                      void load(e.target.value);
                    },
                  },
                  state.workspaces.map((w) => h('option', { key: w.path, value: w.path }, w.title || w.path)),
                )
              : null,
            h('button.dmp-btn', { onClick: () => void load(workspace), disabled: loading }, loading ? '读取中…' : '刷新'),
            h('button.dmp-btn.dmp-primary', { onClick: () => setCreating(true) }, '＋ 新建'),
          ),
          h(
            'div.dmp-head-row',
            null,
            h(
              'div.dmp-chip' + (level === 'all' ? '.dmp-on' : ''),
              { onClick: () => setLevel('all') },
              '全部',
              h('span.dmp-chip-n', null, byLevel.all),
            ),
            LEVELS.map((l) =>
              h(
                'div.dmp-chip' + (level === l.id ? '.dmp-on' : ''),
                { key: l.id, onClick: () => setLevel(l.id), title: l.hint },
                l.label,
                h('span.dmp-chip-n', null, byLevel[l.id] || 0),
              ),
            ),
          ),
          h(
            'div.dmp-head-row',
            null,
            h('input.dmp-input.dmp-search', {
              value: query,
              placeholder: '搜内容 / 关键词 / 项目…',
              onChange: (e) => setQuery(e.target.value),
            }),
            h(
              'select.dmp-select',
              { value: status, onChange: (e) => setStatus(e.target.value) },
              h('option', { value: 'active' }, 'active'),
              h('option', { value: 'stale' }, 'stale'),
              h('option', { value: 'archived' }, 'archived'),
              h('option', { value: 'all' }, '全部状态'),
            ),
            h('span.dmp-meta', null, `${visible.length} 条`),
          ),
        ),
        h(
          'div.dmp-body',
          null,
          error ? h('div.dmp-err', null, error) : null,
          !state && loading ? h('div.dmp-empty', null, '读取中…') : null,
          state?.meowFailure ? h('div.dmp-err', null, `meow-memory 没加载上：${state.meowFailure}`) : null,
          state?.dbPath ? h('div.dmp-meta', null, `数据库：${state.dbPath}`) : null,
          creating
            ? h(Creator, {
                workspace,
                projects: state?.projects ?? [],
                onCancel: () => setCreating(false),
                onCreated: async () => {
                  setCreating(false);
                  await load(workspace);
                },
              })
            : null,
          visible.length === 0 && !loading && !creating
            ? h('div.dmp-empty', null, rows.length === 0 ? '这个工作区还没有记忆。' : '没有匹配的条目。')
            : null,
          visible.map((row) =>
            h(Card, {
              key: `${row.level}:${row.id}`,
              row,
              workspace,
              onChanged: () => load(workspace),
            }),
          ),
        ),
      );
    }

    /* ── 灵魂面板 ─────────────────────────────────────────────────────────── */

    function SoulPanel() {
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [loading, setLoading] = useState(true);
      const [workspace, setWorkspace] = useState('');
      const [creating, setCreating] = useState(false);
      const [syncText, setSyncText] = useState('');
      const [syncBusy, setSyncBusy] = useState(false);
      const [syncNote, setSyncNote] = useState('');
      const [soulSrc, setSoulSrc] = useState(null);
      const [soulDraft, setSoulDraft] = useState('');
      const [soulBusy, setSoulBusy] = useState(false);
      const [soulOut, setSoulOut] = useState('');

      const loadSoulSrc = useCallback(async () => {
        try {
          const res = await fetch(`${API}/soul-source`, { cache: 'no-store', credentials: 'same-origin' });
          const body = await res.json().catch(() => null);
          if (body && body.ok) {
            setSoulSrc(body);
            setSoulDraft(body.content ?? '');
          }
        } catch {
          /* 面板其余部分照常工作 */
        }
      }, []);

      const soulAction = useCallback(
        async (path, payload) => {
          setSoulBusy(true);
          setSoulOut('');
          try {
            const res = await fetch(`${API}/${path}`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              credentials: 'same-origin',
              body: JSON.stringify(payload ?? {}),
            });
            const body = await res.json().catch(() => null);
            if (!body) throw new Error(`服务端没有返回 JSON（HTTP ${res.status}）`);
            setSoulOut(`${body.ok ? '✅' : '⚠️'} ${body.script ?? path}（exit ${body.code ?? '-'}）\n${body.out ?? body.error ?? ''}`.trim());
            await loadSoulSrc();
          } catch (e) {
            setSoulOut('❌ ' + (e instanceof Error ? e.message : String(e)));
          } finally {
            setSoulBusy(false);
          }
        },
        [loadSoulSrc],
      );

      const load = useCallback(async (ws) => {
        setLoading(true);
        try {
          const next = await fetchState(ws || '');
          setState(next);
          setError('');
          if (next.workspace) setWorkspace(next.workspace.path);
          const soul = (next.rows || []).filter((r) => r.level === 'soul' && r.status === 'active');
          if (soul.length > 0 && !syncText) setSyncText(soul.map((r) => r.content).join('\n\n'));
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setLoading(false);
        }
      });

      useEffect(() => {
        void load('');
        void loadSoulSrc();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);

      const soulRows = (state?.rows ?? []).filter((r) => r.level === 'soul');
      const activeSoul = soulRows.filter((r) => r.status === 'active');
      const agents = state?.agents ?? null;

      const syncAll = async () => {
        setSyncBusy(true);
        setSyncNote('');
        try {
          const result = await postJson('soul-sync', { content: syncText });
          const ok = (result.results || []).filter((r) => r.ok).length;
          const bad = (result.results || []).length - ok;
          setSyncNote(`已写入 ${ok} 个工作区${bad > 0 ? `，失败 ${bad} 个` : ''}。`);
          await load(workspace);
        } catch (e) {
          setSyncNote(e instanceof Error ? e.message : String(e));
        } finally {
          setSyncBusy(false);
        }
      };

      return h(
        'div.dmp-root',
        null,
        h(
          'div.dmp-head',
          null,
          h(
            'div.dmp-head-row',
            null,
            h('span.dmp-title', null, '灵魂'),
            h('span.dmp-meta', null, `soul ${activeSoul.length} 条`),
            h('span.dmp-grow'),
            state?.workspaces?.length > 1
              ? h(
                  'select.dmp-select',
                  {
                    value: workspace,
                    onChange: (e) => {
                      setWorkspace(e.target.value);
                      void load(e.target.value);
                    },
                  },
                  state.workspaces.map((w) => h('option', { key: w.path, value: w.path }, w.title || w.path)),
                )
              : null,
            h('button.dmp-btn', { onClick: () => void load(workspace), disabled: loading }, loading ? '读取中…' : '刷新'),
            h('button.dmp-btn.dmp-primary', { onClick: () => setCreating(true) }, '＋ 新建'),
          ),
          h(
            'div.dmp-note',
            null,
            'soul 层 = 每个会话首轮注入的『关于你』块，也就是 AI 自身的设定。记忆库按工作区分库，所以这一层在每个工作区各有一份；下面的『同步到所有工作区』把同一份文字写遍全部工作区。',
          ),
        ),
        h(
          'div.dmp-body',
          null,
          error ? h('div.dmp-err', null, error) : null,
          creating
            ? h(Creator, {
                workspace,
                defaultLevel: 'soul',
                projects: state?.projects ?? [],
                onCancel: () => setCreating(false),
                onCreated: async () => {
                  setCreating(false);
                  await load(workspace);
                },
              })
            : null,
          activeSoul.length === 0 && !creating
            ? h('div.dmp-empty', null, '还没有 soul 条目——首轮注入里不会有『关于你』这一段。')
            : null,
          activeSoul.map((row) => h(Card, { key: row.id, row, workspace, onChanged: () => load(workspace) })),
          soulRows.filter((r) => r.status !== 'active').length > 0
            ? h(
                'div.dmp-meta',
                null,
                `另有 ${soulRows.filter((r) => r.status !== 'active').length} 条非 active 的 soul 条目（在记忆面板把状态切到全部可见）`,
              )
            : null,
          h('div', { style: { height: 6 } }),
          h('div.dmp-title', { style: { fontSize: 13 } }, '同步到所有工作区'),
          h('textarea.dmp-area', {
            value: syncText,
            rows: 6,
            placeholder: '写一份通用的 soul 文本，点下面的按钮写进每个工作区的 soul 层…',
            onChange: (e) => setSyncText(e.target.value),
          }),
          h(
            'div.dmp-actions',
            null,
            h(
              'button.dmp-btn.dmp-primary',
              { onClick: syncAll, disabled: syncBusy || syncText.trim().length === 0 },
              syncBusy ? '写入中…' : '写进所有工作区',
            ),
            syncNote ? h('span.dmp-meta', null, syncNote) : null,
          ),
          h('div', { style: { height: 10 } }),
          h('div.dmp-title', { style: { fontSize: 13 } }, '全局 SOUL（Chatbox 与 DSH 的共同源）'),
          h(
            'div.dmp-note',
            null,
            '这份 soul-content.md 是两边共用的源：你在这里改 →「重新生成 AGENTS.md」写进 DSH 侧指令；「推回 Chatbox」写回 Chatbox 的 agent-soul。谁改过谁赢——DSH 侧改过而没推回时，同步会跳过 capture 保留你的版本，不会把它覆盖掉。',
          ),
          h(
            'div.dmp-row',
            null,
            h('span.dmp-meta', null, soulSrc ? `${soulSrc.chars} 字符` : '读取中…'),
            soulSrc?.unpushed ? h('span.dmp-meta', { style: { color: 'var(--dsw-alias-state-warn-primary)' } }, '· 有未推回 Chatbox 的编辑') : null,
            soulSrc?.chatboxOnline ? h('span.dmp-meta', { style: { color: 'var(--dsw-alias-state-success-primary)' } }, '· Chatbox 在线') : h('span.dmp-meta', null, '· Chatbox 未连 CDP'),
          ),
          h('textarea.dmp-area', {
            value: soulDraft,
            rows: 12,
            spellCheck: false,
            placeholder: 'SOUL 正文…',
            onChange: (e) => setSoulDraft(e.target.value),
          }),
          h(
            'div.dmp-actions',
            null,
            h(
              'button.dmp-btn',
              { disabled: soulBusy || soulDraft === (soulSrc?.content ?? ''), onClick: () => void soulAction('soul-source', { content: soulDraft }) },
              '保存到源文件',
            ),
            h('button.dmp-btn.dmp-primary', { disabled: soulBusy, onClick: () => void soulAction('soul-regen') }, '重新生成 AGENTS.md'),
            h(
              'button.dmp-btn',
              { disabled: soulBusy || !soulSrc?.chatboxOnline, onClick: () => void soulAction('soul-push') },
              '推回 Chatbox',
            ),
            h('span.dmp-grow'),
            h('button.dmp-btn', { disabled: soulBusy, onClick: () => void loadSoulSrc() }, '重读'),
          ),
          soulOut ? h('pre.dmp-pre', null, soulOut) : null,
          h('div.dmp-meta', null, soulSrc?.path ? `源文件：${soulSrc.path}` : ''),
          h('div', { style: { height: 8 } }),
          h('div.dmp-meta', null, agents?.path ? `AGENTS.md：${agents.path}` : agents?.reason || ''),
          agents?.text ? h('pre.dmp-pre', null, agents.text) : null,
        ),
      );
    }

    /* ── 侧边栏图标 ───────────────────────────────────────────────────────── */

    function MemoryIcon({ size }) {
      const s = size || 18;
      return h(
        'svg',
        { width: s, height: s, viewBox: '0 0 18 18', fill: 'none', 'aria-hidden': true },
        h('rect', { x: 2.6, y: 3.4, width: 10.6, height: 11.2, rx: 2, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('path', { d: 'M5.4 6.6h5.2M5.4 9.2h5.2M5.4 11.8h3.2', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { d: 'M15.2 5.6v8.2', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
      );
    }

    function SoulIcon({ size }) {
      const s = size || 18;
      return h(
        'svg',
        { width: s, height: s, viewBox: '0 0 18 18', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M9 2.4c.5 2.6 1.6 3.9 4.2 4.6-2.6.7-3.7 2-4.2 4.6-.5-2.6-1.6-3.9-4.2-4.6C7.4 6.3 8.5 5 9 2.4Z',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M13.4 11.4c.3 1.5.9 2.2 2.4 2.6-1.5.4-2.1 1.1-2.4 2.6-.3-1.5-.9-2.2-2.4-2.6 1.5-.4 2.1-1.1 2.4-2.6Z',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinejoin: 'round',
        }),
      );
    }

    /* ── 注册 ─────────────────────────────────────────────────────────────── */

    /* ── 内部件钩子（仅测试用）─────────────────────────────────────────────
       浏览器里没人设这个全局 → 空操作，发货形态与行为一字不变；Node 侧套件先往
       globalThis 放一个回调，本文件加载时把内部件交出去（照 studymate 的做法）。 */
    try {
      const hook = typeof globalThis !== 'undefined' ? globalThis.__dsh_memory_panel_internals : undefined;
      if (typeof hook === 'function') {
        hook({ MemoryPanel, SoulPanel, Card, Editor, Creator, MemoryIcon, SoulIcon, h, fmtTime, ago });
      }
    } catch {
      /* 测试钩子绝不拖累插件 */
    }

    function apply(ctx) {
      injectStyles();
      const slots = ctx.slots || (typeof ctx.get === 'function' ? ctx.get('slots') : null);
      if (!slots || typeof slots.inject !== 'function') {
        console.warn('[dsh-memory-panel] slots 服务不可用，面板未注册');
        return;
      }
      slots.inject('main', (agent) =>
        slots.register({ name: 'main', key: MEMORY_PANEL }, MemoryPanel),
      );
      slots.inject('main', (agent) =>
        slots.register({ name: 'main', key: SOUL_PANEL }, SoulPanel),
      );
      slots.inject('sidebar.panellist', () =>
        slots.register({ name: 'sidebar.panellist', id: MEMORY_PANEL, order: 30, label: '记忆' }, MemoryIcon),
      );
      slots.inject('sidebar.panellist', () =>
        slots.register({ name: 'sidebar.panellist', id: SOUL_PANEL, order: 31, label: '灵魂' }, SoulIcon),
      );
    }

    return { inject: ['slots'], apply };
  },
});