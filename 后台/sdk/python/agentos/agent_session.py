"""P2-12 Agent Session SDK：App Server JSON-RPC + SSE 客户端（仅标准库）。

用法::

    client = AgentSessionClient("http://127.0.0.1:3000", headers={"Cookie": "..."})
    client.thread_start(conversation_id="conv-1", model="model-id", canvas_id="canvas-1")
    outcome = client.run_turn("conv-1", "帮我检查这个项目")
"""
from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, Optional


class AgentSessionError(Exception):
    def __init__(self, message: str, code: int = -1):
        super().__init__(message)
        self.code = code


class AgentSessionClient:
    def __init__(
        self,
        base_url: str = "http://127.0.0.1:3000",
        headers: Optional[Dict[str, str]] = None,
        on_event: Optional[Callable[[Dict[str, Any]], None]] = None,
        on_approval: Optional[Callable[[Dict[str, Any]], bool]] = None,
        on_host_tool: Optional[Callable[[Dict[str, Any]], Any]] = None,
        timeout: float = 60.0,
    ):
        self.base_url = base_url.rstrip("/")
        self.headers = dict(headers or {})
        self.on_event = on_event
        self.on_approval = on_approval
        self.on_host_tool = on_host_tool
        self.timeout = timeout
        self._seq = 0
        self._turn_waiters: Dict[str, "list[Dict[str, Any]]"] = {}
        self._lock = threading.Lock()

    def _headers(self, extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
        out = {"content-type": "application/json", **self.headers}
        if extra:
            out.update(extra)
        return out

    def call(self, method: str, params: Optional[Dict[str, Any]] = None) -> Any:
        self._seq += 1
        body: Dict[str, Any] = {
            "jsonrpc": "2.0",
            "id": f"sdk-{self._seq}-{int(time.time() * 1000)}",
            "method": method,
        }
        if params is not None:
            body["params"] = params
        request = urllib.request.Request(
            self.base_url + "/api/v2/brain/agent",
            data=json.dumps(body).encode("utf-8"),
            headers=self._headers(),
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read().decode("utf-8")
        except urllib.error.HTTPError as error:
            raw = error.read().decode("utf-8") or "{}"
            try:
                payload = json.loads(raw)
            except json.JSONDecodeError:
                raise AgentSessionError(f"HTTP {error.code}: {raw[:200]}", error.code) from error
            err = payload.get("error") or {}
            raise AgentSessionError(str(err.get("message") or f"HTTP {error.code}"), int(err.get("code") or error.code)) from error
        try:
            payload = json.loads(raw or "{}")
        except json.JSONDecodeError as error:
            raise AgentSessionError(f"服务返回非 JSON：{raw[:200]}") from error
        if isinstance(payload, dict) and payload.get("error"):
            err = payload["error"]
            raise AgentSessionError(str(err.get("message") or "RPC 失败"), int(err.get("code") or -1))
        return payload.get("result") if isinstance(payload, dict) else payload

    def thread_start(self, conversation_id: str, model: str, canvas_id: str, **extra: Any) -> Dict[str, Any]:
        return self.call("thread/start", {"conversationId": conversation_id, "model": model, "canvasId": canvas_id, **extra})

    def thread_read(self, conversation_id: str) -> Dict[str, Any]:
        return self.call("thread/read", {"conversationId": conversation_id})

    def turn_start(self, conversation_id: str, text: str, **extra: Any) -> Dict[str, Any]:
        return self.call("turn/start", {"conversationId": conversation_id, "text": text, **extra})

    def turn_steer(self, conversation_id: str, text: str) -> Dict[str, Any]:
        return self.call("turn/steer", {"conversationId": conversation_id, "text": text})

    def turn_interrupt(self, conversation_id: str) -> Dict[str, Any]:
        return self.call("turn/interrupt", {"conversationId": conversation_id})

    def _dispatch(self, event: Dict[str, Any]) -> None:
        method = event.get("method")
        cid = str(event.get("conversationId") or "")
        if method == "event/turn" and event.get("phase") == "ended":
            with self._lock:
                waiter = self._turn_waiters.get(cid)
            if waiter is not None:
                waiter["outcome"] = event.get("outcome")
                waiter["event"].set()
        if method == "event/error":
            with self._lock:
                waiter = self._turn_waiters.get(cid)
            if waiter is not None:
                waiter["outcome"] = None
                waiter["event"].set()
        if self.on_event:
            try:
                self.on_event(event)
            except Exception:
                pass
        if method == "event/approval":
            approved = False
            if self.on_approval:
                try:
                    approved = bool(self.on_approval(event))
                except Exception:
                    approved = False
            try:
                self.call("approval/decide", {"conversationId": cid, "approvalId": event.get("approvalId"), "approved": approved})
            except Exception:
                pass
        if method == "event/tool-request":
            reply: Dict[str, Any]
            if not self.on_host_tool:
                reply = {"ok": False, "error": "SDK 宿主未实现 on_host_tool"}
            else:
                try:
                    reply = {"ok": True, "result": self.on_host_tool(event)}
                except Exception as exc:  # noqa: BLE001
                    reply = {"ok": False, "error": str(exc)}
            try:
                self.call("tool/decide", {"conversationId": cid, "requestId": event.get("requestId"), **reply})
            except Exception:
                pass

    def _watch_until(self, conversation_id: str, stop: threading.Event) -> None:
        url = (
            self.base_url
            + "/api/v2/brain/agent?conversationId="
            + urllib.parse.quote(conversation_id)
            + "&since=0"
        )
        request = urllib.request.Request(url, headers=self._headers({"accept": "text/event-stream"}), method="GET")
        try:
            with urllib.request.urlopen(request, timeout=self.timeout * 10) as response:
                buffer = ""
                while not stop.is_set():
                    chunk = response.readline()
                    if not chunk:
                        break
                    buffer += chunk.decode("utf-8", errors="replace")
                    while "\n\n" in buffer:
                        frame, buffer = buffer.split("\n\n", 1)
                        data = "\n".join(line[5:].lstrip() for line in frame.splitlines() if line.startswith("data:"))
                        if not data:
                            continue
                        try:
                            note = json.loads(data)
                        except json.JSONDecodeError:
                            continue
                        params = note.get("params") if isinstance(note, dict) else None
                        if isinstance(params, dict) and isinstance(params.get("seq"), (int, float)):
                            self._dispatch(params)
        except Exception:
            return

    def run_turn(self, conversation_id: str, text: str, timeout: Optional[float] = None, **extra: Any) -> Optional[Dict[str, Any]]:
        waiter: Dict[str, Any] = {"event": threading.Event(), "outcome": None}
        with self._lock:
            self._turn_waiters[conversation_id] = waiter
        stop = threading.Event()
        thread = threading.Thread(target=self._watch_until, args=(conversation_id, stop), daemon=True)
        thread.start()
        try:
            try:
                self.turn_start(conversation_id, text, **extra)
            except AgentSessionError as error:
                if error.code == -32011:
                    self.turn_steer(conversation_id, text)
                else:
                    raise
            waiter["event"].wait(timeout if timeout is not None else self.timeout * 20)
            return waiter["outcome"]
        finally:
            stop.set()
            with self._lock:
                self._turn_waiters.pop(conversation_id, None)