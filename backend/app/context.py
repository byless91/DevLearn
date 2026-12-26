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


def js_len(text: str) -> int:
    """Return UTF-16 code-unit length matching JavaScript String.prototype.length."""
    return len(text.encode("utf-16-le")) // 2


def _trim_to_js_budget(text: str, max_js_chars: int, trim_fn=None) -> str:
    if max_js_chars <= 0 or js_len(text) <= max_js_chars:
        return "" if max_js_chars <= 0 else text
    fn = trim_fn or trim_text_to_budget
    out = fn(text, max_js_chars)
    while out and js_len(out) > max_js_chars:
        excess = js_len(out) - max_js_chars
        out = fn(text, max(0, len(out) - max(1, excess)))
    return out


def _ref_xml_overhead(items: list[dict]) -> int:
    return 43 + 2 * max(0, len(items) - 1) + sum(
        js_len(f'<ref kind="{i["kind"]}" id="{i["id"]}" label="{i["label"]}"> [已裁剪]\n\n</ref>')
        for i in items
    )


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
    if js_len(json.dumps(exercise_context, ensure_ascii=False)) <= remaining:
        return exercise_context
    if remaining < 64:
        return None
    trimmed = dict(exercise_context)
    for key in ("answer", "prompt"):
        if js_len(json.dumps(trimmed, ensure_ascii=False)) <= remaining:
            break
        val = trimmed.get(key)
        if isinstance(val, str) and val:
            other_len = js_len(json.dumps({**trimmed, key: ""}, ensure_ascii=False))
            avail = max(0, remaining - other_len)
            if avail >= 24:
                trimmed[key] = _trim_json_str(val, avail)
            elif key != "prompt":
                trimmed.pop(key, None)
    return trimmed if js_len(json.dumps(trimmed, ensure_ascii=False)) <= remaining else None


