"""Read-only context assembly, reference resolution, and dynamic budget trimming for tutor runs."""
import json

from fastapi import HTTPException

from .course import Course
from .knowledge import RELATION_LABELS, graph_for
from .knowledge_notes import resolve_node_study
from .project_sources import is_sensitive_project_path, is_skipped_project_path

MAX_LESSON_CONTEXT_CHARS = 3000
MAX_REFERENCED_CONTEXT_CHARS = 6000
MAX_LEARNER_CONTEXT_CHARS = 400
MAX_DYNAMIC_CONTEXT_CHARS = 8000
_BUDGET_TRUNCATION_MARKER = "\n...（已按上下文预算裁剪）"
_LESSON_TRUNCATION_MARKER = "\n\n...（正文较长，已按上限裁剪）"


def truncate_learner_context(text: str, max_chars: int = MAX_LEARNER_CONTEXT_CHARS) -> str:
    cleaned = text.strip()
    if len(cleaned) <= max_chars:
        return cleaned
    if max_chars <= 1:
        return cleaned[: max(0, max_chars)]
    return cleaned[: max_chars - 1].rstrip() + "…"


def validate_project_file_ref(raw_path: str) -> str:
    if (
        not raw_path
        or "\\" in raw_path
        or raw_path.startswith("/")
        or raw_path.endswith("/")
        or ":" in raw_path
        or "//" in raw_path
        or "\0" in raw_path
        or any(ord(ch) < 32 for ch in raw_path)
    ):
        raise HTTPException(422, "项目文件路径格式无效")
    parts = raw_path.split("/")
    if any(part in {"", ".", ".."} for part in parts):
        raise HTTPException(422, "项目文件路径包含不支持的相对片段")
    if is_sensitive_project_path(raw_path):
        raise HTTPException(422, "出于安全原因，禁止引用敏感或凭据文件")
    if is_skipped_project_path(raw_path):
        raise HTTPException(422, "该路径属于跳过目录或不支持的文件类型")
    return raw_path


def truncate_utf8(text: str, max_bytes: int) -> str:
    encoded = text.encode("utf-8")
    if len(encoded) <= max_bytes:
        return text
    return encoded[:max_bytes].decode("utf-8", errors="ignore")


def crop_markdown(
    text: str,
    max_chars: int = MAX_LESSON_CONTEXT_CHARS,
    *,
    marker: str = _LESSON_TRUNCATION_MARKER,
) -> tuple[str, bool]:
    cleaned = text.strip()
    if len(cleaned) <= max_chars:
        return cleaned, False
    if max_chars <= len(marker) + 16:
        return cleaned[: max(0, max_chars)], True
    budget = max_chars - len(marker)
    candidate = cleaned[:budget]
    for sep in ("\n\n", "\n"):
        cut = candidate.rfind(sep)
        if cut >= int(budget * 0.6):
            candidate = candidate[:cut]
            break
    return candidate.rstrip() + marker, True


def trim_text_to_budget(text: str, max_chars: int) -> str:
    if len(text) <= max_chars:
        return text
    if max_chars <= len(_BUDGET_TRUNCATION_MARKER) + 16:
        return text[: max(0, max_chars)]
    budget = max_chars - len(_BUDGET_TRUNCATION_MARKER)
    candidate = text[:budget]
    cut = candidate.rfind("\n")
    if cut >= int(budget * 0.7):
        candidate = candidate[:cut]
    return candidate.rstrip() + _BUDGET_TRUNCATION_MARKER


def cap_referenced_items(
    items: list[dict],
    max_chars: int = MAX_REFERENCED_CONTEXT_CHARS,
) -> list[dict]:
    if not items or max_chars <= 0:
        return []
    if sum(len(item["content"]) for item in items) <= max_chars:
        return items
    budgets = [0] * len(items)
    remaining_indices = list(range(len(items)))
    budget_left = max_chars
    while remaining_indices:
        share = budget_left // len(remaining_indices)
        settled = [idx for idx in remaining_indices if len(items[idx]["content"]) <= share]
        if not settled:
            extra = budget_left % len(remaining_indices)
            for pos, idx in enumerate(remaining_indices):
                budgets[idx] = share + (1 if pos < extra else 0)
            break
        for idx in settled:
            size = len(items[idx]["content"])
            budgets[idx] = size
            budget_left -= size
        remaining_indices = [idx for idx in remaining_indices if idx not in settled]
    capped: list[dict] = []
    for idx, item in enumerate(items):
        limit = budgets[idx]
        content = item["content"]
        if len(content) <= limit:
            capped.append(item)
        else:
            cropped, _ = crop_markdown(content, limit)
            capped.append({**item, "content": cropped, "truncated": True})
    return capped


