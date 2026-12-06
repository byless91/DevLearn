# P15 开放模型接入、现场保持与工程加固（初步草案）

> [!NOTE]
> **文档状态：初步草案** — 本文件用于锁定 `P15` 的阶段边界与分批方向。须待 [P14](P14_TASKS.md) 全部验收签核后，再结合最新代码基线开展正式调研，补充精确接口契约、迁移细节与可观察验收条件，提交用户批准后方可实施。

**目标**　在保持 Local-First 单仓库与 Windows 优先的前提下，打通开放平台最核心的「自带模型可用性」与「工程可信度」底座：
1. **P15-A（可插拔 OpenAI 兼容模型配置、离线演示硬边界与 Hash URL 现场保持）**：解除真实模型对单一第三方网关的硬编码绑定，支持 OpenAI / DeepSeek / Ollama / DoCode 及任意 OpenAI 兼容端点（BYOK）；明确划分离线演示与真实 AI 的边界，防止离线假题污染自编课程；引入零依赖 Hash URL 同步，解决刷新即失忆。
2. **P15-B（稳定性、存储正规化与开源工程卫生）**：加固前端 `api()` 容错与超时、优化取消/超时逻辑避免动辄重启整个 Worker、为 SQLite 补齐 WAL / `runs` 索引 / 保留策略与显式逐级迁移、移除闲置 Tailwind 依赖、补最小 GitHub Actions CI 并同步更新 [ARCHITECTURE.md](ARCHITECTURE.md) 与 [DECISIONS.md](DECISIONS.md)。

**前置依赖**　[P14](P14_TASKS.md) 全部批次验收签核并推送至 `origin/main`（起始提交待 P14 完成后填入）。

**平台与工程边界**
- **短期 Windows 优先**：暂不做 macOS / Linux 跨平台抽象（保留在 `README.md` 顶部明确说明）；
- **密钥仅留服务端**：用户在设置界面填入的 API Key 仅落盘至本机受限配置（`~/.devlearn/` 或服务端环境变量），严禁明文回传浏览器、写入日志或随导出包外泄；
- **遵循 D-01–D-08**：不引入 `react-router`、ORM 或重型状态库，保持个人可维护单仓库。

---

## 一、初步分批规划

### 批次 P15-A：可插拔模型配置、离线演示硬边界与 Hash URL 现场保持

1. **可插拔 OpenAI 兼容模型配置（BYOK / Ollama）**
   - **涉及方向**：[backend/app/tutor_settings.py](../backend/app/tutor_settings.py)、[backend/app/contracts.py](../backend/app/contracts.py)、[agent/src/session.ts](../agent/src/session.ts)、[frontend/src/TutorSettingsDialog.tsx](../frontend/src/TutorSettingsDialog.tsx)
   - **初步范围**：
     - 在导师设置中支持常见预设（`OpenAI`、`DeepSeek`、`Ollama（本机）`、`DoCode`、`自定义 OpenAI 兼容端点`），允许配置 `baseUrl`、`modelId` 与可选 `apiKey`（Ollama 本机可留空）；
     - 后端对自定义 `baseUrl` 做严格协议与安全校验（远端仅允许 `https://`，本机 Ollama 允许 `http://127.0.0.1` / `http://localhost`）；
     - 提供受 CSRF 保护的「测试连通性」能力与清晰脱敏展示（前端仅显示「已配置 / 末 4 位掩码」，不回显明文 Key）；
     - `agent/src/session.ts` 将硬编码的 `ENDPOINT` / `MODELS` 改为读取后端传入的当前 Provider 运行时配置，并向后兼容现有 `DOCODE_API_KEY` 与 `~/.pi/agent/models.json`。
2. **离线演示硬边界（杜绝假题污染与认知误导）**
   - **涉及方向**：[agent/src/index.ts](../agent/src/index.ts)、[agent/src/session.ts](../agent/src/session.ts)、[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)、[frontend/src/AuthorAssistant.tsx](../frontend/src/AuthorAssistant.tsx)、[frontend/src/Author.tsx](../frontend/src/Author.tsx)
   - **初步范围**：
     - 导师与编课助手处于离线模拟模式时，顶部明确提示「当前为离线演示模式（未连接真实模型，可点击配置 OpenAI / DeepSeek / Ollama）」；
     - 清理 `simulateReview()` 中面向早期测试夹具的硬编码污染，离线模式仅做材料/目标缺项校验或明确标为「离线演示样例」，**禁止将离线兜底假题一键采纳写入正式草稿**（同时保持自动化测试契约可测）。
