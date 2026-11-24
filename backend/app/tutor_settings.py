"""Local, non-secret tutor preferences and the fixed DoCode credential boundary."""
import json
import os
from pathlib import Path
import sqlite3
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict

router = APIRouter(prefix="/api/settings/tutor")
ModelId = Literal["deepseek-v4.1-flash", "glm-5.3-flashx"]
MODELS = ("deepseek-v4.1-flash", "glm-5.3-flashx")
DOCODE_ENDPOINT = "https://docode.cc/v1"
SKILL = {"id": "guided-hints", "name": "分级提示", "version": "1.0.0",
         "purpose": "先确认学习者的思路，再给出一条可动手验证的线索。"}


def plain_key(value):
    if isinstance(value, str):
        value = value.strip()
        if value and len(value) <= 512 and not value.startswith(("!", "$")) and not any(c.isspace() for c in value):
            return value
    return None


def docode_key():
    key = plain_key(os.environ.get("DOCODE_API_KEY"))
    if key:
        return key
    config = Path.home() / ".pi" / "agent" / "models.json"
    try:
        with config.open("rb") as stream:
            raw = stream.read(65_537)
        if len(raw) > 65_536:
            return None
        provider = json.loads(raw.decode("utf-8-sig"))["providers"]["do-code"]
        if provider["baseUrl"] == DOCODE_ENDPOINT:
            return plain_key(provider.get("apiKey"))
    except (OSError, UnicodeError, ValueError, KeyError, AttributeError, TypeError):
        pass
    return None


class Preferences(BaseModel):
    model_config = ConfigDict(extra="forbid")

    modelId: ModelId = "deepseek-v4.1-flash"
    skillEnabled: bool = False


class ModelStatus(BaseModel):
    id: ModelId
    gateway: Literal["untested"] = "untested"


class SkillInfo(BaseModel):
    id: str
    name: str
    version: str
    purpose: str


class TutorSettings(BaseModel):
    preferences: Preferences
    credentialConfigured: bool
    provider: Literal["do-code"] = "do-code"
    models: list[ModelStatus]
    skill: SkillInfo


def preferences(db):
    row = db.execute("SELECT value FROM tutor_preferences WHERE id=1").fetchone()
    return Preferences.model_validate_json(row[0]) if row else Preferences()


def view(manager):
    return TutorSettings(preferences=preferences(manager.history.db), credentialConfigured=manager.worker.credential_configured,
                         models=[ModelStatus(id=model) for model in MODELS], skill=SkillInfo(**SKILL))


@router.get("", response_model=TutorSettings)
async def get_settings(request: Request):
    return view(request.app.state.manager)


@router.post("", response_model=TutorSettings)
async def save_settings(body: Preferences, request: Request):
    manager = request.app.state.manager
    db = manager.history.db
    try:
        with db:
            db.execute("INSERT INTO tutor_preferences VALUES(1,?) "
                       "ON CONFLICT(id) DO UPDATE SET value=excluded.value", (body.model_dump_json(),))
    except sqlite3.Error as exc:
        raise HTTPException(503, "无法保存导师设置，请重试") from exc
    return view(manager)
