# 任务短规格模板（Vibe Coding 协作原稿）

## 1. 目标（Goal）
- 一句话写清本次要交付什么用户可感知的能力。
- 示例：为本地学习工作台新增“专题分区切换”，支持按专题筛选课程与知识图谱。

## 2. 范围边界与不做项（Non-Goals）
- 只改哪些模块：前端顶栏、内容页与对应后端路由。
- 本次不做：不引入外部数据库、不新增 npm 运行依赖、不改动认证与 CSRF 中间件。

## 3. 最小上下文清单（Context Pack）
- 入口契约：openapi.json / schema.d.ts
- 核心实现：zones.py / Workspace.tsx / Graph.tsx
- 回归脚本：test_zones.py / course_browser.mjs

## 4. 可观察验收条件（Acceptance）
- [ ] 类型检查与构建退出码为 0，产物无残留旧文件
- [ ] 正常 / 拒绝（409/422）/ 重启持久化单测全通过
- [ ] Diff 审查确认零无关重构与零越权改动
