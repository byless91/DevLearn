# DevLearn · 本机学习工作台

在 Windows 浏览器中学习 Mini Agent 1.0.0 的三个章节，可使用内存原稿或绑定本机练习目录，并在右栏向当前步骤的导师提问。默认使用离线模拟。

## 第一次启动

在项目根目录打开 PowerShell。已验证 Node 24.14.0、Corepack 0.34.6、pnpm 10.32.1、Python 3.13.12 和 uv 0.11.28。第一次安装需要依赖源可达。

```powershell
corepack pnpm@10.32.1 --version
pnpm install --frozen-lockfile
uv sync --project backend --locked
pnpm build
.\backend\.venv\Scripts\python.exe -m backend.serve
```

打开 [本机工作台](http://127.0.0.1:8765)，输入当前终端显示的一次性配对码。配对码 5 分钟有效，最多尝试 5 次，成功兑换后立即失效。失效后重启服务重新配对。依赖与构建产物齐备时，日常启动只需最后一条命令。停止时在运行服务的 PowerShell 窗口按 Ctrl+C，待进程退出后可再次启动。缺少构建产物时运行 pnpm build，端口被占用时先检查是否已有 DevLearn 实例。应用数据默认保存在用户主目录的 .devlearn 下，可在启动前用 DEVLEARN_DATA_DIR 指定私有数据目录。

本机第一次使用默认注册表时 Corepack 遇到 DNS/连接问题。若需要沿用本机已配置的镜像，可在当前 PowerShell 会话设置 `$env:COREPACK_NPM_REGISTRY='https://registry.npmmirror.com'`，随后用 `pnpm install --frozen-lockfile --registry=https://registry.npmmirror.com` 安装。已缓存依赖可用 `pnpm install --frozen-lockfile --offline` 和 `uv sync --project backend --locked --offline` 校验。

## 用一次练习熟悉工作台

1. 在左侧选择「消息与单次调用」「Agent Loop」或「实现工具调用」。也可以从已有图谱节点进入关联步骤。练习 A/B 分别保存进度、导师会话和当前页面的编辑缓冲。
2. 阅读指导、分级提示和预期结果，再打开 `loop.py` 补全对应 TODO。Diff 对照内置原稿。浏览器内的练习用手工追踪自查，刷新会丢弃编辑。窄屏用「章节 / 学习 / 导师」切换。
3. 在导师栏发送离线提问，也可以带上代码选区。勾选「获取本步反馈」后，点击「允许一次」才会读取该步反馈。换步骤后旧回答仍归属原步骤。
4. 核对自查条件后，在指导页点击「标记完成」。完成状态由学习者确认，服务重启后保留，继续提问也会保留。P0 历史可继续阅读。

### 练习本机文件

先在本机 NTFS 磁盘创建空目录。在工作台选择「绑定本机目录」，输入绝对路径并选择「在空目录初始化练习」，预览后确认。已有目录可选择只读接入，只开放课程声明的 `loop.py`。

在「编辑」中修改代码，经 Diff 确认保存。导师的 Guided 模式提供提示，Assist 模式提供可预览的修改提案。应用后可预览并确认撤销。打开「测试」可确认运行当前章节的已保存版本。检查在临时目录以当前 Windows 用户权限执行，仅确认运行自己信任的代码。测试结果标明文件版本，学习进度仍可手动标记完成。绑定目录的导师调用仅在本机离线运行。

### 导入内容与设置导师

在「本地内容与设置」选择项目包或知识包，填写本机目录的绝对路径并预览、确认。项目包使用 manifest.json、声明的章节 Markdown 和静态原稿，知识包使用 knowledge.json。可参考 test/fixtures 中的 P4 小样。导入后从项目选择器或知识图谱打开。导入课程支持离线指导和手动进度，已有课程记录按项目隔离。

同页可启停分级提示 Skill，或在 DoCode 预设中选择 deepseek-v4.1-flash 与 glm-5.3-flashx。凭据从启动服务的环境或受限的 Pi 配置读取，界面只显示本地配置状态。真实模式使用 Pi SDK 1.6.0，仅接受内置问题与不超过 512 字的原稿选区。真实绑定和导入课程仅使用离线导师。网关连通和成本未经实测时显示未知。

## 开发与验证

开发模式先在后端终端设置 `$env:DEVLEARN_DEV_PROXY='1'`，按上述最后一条命令启动后端。另开终端在根目录运行 `pnpm dev`，访问 [开发工作台](http://127.0.0.1:5173)。发布模式在新终端使用默认环境即可。单个后端实例只管理一个 Node Worker。开发浏览器验收使用真实 5173 和独立的临时后端端口，生产浏览器验收需要 8765 空闲。

```powershell
.\backend\.venv\Scripts\python -m pytest -q test
node --test test/approval.test.mjs test/session.test.mjs test/dev-proxy.test.mjs
.\backend\.venv\Scripts\python scripts/export_api.py
node frontend/node_modules/openapi-typescript/bin/cli.js frontend/openapi.json -o frontend/src/schema.d.ts --check
node test/browser.mjs --dev
node test/browser.mjs
node test/launcher_browser.mjs
```

浏览器验收使用本机 Edge 和独立临时数据，截图位于 test-results。离线验收保持 DEVLEARN_TEST_REAL 未设置，并使用默认浏览器参数。正式启动器浏览器用例需要 8765 空闲，会在同一个临时配置中两次启动并用 Windows Ctrl+C 事件停止。compare_latency.py 是单独的外部模型检查。

## P1 离线验收

- **课程版本与范围。** Mini Agent 1.0.0 由一个清单、三篇 Markdown 和一份连续使用的内存原稿组成。每步有独立 TODO 和分级提示。测试在临时缓冲中补全参考解，核对消息顺序、三种循环退出情况、正常工具结果及未知工具反馈。工作台仍使用 P0 的图谱入口和单 Pi Worker。
- **快照和外发边界。** `test/test_course.py` 通过 FastAPI 入口检查相邻步骤、工作区、版本和选区校验。测试把后端实际生成的 JSONL 参数交给 `test/pi_prompt_fixture.mjs`，用受控 Session 捕获 `session.prompt()` 的真实参数。两步使用同一内置问题，目标不同，需授权的反馈未出现在初始消息中。
- **持久化与拒绝。** 覆盖 P0 原 JSON 归档读取及幂等键、P0/P1 模型目录隔离、A/B 进度隔离和重启恢复。模拟 503 要求工作台显示保存失败，SQLite 只读测试核对进度不变且恢复后可重试。显式完成后继续提问，仍显示已完成。
- **命令与结果。** Windows 上 `python -m pytest -q test --ignore=test/test_launcher.py` 为 21 项通过、2 项付费用例跳过。Node 三个测试文件合计 7 项通过。Edge 的实际 5173 开发验收通过，覆盖同问跨步、旧流归属、编辑与 Diff、工具中断恢复、窄屏和编辑说明。确认测试 Worker 回收。TypeScript、OpenAPI 契约检查和临时生产构建通过。
- **证据与限制。** 本机截图为 `test-results/dev/p1-messages.png`、`p1-progress-error.png`、`workspace.png` 和 `narrow.png`。原 8765 服务保留，生产端口用例留待空闲环境复验。构建仍提示 Monaco 等资源分块偏大，TestClient 仍有依赖弃用提示。P1 付费调用数为 0。

参阅 [P0 验收报告](docs/P0_ACCEPTANCE.md)、[实施任务书](docs/P0_TASKS.md) 和 [调研依据](docs/P0_RESEARCH.md)。
