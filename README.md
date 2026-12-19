# dsh-memory-panel

给 DeepSeek Harness（DSH）补两个侧边栏面板：**记忆**与**灵魂**。

数据不是另存一份——直接读写 [meow-memory](https://github.com/Phant0Meow/dsh-meow-memory) 的 SQLite 记忆库，
所以面板里改的内容就是插件注入给模型的内容。

## 面板

**记忆**（左栏「记忆」图标）

- 七个层级分标签：灵魂 / 用户 / 项目 / 事实 / 教训 / 话题 / 准则，每个带条数
- 搜索（内容 + 关键词 + 项目 + 标题）、状态筛选（active / stale / archived / 全部）
- 逐条编辑：正文、关键词、重要度、状态；项目条目可选子类（overview/structure/decisions/quotes/ops/todo），话题条目可写目标句
- 新建、标记完结、归档
- 顶部显示当前工作区与数据库路径；多工作区时可直接切换

**灵魂**（左栏「灵魂」图标）

- 编辑 `soul` 层——即每个会话首轮注入的「关于你」块，AI 自身的设定
- 「写进所有工作区」：记忆库按工作区分库，soul 也就每个工作区各一份；这个按钮把同一份文字写遍全部工作区
- 下方只读对照 `$DSH_HOME/AGENTS.md` 的 SOUL 段（那份由 Chatbox 侧生成、每日同步覆盖，改它没意义，所以只展示）

## 为什么走 meow-memory 的连接

meow-memory 的主库 `memory.db` 长期不 checkpoint（数据都在 `memory.db-wal` 里）。多开一条
SQLite 连接会拿到 `SQLITE_NOTADB`——本机实测过（宿主内新连接、独立进程、文件副本三条路都不行）。
所以 Host 半不自己开库，而是 `import('meow-memory')` 用它的 `getDb()`：同一 profile 解析到同一个
模块实例，拿到的就是那条活着的连接。

副作用：面板必须和 meow-memory 装在同一个 profile。没装时面板会在界面上直接报错，不会崩。

## 结构

```
package.json          dsh.client 声明（platform: web，inject 三个宿主服务）
cordis.patch.yml      bundle patch：insert 一个 id=memory-panel 的 entry
lib/index.js          Host：4 条 JSON 路由，走 meow-memory 的 MemoryDb
lib/client.js         前端：window.__ModuleLoader__.load 登记工厂，注册 main + sidebar.panellist
```

Host 路由（全部经 `connection.requestRejection` 或 loopback 护栏）：

| 路由 | 用途 |
| --- | --- |
| `GET  /memory-panel/api/state?workspace=` | 工作区列表 + 选中库的全部条目 + 计数 + AGENTS.md SOUL |
| `POST /memory-panel/api/update` | 改一条（content/title/keywords/importance/status/project/subcategory/goal） |
| `POST /memory-panel/api/create` | 新建一条 |
| `POST /memory-panel/api/soul-sync` | 把一份 soul 文本写进所有工作区 |

配置（可选）：`projectDir`（默认 `.dsh-meow`）、`selfTest`（开发期：把一次自检写到临时目录）。

## 安装（本机 desktop profile）

```powershell
# 1. 代码放进 profile 的 node_modules（本机 nodeLinker: hoisted，直接复制即可）
Copy-Item . "$env:DSH_HOME\profiles\desktop\node_modules\dsh-memory-panel" -Recurse

# 2. profile 的 cordis.patch.yml 末尾加
# - insert:
#     - id: memory-panel
#       name: 'dsh-memory-panel'

# 3. 重启 DSH（或让 patch 文件的热加载生效）
```

## 关掉自动注入（按需读取模式）

本机把 meow-memory 的两条自动注入都关了，靠工具按需读取：

| 注入 | 关法 | 说明 |
| --- | --- | --- |
| 首轮长期记忆快照 | 打补丁加 `injectFirstTurn: false` | 上游（0.31–0.32.1）没有这个开关，schema 未声明的键会被宿主剥掉，只能改包 |
| 每消息关键词命中 | 配置 `hitTopK: 0` | 纯配置：`keywordHitScore` 末尾 `slice(0,k)` 返回空 → `buildHitInjection` 在 `markInjected` 前即返回 null |

补丁脚本：[patches/patch-meow-memory.mjs](patches/patch-meow-memory.mjs)（幂等，升级 meow-memory 后重跑一次即可）。
它只加 `injectFirstTurn` 这一个字段（CONFIG_DEFAULTS / schema / validate / 首轮调用点），并改写 `prompts/zh/system-guide.md` 里"会自动注入"那句。
原文件备份为 `*.bak-injectswitch`。

## 全局 SOUL：双向，不是单边覆盖

灵魂面板底部是 `soul-content.md`（Chatbox 侧 capture 目录里那份）的编辑器，它是 **Chatbox 与 DSH 的共同源**：

| 动作 | 去哪 |
| --- | --- |
| 保存到源文件 | 写 `soul-content.md`（写前自动 `.bak-时间戳` 备份） |
| 重新生成 AGENTS.md | 跑 `tools\sync-agents-md.mjs --no-capture`，下一个会话生效 |
| 推回 Chatbox | 跑 `tools\push-chatbox-soul.mjs`：写 Chatbox 的 IndexedDB（`chatboxstore`/`agent-soul`，保持原 JSON 字符串格式）并刷新其页面 |

**冲突规则（关键）**：`sync-agents-md.mjs` 在 capture 之前会看 `soul-content.md` 是否比 `capture-meta.json` 新——
新就说明 DSH 侧改过还没推回，此时**跳过 capture 保留本地版**，不再用 Chatbox 版覆盖。推回成功后 `capture-meta.json`
的 `capturedAt` 会被推进，两边重新对齐。所以不存在"哪一边被单向覆盖"。

配套脚本：
- `tools\push-chatbox-soul.mjs`（新增，反向通道；`--dry-run` 只比较不写）
- `tools\sync-agents-md.mjs`（加了上面的冲突判定）

## 已知限制


- 前端是手写 JS（无构建步骤），依赖宿主模块表里那 9 个键与主题 token `--dsw-alias-*`
- 不处理 `dream_*` / `windows` 表，只管七层记忆
- 记忆库没同步到别的 profile（web / headless）；面板只认当前 profile 的 workspace 注册表

## 验证

```sh
# 客户端半的 Node 冒烟测试：迷你 React 渲染器 + 假 slots，断言 4 个座位与两块面板的渲染
node test/client-smoke.mjs lib/client.js     # 28/28
```

本机（desktop profile，2026-10-30）已核过的链路：

| 链路 | 证据 |
| --- | --- |
| 读 | 经 `getDb()` 读到真库：user 1 / project 3 / fact 19 / lesson 20 / rules 1 |
| 写 | 在同一条连接上 insert → update → 读回 status/keywords/importance → archive → DELETE，自检行不留痕 |
| 路由 | 裸请求返 401 且响应体是本站护栏写的 `unauthorized`，说明请求确实落在这几条路由上 |
| 客户端收录 | `clientModules.graph()` 里出现 `plugins/??dsh-memory-panel/client.js&rev=…`，三个注入服务齐全 |
| 渲染 | 28 项断言全过（七层标签、条数、长文折叠、归档/完结标记、编辑器、两个 SVG 图标） |

