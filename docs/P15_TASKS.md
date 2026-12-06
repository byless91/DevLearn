# P15 开放模型接入、现场保持与工程加固

**目标**　在保持 Local-First 单仓库与 Windows 优先边界下，将 DevLearn 从“固定单一网关的个人原型”升级为“人人可自带模型密钥、刷新不丢现场、存储稳定、仓库干净”的开放工程学习平台底座，分两批逐批实施与独立验收：
1. **P15-A（可插拔 OpenAI 兼容模型配置、离线演示硬边界与 Hash URL 现场保持）**：解除真实模型对 `docode.cc` 的硬编码绑定，支持 OpenAI / DeepSeek / Ollama / DoCode / 任意 OpenAI 兼容端点（BYOK），提供服务端独立密钥存储与连通性测试；彻底划清离线演示与真实 AI 边界、清理 `simulateReview` 假题污染并禁止采纳离线兜底题；引入零依赖 Hash URL 同步解决刷新即失忆。
2. **P15-B（请求与 Worker 稳定性、SQLite 正规化与开源工程卫生）**：加固前端 `api()` 非 JSON / 超时容错与中文错误文案统一；修复超时直接杀 Worker 的问题（先 `cancel` 宽限再止损）；升级 SQLite（`WAL`、`runs` 索引、历史条数保留上限与显式逐级迁移 `v11 → v12`）；移除零使用的 Tailwind 死依赖并补最小 CSS 重置；补齐最小 GitHub Actions CI、同步 [ARCHITECTURE.md](ARCHITECTURE.md) 与 [DECISIONS.md](DECISIONS.md)（D-05 / D-08），并更新 [README.md](../README.md) 快速上手路径。

**状态**　**2026-12-06：`P15-A`（`e5122f3`）与 `P15-B` 均已由用户签核通过并提交推送至 `origin/main`，`P15` 全阶段收官**。阶段起始提交 `5f0cb75`。

