"""LLM access via any OpenAI-compatible /chat/completions endpoint (Groq by default).

Structured output: we request JSON, then validate it against a Pydantic model. Invalid JSON, schema violations,
timeouts, 429s and 5xx responses are retried with backoff; after that ``LLMError`` is raised and callers fall back
to the deterministic rules engine (and say so in the UI).
"""
from __future__ import annotations

import json
import logging
import re
import time
from collections.abc import Iterator
from typing import TypeVar

import httpx
from pydantic import BaseModel, ValidationError

from ..config import get_settings

log = logging.getLogger("paywise.llm")
T = TypeVar("T", bound=BaseModel)


class LLMError(RuntimeError):
    pass


def _extract_json(text: str) -> dict:
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.S)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", text, flags=re.S)
        if not m:
            raise
        return json.loads(m.group(0))


class LLMClient:
    def __init__(self):
        self.s = get_settings()

    @property
    def configured(self) -> bool:
        return self.s.llm_configured

    @property
    def is_azure(self) -> bool:
        return "openai.azure.com" in (self.s.llm_base_url or "").lower()

    def _endpoint(self, path: str) -> str:
        base = self.s.llm_base_url.rstrip("/")
        url = f"{base}{path}"
        if self.is_azure:
            sep = "&" if "?" in url else "?"
            return f"{url}{sep}api-version={self.s.azure_openai_api_version}"
        return url

    def _headers(self) -> dict[str, str]:
        if self.is_azure:
            return {"api-key": self.s.llm_api_key}
        return {"Authorization": f"Bearer {self.s.llm_api_key}"}

    @property
    def model(self) -> str:
        return self.s.llm_model

    def chat_json(self, system: str, user: str, schema: type[T], temperature: float = 0.3,
                  max_tokens: int | None = None) -> T:
        if not self.configured:
            raise LLMError("LLM is not configured (set LLM_API_KEY).")
        schema_json = json.dumps(schema.model_json_schema())
        messages = [
            {"role": "system", "content": system + "\n\nRespond ONLY with a single JSON object that validates "
                                                   f"against this JSON Schema:\n{schema_json}"},
            {"role": "user", "content": user},
        ]
        last_err: Exception | None = None
        for attempt in range(self.s.llm_max_retries + 1):
            try:
                payload = {"model": self.s.llm_model, "messages": messages, "temperature": temperature,
                           "response_format": {"type": "json_object"}}
                if max_tokens is not None:
                    payload["max_tokens"] = max_tokens
                with httpx.Client(timeout=self.s.llm_timeout_seconds) as http:
                    r = http.post(self._endpoint("/chat/completions"),
                                  headers=self._headers(),
                                  json=payload)
                if r.status_code in (429, 500, 502, 503, 504):
                    raise LLMError(f"LLM provider returned HTTP {r.status_code}")
                if r.status_code >= 400:
                    # non-retryable (bad key, bad model, etc.)
                    raise LLMError(f"LLM provider error HTTP {r.status_code}: {r.text[:300]}")
                content = r.json()["choices"][0]["message"]["content"] or ""
                return schema.model_validate(_extract_json(content))
            except (httpx.TimeoutException, httpx.TransportError, json.JSONDecodeError, ValidationError,
                    KeyError) as exc:
                last_err = exc
                log.warning("LLM attempt %s failed: %s", attempt + 1, str(exc)[:200])
                messages.append({"role": "user", "content": "Your previous reply was invalid. Return ONLY valid JSON "
                                                            "matching the schema."}) if isinstance(
                    exc, (json.JSONDecodeError, ValidationError)) else None
            except LLMError as exc:
                last_err = exc
                if "HTTP 4" in str(exc) and "429" not in str(exc):
                    break
                log.warning("LLM attempt %s failed: %s", attempt + 1, exc)
            time.sleep(min(2 ** attempt, 4))
        raise LLMError(f"LLM call failed: {last_err}")

    def stream_text(self, system: str, user: str, temperature: float = 0.2,
                    max_tokens: int = 450) -> Iterator[str]:
        """Yields text tokens in real time from an OpenAI-compatible /chat/completions SSE stream."""
        if not self.configured:
            raise LLMError("LLM is not configured (set LLM_API_KEY).")
        messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
        body = {"model": self.s.llm_model, "messages": messages, "temperature": temperature,
                "max_tokens": max_tokens, "stream": True}
        if "gpt-oss" in self.s.llm_model or "qwen" in self.s.llm_model:
            body["reasoning_effort"] = "low"
        with httpx.Client(timeout=self.s.llm_timeout_seconds) as http:
            with http.stream(
                "POST",
                self._endpoint("/chat/completions"),
                headers=self._headers(),
                json=body,
            ) as r:
                if r.status_code >= 400:
                    raise LLMError(f"LLM stream error HTTP {r.status_code}: {r.read().decode('utf-8', 'ignore')[:200]}")
                for line in r.iter_lines():
                    if not line or not line.startswith("data: "):
                        continue
                    data = line[6:].strip()
                    if data == "[DONE]":
                        break
                    try:
                        delta = json.loads(data)["choices"][0]["delta"].get("content")
                        if delta:
                            yield delta
                    except (json.JSONDecodeError, KeyError, IndexError):
                        continue

    def transcribe_audio(self, audio_bytes: bytes, filename: str = "meet.webm",
                         content_type: str = "audio/webm") -> str:
        """Transcribes captured client audio using Groq Whisper (whisper-large-v3-turbo)."""
        if not self.configured:
            raise LLMError("LLM_API_KEY is not configured for audio transcription.")
        with httpx.Client(timeout=15.0) as http:
            r = http.post(
                self._endpoint("/audio/transcriptions"),
                headers=self._headers(),
                files={"file": (filename, audio_bytes, content_type)},
                data={"model": "whisper-large-v3-turbo", "language": "en"},
            )
        if r.status_code >= 400:
            raise LLMError(f"Audio transcription error HTTP {r.status_code}: {r.text[:200]}")
        return (r.json().get("text") or "").strip()


_llm: LLMClient | None = None


def get_llm() -> LLMClient:
    global _llm
    if _llm is None:
        _llm = LLMClient()
    return _llm


def set_llm(client) -> None:
    global _llm
    _llm = client
