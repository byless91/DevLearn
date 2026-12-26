"""Local tutor preferences, provider presets, SSRF validation, and isolated server-only credentials."""
import asyncio
import base64
import ctypes
import hashlib
import ipaddress
import json
import os
import sqlite3
import tempfile
import time
from pathlib import Path
from typing import Any, Literal
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener
from urllib.request import Request as UrlRequest

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .project_sources import PinnedHTTPHandler, is_public_ip, resolve_host_ips

router = APIRouter(prefix="/api/settings/tutor")

ProviderId = Literal["openai", "deepseek", "ollama", "do-code", "custom"]
CredentialSource = Literal["temporary", "saved", "env", "pi_config", "optional_local", "none"]
ExpressionStyle = Literal["plain", "concise", "deep"]

DEFAULT_MODEL = "deepseek-v4.1-flash"
MODELS = ("deepseek-v4.1-flash", "glm-5.3-flashx")
DOCODE_ENDPOINT = "https://docode.cc/v1"
CREDENTIALS_FILENAME = "provider-credentials.json"
MAX_CREDENTIALS_BYTES = 65_536
TEST_TIMEOUT_SECONDS = 8
TEST_MAX_RESPONSE_BYTES = 65_536
OLLAMA_PROBE_URL = "http://127.0.0.1:11434/api/tags"
OLLAMA_BASE_URL = "http://127.0.0.1:11434/v1"
OLLAMA_PROBE_TIMEOUT_SECONDS = 0.8

SKILL = {
    "id": "guided-hints", "name": "分级提示", "version": "1.1.0",
    "purpose": "按排错、读代码、概念关系与迁移题追问分场景给出可验证的最小线索。",
}
PROVIDER_ENV_VARS = {"openai": "OPENAI_API_KEY", "deepseek": "DEEPSEEK_API_KEY", "do-code": "DOCODE_API_KEY"}

PRESETS: tuple[dict[str, Any], ...] = (
    {"id": "openai", "label": "OpenAI", "baseUrl": "https://api.openai.com/v1", "defaultModel": "gpt-4.1-mini",
     "suggestedModels": ["gpt-4.1-mini", "gpt-4o-mini", "gpt-4.1"], "requiresApiKey": True, "defaultContextWindow": 128000},
    {"id": "deepseek", "label": "DeepSeek", "baseUrl": "https://api.deepseek.com/v1", "defaultModel": "deepseek-chat",
     "suggestedModels": ["deepseek-chat", "deepseek-reasoner"], "requiresApiKey": True, "defaultContextWindow": 65536},
    {"id": "ollama", "label": "Ollama（本机）", "baseUrl": OLLAMA_BASE_URL, "defaultModel": "qwen2.5:7b",
     "suggestedModels": ["qwen2.5:7b", "qwen2.5-coder:7b", "llama3.1:8b"], "requiresApiKey": False, "defaultContextWindow": 32768},
    {"id": "do-code", "label": "DoCode", "baseUrl": DOCODE_ENDPOINT, "defaultModel": DEFAULT_MODEL,
     "suggestedModels": ["deepseek-v4.1-flash", "glm-5.3-flashx"], "requiresApiKey": True, "defaultContextWindow": 32768},
    {"id": "custom", "label": "自定义 OpenAI 兼容端点", "baseUrl": "", "defaultModel": "",
     "suggestedModels": [], "requiresApiKey": False, "defaultContextWindow": 32768},
)
PRESET_BY_ID: dict[str, dict[str, Any]] = {item["id"]: item for item in PRESETS}


class ProviderSSRFError(ValueError):
    """Raised when a provider base URL or redirect target violates SSRF/scheme rules."""


def plain_key(value: Any) -> str | None:
    if isinstance(value, str):
        value = value.strip()
        if (
            value
            and len(value) <= 512
            and not value.startswith(("!", "$"))
            and not any(c.isspace() or ord(c) < 32 for c in value)
        ):
            return value
    return None


def mask_key(key: str) -> str:
    if key.startswith("sk-") and len(key) >= 10:
        return f"sk-••••{key[-4:]}"
    if len(key) >= 6:
        return f"••••{key[-4:]}"
    return "••••"