> **工程护栏（遵循 D-01–D-08 与公开仓库安全基线）**：
> - **零新增运行依赖**：不引入 `react-router`、ORM、新图标库或 HTTP 客户端（反而在 `P15-B` **净减少** `@tailwindcss/vite` 与 `tailwindcss` 两个闲置依赖）；
> - **密钥绝不入库/绝不回传浏览器**：用户配置的 API Key 独立保存在 `<data_dir>/provider-credentials.json`（与 `learning.db` 分离，便于未来备份/导出且避免误带密钥），前端仅接收 `credentialConfigured`、`credentialMask`（末 4 位掩码）与来源类型，严禁写入日志、`RunView` 或 `runs.jsonl`；
> - **SSRF 与协议边界**：自定义 `baseUrl` 仅允许远端 `https://`（拒绝内网私有 IP / 元数据地址重定向）或本机回环 `http://127.0.0.1:<port>` / `http://localhost:<port>`（专用于 Ollama / LM Studio / vLLM 等本地模型服务）；
> - **零外网真实计费测试**：自动化测试严禁访问真实付费外网模型；`P15-A` 利用本机 `127.0.0.1` 临时 OpenAI 兼容桩服务在离线环境中端到端实测真实 Pi SDK `ModelRuntime`、编课拟题采纳与连通性检测；
> - **设计规范来源**：遵循已安装技能 `frontend-design`（`~/.gemini/config/skills/frontend-design/SKILL.md`）与 [D-06](DECISIONS.md#d-06全站统一浅色暖纸白与工程深青绿主题覆盖总指导书-91-深色默认)，通过 P9-D CSS Token 审计（0 违规）。

---

## 一、正式调研关键发现（基于 `5f0cb75` 实证核查）

1. **Pi SDK 1.6.0 `ModelRuntime` 已原生支持任意 OpenAI 兼容端点**（[agent/src/session.ts](../agent/src/session.ts#L566-L598)）：
   - 现有 `createDocodeRuntime` 本质上是动态写出 `<root>/models.json`（`api: "openai-completions"`）并调用 `ModelRuntime.create({ allowModelNetwork: false })` + `runtime.setRuntimeApiKey(providerId, key)`；
   - 因此无需引入任何新依赖，只需将其泛化为 `createProviderRuntime(root, providerConfig)`，即可零成本兼容 OpenAI、DeepSeek、Ollama（`http://127.0.0.1:11434/v1`）、DoCode 与任意 OpenAI 兼容网关，同时继续保持 `allowModelNetwork: false` 的离线发现安全边界。
2. **Tailwind 确认为 100% 零工具类死依赖**（[frontend/package.json](../frontend/package.json)、[frontend/src/style.css](../frontend/src/style.css#L1)）：
   - 全量扫描 `frontend/src/*.tsx` 检出 `0` 处 Tailwind 工具类；唯一作用是 `@import "tailwindcss"` 隐式注入了 Preflight 样式重置；
   - `P15-B` 移除 Tailwind 时须在 `style.css` 顶部补齐克制的 ~15 行基础 Reset，并以 Edge 视觉回归逐页核验零偏移。
3. **超时重启 Worker 根因定位**（[backend/app/runs.py](../backend/app/runs.py#L710-L735)、[backend/app/runs.py](../backend/app/runs.py#L1259-L1273)）：
   - 手动取消（`POST /api/runs/{id}/cancel`）原本已正确先发 `worker.send("cancel")` 并给 5 秒宽限期；
   - 真正导致动辄整进程重启的是 `dispatch_worker` 的 150 秒超时回调直接跳过了 `cancel`、立刻调用 `stop_slow` 执行 `worker.close()`；改为「超时先发 `cancel` 标记 `timed_out=True`，仅在 5 秒内未收敛时才强杀 Worker」即可最小改动根治。
4. **`simulateReview` 硬编码与测试契约**（[agent/src/index.ts](../agent/src/index.ts#L128-L158)、[test/author_browser.mjs](../test/author_browser.mjs#L250-L295)）：
   - 现有 `simulateReview` 除 `c-18` 测试样例外会生成同义反复假题且允许作者一键采纳；
   - `P15-A` 清理离线假题生成逻辑并禁止采纳离线兜底结果；同步把 `test/author_browser.mjs` 中的「拟题/审题→采纳到本章」回归升级为对接本地 `127.0.0.1` 临时 OpenAI 兼容桩服务走真实 `mode="real"` 链路，一举验证真实模型协议、编课采纳与离线防污染两条路径。
5. **核心文件真实规模**（供 `P15-B` 同步 `docs/ARCHITECTURE.md`）：
   - `style.css`（4594 行）、`Workspace.tsx`（1538 行）、`LessonPane.tsx`（1380 行）、`runs.py`（1236 行）、`Author.tsx`（1222 行）、`Graph.tsx`（1142 行）、`Tutor.tsx`（1067 行）、`TutorThread.tsx`（880 行）、`author.css`（867 行）、`agent/src/session.ts`（844 行）。

---

## 二、分批实施详细方案与涉及文件

### 批次 P15-A：可插拔模型配置、离线演示硬边界与 Hash URL 现场保持（0 DB 迁移）

#### 1. 可插拔 OpenAI 兼容模型配置（BYOK / Ollama / DeepSeek / OpenAI / DoCode）
- **后端配置与密钥边界**（[backend/app/tutor_settings.py](../backend/app/tutor_settings.py)、[backend/app/bridge.py](../backend/app/bridge.py)、[backend/app/runs.py](../backend/app/runs.py)）：
  - 扩展 `Preferences`（向下兼容旧 `tutor_preferences` 表中仅含 `{ modelId, skillEnabled }` 的 JSON 记录）：
    - `provider: Literal["openai", "deepseek", "ollama", "do-code", "custom"] = "do-code"`
    - `baseUrl: str`（各预设自带默认端点，如 `https://api.openai.com/v1`、`https://api.deepseek.com/v1`、`http://127.0.0.1:11434/v1`、`https://docode.cc/v1`；`custom` 必填）
    - `modelId: str = Field(min_length=1, max_length=120)`（内置预设推荐列表 + 允许自由输入任意模型名）
    - `contextWindow: int = Field(default=32768, ge=4096, le=2000000)`（供 Pi SDK 75% 自动压缩校准使用）
    - `skillEnabled: bool = True`
  - 严格 `baseUrl` 安全校验：
    - 仅允许 `https://` 远端地址，或 `http://127.0.0.1[:port]` / `http://localhost[:port]`（用于本机 Ollama / LM Studio / vLLM）；
    - 拒绝 `file://`、`ftp://`、内嵌用户名密码、非回环 `http://` 与常见云元数据地址（`169.254.169.254` 等）；
  - 独立服务端凭据存储 `<data_dir>/provider-credentials.json`：
    - 按 `provider` 存储 API Key，与 `learning.db` 彻底隔离；
    - 凭据读取优先级：`provider-credentials.json`（用户在设置页保存） > 对应环境变量（`OPENAI_API_KEY` / `DEEPSEEK_API_KEY` / `DOCODE_API_KEY` / `DEVLEARN_API_KEY`） > 兼容旧版 `~/.pi/agent/models.json`（仅 `do-code`）；Ollama / 本机回环端点允许空密钥（自动使用无害占位值 `"ollama"` 满足 OpenAI 客户端格式）；
    - `POST /api/settings/tutor` 支持可选 `apiKey`（写入新密钥）与 `clearApiKey: bool`（清除已保存密钥），保存凭据变动后若 Worker 空闲则安全刷新 Worker 凭据环境；响应 `TutorSettings` 仅返回 `credentialConfigured`、`credentialMask`（如 `sk-••••9a2f`）、`credentialSource`（`"saved" | "env" | "pi_config" | "optional_local" | "none"`）与 `presets`，**绝不回传明文 Key**；
  - 新增受 CSRF/Host/Origin 保护的连通性测试接口 `POST /api/settings/tutor/test`：
    - 使用 Python 标准库 `urllib`（复用防 SSRF 重定向校验、8 秒超时、64 KiB 响应体上限）探测 `GET {baseUrl}/models`（若网关返回 404/405 则仅报告 HTTP 状态与建议，不泄露密钥），返回 `{ ok, status, latencyMs, message, sampleModels }`。
- **Agent 运行时泛化**（[agent/src/index.ts](../agent/src/index.ts)、[agent/src/session.ts](../agent/src/session.ts)）：
  - `Start` 新增可选 `providerConfig?: { provider: string; baseUrl: string; modelId: string; contextWindow: number; requiresApiKey: boolean }`；
  - `createDocodeRuntime` 重构为 `createProviderRuntime(root, cmd)`：按 `providerConfig` 动态写入 `models.json`（`api: "openai-completions"`），从 Worker 环境变量读取对应服务端密钥（本地无需密钥时用 `"ollama"` 占位），按 `contextWindow` 校准 Pi 自动压缩阈值；兼容无 `providerConfig` 的历史单测调用。
- **前端设置弹窗升级**（[frontend/src/TutorSettingsDialog.tsx](../frontend/src/TutorSettingsDialog.tsx)、[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)、[frontend/src/AuthorAssistant.tsx](../frontend/src/AuthorAssistant.tsx)、[frontend/src/style.css](../frontend/src/style.css)）：
  - `TutorSettingsDialog` 支持切换服务商预设（`OpenAI` / `DeepSeek` / `Ollama（本机）` / `DoCode` / `自定义兼容端点`）、编辑 Base URL、选择推荐模型或输入自定义模型名、输入/替换/清除 API Key（密码框，不回显旧明文，显示脱敏掩码与来源）与「测试连接」按钮（展示延迟、连通结果与发现的模型样例）；
  - 导师栏与编课助手的模式切换文案由写死的 `DoCode` 改为动态展示当前已配置服务商与模型名（如 `真实模型（DeepSeek · deepseek-chat）` / `真实模型（Ollama · qwen2.5:7b）`）。

#### 2. 离线演示硬边界与清理假题污染
- **Agent 与编课防污染**（[agent/src/index.ts](../agent/src/index.ts)、[frontend/src/Author.tsx](../frontend/src/Author.tsx)、[frontend/src/AuthorAssistant.tsx](../frontend/src/AuthorAssistant.tsx)、[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)、[frontend/src/style.css](../frontend/src/style.css)）：
  - 删除 `simulateReview()` 中 `c-18` 硬编码样例与同义反复兜底假题生成：离线模式下仅执行诚实的材料与目标缺项检查，统一返回 `kind: "insufficient"` 并明确提示「当前为离线演示模式，不自动生成题目；请在导师设置中配置 OpenAI / DeepSeek / Ollama 后切至真实模型使用拟题/审题」；
  - 前端 `Author.tsx` 在离线模拟模式下双重兜底禁止一键采纳（即使收到离线演示结果也标明「离线演示」且禁用采纳按钮）；
  - 导师栏与编课助手处于 `mode === "simulated"` 时，展示克制清晰的离线演示提示条（`离线演示模式 · 回复为本地模板示例` + 一键 `配置模型` 跳转打开 `TutorSettingsDialog`），彻底消除新用户误将模板当作真实 AI 的困惑。

#### 3. 零依赖 Hash URL 现场保持
- **前端路由同步**（[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)）：
  - 使用原生 `window.location.hash` 与 `hashchange` 监听（零第三方依赖），支持标准可读路径：
    - `#/zone/{zoneId}/course/{project}/{step}?tab=编辑`
    - `#/zone/{zoneId}/graph`（含可选 `?node={nodeId}`）
    - `#/zone/{zoneId}/node/{packId}/{nodeId}`
    - `#/zone/{zoneId}/content`
    - `#/author/{draftId}`
  - 首次加载时优先从 `location.hash` 恢复专区、视图、课程、章节、Tab 或知识点微课（若 hash 指向已删除/不存在对象则安全回退默认视图并规范化 hash）；
  - 用户切换专区/课程/章节/图谱/微课/编课时同步更新 hash（普通切换写入历史记录支持浏览器前进/后退，自动纠偏使用 `replaceState` 避免污染历史栈）。

---

### 批次 P15-B：稳定性、SQLite 正规化与开源工程卫生（DB 迁移 `v11 → v12`）

#### 1. 前端 `api()` 加固与超时不再误杀 Worker
- **[frontend/src/api.ts](../frontend/src/api.ts)**、[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)：
  - 为 `api()` 增加默认请求超时（普通接口 `15s`，项目读码同步与模型连通测试支持显式更长超时如 `30s`）、非 JSON 响应保护（捕获 `SyntaxError` 返回清晰的中文服务异常提示而非 `Unexpected token <`）以及统一中文网络/超时错误消息；
  - 统一 `Tutor.tsx` 中 `fail(...)` 展示逻辑，使用 `error instanceof Error ? error.message : String(error)`，消除面向中文用户的 `Error: ` 英文前缀。
- **[backend/app/runs.py](../backend/app/runs.py)**：
  - 修复 `dispatch_worker` 150 秒超时回调：超时触发时先标记 `run.timed_out = True` 并发送 `worker.send("cancel", runId=run.id)`，仅在宽限期（5 秒）后仍未退出活跃态时才调用 `stop_slow` 关闭 Worker，避免单次慢请求或超时导致整个 Node Worker 冷启动重连。

#### 2. SQLite WAL、索引、保留策略与显式逐级迁移（`v11 → v12`）
- **[backend/app/storage.py](../backend/app/storage.py)**：
  - 建立连接时开启 `PRAGMA journal_mode=WAL` 与 `PRAGMA busy_timeout=5000`；
  - 将建表与升级流程重构为显式逐级迁移（`if version < 12:`），在 `v12` 中新增索引：
    - `CREATE INDEX IF NOT EXISTS idx_runs_scope_epoch ON runs(json_extract(view, '$.scope'), COALESCE(json_extract(view, '$.sessionEpoch'), 0))`
    - `CREATE INDEX IF NOT EXISTS idx_runs_workspace_step ON runs(workspace, step)`
    - 保持对所有历史 `v0–v11` 数据库无缝平滑迁移，拒绝 `> 12` 的未来版本；
  - 启动时执行温和的 `runs` 历史保留清理（例如保留最近 `500` 条记录且每 `scope` 至少保留最近 `30` 条，绝不清理未终结任务或被 `file_changes` 关联的记录），避免 `learning.db` 无限膨胀。

#### 3. 开源工程卫生、死依赖清理与文档同步
- **移除闲置 Tailwind 依赖**（[frontend/package.json](../frontend/package.json)、[pnpm-lock.yaml](../pnpm-lock.yaml)、[frontend/vite.config.ts](../frontend/vite.config.ts)、[frontend/src/style.css](../frontend/src/style.css)）：
  - 移除 `tailwindcss` 与 `@tailwindcss/vite` 依赖和插件引用，移除 `style.css` 第 1 行 `@import "tailwindcss"`，在 `style.css` 顶部补齐显式轻量基础 Reset（确保所有按钮、标题、列表、表单控件在 Edge 视觉回归下零样式偏移）。
- **最小 GitHub Actions CI**（新增 `.github/workflows/ci.yml`）：
  - 在 `push` / `pull_request` 上自动运行后端 `pytest test --ignore=test/test_launcher.py -q`、Node 单测 `node --test`、`pnpm --filter devlearn-agent build`、OpenAPI 类型检查与 `pnpm --filter devlearn-web build`（纯离线、零外网模型调用）。
- **同步文档与快速上手**（[docs/ARCHITECTURE.md](ARCHITECTURE.md)、[docs/DECISIONS.md](DECISIONS.md)、[README.md](../README.md)）：
  - 更新 `docs/ARCHITECTURE.md` §6 为当前真实核心文件行数与模块拓扑；
  - 更新 `docs/DECISIONS.md` D-05（升级为“默认离线演示 + 可插拔 OpenAI 兼容模型配置 BYOK/Ollama”）与 D-08（记录当前大文件演进状态）；
  - 优化 `README.md` 快速上手章节：置顶清晰标注 `Windows 10/11 优先`，引导新用户 3 步体验「图谱/阅读课 → 导师设置配置 OpenAI/DeepSeek/Ollama Key → 伴读与编课」，把本机代码目录写盘放到进阶练习章节。
  - 若 `Workspace.tsx` 抽出 Hash URL 同步逻辑，可顺手放入现有前端模块或克制抽离 1 个轻量 Hook（严格不搞大重构）。

---

## 三、主要风险与缓解措施

1. **自定义端点 SSRF 与密钥泄露风险**：
   - *缓解*：后端严格校验 `baseUrl` 协议与主机（远端仅 `https://` 且拦截私网/元数据地址重定向，本机仅放行 `127.0.0.1`/`localhost`）；API Key 独立保存在 `<data_dir>/provider-credentials.json`，永不回传前端、永不落盘 `learning.db` 或 `runs.jsonl`，报错文案脱敏处理。
2. **移除 Tailwind Preflight 导致局部样式微偏移**：
   - *缓解*：在 `style.css` 顶部显式补齐最小 Reset（`box-sizing`、表单字体继承、列表/标题默认间距规范化），并通过全套 Edge 视觉回归与桌面/移动截图人工对比确认零退化。
3. **移除离线 `c-18` 假题后对旧编课 E2E 的影响**：
   - *缓解*：在 `test/author_browser.mjs` 中启动临时本机 `127.0.0.1` OpenAI 兼容桩服务，用真实 `mode="real"` 路径完整测试「配置自定义本地端点 → 连通性测试 → 编课拟题/审题 → 采纳到本章」，同时新增用例断言离线模式返回 `insufficient` 且禁止采纳假题。
4. **独立编辑保护**：全程不触碰、不暂存用户本地未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md`。

---

## 四、可观察的验收条件（按批次独立验收）

### 通用硬门禁
- `scripts/export_api.py` + `openapi-typescript --check`、`pnpm --filter devlearn-agent build`、`tsc --noEmit`、`pnpm --filter devlearn-web build` 均退出 `0`；
- P9-D CSS Token 审计（`style.css` & `author.css`）`0` 违规；
- 全量离线 `pytest`、Node 单测与隔离端口 4 套 Edge 回归（`--workbench-visual`、`--assistant`、`--visual`、`course_browser.mjs`）均退出 `0`；
- 人工复核桌面 `1440×960` 与移动 `390×844` 实机截图，零横向溢出与视觉退化。

### 批次专项验收条件
- **P15-A**：
  1. 导师设置页可切换 OpenAI / DeepSeek / Ollama / DoCode / 自定义兼容端点，保存 API Key 后落盘至独立 `<data_dir>/provider-credentials.json` 且响应仅返回脱敏掩码（`GET /api/settings/tutor` 响应体中不含明文 Key）；非法协议/内网 SSRF 地址被 `422` 拒绝；
  2. 针对本机临时 `127.0.0.1` OpenAI 兼容桩服务，`POST /api/settings/tutor/test` 返回连通成功与延迟，且导师问答与编课助手 `mode="real"` 均可经真实 Pi SDK `ModelRuntime` 完整流式返回；
  3. 离线模式下导师与编课助手显示清晰离线演示提示条及「配置模型」快捷入口；离线编课审题/拟题不产出同义反复假题且禁止一键采纳；
  4. 切换专区、课程章节、图谱、知识点微课与编课页时 `window.location.hash` 实时同步；页面刷新（`page.reload()`）后准确恢复原位置，浏览器后退/前进可正常跳转。
- **P15-B**：
  1. `api()` 单元测试/集成测试实证：后端返回非 JSON HTML 或超时时抛出清晰中文错误（不出现 `Unexpected token <`），错误展示不带 `Error: ` 英文前缀；
  2. 超时测试实证：单次运行超时先触发 Worker 内 `cancel` 并收口为 `model_timeout`，Worker 进程保持存活无需冷启动重启（仅卡死不响应时才强杀）；
  3. SQLite 测试实证：`PRAGMA journal_mode` 为 `wal`，`PRAGMA user_version` 经逐级迁移升至 `12`，`EXPLAIN QUERY PLAN` 命中 `idx_runs_scope_epoch` / `idx_runs_workspace_step`，且历史保留清理按上限裁剪 `runs` 不伤及近期会话与关联审计记录；
  4. `frontend/package.json` 已移除 `tailwindcss` 与 `@tailwindcss/vite`，全套构建与 Edge 视觉截图无样式回归；`.github/workflows/ci.yml` 合法可执行；`ARCHITECTURE.md`、`DECISIONS.md` 与 `README.md` 已同步更新。

---

## 五、P15-A 验收记录与签核状态（2026-12-06）

### 1. 工程护栏与安全核验
- **零新增运行依赖**：`package.json`、`pyproject.toml`、`pnpm-lock.yaml` 未修改；
- **零新增源码文件**：全部改动收敛在既有模块（20 个代码/契约/测试文件）；
- **零数据库迁移**：`backend/app/storage.py` 未改动，`PRAGMA user_version = 11` 不变，向下兼容旧版 `tutor_preferences` 行；
- **安全与隐私防线**：
  - `validate_provider_base_url` 与 `_SafeProviderRedirectHandler` 严格拦截非 `http(s)`、内嵌凭据、`http://` 远端非回环地址、`https://` 私网/链路本地/元数据 IP 与远端→回环 SSRF 重定向；
  - API Key 原子写入独立 `<data_dir>/provider-credentials.json`（不入 `learning.db`、不入 `runs.jsonl`、不回传明文至浏览器，响应仅返回掩码）；
  - 独立编辑保护：用户未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md` 全程未触碰；
- **视觉与缺陷拦截**：初轮人工截图审查发现桌面默认栏宽下长模型名导致 `.tutor-composer-box` 隐式网格撑宽并裁切「发送提问」按钮，已退回补齐 `grid-template-columns: minmax(0, 1fr)`、`.tutor-mode-select` 弹性截断及边界盒 E2E 断言并复核通过；CSS Token 审计 `0` 违规。

### 2. 独立复跑命令与结果
| 检验项 | 实际命令 | 结果 |
|---|---|---|
| OpenAPI 类型契约检查 | `pnpm --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | 退出 `0` |
| Agent 构建 | `pnpm --filter devlearn-agent build` | 退出 `0` |
| 前端类型检查与构建 | `pnpm --filter devlearn-web build`（`tsc --noEmit && vite build`） | 退出 `0`（`index-DuN2pMT4.js` / `index-DOKTS3hi.css`） |
| CSS Token 审计 | `style.css` & `author.css` 正则审计 | 退出 `0`（`CSS token violations: 0`） |
| Node 单元测试 | `node --test test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | 退出 `0`（`25 passed, 0 failed`，含本机 `127.0.0.1` 桩实测 Pi SDK 1.6.0 流式调用） |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q` | 退出 `0`（`91 passed, 2 skipped`） |
| Edge 视觉回归（工作台） | `node test/author_browser.mjs frontend/dist --workbench-visual` | 退出 `0`（修复后重跑通过，含 `发送提问` 边界盒、Hash URL 刷新恢复与后退/前进断言） |
| Edge 编课与伴读回归 | `node test/author_browser.mjs frontend/dist --assistant` | 退出 `0`（含离线防假题边界与本机桩真实审题采纳闭环） |
| Edge 动效与排版回归 | `node test/author_browser.mjs frontend/dist --visual` | 退出 `0` |
| Edge 正式课程回归 | `node test/course_browser.mjs frontend/dist` | 退出 `0` |

### 3. 未验证项与风险说明
- 因本机 `127.0.0.1:8765` 正由运行中的本地服务占用，未运行绑定 `8765` 端口的 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`（其中 `test/browser.mjs` 的 `导师设置` 选择器已同步更新并通过 `node --check` 语法校验）。
- 未设置 `DEVLEARN_TEST_REAL`，所有真实模型链路均通过本机临时 `127.0.0.1` OpenAI 兼容桩服务完成离线端到端验证，未触发付费外部 API 调用。

### 4. 验收建议与用户签核
- **规划/验收官建议**：`P15-A` 所有功能、SSRF/凭据安全边界、自动化回归与桌面（`1440×960`）/移动（`390×844`）实机截图核验均达标，**建议验收通过并提交推送至 `origin/main` 后进入 `P15-B`**。
- **用户签核状态**：**2026-12-06 用户已明确签核通过 `P15-A`，已提交推送至 `origin/main`（提交 `e5122f3`），并直接启动 `P15-B`**。

---

## 六、P15-B 验收记录与签核状态（2026-12-06）

### 1. 工程护栏与变更核验
- **依赖净减**：移除零使用的 `tailwindcss` 与 `@tailwindcss/vite`（`pnpm-lock.yaml` 净减 14 个依赖包，构建 CSS 产物由 `134.03 kB` 降至 `127.61 kB`），零新增运行依赖；
- **数据库平滑升级**：`backend/app/storage.py` 开启 `WAL` + `busy_timeout=5000`，以显式逐级迁移将 `PRAGMA user_version` 升至 `12`，补齐 `idx_runs_scope_epoch` / `idx_runs_workspace_step` 索引与启动 `prune_old_runs(max_total=500, keep_per_scope=30)` 清理（保护未终结与 `file_changes` 关联记录）；
- **Worker 超时止损**：`Manager.timeout_run` 超时先发 `cancel` 宽限 `5s`，确认收敛后保留原 Worker 进程 PID（仅真卡死超宽限期才回退 `worker.close()`）；
- **离线 CI 与文档脱敏**：新增 `.github/workflows/ci.yml`（`windows-latest`、`PI_OFFLINE=1`、Python `3.13` + `uv sync --locked` + Node `24` + `pnpm`），同步更新 `docs/ARCHITECTURE.md`、`docs/DECISIONS.md`（D-05 / D-08）与 `README.md`，本机绝对路径扫描 `0` 检出；
- **独立编辑保护**：用户未提交的 `docs/DevLearn-guide-V1.2/MASTER_GUIDE.md` 全程未触碰；
- **视觉与 Token 审计**：去 Tailwind 补 `@layer base` 最小重置后，CSS Token 审计 `0` 违规，桌面与移动端截图逐页对比零视觉偏移。

### 2. 独立复跑命令与结果
| 检验项 | 实际命令 | 结果 |
|---|---|---|
| OpenAPI 类型契约检查 | `pnpm --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check` | 退出 `0` |
| Agent 构建 | `pnpm --filter devlearn-agent build` | 退出 `0` |
| 前端类型检查与构建 | `pnpm --filter devlearn-web build`（`tsc --noEmit && vite build`） | 退出 `0`（`index-DbDXN35o.js` / `index-DI_5rMIo.css`） |
| CSS Token 审计 | `style.css` & `author.css` 正则审计 | 退出 `0`（`CSS token violations: 0`） |
| 文档与 CI 路径脱敏审计 | `Select-String` 检查 `README.md` / `ARCHITECTURE.md` / `DECISIONS.md` / `ci.yml` | 退出 `0`（`0` 检出） |
| Node 单元测试 | `node --test test/session.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs` | 退出 `0`（`26 passed, 0 failed`，含 `frontend/src/api.ts` 超时/非 JSON/422 实测） |
| 后端离线 `pytest` | `backend\.venv\Scripts\python.exe -m pytest test --ignore=test/test_launcher.py -q` | 退出 `0`（`94 passed, 2 skipped`，含 WAL/v12 迁移/索引命中/清理及超时保 PID 实测） |
| Edge 视觉回归（工作台） | `node test/author_browser.mjs frontend/dist --workbench-visual` | 退出 `0` |
| Edge 编课与伴读回归 | `node test/author_browser.mjs frontend/dist --assistant` | 退出 `0` |
| Edge 动效与排版回归 | `node test/author_browser.mjs frontend/dist --visual` | 退出 `0`（首跑 `reload` 短暂超时，复跑稳定退出 `0`） |
| Edge 正式课程回归 | `node test/course_browser.mjs frontend/dist` | 退出 `0` |

### 3. 未验证项与风险说明
- 因本机 `127.0.0.1:8765` 正由运行中的本地服务占用，未运行绑定 `8765` 端口的 `test/test_launcher.py`、`test/browser.mjs`、`test/launcher_browser.mjs`。
- 新增 `.github/workflows/ci.yml` 已做语法与本地等价命令核验，实际 GitHub Actions 云端跑通将在提交推送至 `origin/main` 后首次触发验证。

### 4. 验收建议与用户签核
- **规划/验收官建议**：`P15-B` 所有稳定性、存储正规化、去 Tailwind 视觉零退化、CI 与文档同步均已独立验收达标，**建议验收通过并提交推送至 `origin/main`，至此 `P15` 全阶段收官**。
- **用户签核状态**：**2026-12-06 用户已明确签核通过 `P15-B`，批准提交推送至 `origin/main`，并批准进入 `P16` 正式调研**。