3. **零依赖 Hash URL 现场保持**
   - **涉及方向**：[frontend/src/Workspace.tsx](../frontend/src/Workspace.tsx)（可抽独立轻量 Hook）
   - **初步范围**：
     - 使用浏览器原生 `window.location.hash`（例如 `#/zone/{zoneId}/course/{project}/{step}`、`#/zone/{zoneId}/graph`、`#/zone/{zoneId}/node/{packId}/{nodeId}`、`#/author/{draftId}`），支持刷新自动恢复现场与浏览器前进/后退，不引入 `react-router`。

---

### 批次 P15-B：稳定性、存储正规化与开源工程卫生

1. **前端请求容错与取消/超时止损**
   - **涉及方向**：[frontend/src/api.ts](../frontend/src/api.ts)、[frontend/src/Tutor.tsx](../frontend/src/Tutor.tsx)、[backend/app/runs.py](../backend/app/runs.py)、[agent/src/index.ts](../agent/src/index.ts)
   - **初步范围**：
     - `api()` 增加非 JSON 响应保护、合理请求超时与统一中文错误包装（消除 `Error: ...` 或 `Unexpected token <` 直出）；
     - 用户手动取消或单次请求超时时，优先在 Worker 内 `abort` 当前提问并回收状态，仅在 Worker 真正失联/无响应时才降级重启子进程，避免一次取消导致所有会话冷启动。
2. **SQLite 性能与迁移正规化**
   - **涉及方向**：[backend/app/storage.py](../backend/app/storage.py)
   - **初步范围**：
     - 开启 `PRAGMA journal_mode=WAL`；
     - 为 `runs` 补齐按 `scope` / `sessionEpoch` 的索引（或真列索引）及历史记录保留上限清理策略，避免长期使用 `learning.db` 无限膨胀与全表扫描；
     - 将当前「一次性 `CREATE IF NOT EXISTS` + 直接置最新版本」升级为显式逐级迁移函数（`if version < N`），确保后续表结构演进安全可观测。
3. **开源工程卫生与文档同步**
   - **涉及方向**：[frontend/package.json](../frontend/package.json)、[frontend/vite.config.ts](../frontend/vite.config.ts)、[frontend/src/style.css](../frontend/src/style.css)、`.github/workflows/`、[docs/ARCHITECTURE.md](ARCHITECTURE.md)、[docs/DECISIONS.md](DECISIONS.md)、[README.md](../README.md)
   - **初步范围**：
     - 核查并移除未实际使用工具类的 Tailwind 依赖（`@tailwindcss/vite` / `@import "tailwindcss"`），显式补齐最小 CSS reset 防止样式偏移；
     - 新增最小 GitHub Actions CI（运行后端 `pytest`、Node `node --test` 与前端 `tsc --noEmit` + 构建校验）；
     - 更新 `docs/ARCHITECTURE.md` 模块行数与架构描述、同步 `docs/DECISIONS.md`（更新 D-05 可插拔模型决策与 D-08 演进状态）、优化 `README.md` 快速上手顺序（优先展示零绑目录即可体验的图谱/阅读课/BYOK 伴读）；
     - 按需对 `Workspace.tsx` 做克制的 1–2 个高内聚 Hook 拆分（例如 URL 同步与数据加载），避免大重构风险。

---

## 二、进入正式调研时的重点核实项

1. **Pi SDK 1.6.0 自定义 Provider 兼容实测**：核实 `ModelRuntime` / `createAgentSession` 在连接 OpenAI、DeepSeek、Ollama（`http://127.0.0.1:11434/v1`）等无外网模型发现场景时的构造参数、流式事件与 `contextWindow` 兜底值；
2. **API Key 本地存储方案**：评估在 `~/.devlearn/` 下单独保存受限权限的凭据文件（与 `learning.db` 分离，避免以后导出备份误带密钥）与环境变量的优先级关系；
3. **移除 Tailwind Preflight 影响核查**：`style.css` 第 1 行 `@import "tailwindcss"` 隐式引入了 Tailwind Preflight 重置样式（如 `h1`–`h6`、`button`、`ul` margin/border），正式移除前须逐页用 Edge 截图对比确认零视觉回归；
4. **现有测试兼容性**：核对 `test/author_browser.mjs`、`test/session.test.mjs` 对离线模拟结果的既有断言，设计既不污染真实编课又能稳定通过离线回归的方案。
