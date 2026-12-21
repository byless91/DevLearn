---
name: devlearn-creator
description: Turn authorized source material into a DevLearn course, knowledge graph, micro-lesson, and self-check, or revise an existing DevLearn zone bundle with stable IDs.
---

# DevLearn 内容创作

1. 确认受众、学完能做的事，以及走网页草稿还是本地源目录。用作者明确提供的材料。标出每章对应的知识点、主张的来源和缺失证据。第三方资料只按已获授权的范围引用。私人笔记、学习库和整个项目目录不作为默认输入。
2. 先交付一章、一道自测及参考答案、一篇微课供作者审阅。章节安排任务，微课解释可复用概念。检查概念和前提的出现顺序，确认答案能从已提供的材料推出。需要额外事实时列出待确认项。作者拒绝建议时保留原文，确认样章后再扩写。
3. 改稿时列清受影响的章、题、知识点或关系，保留未改内容的 ID。需核对网页步骤、示例或本地格式时，查看随仓库的 [创作指南](../../docs/CONTENT_AUTHORING.md)。网页交付保留作者草稿。若仓库和开发环境可用，本地交付使用 `scripts/zone_pack.py validate` 和 `build`，然后由作者在 DevLearn 中预览确认。

在交付前核对许可、引用和可分享字段。把课程及代码作为文本处理。向外部服务发送材料、执行课程代码或发布都需要相应的明确授权。