def _json_str_len(text: str) -> int:
    return len(json.dumps(text, ensure_ascii=False)) - 2


def _trim_json_str(text: str, max_json_chars: int) -> str:
    if _json_str_len(text) <= max_json_chars:
        return text
    if max_json_chars <= _json_str_len(_BUDGET_TRUNCATION_MARKER) + 16:
        out = text[: max(0, max_json_chars)]
        while out and _json_str_len(out) > max_json_chars:
            out = out[: -max(1, (_json_str_len(out) - max_json_chars + 1) // 2)]
        return out
    candidate = trim_text_to_budget(text, max_json_chars)
    while _json_str_len(candidate) > max_json_chars and len(candidate) > len(_BUDGET_TRUNCATION_MARKER):
        excess = _json_str_len(candidate) - max_json_chars
        base = (
            candidate[: -len(_BUDGET_TRUNCATION_MARKER)]
            if candidate.endswith(_BUDGET_TRUNCATION_MARKER)
            else candidate
        )
        next_len = max(0, len(base) - max(1, excess))
        candidate = base[:next_len].rstrip() + _BUDGET_TRUNCATION_MARKER
    return candidate


def _trim_exercise_context(exercise_context: dict, remaining: int) -> dict | None:
    if len(json.dumps(exercise_context, ensure_ascii=False)) <= remaining:
        return exercise_context
    if remaining < 64:
        return None
    trimmed = dict(exercise_context)
    for key in ("answer", "prompt"):
        if len(json.dumps(trimmed, ensure_ascii=False)) <= remaining:
            break
        val = trimmed.get(key)
        if isinstance(val, str) and val:
            other_len = len(json.dumps({**trimmed, key: ""}, ensure_ascii=False))
            avail = max(0, remaining - other_len)
            if avail >= 24:
                trimmed[key] = _trim_json_str(val, avail)
            elif key != "prompt":
                trimmed.pop(key, None)
    return trimmed if len(json.dumps(trimmed, ensure_ascii=False)) <= remaining else None


def _trim_project_context(project_context: dict, remaining: int) -> dict:
    if len(json.dumps(project_context, ensure_ascii=False)) <= remaining:
        return project_context
    is_index_only = bool(project_context.get("indexOnly"))
    skeleton = {
        "sourceType": project_context["sourceType"],
        "sourceRef": project_context["sourceRef"],
        "tree": "",
        **({"indexOnly": True} if is_index_only else {}),
        "files": [
            {
                "path": f["path"],
                "reason": f["reason"],
                **({"bytes": f["bytes"]} if "bytes" in f else {}),
                "content": "",
            }
            for f in project_context.get("files", [])
        ],
    }
    overhead = len(json.dumps(skeleton, ensure_ascii=False))
    avail = max(0, remaining - overhead)
    raw_tree = project_context.get("tree", "")
    raw_tree_jlen = _json_str_len(raw_tree)
    tree_budget = min(
        raw_tree_jlen,
        avail if is_index_only else (max(200, avail // 4) if avail >= 120 else avail),
    )
    trimmed_tree = _trim_json_str(raw_tree, tree_budget) if tree_budget > 0 else ""
    avail = max(0, avail - _json_str_len(trimmed_tree))
    trimmed_files = []
    for item in project_context.get("files", []):
        content = "" if is_index_only else item.get("content", "")
        if avail >= 64 and content:
            kept = _trim_json_str(content, min(_json_str_len(content), avail))
            avail = max(0, avail - _json_str_len(kept))
        else:
            kept = ""
        trimmed_files.append({
            "path": item["path"],
            "reason": item["reason"],
            **({"bytes": item["bytes"]} if "bytes" in item else {}),
            "content": kept,
        })
    return {
        "sourceType": project_context["sourceType"],
        "sourceRef": project_context["sourceRef"],
        "tree": trimmed_tree,
        **({"indexOnly": True} if is_index_only else {}),
        "files": trimmed_files,
    }


def apply_dynamic_context_budget(
    *,
    referenced_context: list[dict] | None = None,
    learner_context: str | None = None,
    code_context: str | None,
    test_summary: str | None,
    exercise_context: dict | None = None,
    lesson_context: dict | None,
    node_context: dict | None,
    graph_context: dict | None,
    personal_knowledge_context: str | None = None,
    project_context: dict | None,
    max_chars: int = MAX_DYNAMIC_CONTEXT_CHARS,
) -> tuple[
    list[dict] | None, str | None, str | None, str | None, dict | None,
    dict | None, dict | None, dict | None, str | None, dict | None,
]:
    remaining = max(0, max_chars)

    if referenced_context:
        if sum(len(item["content"]) for item in referenced_context) > remaining:
            referenced_context = cap_referenced_items(referenced_context, remaining) if remaining >= 64 else None
        if referenced_context:
            remaining = max(0, remaining - sum(len(item["content"]) for item in referenced_context))

    if learner_context:
        learner_context = truncate_learner_context(learner_context, MAX_LEARNER_CONTEXT_CHARS)
        if len(learner_context) > remaining:
            learner_context = truncate_learner_context(learner_context, remaining) if remaining >= 32 else None
        if learner_context:
            remaining -= len(learner_context)

    if code_context:
        if len(code_context) > remaining:
            code_context = trim_text_to_budget(code_context, remaining) if remaining >= 32 else None
        if code_context:
            remaining -= len(code_context)

    if test_summary:
        if len(test_summary) > remaining:
            test_summary = trim_text_to_budget(test_summary, remaining) if remaining >= 32 else None
        if test_summary:
            remaining -= len(test_summary)

    if exercise_context:
        exercise_context = _trim_exercise_context(exercise_context, remaining)
        if exercise_context:
            remaining = max(0, remaining - len(json.dumps(exercise_context, ensure_ascii=False)))

    if lesson_context:
        md = lesson_context["markdown"]
        if len(md) > remaining:
            if remaining >= 64:
                cropped, _ = crop_markdown(md, remaining)
                lesson_context = {**lesson_context, "markdown": cropped, "truncated": True}
            else:
                lesson_context = None
        if lesson_context:
            remaining -= len(lesson_context["markdown"])

    if node_context:
        serialized = json.dumps(node_context, ensure_ascii=False)
        if len(serialized) > remaining:
            base_len = len(json.dumps({**node_context, "markdown": ""}, ensure_ascii=False))
            md_budget = max(0, remaining - base_len)
            node_context = {
                **node_context,
                "markdown": trim_text_to_budget(node_context["markdown"], md_budget),
            }
            serialized = json.dumps(node_context, ensure_ascii=False)
        remaining = max(0, remaining - len(serialized))

    if graph_context:
        serialized = json.dumps(graph_context, ensure_ascii=False)
        if len(serialized) > remaining and graph_context.get("neighbors"):
            trimmed_neighbors = list(graph_context["neighbors"])
            while (
                trimmed_neighbors
                and len(json.dumps({**graph_context, "neighbors": trimmed_neighbors}, ensure_ascii=False)) > remaining
            ):
                trimmed_neighbors.pop()
            graph_context = {**graph_context, "neighbors": trimmed_neighbors}
            serialized = json.dumps(graph_context, ensure_ascii=False)
        remaining = max(0, remaining - len(serialized))

    if personal_knowledge_context:
        cleaned_pk = personal_knowledge_context.strip()
        if cleaned_pk:
            if len(cleaned_pk) > remaining:
                cleaned_pk = trim_text_to_budget(cleaned_pk, remaining) if remaining >= 48 else None
            personal_knowledge_context = cleaned_pk
            if personal_knowledge_context:
                remaining -= len(personal_knowledge_context)
        else:
            personal_knowledge_context = None

    if project_context:
        project_context = _trim_project_context(project_context, remaining)

    return (
        referenced_context, learner_context, code_context, test_summary, exercise_context,
        lesson_context, node_context, graph_context, personal_knowledge_context, project_context,
    )


def resolve_references(
    manager,
    body,
    course: Course,
    loaded_digest: tuple | None,
) -> list[dict] | None:
    if not body.references:
        return None
    resolved: list[dict] = []
    seen: set[tuple[str, str | None, str]] = set()
    digest_files: dict[str, dict] = {}
    if loaded_digest is not None:
        for entry in loaded_digest[1].get("files", []):
            path = entry.get("path")
            if isinstance(path, str):
                digest_files[path] = entry
    for ref in body.references:
        if ref.kind == "chapter":
            if body.node is not None or body.graph is not None or body.relation is not None:
                raise HTTPException(422, "当前场景不支持引用课程章节")
            if ref.packId is not None:
                raise HTTPException(422, "章节引用不支持指定知识专区参数")
            if ref.id not in course.steps:
                raise HTTPException(422, f"引用的课程章节不存在：{ref.id}")
            dedup_key = ("chapter", None, ref.id)
            if dedup_key in seen:
                continue
            seen.add(dedup_key)
            lesson = next((item for item in course.lessons if item.id == ref.id), None)
            title = lesson.title if lesson else course.steps[ref.id].title
            markdown = (lesson.markdown.strip() if lesson and lesson.markdown else "") or course.steps[ref.id].objective
            resolved.append({
                "kind": "chapter",
                "id": ref.id,
                "label": f"章节：{title}",
                "content": markdown,
                "truncated": False,
            })
        elif ref.kind == "node":
            target_pack = ref.packId or (
                body.node.packId
                if body.node is not None
                else body.graph.packId
                if body.graph is not None
                else course.manifest.knowledgePack
            )
            dedup_key = ("node", target_pack, ref.id)
            if dedup_key in seen:
                continue
            try:
                gview = graph_for(manager, target_pack)
            except HTTPException as exc:
                if exc.status_code == 404:
                    raise HTTPException(422, f"引用的知识专区不存在：{target_pack}") from exc
                raise
            if not any(item.id == ref.id for item in gview.nodes):
                raise HTTPException(422, f"引用的知识点不存在：{ref.id}")
            seen.add(dedup_key)
            nview, _ = resolve_node_study(manager, target_pack, ref.id)
            content = f"所属专区：{nview.packTitle}\n简介：{nview.summary}\n\n{nview.markdown.strip()}"
            resolved.append({
                "kind": "node",
                "id": nview.nodeId,
                "label": f"知识点：{nview.title}",
                "content": content,
                "truncated": False,
            })
        elif ref.kind == "project_file":
            if ref.packId is not None:
                raise HTTPException(422, "项目文件引用不支持指定知识专区参数")
            safe_path = validate_project_file_ref(ref.id)
            if loaded_digest is None:
                raise HTTPException(422, "当前尚未同步项目读码，无法引用项目文件")
            entry = digest_files.get(safe_path)
            if entry is None:
                raise HTTPException(422, f"引用的项目文件不在已同步清单中：{safe_path}")
            dedup_key = ("project_file", None, safe_path)
            if dedup_key in seen:
                continue
            seen.add(dedup_key)
            resolved.append({
                "kind": "project_file",
                "id": safe_path,
                "label": f"文件：{safe_path}",
                "content": str(entry.get("content", "")),
                "truncated": False,
            })
    return cap_referenced_items(resolved, MAX_REFERENCED_CONTEXT_CHARS) or None


def build_learner_context(
    manager,
    body,
    course: Course,
    *,
    is_course: bool,
    pack_id: str | None,
) -> str | None:
    lines: list[str] = []

    if is_course and body.practiceState is not None:
        ps = body.practiceState
        parts: list[str] = []
        if ps.attempts > 0:
            parts.append(f"本步有效测试 {ps.attempts} 次")
        if ps.helpCount > 0:
            parts.append(f"求助 {ps.helpCount} 次")
        if ps.streak > 0:
            if ps.failedLabel:
                parts.append(f"同一用例「{ps.failedLabel}」连续失败 {ps.streak} 次")
            else:
                parts.append(f"同一用例连续失败 {ps.streak} 次")
        if ps.hintLevel > 0:
            parts.append(f"已看 {ps.hintLevel}/4 级提示")
        if parts:
            lines.append("本次练习状态：" + "，".join(parts))

    if is_course:
        progress_map = manager.history.progress(course.storage_scope(body.workspace))
        completed_titles = [
            lesson.title for lesson in course.lessons if progress_map.get(lesson.id) == "completed"
        ]
        if completed_titles:
            lines.append("本课已完成章节：" + "、".join(completed_titles))

    if pack_id:
        mastered_ids = set(manager.history.mastered_nodes(pack_id))
        if mastered_ids:
            try:
                gview = graph_for(manager, pack_id)
            except HTTPException:
                gview = None
            if gview is not None:
                mastered_titles = [node.title for node in gview.nodes if node.id in mastered_ids]
                if mastered_titles:
                    lines.append("当前专区已学知识点：" + "、".join(mastered_titles))

    if not lines:
        return None
    return truncate_learner_context("\n".join(lines), MAX_LEARNER_CONTEXT_CHARS)


def build_graph_context(manager, graph_ref) -> tuple[dict, dict]:
    gview = graph_for(manager, graph_ref.packId)
    titles = {n.id: n.title for n in gview.nodes}
    selected_node = None
    neighbors = []
    if graph_ref.nodeId is not None:
        selected_node = next((n for n in gview.nodes if n.id == graph_ref.nodeId), None)
        if selected_node is None:
            raise HTTPException(404, "该知识点不存在")
        direct_edges = [
            e for e in gview.edges if e.source == selected_node.id or e.target == selected_node.id
        ]
        neighbors = [
            {
                "id": e.id,
                "source": titles.get(e.source, e.source),
                "label": RELATION_LABELS[e.kind],
                "target": titles.get(e.target, e.target),
                "reason": e.reason,
            }
            for e in direct_edges[:12]
        ]
    graph_brief = {
        "packId": gview.packId,
        "packTitle": gview.title,
        **({"nodeId": selected_node.id, "nodeTitle": selected_node.title} if selected_node else {}),
    }
    graph_context = {
        "packId": gview.packId,
        "packTitle": gview.title,
        "packSummary": gview.summary[:240],
        **(
            {
                "node": {
                    "id": selected_node.id,
                    "title": selected_node.title,
                    "type": selected_node.type,
                    "summary": selected_node.summary,
                }
            }
            if selected_node
            else {}
        ),
        "neighbors": neighbors,
        **(
            {
                "nodesOverview": [
                    {"id": n.id, "title": n.title, "type": n.type}
                    for n in gview.nodes[:20]
                ]
            }
            if not selected_node
            else {}
        ),
    }
    return graph_brief, graph_context


def build_node_context(node_view, *, markdown: str) -> tuple[dict, dict]:
    node_brief = {
        "packId": node_view.packId,
        "packTitle": node_view.packTitle,
        "nodeId": node_view.nodeId,
        "title": node_view.title,
        "type": node_view.type,
    }
    node_context = {
        **node_brief,
        "summary": node_view.summary,
        "markdown": truncate_utf8(markdown, 8 * 1024),
    }
    return node_brief, node_context


def build_lesson_context(course: Course, step_id: str) -> dict | None:
    current_lesson = next((item for item in course.lessons if item.id == step_id), None)
    if not current_lesson or not current_lesson.markdown.strip():
        return None
    cropped_md, was_truncated = crop_markdown(current_lesson.markdown, MAX_LESSON_CONTEXT_CHARS)
    return {
        "stepId": current_lesson.id,
        "title": current_lesson.title,
        "markdown": cropped_md,
        "truncated": was_truncated,
    }


def build_exercise_context(step_spec, coach_action: str | None) -> dict | None:
    if step_spec is None or step_spec.exercise is None:
        return None
    ex = step_spec.exercise
    return {
        "kind": "short_answer",
        "prompt": ex.prompt,
        **({"answer": ex.answer} if coach_action == "self_test_review" and ex.answer else {}),
    }
