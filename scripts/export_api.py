"""Write the offline OpenAPI schema; run from the repository root."""

import json
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
from backend.app.contracts import wire
from backend.app.main import app


def _normalize_nullable_defaults(obj):
    if isinstance(obj, dict):
        result = {key: _normalize_nullable_defaults(value) for key, value in obj.items()}
        any_of = result.get("anyOf")
        if (
            isinstance(any_of, list)
            and any(isinstance(branch, dict) and branch.get("type") == "null" for branch in any_of)
            and "default" in result
            and result["default"] is None
        ):
            result.pop("default")
        return result
    if isinstance(obj, list):
        return [_normalize_nullable_defaults(item) for item in obj]
    return obj


if __name__ == "__main__":
    path = root / "frontend/openapi.json"
    schema = app.openapi()
    event = wire.json_schema(ref_template="#/components/schemas/{model}")
    models = schema["components"]["schemas"]
    for name, definition in event.pop("$defs").items():
        normalized = _normalize_nullable_defaults(definition)
        if name in models:
            if models[name] != normalized:
                raise ValueError("OpenAPI schema name collision: " + name)
            continue
        models[name] = normalized
    models["RunEvent"] = event
    path.write_text(
        json.dumps(schema, ensure_ascii=False, indent=2) + "\n", encoding="utf8"
    )