def _is_disallowed_remote_ip(host: str) -> bool:
    stripped = host.strip("[]")
    try:
        ip = ipaddress.ip_address(stripped)
    except ValueError:
        return False
    return not is_public_ip(ip)


def validate_provider_base_url(url: str) -> tuple[str, bool]:
    """Validate provider baseUrl and return (normalized_url, is_local_loopback)."""
    if not isinstance(url, str):
        raise ProviderSSRFError("Base URL 必须是字符串")
    cleaned = url.strip()
    if not cleaned:
        raise ProviderSSRFError("请填写模型接口 Base URL")
    if len(cleaned) > 512:
        raise ProviderSSRFError("Base URL 长度超出上限")
    if "\\" in cleaned or any(ch.isspace() or ord(ch) < 32 for ch in cleaned):
        raise ProviderSSRFError("Base URL 不能包含空白、反斜杠或控制字符")

    parsed = urlsplit(cleaned)
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        raise ProviderSSRFError("Base URL 仅支持 https:// 或本机 http://127.0.0.1 / http://localhost")
    if parsed.username is not None or parsed.password is not None:
        raise ProviderSSRFError("Base URL 不允许内嵌用户名或密码")
    if parsed.query or parsed.fragment:
        raise ProviderSSRFError("Base URL 不能包含查询参数或锚点")

    host = (parsed.hostname or "").lower()
    if not host or host.startswith(".") or host.endswith(".") or ".." in host:
        raise ProviderSSRFError("Base URL 缺少合法主机名")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ProviderSSRFError("Base URL 端口号无效") from exc

    is_local_loopback = host in ("127.0.0.1", "localhost")
    if scheme == "http":
        if not is_local_loopback:
            raise ProviderSSRFError("远端模型接口仅支持 https://；http:// 仅允许本机 127.0.0.1 或 localhost")
    else:
        if is_local_loopback or host.endswith(".localhost") or host == "metadata.google.internal":
            raise ProviderSSRFError("https:// 端点不允许指向本机回环或元数据主机名")
        if _is_disallowed_remote_ip(host):
            raise ProviderSSRFError("https:// 端点不允许指向私网、链路本地、回环或保留 IP 地址")

    host_part = f"[{host}]" if ":" in host else host
    if port == (443 if scheme == "https" else 80):
        port = None
    netloc = f"{host_part}:{port}" if port is not None else host_part
    path = parsed.path.rstrip("/")
    normalized = f"{scheme}://{netloc}{path}"
    return normalized, is_local_loopback


def _pi_legacy_docode_key() -> str | None:
    config = Path.home() / ".pi" / "agent" / "models.json"
    try:
        with config.open("rb") as stream:
            raw = stream.read(MAX_CREDENTIALS_BYTES + 1)
        if len(raw) > MAX_CREDENTIALS_BYTES:
            return None
        provider = json.loads(raw.decode("utf-8-sig"))["providers"]["do-code"]
        if provider["baseUrl"] == DOCODE_ENDPOINT:
            return plain_key(provider.get("apiKey"))
    except (OSError, UnicodeError, ValueError, KeyError, AttributeError, TypeError):
        pass
    return None


def docode_key() -> str | None:
    key = plain_key(os.environ.get("DOCODE_API_KEY"))
    if key:
        return key
    return _pi_legacy_docode_key()


def credentials_path(data_dir: Path) -> Path:
    return Path(data_dir) / CREDENTIALS_FILENAME


def _dpapi(data: bytes, *, decrypt=False) -> bytes:
    if os.name != "nt":
        raise OSError("Windows DPAPI unavailable")

    class Blob(ctypes.Structure):
        _fields_ = [("length", ctypes.c_uint32), ("data", ctypes.c_void_p)]

    buf = ctypes.create_string_buffer(data)
    source = Blob(len(data), ctypes.addressof(buf))
    result = Blob()
    crypt = ctypes.windll.crypt32
    operation = crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    # CRYPTPROTECT_UI_FORBIDDEN, current user only.
    if not operation(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise ctypes.WinError()
    try:
        return ctypes.string_at(result.data, result.length)
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.c_void_p(result.data))


