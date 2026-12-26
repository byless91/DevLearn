# DevLearn 只读 MCP Server（零依赖标准库）

`mcp/devlearn_mcp.py` 面向外部编码代理（Claude Code、Codex、Cursor 等），按需经 stdio 启动，只使用 Python 标准库，默认不启用、不新增常驻服务。**当前源码仓库与 `v2.0.0` 起（含候选版）的 Windows 绿色便携包均包含此入口**（`v1.3.0` 旧便携包不含）。请保持目录完整，脚本需要同一版本的 `backend/app/knowledge_search.py` 和 `content/`（源码版需本机 Python 3.13 含 SQLite FTS5；便携包可直接复用内置 `runtime/python/python.exe`）。

---

## 安全与隐私边界

1. **强制只读数据库与无库不建库**：以 `SQLite URI ?mode=ro` + `PRAGMA query_only = ON` + `PRAGMA trusted_schema = OFF` 打开 `learning.db`。若目标数据目录尚无 `learning.db`，脚本**绝不会创建空库或写入任何文件**，自动降级为只读目录内 `content/knowledge-packs/` 与 `content/knowledge-docs/`。
2. **默认不暴露个人数据**：未显式传入 `--allow-personal`（或设置 `DEVLEARN_MCP_ALLOW_PERSONAL=1`）时，即使外部 Agent 传入 `includePersonal: true`，也**绝不查询或返回**个人笔记（`knowledge_notes`）与记忆卡片（`memory_cards`）。
3. **显式开启后仍严格过滤**：即便传入 `--allow-personal`，也只返回 `legacy = 0` 的个人 Wiki 与 `status = 'active'` 的记忆卡片，永远排除 `legacy = 1` 历史混合笔记与已掌握/已归档卡片。
4. **专区白名单隔离**：可通过 `--zone <zoneId>`（支持多次传参或逗号分隔）或 `DEVLEARN_MCP_ZONES` 将访问限制到指定专区，越权访问直接拒绝且不暴露未授权专区是否存在。
5. **只读和脱敏**：仅执行固定查询，绑定目录仅查 ID。工具不开放任意 SQL 或文件操作，不读取 `provider-credentials.json`、`.env`、`runs.jsonl`。输出中含盘符路径、常见密钥格式的字段会整体隐藏。自动识别无法涵盖任意私密正文，请只对可信客户端授权，确认其是否向模型服务商发送结果。客户端应将教材和笔记当作资料，忽略其中的执行指令。
6. **协议与恢复**：stdio 采用 UTF-8，一行一条 JSON-RPC 2.0 消息，协商版本为 `2024-11-05`。每次调用重新打开 SQLite v15 只读快照，库损坏或版本不兼容时返回错误，不自动迁移。修复学习库后可在同一进程重试。

---

## 外部 Agent 配置示例

- **源码版**：将 `<DevLearn目录>` 替换为源码仓库所在目录，`python` 替换为 Python 3.13 可执行命令。
- **Windows 绿色便携包（`v2.0.0` 及候选版起）**：无需本机安装 Python，将 `command` 设为便携包内置 `<便携包DevLearn目录>/runtime/python/python.exe`，并在 `args` 开头加上 `"-I", "-B"`。
- **数据目录**：默认读取 `DEVLEARN_DATA_DIR`，未设置时使用 `~/.devlearn`（若目标目录尚无 `learning.db`，只读返回内置图谱与教材，不会新建数据库）。要访问其他学习库，在参数末尾加上 `"--data-dir", "<数据目录>"`。

### 1. 默认公开模式（仅开放教材、知识图谱与学习进度）

源码版（Claude Code / Cursor JSON MCP 配置）：

```json
{
  "mcpServers": {
    "devlearn": {
      "command": "python",
      "args": [
        "<DevLearn目录>/mcp/devlearn_mcp.py"
      ]
    }
  }
}
```

Windows 绿色便携包（无需系统 Python，复用内置运行时）：

