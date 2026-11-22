# DevLearn · P0 本机学习工作台

在 Windows 浏览器中探索四个合成知识节点，进入 Mini Agent 步骤，编辑内存中的 Python 示例，并在右栏向导师提问。默认使用离线模拟。真实模式使用 Pi SDK 1.6.0 和 DoCode 的 deepseek-v4.1-flash，服务器仅接受内置问题和原稿中的选区。

## 第一次启动

在项目根目录打开 PowerShell。已验证 Node 24.14.0、Corepack 0.34.6、pnpm 10.32.1、Python 3.13.12 和 uv 0.11.28。第一次安装需要依赖源可达。

```powershell
corepack pnpm@10.32.1 --version
pnpm install --frozen-lockfile
uv sync --project backend --locked
pnpm build
.\backend\.venv\Scripts\python.exe -m backend.serve
```

打开 [本机工作台](http://127.0.0.1:8765)，输入当前终端显示的一次性配对码。配对码 5 分钟有效，最多尝试 5 次，成功兑换后立即失效。失效后重启服务重新配对。关闭服务按 Ctrl+C。依赖与构建产物齐备时，后续启动只需最后一条命令。应用数据默认保存在用户主目录的 .devlearn 下；可在启动前用 DEVLEARN_DATA_DIR 指定私有数据目录。

本机第一次使用默认注册表时 Corepack 遇到 DNS/连接问题。若需要沿用本机已配置的镜像，可在当前 PowerShell 会话设置 `$env:COREPACK_NPM_REGISTRY='https://registry.npmmirror.com'`，随后用 `pnpm install --frozen-lockfile --registry=https://registry.npmmirror.com` 安装。已缓存依赖可用 `pnpm install --frozen-lockfile --offline` 和 `uv sync --project backend --locked --offline` 校验。

## 用一次练习熟悉工作台

1. 选择「知识关系图谱」，点击节点查看类型和关联边，再进入关联步骤。左侧「练习 A / B」代表两个独立的合成工作区。
2. 打开 loop.py，选择表达式再提问。编辑与 Diff 只作用于当前页面的内存缓冲，刷新会丢弃练习编辑。窄屏用「章节 / 学习 / 导师」切换。
3. 勾选「验证工具授权」，发送离线提问；「允许一次」返回内置反馈，「拒绝」直接结束该次授权。运行时可取消。换步骤后旧回答仍归属原步骤。
4. 切换为「真实模型」会产生 Provider 用量。服务优先读取进程环境变量 DOCODE_API_KEY；也支持从当前用户的 Pi models.json 中读取与指导书完全相同的 do-code 地址及其已配置的静态密钥。浏览器只接收业务事件。真实模式下问题固定，编辑后选中的非原稿内容会被拒绝。输入与输出 tokens 以网关返回为准，金额显示为未知。

## 开发与验证

开发模式先在后端终端设置 `$env:DEVLEARN_DEV_PROXY='1'`，按上述最后一条命令启动后端。另开终端在根目录运行 `pnpm dev`，访问 [开发工作台](http://127.0.0.1:5173)。发布模式在新终端使用默认环境即可。单个后端实例只管理一个 Node Worker。两个浏览器验收命令会自行占用测试端口，运行前应先停止手动启动的实例。

```powershell
.\backend\.venv\Scripts\python -m pytest -q test
node --test test/approval.test.mjs test/session.test.mjs
.\backend\.venv\Scripts\python scripts/export_api.py
node frontend/node_modules/openapi-typescript/bin/cli.js frontend/openapi.json -o frontend/src/schema.d.ts --check
node test/browser.mjs --dev
node test/browser.mjs
```

浏览器验收使用本机 Edge，无头运行，截图位于 test-results。需要真实调用时，可单独运行 `node test/browser.mjs --real`，或临时设置 `$env:DEVLEARN_TEST_REAL='1'` 后运行 pytest 的 test_real 与 test_native_sdk_tool。测试使用独立临时目录，终端报告 runId 和用量。测试结束后清除该环境变量以恢复默认离线测试。

参阅 [P0 验收报告](docs/P0_ACCEPTANCE.md)、[实施任务书](docs/P0_TASKS.md) 和 [调研依据](docs/P0_RESEARCH.md)。
