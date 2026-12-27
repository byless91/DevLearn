# DevLearn · 个人学习与创课工作台

**围绕真实项目和你关心的问题，自由编课，按自己的节奏学习，建立个人知识库。**

DevLearn 特别适合**以工程项目驱动学习**。接手一个陌生仓库时，你可以从一个具体功能入手，对照源码和文档向 AI 导师提问。遇到不懂的机制，就在图谱里找到相关概念，把验证过的结论和踩过的坑整理成自己的课。

同样的工具也能用来学其他主题。网上收藏的教程、手头的读书笔记，都可以按你关心的问题重新组织。

[**下载 Windows 便携版 v2.0.0**](https://github.com/byless91/DevLearn/releases/download/v2.0.0/DevLearn-v2.0.0-win-x64.zip) · [SHA-256](https://github.com/byless91/DevLearn/releases/download/v2.0.0/DevLearn-v2.0.0-win-x64.zip.sha256) · [发行说明](https://github.com/byless91/DevLearn/releases/tag/v2.0.0) · [MIT 许可](LICENSE)

Windows 10/11 x64 · 解压即用 · 无需注册 · 阅读、编课、图谱和笔记可离线使用，个性化 AI 问答需另接模型。

| 特色功能 | 你可以怎么用 |
| --- | --- |
| [项目读码](#以真实工程项目驱动学习) | 只读查看本机目录或公开 GitHub 仓库。挑出关键文件，用 `@` 引用源码，追问入口、调用关系和异常处理。 |
| [自由创课](#从一篇-markdown-教程开始) | 把项目文档或教程按标题拆章，拖动排序，为每章添加学习链接、目标和自测题。也可以从空白起稿。 |
| [自建学习专区](#图谱与个人知识库) | 围绕一个项目或主题建图谱，让多门课共用知识点。沿连线寻找前置概念，用标签标记待验证的问题。 |
| [个性化 AI 导师](#ai-导师与参考资料) | 结合当前章节、引用材料和自己的学习记录提问。可以请导师逐步提示，也可以要求它直接解释设计取舍。 |
| [知识点自检](#怎么知道自己真的懂了) | 让导师根据教材出一道题，看完点评再试一次。读完一章和掌握一个概念分开记录。 |
| [个人知识库](#让下一次提问用得上这次的收获) | 把自己的理解、误区和学习偏好存成卡片，把笔记整理成个人 Wiki。下次提问可跨课程参考这些记录。 |
| [课程分享](#把课交给别人) | 把课程和图谱打包给朋友，私人笔记、记忆卡片和个人进度留在本机。也能请[外部 Agent](#让外部-agent-根据学习进度创课)按进度制作复习课。 |

[第一次使用](#第一次学习) · [摄影快速入门](#新手快速入门) · [备份与升级](#备份恢复与版本升级) · [安全与隐私](#安全与隐私边界) · [本地开发](#本地开发与离线验证) · [**文档导航与开源许可**](#文档导航与开源许可)

> **从 v1.3.0 升级？** 请先在旧版「课程与内容 → 数据备份」导出学习库。新版首次打开旧库会升级数据格式，回退需要这份备份。[查看升级步骤](#备份恢复与版本升级)

## 以真实工程项目驱动学习

**导师的回答为什么能逐段显示？如果中途断线，已经显示的文字会不会重复？** 以 DevLearn 自己为例，这个问题同时涉及模型事件、服务端推送和浏览器状态。你可以根据自己熟悉的部分，决定把时间花在哪里。

![DevLearn 的流式输出教材与项目读码面板，导师栏已引用 session-runtime.ts，并展开了本轮附带的资料](docs/assets/project-study.png)

*DevLearn v2.0.0 实拍。在「Agent 开发」专区打开「流式输出」知识点，读取本仓库的 `agent/src` 目录，再引用其中一个文件。图中是离线演示模式下准备好的问题。*

**同一个项目，可以有不同的学习重点。**

- **关心模型如何工作**，可以对照「流式输出」教材和 [会话事件处理代码](agent/src/session-runtime.ts#L393-L406)，看模型返回的 `text_delta` 在哪里变成应用使用的 `delta` 事件。
- **关心故障恢复**，可以对照 [后端事件推送](backend/app/runs.py#L1224-L1240) 和 [前端订阅逻辑](frontend/src/Tutor.tsx#L611-L662)。让导师解释事件序号有什么用，再自己核对「还能补发缺失事件」和「需要重新同步完整状态」两种情况。
- **准备给同伴讲解**，可以把读码结论编成一节「断线后怎样接着显示回答」，关联「流式输出」知识点，附上源码链接。自测题可以直接问「页面收到了第 3 条和第 5 条事件，能直接把两段文字拼起来吗？请用代码说明理由。」

**给导师的一个好问题**是「只看我引用的文件，你能确认什么？还需要哪一层的代码才能判断断线后如何恢复？」默认只附带项目索引，你可以在「本轮附带」里核对这次选了哪些资料。

## 第一次学习

将[便携包](https://github.com/byless91/DevLearn/releases/download/v2.0.0/DevLearn-v2.0.0-win-x64.zip)完整解压到本机 NTFS 磁盘的新空目录，双击 **`DevLearn.cmd`**。默认浏览器会自动打开并配对。使用期间保留启动窗口，退出时回到窗口按 `Ctrl+C`。

- **手边有项目**，在章节或知识点页打开「项目读码」，[选择文件并向导师提问](#引用外部资料)。想给项目单独建课，从「课程与内容 → 创建内容 → 新建学习专区」开始。
- **想体验内置课程**，在「课程与内容」选择阅读课「Vibe Coding 实战入门」或编程练习「Mini Agent」。章末可以「标记完成」或「取消完成」，笔记和对话都会保留。
- **想先熟悉软件**，试试[摄影快速入门](#新手快速入门)。不用准备代码仓库，也能体验创课、学习和复习。

<details>
<summary>想动手编程？用内置 Mini Agent 做第一道 Python 练习</summary>

打开「课程与内容」，选择 **Mini Agent → 消息与单次调用**。这门课用五个 Python 练习带你从一条消息写到工具调用和上下文管理。第一章用预设回复模拟一次对话，全程可以断网完成。

1. **先看测试为什么失败。** 点「打开 loop.py」，找到 `build_messages` 里的 `TODO 01`。点「运行测试」，对照预期和实际结果，看看消息列表里少了谁的回复。
2. **卡住时展开「分级提示」。** 一次只看一级，给自己留点推理空间。已连接模型时，还可以在未通过的用例旁点「问导师排查」。
3. **改完再验证。** 补全这一步，点「重新运行」。以 `build_messages("你好", "收到")` 为例，应该得到两条消息，先是用户说「你好」，然后是助手说「收到」。再看「使用实际传入的内容」这条用例，确认换了输入也能通过。
4. **进入第二章。** 测试通过后，点「标记本章完成 → 进入第 2 章」。在「Agent Loop」中，你会看到程序如何判断该继续下一轮，还是停下来。想多练一次，也可以先点「换个情境试试」。

</details>

<details>
<summary>启动、配对与常用快捷键</summary>

- **校验下载**　在 ZIP 所在目录打开 PowerShell，运行 `Get-FileHash .\DevLearn-v2.0.0-win-x64.zip -Algorithm SHA256`，与[校验文件](https://github.com/byless91/DevLearn/releases/download/v2.0.0/DevLearn-v2.0.0-win-x64.zip.sha256)比对。
- **浏览器没有打开**　访问 [本机工作台](http://127.0.0.1:8765)，输入启动窗口中的 16 位配对码。配对码 5 分钟内有效，最多尝试 5 次，使用后失效。想手动配对，可在便携版目录运行 `.\runtime\python\python.exe -m backend.serve --no-browser`，源码版用 `.\scripts\start.ps1 -NoBrowser`。
- **提示 8765 被占用**　已有 DevLearn 在运行时，回到原页面即可。要切换版本或数据目录，先退出原实例。其他程序占用时请先确认来源。
- **调整阅读空间**　拖动分隔线调整栏宽。`Alt+[` 切换目录栏，`Alt+]` 切换导师栏，`Alt+/` 聚焦导师输入框。
- **在磁盘上练习**　默认用页面编辑器即可。要把 `loop.py` 保存到磁盘，可在代码视图点「进阶：本机目录练习」，选择本机固定 NTFS 磁盘上的空目录。已有非空目录默认只读，写入前可以对照差异，写入后支持单步撤销。

</details>

## 新手快速入门

**摄影课是为第一次接触 DevLearn 的读者准备的快速入门示例。** 用拍水流、拍街景这样的日常场景，你可以先弄懂章节、知识点和个人知识库怎样配合，无需编程基础或真实模型。下图中的「日常摄影」是自建专区，安装包不含这门课。

在「课程与内容 → 创建内容」中选择「新建学习专区」，取名「日常摄影」。进入图谱后点「从 Markdown 创建」，粘贴下方样稿。你可以自由改写章节，点「保存草稿 → 试学本章」查看效果，满意后再「发布到本机」。

<details>
<summary>复制这份四章摄影样稿，试试自动拆章</summary>

把下面的文字从课名开始完整复制，保留标题前的井号。点「预览拆章」，将导语选为「填入课程目标」，应当看到四章。确认后点「创建草稿」。

```markdown
# 用四次拍摄学会曝光

从窗边的一杯水到傍晚的街道，练习用光线、快门和光圈表达你看到的画面。

## 从窗边的光开始

把一只白杯放在窗边。正面和侧面各拍一张，哪一张更容易看出杯子的弧度？

## 快门与运动

固定相机，用 1/1000 秒和 1/15 秒各拍一次水流。比较水珠和水龙头边缘的清晰程度。

## 光圈与背景

两本书一前一后摆好，对焦前一本。调整光圈，看看后一本书上的字有什么变化。

## 傍晚的街道

行人从路灯下走过。你想留住一个瞬间，还是一段轨迹？先做选择，再调整快门。
```

![拆章预览把导语填入课程目标，按二级标题拆出四次拍摄练习](docs/assets/markdown-import.png)

</details>

<details>
<summary>看看同一章在编课和学习时分别是什么样子</summary>

样稿只包含大纲和简短正文。下面的截图展示了建稿后为「快门与运动」补充目标、知识点和自测题的效果。

![编课时调整章节顺序，为快门与运动关联三个知识点，并请右侧编课助手设计自测题](docs/assets/author-ai-exercise.png)

发布到本机后，学习页会显示章节进度、正文和关联知识点。右侧可以选择导师的讲解方式。

![自编摄影课的学习页，左侧是四次练习，中间比较不同快门下的水流，右侧可选择导师讲解方式和附带资料](docs/assets/workbench-study.png)

</details>

<details>
<summary>看看图谱、个人笔记和记忆卡片怎样配合</summary>

从「快门速度」能找到它与「运动模糊」的关系，还能给它加上「周末实拍」标签。

![快门速度的直接关系、关联章节进度、个人标签和笔记状态](docs/assets/knowledge-graph.png)

在「我的笔记」里记录两次拍摄的差别。右侧的知识点自检只使用保存过的教材。

![快门速度的个人实验记录与关联卡片，右侧自检面板只使用教材](docs/assets/node-study-notes.png)

把「画面模糊不一定是没对准焦」存成误区卡，把「先给一个能在家尝试的例子」存成学习约束。以后可以在「我的知识库」里回顾或停用它们。

![我的知识库同时展示问答摘记、学习约束、待纠正的误区和自己的理解](docs/assets/memory-vault.png)

</details>

## 制作与分享课程

### 从一篇 Markdown 教程开始

打开「课程与内容 → 创建内容 → 从 Markdown 创建」，粘贴整理过的项目文档、教程要点或自己的笔记，也可以选择本机 `.md` 文件。从零写时选「新建阅读课」。

1. **排顺序。** 用 `##` 标出每章标题。先预览拆章结果，需要时合并或改写。创建草稿后，可以拖动章节调整顺序。
2. **设计练习。** 给每章一个能验证的目标，例如「能根据事件序号判断页面是否漏收了消息」。每章可配一道 Markdown 自测题，参考答案可选。学员可以请导师点评，也可以跳过。旧版课程中的 Python 题保留题干与参考答案，按静态题卡使用。
3. **连知识点。** 在「知识关系图谱 → 专区操作 → 编辑图谱」添加概念和关系，保存图谱。回到编课页点「编辑关联」，把知识点连到对应章节。同一专区里的课程可以共用这些知识点。
4. **试学再发布。** 展开「完善建议」查漏，点「保存草稿 → 试学本章」。确认后点「返回编辑 → 发布到本机 → 确认发布」。以后从「编课草稿」继续改，重新发布后学员才能看到更新。

**AI 可以帮到哪一步？** 连接模型后，可以请它在图谱编辑器中提取概念和关系，在编课页补充章节目标与关联，或在知识点页起草微课。也可以边写边「问 Agent」，让它设计一道情境题。检查建议和引用，再决定采用哪些内容。

想完整练习建课、试学和导出，可以跟着[课程与学习专区开发者指南](docs/COURSE_DEVELOPER_GUIDE.md#在网页建课)制作一门 HTTP 报文阅读课。

### 把课交给别人

- **作者**　在发布成功后点「导出专区包」，核对课程、图谱、署名与许可。想把微课一起交付，勾选「包含微课教材与教材链接」。分享下载的 **`.devlearn-zone.zip`**，它不含私人笔记、卡片和学习进度。
- **学员**　打开「课程与内容 → 创建内容 → 导入已有内容 → 专区包」，选取文件，看完预览再确认。导入得到可学习的课程快照，不会生成编课草稿。
- **后续修订**　作者保留原草稿或[本地源目录](docs/COURSE_DEVELOPER_GUIDE.md#用本地源目录制作)，保持已有 ID 稳定，提升版本后重新导出。学员核对变更后选择「覆盖升级」可保留原进度与私人笔记。

<a id="ai-导师与项目读码"></a>

## AI 导师与参考资料

**先告诉导师，你想怎么学。** 喜欢自己推理，选「分级引导」。想先弄懂结论，选「直接讲解」。你还可以独立选择「通俗易懂」「只看重点」或「深入原理」。

选中教材里没读懂的一段，或引用项目文件，试试这样问。

> 我熟悉前端，没写过服务端推送。请用我引用的文件解释一条消息是怎么发出来的。哪些结论有源码依据？还缺哪些文件？最后留一个我能自己验证的问题。

想让导师记住长期偏好，可以在「我的知识库 → 新建记忆卡片」中选择跨课程生效的「学习约束」，写下「先给一个最小例子，再解释原理。讲到代码时请指出函数名」。导师按课程、知识点和图谱分别保留对话，长对话会压缩为学习要点。

默认的「离线演示」用模板展示交互。想让导师根据教材和你的问题作答，打开「导师设置」，选择 OpenAI、DeepSeek、DoCode 或自定义兼容服务，填写模型与凭据，测试连接后点「保存导师设置」。使用本机 Ollama 时，可点「探测本机 Ollama」选取模型。回到导师栏，确认当前是「真实模型」。

### 引用外部资料

在章节或知识点里打开「项目读码」，选择本机只读目录、公开 GitHub 仓库或文件，也可以读入静态 HTTPS 参考文档。核对预览清单，多文件项目可以只勾选需要的文件。点「使用此项目」或「使用此文档」才会替换本机缓存。选错了就点「放弃预览」。

展开「查看已读文件清单」，在文件旁点「引用提问」，或在导师框输入 `@` 选资料。大型仓库建议聚焦相关模块。项目预览最多选取 12 个核心文件，单文件上限 32 KiB，合计上限 64 KiB。请先确认清单里有你要问的文件。

> **发送前展开「本轮附带」。** 项目默认只附索引，检查你引用的正文、代码和文件。普通提问还默认开启「结合我的知识库」，可能带上其他课程的相关卡片和个人 Wiki 摘录。可在这里关闭，选择在当前标签页生效。关闭会停止新的检索，已发送的内容仍在对话里。

<details>
<summary>回答还没结束、连接中断或想核对费用时</summary>

- 想接着问，选「排队下一问」。想换方向，选「打断改问」。若提问已暂停，请先核对内容再发送。连接中断后，已经显示的回答会保留。
- 展开回答下方的「调用详情」查看耗时、检索与实际附带条数、重试和用量。普通提问最多 1,500 字，题卡点评最多提交 3,000 字。
- 外部模型可能收费。在「导师设置」填入每百万 Token 的输入和输出单价，两项都填才显示估算。切换模型后请核对价格，实际费用以服务商账单为准。

</details>

## 图谱与个人知识库

**章节告诉你下一步学什么，图谱帮你弄清概念之间的关系。** 例如，在「Agent 开发」专区点选「流式输出」，可以看到它和「Pi SDK」的联系。你可以拖动节点，给还没核对过的概念打上「待验证」标签，也可以从有关联章节的节点回到课程。

### 怎么知道自己真的懂了？

完成章节后，尚未标记为已学的关联知识点会显示「已接触」。想检验自己能不能解释清楚，选择一个有教材的节点，点「打开知识点学习 → 让导师考考我 → 出一道题」。

连接模型后，导师根据当前保存的教材出题。写下判断和理由，看完点评可以再答一次、看讲解或换一道题。自检不读取私人笔记，也不改进度。你可以自己「标记为已学」，以后也能「取消已学标记」。

### 让下一次提问用得上这次的收获

- **记录误区。** 例如「我曾把文字停止更新当成了任务完成」。可以手动建卡，也可以划选真实导师回复「存为记忆卡片」。题卡点评还提供「存为误区卡片」。
- **整理经验。** 在知识点的「我的笔记」里写下你核对过的结论、源码位置和待验证的问题。点「AI 整理为个人 Wiki」时，模型会收到待整理的笔记和关联卡片。先看新旧差异，确认后才写入笔记，原教材保持不变。
- **选择以后用什么。** 在「我的知识库」跨专区搜索笔记和卡片，标记已掌握的误区，归档旧卡或停用学习约束。普通提问可以参考这些内容，知识点自检、图谱关系解释和编课助手不会自动检索个人知识库。

## 让外部 Agent 根据学习进度创课

想让自己的编码助手出一门补习课，可以组合使用两个独立工具。直接在网页编课时可跳过这一节。

| 工具 | 能帮你做什么 | 怎样启用 |
| --- | --- | --- |
| [只读 MCP](mcp/README.md) | 按专区查询教材、图谱和学习进度，找出值得复习的知识点 | 便携版已附 `mcp/devlearn_mcp.py`，默认关闭。只连接可信客户端，个人 Wiki 和活跃卡片需另行授权 |
| [devlearn-creator 创课 Skill](https://github.com/byless91/DevLearn/releases/download/v2.0.0/devlearn-creator-skill-v2.0.0.zip) · [SHA-256](https://github.com/byless91/DevLearn/releases/download/v2.0.0/devlearn-creator-skill-v2.0.0.zip.sha256) | 让外部 Agent 用 Python 3.10+ 标准库校验和打包，无需克隆主仓库 | 解压后将 `devlearn-creator/` 整个目录放入 Agent 的 Skills 目录，按[使用说明](skills/devlearn-creator/SKILL.md)操作 |

配置好两者后，可以把下面这段话交给外部 Agent。

> 只查看「Agent 开发」专区的教材、图谱和进度，找出最多两个还没标记为已学的前置概念，说明推荐复习的依据。先给我一份复习课大纲和一章样稿，每章用一个场景题检查理解。等我确认后，用 devlearn-creator 校验并生成专区包。

<details>
<summary>手动校验与打包命令</summary>

在解压后的 `devlearn-creator/` 目录运行。先初始化一次，编辑 `my-zone` 中的材料，再校验和打包。

```bash
python -I -S scripts/devlearn_pack.py init ./my-zone
python -I -S scripts/devlearn_pack.py validate ./my-zone --json
python -I -S scripts/devlearn_pack.py build ./my-zone ./my-zone-v1.0.0.devlearn-zone.zip --json
```

下一次改稿后，先与上次交付的 ZIP 比较，核对 ID 和删除节点的影响，再用新版本号打包。

```bash
python -I -S scripts/devlearn_pack.py check-upgrade ./my-zone-v1.0.0.devlearn-zone.zip ./my-zone --json
```

</details>

将生成的 `.devlearn-zone.zip` 交给 DevLearn 预览导入。Skill 安装包只给外部 Agent 使用。只读权限仅约束 MCP，外部 Agent 自己的文件权限与模型服务由其配置决定。

## 备份、恢复与版本升级

学习库默认位于 `%USERPROFILE%\.devlearn`。在「课程与内容 → 数据备份」导出独立 `.db` 快照，另存到安全位置。**快照未加密，含私人笔记和历史代码，不含 API 密钥。** 分享课程只发专区包。

**从 v1.3.0 升级到 v2.0.0**

1. 在旧版导出备份，确认快照已保存，再按 `Ctrl+C` 退出。
2. 将新版解压到新空目录，双击新版 `DevLearn.cmd`。默认沿用原学习库，之前用过 `DEVLEARN_DATA_DIR` 的请沿用原设置。首次启动会把库结构从 v14 升到 v15，请核对进度、笔记和草稿。
3. 如需回退，退出新版，保留新版数据目录。用 [v1.3.0](https://github.com/byless91/DevLearn/releases/tag/v1.3.0) 和升级前的快照，按下方命令恢复到新空目录，再用旧版打开恢复副本。旧快照不含升级后新增的记录。

<details>
<summary>先用空白学习库试用新版</summary>

退出正在运行的实例，在新版目录打开 PowerShell。下面的设置只在这个窗口中生效。试用结束后退出并关闭窗口，按原方式启动即可回到原库。

```powershell
$env:DEVLEARN_DATA_DIR = Join-Path $env:TEMP ("DevLearn-独立试用-" + [guid]::NewGuid())
.\DevLearn.cmd
```

</details>

<details>
<summary>用命令行备份、恢复和打开副本</summary>

在便携版解压目录或源码根目录打开 PowerShell。先选取当前版本的 Python。

```powershell
$python = if (Test-Path '.\runtime\python\python.exe') {
  '.\runtime\python\python.exe'
} else {
  '.\backend\.venv\Scripts\python.exe'
}
```

**备份**可以在服务运行时执行。已经导出快照的用户可跳过这一步。

```powershell
& $python -m backend.serve --backup '.\学习快照.db'
```

**恢复前必须退出 DevLearn。** 把示例中的快照路径替换为实际路径，目标必须是新空目录。请勿直接覆盖 `learning.db`。v2.0.0 可恢复 v13、v14 和 v15 的独立快照，恢复后原磁盘绑定降为只读。

```powershell
& $python -m backend.serve --restore '.\学习快照.db' --into '.\恢复副本'
```

确认恢复成功后，在同一窗口打开副本。退出应用并关闭窗口后，按原方式启动即可回到原库。

```powershell
$env:DEVLEARN_DATA_DIR = (Resolve-Path '.\恢复副本').Path
.\DevLearn.cmd
```

</details>

## 安全与隐私边界

- **本机单人使用。** 服务绑定 `127.0.0.1:8765`，使用一次性配对码、会话 Cookie 和请求来源校验。请勿将端口开放到局域网或公网。
- **模型与密钥。** 真实模型会收到本轮提交的材料。自定义远程模型和参考文档使用公网 HTTPS 地址，本机模型可用回环地址。API 密钥默认只在本次服务内存中，选择保存后由当前 Windows 账户的 DPAPI 加密，独立于学习库。同一账户下运行的程序仍需信任。
- **只运行可信代码。** 仅内置 Mini Agent 提供 Python 运行检查，使用临时目录、隔离解释器和 Windows Job Object，限时 5 秒，输出上限 4 KiB。代码仍以当前 Windows 用户权限执行，不能当作系统级沙箱。自编与导入课使用静态题卡，服务端不运行外部课程的 Python 测试脚本。

<a id="开发与验证"></a>

## 本地开发与离线验证

源码开发需要 Windows 10/11、Node 24、Corepack（仓库锁定 `pnpm@10.32.1`）、uv 和 Python 3.13。在仓库根目录打开 PowerShell，首次检查环境，再同步依赖、构建并启动。

```powershell
.\scripts\start.ps1 -CheckOnly
.\scripts\start.ps1 -Setup
```

之后运行 `.\scripts\start.ps1` 或双击仓库根目录的 `DevLearn.cmd` 即可。

<details>
<summary>手动安装、前端热更新与便携版打包</summary>

需要逐步排查环境时，可用以下命令代替 `-Setup`。

```powershell
$devLearnBin = Join-Path ([IO.Path]::GetTempPath()) ("devlearn-pnpm-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $devLearnBin | Out-Null
corepack enable --install-directory $devLearnBin pnpm
$env:Path = "$devLearnBin;$env:Path"
pnpm.cmd install --frozen-lockfile
uv sync --project backend --locked --python 3.13
pnpm.cmd build
.\scripts\start.ps1
```

需要前端热更新时，先退出原服务，在终端 1 启动后端并允许开发代理。

```powershell
$env:DEVLEARN_DEV_PROXY = "1"
.\backend\.venv\Scripts\python.exe -m backend.serve
```

在终端 2 运行 `pnpm.cmd dev`，访问 [Vite 开发页面](http://127.0.0.1:5173)。需要本地打包时，以下命令会将 Windows 便携包和校验文件输出到 `dist/`。

```powershell
.\scripts\package_portable.ps1 -Version "v2.0.0"
```

</details>

<details>
<summary>静态检查、生产构建、接口契约、离线评测与单元测试</summary>

自动化测试与 [CI](.github/workflows/ci.yml) 全部离线运行，请勿开启真实模型评测。Windows 终端和重定向日志建议使用 UTF-8，常规回归跳过占用日常端口的启动器测试。

```powershell
Remove-Item Env:DEVLEARN_TEST_REAL, Env:DEVLEARN_EVAL_LIVE -ErrorAction SilentlyContinue
.\backend\.venv\Scripts\ruff.exe check --config backend/pyproject.toml backend scripts test mcp skills/devlearn-creator/scripts/devlearn_pack.py
pnpm.cmd run lint
.\backend\.venv\Scripts\python.exe scripts/check_structure.py --check-ratchet HEAD
pnpm.cmd build
.\backend\.venv\Scripts\python.exe scripts/export_api.py
pnpm.cmd --filter devlearn-web exec openapi-typescript openapi.json -o src/schema.d.ts --check
node test/eval/run_eval.mjs --json-out test-results/eval-offline.json
.\backend\.venv\Scripts\python.exe test/eval/run_rag_eval.py --check-gates --json-out test-results/rag-eval-offline.json
node --test test/markdown.test.mjs test/markdown-split.test.mjs test/eval/eval.test.mjs test/hash-route.test.mjs test/session.test.mjs test/retry.test.mjs test/teaching-settings.test.mjs test/approval.test.mjs test/author-session.test.mjs test/dev-proxy.test.mjs
.\backend\.venv\Scripts\python.exe -m pytest -p no:cacheprovider test --ignore=test/test_launcher.py -q
```

</details>

<details>
<summary>浏览器回归与启动器专项测试</summary>

先完成生产构建。以下 Playwright 用例默认使用 Windows 上的 Microsoft Edge 和隔离端口。**逐条串行运行**，不要与重型 pytest 任务并行。

```powershell
node test/author_browser.mjs frontend/dist --p22
node test/author_browser.mjs frontend/dist --p23
node test/author_browser.mjs frontend/dist --p26
node test/author_browser.mjs frontend/dist --p27
node test/author_browser.mjs frontend/dist --p28
node test/author_browser.mjs frontend/dist --p30
node test/author_browser.mjs frontend/dist --p32
node test/author_browser.mjs frontend/dist --p33
node test/author_browser.mjs frontend/dist --p33-supplement
node test/author_browser.mjs frontend/dist --p34-a
node test/author_browser.mjs frontend/dist --p34-b
node test/author_browser.mjs frontend/dist --p37-0
node test/author_browser.mjs frontend/dist --p37-a
node test/author_browser.mjs frontend/dist --p37-b
node test/author_browser.mjs frontend/dist --p37-c
node test/author_browser.mjs frontend/dist --p38
node test/author_browser.mjs frontend/dist --p40
node test/author_browser.mjs frontend/dist --p41
node test/author_browser.mjs frontend/dist --p42-b
node test/author_browser.mjs frontend/dist --p42-c
node test/author_browser.mjs frontend/dist --workbench-visual
node test/author_browser.mjs frontend/dist --p21-c --desktop
node test/author_browser.mjs frontend/dist --p21-d
node test/course_browser.mjs frontend/dist
```

如需运行绑定 `8765` 的启动器与配对全套测试（`pytest test/test_launcher.py`、`node test/browser.mjs`、`node test/launcher_browser.mjs`），请先退出正在运行的 DevLearn 实例。

</details>

---

## 文档导航与开源许可

- **课程制作与外部创课**：[课程与学习专区开发者指南](docs/COURSE_DEVELOPER_GUIDE.md) · [创课样章](docs/CONTENT_AUTHORING.md) · [外部 Agent 创课 Skill（devlearn-creator）](skills/devlearn-creator/SKILL.md)
- **工程架构与决策**：[架构现状](docs/ARCHITECTURE.md) · [有效决策（D-01 – D-11）](docs/DECISIONS.md)
- **多 Agent 协作与阶段档案**　[协作规范](AGENTS.md) · [阶段档案总索引](docs/PHASE_INDEX.md) · [v2.0.0 发布与升级验收](docs/P43_TASKS.md) · [个人知识库](docs/P41_TASKS.md) · [导师与知识协作](docs/P42_TASKS.md)
- **开源许可**：[MIT License](LICENSE) — 个人开发维护的开源本地学习工具，欢迎试用与交流。