def _trim_project_context(project_context: dict, remaining: int) -> dict:
    if js_len(json.dumps(project_context, ensure_ascii=False)) <= remaining:
        return project_context
    is_index_only = bool(project_context.get("indexOnly"))
    extra = {"indexOnly": True} if is_index_only else {}
    skeleton = {
        "sourceType": project_context["sourceType"], "sourceRef": project_context["sourceRef"], "tree": "", **extra,
        "files": [
            {"path": f["path"], "reason": f["reason"], **({"bytes": f["bytes"]} if "bytes" in f else {}), "content": ""}
            for f in project_context.get("files", [])
        ],
    }
    avail = max(0, remaining - js_len(json.dumps(skeleton, ensure_ascii=False)))
    raw_tree = project_context.get("tree", "")
    tree_budget = min(_json_str_len(raw_tree), avail if is_index_only else (max(200, avail // 4) if avail >= 120 else avail))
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
        trimmed_files.append({"path": item["path"], "reason": item["reason"], **({"bytes": item["bytes"]} if "bytes" in item else {}), "content": kept})
    return {"sourceType": project_context["sourceType"], "sourceRef": project_context["sourceRef"], "tree": trimmed_tree, **extra, "files": trimmed_files}


def apply_dynamic_context_budget(
    *,
    referenced_context: list[dict] | None = None,
    learner_context: str | None = None,
    code_context: str | None,
    code_context_path: str | None = None,
    test_summary: str | None,
    exercise_context: dict | None = None,
    lesson_context: dict | None,
    node_context: dict | None,
    graph_context: dict | None,
    personal_knowledge_context: str | None = None,
    personal_knowledge_candidates: list[tuple] | None = None,
    project_context: dict | None,
    max_chars: int = MAX_DYNAMIC_CONTEXT_CHARS,
    stats: dict | None = None,
) -> tuple[
    list[dict] | None, str | None, str | None, str | None, dict | None,
    dict | None, dict | None, dict | None, str | None, list, dict | None,
]:
    remaining, has_block, trimmed = max(0, max_chars), False, False

    if referenced_context:
        ref_ov = _ref_xml_overhead(referenced_context)
        avail = remaining - ref_ov
        if avail < 64:
            referenced_context, trimmed = None, True
        else:
            ref_total = sum(js_len(i["content"]) for i in referenced_context)
            if ref_total > avail:
                trimmed = True
                cap_budget = avail
                referenced_context = cap_referenced_items(referenced_context, cap_budget)
                while referenced_context and sum(js_len(i["content"]) for i in referenced_context) > avail and cap_budget > 64:
                    cap_budget = max(64, cap_budget - (sum(js_len(i["content"]) for i in referenced_context) - avail))
                    referenced_context = cap_referenced_items(referenced_context, cap_budget)
            if referenced_context:
                remaining = max(0, remaining - _ref_xml_overhead(referenced_context) - sum(js_len(i["content"]) for i in referenced_context))
                has_block = True

    if learner_context:
        ov, raw = (2 if has_block else 0) + 32, learner_context
        learner_context = _trim_to_js_budget(
            truncate_learner_context(learner_context, MAX_LEARNER_CONTEXT_CHARS), remaining - ov, truncate_learner_context
        ) if remaining - ov >= 32 else None
        trimmed = trimmed or learner_context != raw
        if learner_context:
            remaining, has_block = max(0, remaining - ov - js_len(learner_context)), True

    if code_context:
        ov, raw = (2 if has_block else 0) + 55 + (js_len(code_context_path) if code_context_path is not None else 120), code_context
        code_context = _trim_to_js_budget(code_context, remaining - ov) if remaining - ov >= 32 else None
        trimmed = trimmed or code_context != raw
        if code_context:
            remaining, has_block = max(0, remaining - ov - js_len(code_context)), True

    if test_summary:
        ov, raw = (2 if has_block else 0) + 45, test_summary
        test_summary = _trim_to_js_budget(test_summary, remaining - ov) if remaining - ov >= 32 else None
        trimmed = trimmed or test_summary != raw
        if test_summary:
            remaining, has_block = max(0, remaining - ov - js_len(test_summary)), True

    if exercise_context:
        ov, raw = (2 if has_block else 0) + 39, exercise_context
        exercise_context = _trim_exercise_context(exercise_context, max(0, remaining - ov))
        trimmed = trimmed or exercise_context != raw
        if exercise_context:
            remaining, has_block = max(0, remaining - ov - js_len(json.dumps(exercise_context, ensure_ascii=False))), True

    if lesson_context:
        hdr = js_len(f'章节：{lesson_context["title"]} ({lesson_context["stepId"]}) [已裁剪]\n\n')
        ov = (2 if has_block else 0) + 53 + hdr
        avail = remaining - ov
        md = lesson_context["markdown"]
        if js_len(md) > avail:
            trimmed = True
            if avail >= 64:
                cropped = _trim_to_js_budget(md, avail, lambda s, n: crop_markdown(s, n)[0])
                lesson_context = {**lesson_context, "markdown": cropped, "truncated": True}
            else:
                lesson_context = None
        if lesson_context:
            remaining, has_block = max(0, remaining - ov - js_len(lesson_context["markdown"])), True

    if node_context:
        ov = (2 if has_block else 0) + 51
        avail = max(0, remaining - ov)
        serialized = json.dumps(node_context, ensure_ascii=False)
        if js_len(serialized) > avail:
            trimmed = True
            base_len = js_len(json.dumps({**node_context, "markdown": ""}, ensure_ascii=False))
            node_context = {**node_context, "markdown": _trim_to_js_budget(node_context["markdown"], max(0, avail - base_len))}
            serialized = json.dumps(node_context, ensure_ascii=False)
        remaining, has_block = max(0, remaining - ov - js_len(serialized)), True

    if graph_context:
        ov = (2 if has_block else 0) + 53
        avail = max(0, remaining - ov)
        serialized = json.dumps(graph_context, ensure_ascii=False)
        if js_len(serialized) > avail and graph_context.get("neighbors"):
            trimmed = True
            trimmed_neighbors = list(graph_context["neighbors"])
            while trimmed_neighbors and js_len(json.dumps({**graph_context, "neighbors": trimmed_neighbors}, ensure_ascii=False)) > avail:
                trimmed_neighbors.pop()
            graph_context = {**graph_context, "neighbors": trimmed_neighbors}
            serialized = json.dumps(graph_context, ensure_ascii=False)
        remaining, has_block = max(0, remaining - ov - js_len(serialized)), True

    pk_hits: list = []
    pk_ov = (2 if has_block else 0) + 61
    pk_avail = remaining - pk_ov
    if personal_knowledge_candidates:
        from .retrieval import MAX_PERSONAL_KNOWLEDGE_CHARS, fit_personal_knowledge
        personal_knowledge_context, pk_hits = fit_personal_knowledge(
            personal_knowledge_candidates, max_chars=min(MAX_PERSONAL_KNOWLEDGE_CHARS, max(0, pk_avail))
        )
        if len(pk_hits) < len(personal_knowledge_candidates):
            trimmed = True
        if personal_knowledge_context:
            remaining, has_block = max(0, remaining - pk_ov - js_len(personal_knowledge_context)), True
    elif personal_knowledge_context:
        cleaned_pk = personal_knowledge_context.strip()
        personal_knowledge_context = _trim_to_js_budget(cleaned_pk, pk_avail) if (cleaned_pk and pk_avail >= 48) else None
        if personal_knowledge_context != cleaned_pk:
            trimmed = True
        if personal_knowledge_context:
            remaining, has_block = max(0, remaining - pk_ov - js_len(personal_knowledge_context)), True

    if project_context:
        raw_proj = project_context
        project_context = _trim_project_context(project_context, max(0, remaining - (2 if has_block else 0) - 68))
        if project_context != raw_proj:
            trimmed = True

    if stats is not None:
        stats["trimmed"] = trimmed
    return (
        referenced_context, learner_context, code_context, test_summary, exercise_context,
        lesson_context, node_context, graph_context, personal_knowledge_context, pk_hits, project_context,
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
        direct_edges = [e for e in gview.edges if e.source == selected_node.id or e.target == selected_node.id]
        neighbors = [
            {"id": e.id, "source": titles.get(e.source, e.source), "label": RELATION_LABELS[e.kind],
             "target": titles.get(e.target, e.target), "reason": e.reason}
            for e in direct_edges[:12]
        ]
    graph_brief = {
        "packId": gview.packId, "packTitle": gview.title,
        **({"nodeId": selected_node.id, "nodeTitle": selected_node.title} if selected_node else {}),
    }
    graph_context = {
        "packId": gview.packId, "packTitle": gview.title, "packSummary": gview.summary[:240],
        **({"node": {"id": selected_node.id, "title": selected_node.title, "type": selected_node.type, "summary": selected_node.summary}} if selected_node else {}),
        "neighbors": neighbors,
        **({"nodesOverview": [{"id": n.id, "title": n.title, "type": n.type} for n in gview.nodes[:20]]} if not selected_node else {}),
    }
    return graph_brief, graph_context


def build_node_context(node_view, *, markdown: str) -> tuple[dict, dict]:
    node_brief = {
        "packId": node_view.packId, "packTitle": node_view.packTitle,
        "nodeId": node_view.nodeId, "title": node_view.title, "type": node_view.type,
    }
    return node_brief, {**node_brief, "summary": node_view.summary, "markdown": truncate_utf8(markdown, 8 * 1024)}


def build_lesson_context(course: Course, step_id: str) -> dict | None:
    current_lesson = next((item for item in course.lessons if item.id == step_id), None)
    if not current_lesson or not current_lesson.markdown.strip():
        return None
    cropped_md, was_truncated = crop_markdown(current_lesson.markdown, MAX_LESSON_CONTEXT_CHARS)
    return {"stepId": current_lesson.id, "title": current_lesson.title, "markdown": cropped_md, "truncated": was_truncated}


def build_exercise_context(step_spec, coach_action: str | None) -> dict | None:
    if step_spec is None or step_spec.exercise is None:
        return None
    ex = step_spec.exercise
    return {"kind": "short_answer", "prompt": ex.prompt, **({"answer": ex.answer} if coach_action == "self_test_review" and ex.answer else {})}
