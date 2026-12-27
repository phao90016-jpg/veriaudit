# -*- coding: utf-8 -*-
"""本地 OpenAI 兼容服务商网关（真实 HTTP）。

服务商对外声称的模型/根固定为 advertised；实际后端由 mode 决定：
  honest / model_swap / hidden_prompt / quantize
响应中附带服务商签名回执与模拟 TEE 测量回执。
"""
from __future__ import annotations

import json
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urlparse

from web3 import Web3

from .signing import (
    canonical_json,
    hash_artifact,
    keccak_hex,
    sign_hash,
)
from .tee import TeeSimulator


class ProviderService:
    """可在后台线程运行的本地 API 服务商。"""

    def __init__(self, *, advertised_model_id: str, claimed_root: str,
                 actual_model_root: str, mode: str, backend, provider_address: str,
                 private_key: str, tee: TeeSimulator | None = None,
                 distortion: str | None = None, host: str = "127.0.0.1",
                 port: int = 0):
        self.advertised_model_id = advertised_model_id
        self.claimed_root = claimed_root
        self.actual_model_root = actual_model_root
        self.mode = mode
        self.backend = backend
        self.provider_address = provider_address
        self.private_key = private_key
        self.tee = tee or TeeSimulator()
        # measurement 覆盖实际模型根 + 失真策略
        self.distortion = distortion
        self.measurement = TeeSimulator.measurement_for(actual_model_root, distortion)
        self.host = host
        self.port = port
        self._httpd: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.requests_seen: list[dict[str, Any]] = []

    # ---------------- 业务逻辑 ----------------
    def _build_receipt(self, request_id: str, input_hash: str, output_hash: str,
                       timestamp: int, nonce: str, quote: dict) -> dict[str, Any]:
        receipt = {
            "provider": self.provider_address,
            "claimed_model": self.advertised_model_id,
            "claimed_root": self.claimed_root,
            "request_id": request_id,
            "input_hash": input_hash,
            "output_hash": output_hash,
            "timestamp": timestamp,
            "nonce": nonce,
            "tee_quote": quote,
        }
        receipt_digest = hash_artifact(receipt)
        signature = sign_hash(self.private_key, receipt_digest)
        return {
            "receipt": receipt,
            "digest": receipt_digest,
            "provider_signature": Web3.to_hex(signature),
        }

    def chat(self, payload: dict[str, Any]) -> dict[str, Any]:
        model = payload.get("model")
        if model != self.advertised_model_id:
            raise ValueError(f"unknown model: {model}")
        messages = payload.get("messages") or []
        if not messages:
            raise ValueError("messages required")
        user_prompts = [m["content"] for m in messages if m.get("role") == "user"]
        if not user_prompts:
            raise ValueError("user message required")
        n = int(payload.get("n", 1))
        seed = int(payload.get("seed", 0))
        max_new_tokens = int(payload.get("max_new_tokens", 24))
        request_id = payload.get("request_id") or keccak_hex(
            f"req-{uuid.uuid4().hex}")
        timestamp = int(payload.get("timestamp") or time.time())
        nonce = payload.get("nonce") or keccak_hex(
            f"nonce-{uuid.uuid4().hex}")

        # 实际后端执行（audit 时只发一个 prompt、n=K；普通请求 n=1）
        prompt = user_prompts[-1]
        sampled = self.backend.sample([prompt], n_per_prompt=n,
                                      max_new_tokens=max_new_tokens, seed=seed)
        outputs = sampled[prompt]
        input_hash = keccak_hex(canonical_json(messages))
        output_hash = keccak_hex(canonical_json(outputs))
        quote = self.tee.quote(
            measurement=self.measurement, request_id=request_id,
            input_hash=input_hash, output_hash=output_hash, nonce=nonce,
            timestamp=timestamp)
        signed = self._build_receipt(request_id, input_hash, output_hash,
                                     timestamp, nonce, quote)
        response = {
            "id": f"chatcmpl-{uuid.uuid4().hex[:16]}",
            "object": "chat.completion",
            "created": timestamp,
            "model": self.advertised_model_id,
            "choices": [
                {
                    "index": i,
                    "message": {"role": "assistant", "content": text},
                    "finish_reason": "stop",
                }
                for i, text in enumerate(outputs)
            ],
            "usage": {
                "prompt_tokens": len(prompt),
                "completion_tokens": sum(len(x) for x in outputs),
                "total_tokens": len(prompt) + sum(len(x) for x in outputs),
            },
            "veriaudit": {
                **signed,
                "claimed_model": self.advertised_model_id,
                "claimed_root": self.claimed_root,
            },
        }
        self.requests_seen.append({
            "request_id": request_id, "seed": seed, "n": n,
            "prompt": prompt, "outputs": outputs,
        })
        return response

    # ---------------- HTTP ----------------
    def _handler(self):
        service = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):  # 静默
                return

            def _send(self, code: int, obj: dict):
                body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                path = urlparse(self.path).path
                if path == "/health":
                    self._send(200, {"ok": True})
                elif path == "/v1/models":
                    self._send(200, {"object": "list", "data": [{
                        "id": service.advertised_model_id,
                        "object": "model",
                        "owned_by": service.provider_address,
                        "root": service.claimed_root,
                    }]})
                else:
                    self._send(404, {"error": "not found"})

            def do_POST(self):
                path = urlparse(self.path).path
                if path != "/v1/chat/completions":
                    self._send(404, {"error": "not found"})
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                    payload = json.loads(self.rfile.read(length) or b"{}")
                    self._send(200, service.chat(payload))
                except Exception as e:  # 暴露为 OpenAI 风格错误
                    self._send(400, {"error": {"message": str(e),
                                               "type": "invalid_request_error"}})

        return Handler

    def start(self) -> "ProviderService":
        self._httpd = ThreadingHTTPServer((self.host, self.port), self._handler())
        self.port = self._httpd.server_address[1]
        self._thread = threading.Thread(target=self._httpd.serve_forever,
                                        daemon=True)
        self._thread.start()
        return self

    def stop(self):
        if self._httpd is not None:
            self._httpd.shutdown()
            self._httpd.server_close()
            self._httpd = None
        if self._thread is not None:
            self._thread.join(timeout=3)
            self._thread = None

    @property
    def base_url(self) -> str:
        return f"http://{self.host}:{self.port}"

    def __enter__(self):
        return self.start()

    def __exit__(self, *exc):
        self.stop()