def read_credentials(directory: Path) -> tuple[dict[str, str], dict[str, str], str]:
    """Endpoint-bound saved keys, quarantined legacy keys, non-secret status."""
    try:
        with credentials_path(directory).open("rb") as stream:
            raw = stream.read(MAX_CREDENTIALS_BYTES + 1)
        if len(raw) > MAX_CREDENTIALS_BYTES:
            raise ValueError()
        payload = json.loads(raw.decode("utf-8-sig"))
        if not isinstance(payload, dict):
            raise ValueError()
        if set(payload) == {"keys"}:
            legacy = payload["keys"]
            if not isinstance(legacy, dict) or any(
                p not in PRESET_BY_ID or not plain_key(v) for p, v in legacy.items()
            ):
                raise ValueError()
            return {}, legacy, ""
        if payload.get("version") != 2:
            raise ValueError()
        keys = json.loads(_dpapi(base64.b64decode(payload["encrypted"], validate=True), decrypt=True))
        if not isinstance(keys, dict) or any(not plain_key(v) for v in keys.values()):
            raise ValueError()
        return keys, {}, ""
    except FileNotFoundError:
        return {}, {}, ""
    except (OSError, ValueError, TypeError, KeyError):
        return {}, {}, "无法读取密钥文件，已保留原件。请检查 Windows 账户或文件，仍可临时使用密钥。"


def write_saved_credentials(data_dir: Path, keys: dict[str, str]) -> None:
    directory = Path(data_dir)
    target = credentials_path(directory)
    try:
        encrypted = _dpapi(json.dumps(keys, ensure_ascii=False).encode())
        if json.loads(_dpapi(encrypted, decrypt=True)) != keys:
            raise ValueError()
        payload = json.dumps({"version": 2, "encrypted": base64.b64encode(encrypted).decode()})
        if len(payload) > MAX_CREDENTIALS_BYTES:
            raise ValueError()
        directory.mkdir(parents=True, exist_ok=True)
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "无法用当前 Windows 账户保护密钥，未更改文件。可选择仅本次服务运行。") from exc
    tmp_path: Path | None = None
    try:
        fd, tmp_name = tempfile.mkstemp(prefix=".provider-creds-", suffix=".tmp", dir=str(directory))
        tmp_path = Path(tmp_name)
        try:
            if os.name != "nt":
                os.chmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                stream.write(payload)
                stream.flush()
                os.fsync(stream.fileno())
        except BaseException:
            try:
                os.close(fd)
            except OSError:
                pass
            raise
        os.replace(tmp_path, target)
        if os.name != "nt":
            try:
                os.chmod(target, 0o600)
            except OSError:
                pass
    except OSError as exc:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
        raise HTTPException(503, "无法写入服务端密钥文件，请检查应用数据目录权限") from exc


def credential_id(provider: str, url: str) -> str:
    return provider + "|" + validate_provider_base_url(url)[0]


def provider_identity_key(
    mode: Literal["simulated", "real"],
    provider: str | None = None,
    base_url: str | None = None,
) -> str:
    """Return a non-secret deterministic identity for the active call mode and provider endpoint."""
    if mode != "real":
        return "simulated"
    normalized_url = (base_url or "").strip()
    if normalized_url:
        try:
            normalized_url = validate_provider_base_url(normalized_url)[0]
        except ProviderSSRFError:
            pass
    digest = hashlib.sha256(normalized_url.lower().encode("utf-8")).hexdigest()[:12]
    return f"real:{provider or ''}:{digest}"


def resolve_credential(manager, provider: ProviderId, base_url: str, override_key=None,
                       saved=None) -> tuple[str | None, CredentialSource]:
    url, local = validate_provider_base_url(base_url)
    identity = credential_id(provider, url)
    temporary = override_key or manager.temporary_keys.get(identity)
    if temporary:
        return temporary, "temporary"
    if saved is None:
        saved = read_credentials(_data_dir_for(manager))[0]
    if identity in saved:
        return saved[identity], "saved"
    if provider in PROVIDER_ENV_VARS and url == PRESET_BY_ID[provider]["baseUrl"]:
        env = plain_key(os.environ.get(PROVIDER_ENV_VARS[provider]))
        if env:
            return env, "env"
        if provider == "do-code" and (legacy := _pi_legacy_docode_key()):
            return legacy, "pi_config"
    return None, "optional_local" if local else "none"


