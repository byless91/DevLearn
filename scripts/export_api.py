"""Write the offline OpenAPI schema; run from the repository root."""

import json
from pathlib import Path
import sys

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
from backend.app.main import app
from backend.app.contracts import wire

if __name__ == "__main__":
    path = root / "frontend/openapi.json"
    schema = app.openapi()
    event = wire.json_schema(ref_template="#/components/schemas/{model}")
    models = schema["components"]["schemas"]
    for name, definition in event.pop("$defs").items():
        if name in models and models[name] != definition:
            raise ValueError("OpenAPI schema name collision: " + name)
        models[name] = definition
    models["RunEvent"] = event
    path.write_text(
        json.dumps(schema, ensure_ascii=False, indent=2) + "\n", encoding="utf8"
    )