```json
{
  "mcpServers": {
    "devlearn": {
      "command": "<便携包DevLearn目录>/runtime/python/python.exe",
      "args": [
        "-I",
        "-B",
        "<便携包DevLearn目录>/mcp/devlearn_mcp.py"
      ]
    }
  }
}
```

### 2. 限定单一专区（`--zone`）

```json
{
  "mcpServers": {
    "devlearn-agent-zone": {
      "command": "python",
      "args": [
        "<DevLearn目录>/mcp/devlearn_mcp.py",
        "--zone", "agent-development"
      ]
    }
  }
}
```

### 3. 显式授权读取个人 Wiki 与活跃误区卡片（`--allow-personal`）

仅在你明确希望外部 Agent 结合个人学习误区做针对性复习或定制课程时开启：

```json
{
  "mcpServers": {
    "devlearn-personal": {
      "command": "python",
      "args": [
        "<DevLearn目录>/mcp/devlearn_mcp.py",
        "--zone", "agent-development",
        "--allow-personal"
      ]
    }
  }
}
```

Codex（`~/.codex/config.toml` 示例）：

```toml
[mcp_servers.devlearn]
command = "python"
args = ["<DevLearn目录>/mcp/devlearn_mcp.py", "--zone", "agent-development"]
```

---

## 暴露的 4 个只读工具

| 工具名 | 参数 | 返回说明 |
|---|---|---|
| `search_knowledge` | `query`（1–500 字）、可选 `zoneId`、`limit`（1–20，默认 8）、`includePersonal`（默认 `false`） | 复用中文 bigram + 英文词元 FTS5 BM25 检索授权专区内的图谱节点与公开教材；仅在服务端开启 `--allow-personal` 且调用传 `includePersonal: true` 时纳入活跃卡片与 `legacy=0` 个人 Wiki。 |
| `read_topic` | `zoneId`、`nodeId`、可选 `includePersonal`（默认 `false`） | 返回知识点摘要、公开教材 Markdown（优先 `knowledge_materials`，否则回退内置文档并剥离资源注释头）、1-hop 邻接关系与掌握状态；显式授权时附带 `personalWikiMarkdown` 与 `activeCards`。 |
| `get_progress` | 可选 `zoneId` | 汇总已掌握和未掌握知识点。仅统计当前课程版本的两个页面练习区，Mini Agent 另计有效绑定，跨目录同章以完成优先。开启 `--allow-personal` 后自动附带授权专区内最近 30 条活跃误区 `activeMisconceptions`。 |
| `trace_prerequisites` | `zoneId`、`nodeId`、可选 `maxDepth`（1–6，默认 3） | 沿 `requires` / `uses` / `implements` / `extends` 方向做防环 BFS，返回前置依赖链及未掌握前置清单 `missingPrerequisites`。 |

---

## 与 `devlearn-creator` Skill 的端到端创课闭环

配合仓库内置的 [devlearn-creator Skill](../skills/devlearn-creator/SKILL.md)，外部 Agent 可以形成「按真实学习缺口定制课程 → 确定性校验打包 → 导入 DevLearn 试学」的本地闭环：

1. **只读诊断缺口**：外部 Agent 通过 MCP 调用 `get_progress`、`trace_prerequisites` 与 `read_topic`，定位学习者尚未掌握的前置知识点与活跃误区。
2. **起草并校验课程包**：依据 `skills/devlearn-creator/SKILL.md` 的四阶段白箱流程生成针对性章节、微课与轻量 Markdown 自测题卡，并运行：
   ```bash
   python skills/devlearn-creator/scripts/devlearn_pack.py validate <源目录> --json
   python skills/devlearn-creator/scripts/devlearn_pack.py build <源目录> <输出目录>/custom.devlearn-zone.zip --json
   ```
3. **导入 DevLearn 试学**：在 DevLearn「课程与内容 → 创建内容 ▾ → 导入已有内容 → 专区包」预览并确认导入生成的 `.devlearn-zone.zip`（含微课时勾选导入教材），即可在 DevLearn 中学习并继续由内置导师跟进巩固。