class Preferences(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: ProviderId = "do-code"
    baseUrl: str = DOCODE_ENDPOINT
    modelId: str = Field(default=DEFAULT_MODEL, min_length=1, max_length=120)
    contextWindow: int = Field(default=32768, ge=4096, le=2_000_000)
    skillEnabled: bool = True
    expressionStyle: ExpressionStyle = "plain"
    inputPricePer1M: float | None = Field(default=None, ge=0, le=10000)
    outputPricePer1M: float | None = Field(default=None, ge=0, le=10000)
    priceCurrency: Literal["CNY", "USD"] = "CNY"

    @model_validator(mode="before")
    @classmethod
    def apply_preset_defaults(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        updated = dict(data)
        provider = updated.get("provider", "do-code")
        preset = PRESET_BY_ID.get(provider)
        if preset is not None:
            if "baseUrl" not in updated:
                updated["baseUrl"] = preset["baseUrl"]
            if "contextWindow" not in updated:
                updated["contextWindow"] = preset["defaultContextWindow"]
        return updated

    @model_validator(mode="after")
    def validate_fields(self) -> "Preferences":
        cleaned_model = self.modelId.strip()
        if not cleaned_model or any(ord(ch) < 32 for ch in cleaned_model):
            raise ValueError("模型名称不能为空且不能包含控制字符")
        self.modelId = cleaned_model
        normalized, _ = validate_provider_base_url(self.baseUrl)
        self.baseUrl = normalized
        return self


class PreferencesUpdate(Preferences):
    apiKey: str | None = Field(default=None, max_length=512)
    clearApiKey: bool = False
    rememberKey: bool = False

    @model_validator(mode="after")
    def validate_api_key(self) -> "PreferencesUpdate":
        if self.apiKey is not None and self.apiKey != "":
            cleaned = plain_key(self.apiKey)
            if cleaned is None:
                raise ValueError("API Key 格式无效，不能包含空白字符、控制字符或 ! / $ 前缀")
            self.apiKey = cleaned
        return self


class ProviderPreset(BaseModel):
    id: ProviderId
    label: str
    baseUrl: str
    defaultModel: str
    suggestedModels: list[str]
    requiresApiKey: bool
    defaultContextWindow: int


class ModelStatus(BaseModel):
    id: str
    gateway: Literal["untested"] = "untested"


class SkillInfo(BaseModel):
    id: str
    name: str
    version: str
    purpose: str


class TutorSettings(BaseModel):
    preferences: Preferences
    legacyProviders: list[ProviderId]
    credentialWarning: str
    credentialConfigured: bool
    credentialMask: str | None = None
    credentialSource: CredentialSource = "none"
    provider: ProviderId = "do-code"
    providerLabel: str = "DoCode"
    providerIdentity: str = ""
    presets: list[ProviderPreset]
    models: list[ModelStatus]
    skill: SkillInfo


class TutorConnectionTestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: ProviderId | None = None
    baseUrl: str | None = None
    modelId: str | None = Field(default=None, max_length=120)
    apiKey: str | None = Field(default=None, max_length=512)


class TutorConnectionTestResult(BaseModel):
    ok: bool
    status: int | None = None
    latencyMs: int
    message: str
    sampleModels: list[str] = Field(default_factory=list)


class OllamaProbeResult(BaseModel):
    ok: bool
    latencyMs: int
    message: str
    models: list[str] = Field(default_factory=list)
    baseUrl: str = OLLAMA_BASE_URL


def preferences(db) -> Preferences:
    row = db.execute("SELECT value FROM tutor_preferences WHERE id=1").fetchone()
    if not row:
        return Preferences()
    try:
        return Preferences.model_validate_json(row[0])
    except ValueError:
        return Preferences()


def provider_config_for(prefs: Preferences) -> dict[str, Any]:
    normalized_url, is_local_loopback = validate_provider_base_url(prefs.baseUrl)
    return {
        "provider": prefs.provider, "baseUrl": normalized_url, "modelId": prefs.modelId,
        "contextWindow": prefs.contextWindow, "requiresApiKey": not is_local_loopback,
    }


def _data_dir_for(manager) -> Path:
    directory = getattr(manager, "directory", None)
    return Path(directory) if directory is not None else Path(manager.worker.directory).parent


def view(manager) -> TutorSettings:
    prefs = preferences(manager.history.db)
    saved, legacy, warning = read_credentials(_data_dir_for(manager))
    key, source = resolve_credential(manager, prefs.provider, prefs.baseUrl, saved=saved)
    preset = PRESET_BY_ID[prefs.provider]
    suggested = list(preset["suggestedModels"])
    if prefs.modelId and prefs.modelId not in suggested:
        suggested.insert(0, prefs.modelId)
    return TutorSettings(
        preferences=prefs, legacyProviders=list(legacy), credentialWarning=warning,
        credentialConfigured=bool(key) or source == "optional_local",
        credentialMask=mask_key(key) if key else None, credentialSource=source,
        provider=prefs.provider, providerLabel=preset["label"],
        providerIdentity=provider_identity_key("real", prefs.provider, prefs.baseUrl),
        presets=[ProviderPreset(**item) for item in PRESETS],
        models=[ModelStatus(id=model) for model in suggested], skill=SkillInfo(**SKILL),
    )


class _SafeProviderRedirectHandler(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ProviderSSRFError("模型连接测试不允许重定向，请直接填写最终地址。")


def _provider_addresses(url: str) -> list[str]:
    normalized, local = validate_provider_base_url(url)
    if local:
        return ["127.0.0.1", "::1"] if urlsplit(normalized).hostname == "localhost" else ["127.0.0.1"]
    host = urlsplit(normalized).hostname
    try:
        resolved = resolve_host_ips(host)
    except (OSError, ValueError) as exc:
        raise ProviderSSRFError("无法解析模型端点，请核对 Base URL。") from exc
    if not resolved or any(not is_public_ip(ip) for ip in resolved):
        raise ProviderSSRFError("远端模型端点必须全部解析为公网地址。")
    return [str(ip) for ip in resolved]


def _probe_models_sync(base_url: str, api_key: str | None) -> TutorConnectionTestResult:
    headers = {"Accept": "application/json", "User-Agent": "DevLearn/1.0"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    req = UrlRequest(f"{base_url}/models", headers=headers, method="GET")
    opener = build_opener(ProxyHandler({}), PinnedHTTPHandler(_provider_addresses), _SafeProviderRedirectHandler())
    started = time.monotonic()
    try:
        with opener.open(req, timeout=TEST_TIMEOUT_SECONDS) as response:
            status = getattr(response, "status", 200)
            raw = response.read(TEST_MAX_RESPONSE_BYTES + 1)
    except ProviderSSRFError:
        raise
    except HTTPError as exc:
        latency_ms = max(1, round((time.monotonic() - started) * 1000))
        code = exc.code
        if code in (401, 403):
            msg = f"认证失败（HTTP {code}），请核对 API Key 或账户权限。"
        elif code in (404, 405):
            msg = f"端点已响应（HTTP {code}），该服务可能未开放 /models 列表接口，请核对 Base URL 是否包含 /v1。"
        elif code == 429:
            msg = "请求频率受限（HTTP 429），接口可达但已触发限流，请稍后重试。"
        else:
            msg = f"模型服务返回异常（HTTP {code}），请核对 Base URL 与服务状态。"
        return TutorConnectionTestResult(ok=False, status=code, latencyMs=latency_ms, message=msg, sampleModels=[])
    except (URLError, TimeoutError, OSError):
        latency_ms = max(1, round((time.monotonic() - started) * 1000))
        return TutorConnectionTestResult(
            ok=False, status=None, latencyMs=latency_ms, sampleModels=[],
            message="无法连接到模型端点（超时或网络不可达），请检查服务是否启动及 Base URL 是否正确。",
        )

    latency_ms = max(1, round((time.monotonic() - started) * 1000))
    sample_models: list[str] = []
    if len(raw) <= TEST_MAX_RESPONSE_BYTES:
        try:
            payload = json.loads(raw.decode("utf-8", errors="replace"))
            data = payload.get("data") if isinstance(payload, dict) else None
            if isinstance(data, list):
                for entry in data:
                    if isinstance(entry, dict) and isinstance(entry.get("id"), str):
                        mid = entry["id"].strip()
                        if mid and mid not in sample_models and not (api_key and api_key in mid):
                            sample_models.append(mid)
                            if len(sample_models) >= 8:
                                break
        except ValueError:
            pass
    msg = f"连接成功（{latency_ms} ms），已发现 {len(sample_models)} 个模型。" if sample_models else f"连接成功（{latency_ms} ms）。"
    return TutorConnectionTestResult(ok=True, status=int(status), latencyMs=latency_ms, message=msg, sampleModels=sample_models)


def _probe_ollama_sync(probe_url: str) -> OllamaProbeResult:
    req = UrlRequest(probe_url, headers={"Accept": "application/json", "User-Agent": "DevLearn/1.0"}, method="GET")
    opener = build_opener(ProxyHandler({}), PinnedHTTPHandler(_provider_addresses), _SafeProviderRedirectHandler())
    started = time.monotonic()
    raw = bytearray()
    with opener.open(req, timeout=OLLAMA_PROBE_TIMEOUT_SECONDS) as response:
        # A socket timeout alone does not bound a stream of tiny, frequent writes.
        while len(raw) <= TEST_MAX_RESPONSE_BYTES:
            if time.monotonic() - started >= OLLAMA_PROBE_TIMEOUT_SECONDS:
                raise TimeoutError
            chunk = response.read1(TEST_MAX_RESPONSE_BYTES + 1 - len(raw))
            if not chunk:
                break
            raw.extend(chunk)
    latency_ms = max(1, round((time.monotonic() - started) * 1000))
    models: list[str] = []
    if len(raw) <= TEST_MAX_RESPONSE_BYTES:
        try:
            payload = json.loads(raw.decode("utf-8", errors="replace"))
            items = payload.get("models") if isinstance(payload, dict) else None
            if isinstance(items, list):
                for entry in items:
                    name = entry.get("name").strip() if isinstance(entry, dict) and isinstance(entry.get("name"), str) else ""
                    if name and not any(ord(ch) < 32 for ch in name) and name not in models:
                        models.append(name)
                        if len(models) >= 12:
                            break
        except ValueError:
            pass
    msg = (
        f"已检测到本机 Ollama（{latency_ms} ms），发现 {len(models)} 个模型。"
        if models
        else f"已检测到本机 Ollama（{latency_ms} ms），但尚未拉取模型，可先运行 ollama pull <模型名>。"
    )
    return OllamaProbeResult(ok=True, latencyMs=latency_ms, message=msg, models=models)


@router.get("", response_model=TutorSettings)
async def get_settings(request: Request):
    return view(request.app.state.manager)


@router.post("", response_model=TutorSettings)
async def save_settings(body: PreferencesUpdate, request: Request):
    manager = request.app.state.manager
    db = manager.history.db
    data_dir = _data_dir_for(manager)

    identity = credential_id(body.provider, body.baseUrl)
    if body.clearApiKey or body.apiKey:
        saved, legacy, warning = read_credentials(data_dir)
        if body.clearApiKey:
            if identity in saved:
                del saved[identity]
                write_saved_credentials(data_dir, saved)
            manager.temporary_keys.pop(identity, None)
        elif body.rememberKey:
            if legacy or warning:
                raise HTTPException(409, warning or "旧文件仍为明文，请先迁移或清除旧密钥。")
            saved[identity] = body.apiKey
            write_saved_credentials(data_dir, saved)
            manager.temporary_keys.pop(identity, None)
        else:
            manager.temporary_keys[identity] = body.apiKey

    persisted = Preferences(
        provider=body.provider, baseUrl=body.baseUrl, modelId=body.modelId,
        contextWindow=body.contextWindow, skillEnabled=body.skillEnabled,
        expressionStyle=body.expressionStyle, inputPricePer1M=body.inputPricePer1M,
        outputPricePer1M=body.outputPricePer1M, priceCurrency=body.priceCurrency,
    )
    try:
        with db:
            db.execute(
                "INSERT INTO tutor_preferences VALUES(1,?) "
                "ON CONFLICT(id) DO UPDATE SET value=excluded.value",
                (persisted.model_dump_json(),),
            )
    except sqlite3.Error as exc:
        raise HTTPException(503, "无法保存导师设置，请重试") from exc
    return view(manager)


class LegacyChoice(BaseModel):
    endpoints: dict[ProviderId, str] = Field(default_factory=dict)
    clearAll: bool = False


@router.post("/legacy", response_model=TutorSettings)
async def convert_legacy(body: LegacyChoice, request: Request):
    manager = request.app.state.manager
    directory = _data_dir_for(manager)
    _, legacy, warning = read_credentials(directory)
    if not legacy or warning:
        raise HTTPException(409, warning or "旧密钥文件已变化，请重新打开设置。")
    if body.clearAll:
        try:
            credentials_path(directory).unlink()
        except OSError as exc:
            raise HTTPException(503, "清除失败，旧文件仍为明文。") from exc
    else:
        if set(body.endpoints) != set(legacy):
            raise HTTPException(422, "请逐项确认每个旧密钥的完整地址，旧文件仍为明文。")
        try:
            keys = {credential_id(p, body.endpoints[p]): value for p, value in legacy.items()}
        except ValueError as exc:
            raise HTTPException(422, "请检查各项地址，旧文件仍为明文。") from exc
        try:
            write_saved_credentials(directory, keys)
        except HTTPException as exc:
            raise HTTPException(503, "迁移失败，原文件仍为明文。请检查账户与文件权限后重试。") from exc
    return view(manager)


@router.post("/test", response_model=TutorConnectionTestResult)
async def test_connection(body: TutorConnectionTestRequest, request: Request):
    manager = request.app.state.manager
    saved = preferences(manager.history.db)

    provider = body.provider or saved.provider
    if body.baseUrl is not None:
        raw_base_url = body.baseUrl
    elif body.provider is not None and body.provider != saved.provider:
        raw_base_url = PRESET_BY_ID[provider]["baseUrl"]
    else:
        raw_base_url = saved.baseUrl

    try:
        normalized_url, is_local_loopback = validate_provider_base_url(raw_base_url)
    except ProviderSSRFError as exc:
        raise HTTPException(422, str(exc)) from exc

    override_key: str | None = None
    if body.apiKey is not None and body.apiKey != "":
        cleaned = plain_key(body.apiKey)
        if cleaned is None:
            raise HTTPException(422, "API Key 格式无效，不能包含空白字符、控制字符或 ! / $ 前缀")
        override_key = cleaned

    key, _ = resolve_credential(manager, provider, normalized_url, override_key)
    if not key and not is_local_loopback:
        return TutorConnectionTestResult(
            ok=False, status=None, latencyMs=0, sampleModels=[],
            message="请先输入或保存 API Key，再测试远端服务连接。",
        )
    try:
        return await asyncio.to_thread(_probe_models_sync, normalized_url, key)
    except ProviderSSRFError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/ollama-probe", response_model=OllamaProbeResult)
async def ollama_probe():
    started = time.monotonic()
    try:
        normalized_url, local = validate_provider_base_url(OLLAMA_PROBE_URL)
        target = urlsplit(normalized_url)
        if not local or target.hostname != "127.0.0.1" or target.path != "/api/tags":
            raise HTTPException(422, "仅允许探测本机回环地址的 Ollama 服务")
        async with asyncio.timeout(OLLAMA_PROBE_TIMEOUT_SECONDS):
            return await asyncio.to_thread(_probe_ollama_sync, normalized_url)
    except ProviderSSRFError as exc:
        raise HTTPException(422, str(exc)) from exc
    except OSError:
        return OllamaProbeResult(
            ok=False, latencyMs=max(1, round((time.monotonic() - started) * 1000)),
            message="未检测到本机 Ollama 服务（127.0.0.1:11434），请先启动 Ollama 后重试。",
        )

