"""P7 Python SDK client（仅使用标准库）。"""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, Optional


class AgentOSError(Exception):
    def __init__(self, message: str, status: int, payload: Any):
        super().__init__(message)
        self.status = status
        self.payload = payload


class AgentOSClient:
    def __init__(
        self,
        base_url: Optional[str] = None,
        api_key: Optional[str] = None,
        workspace_id: Optional[str] = None,
    ):
        self.base_url = (base_url or os.getenv("AGENTOS_BASE_URL") or "http://127.0.0.1:3000").rstrip("/")
        self.api_key = api_key or os.getenv("AGENTOS_API_KEY") or ""
        self.workspace_id = workspace_id or os.getenv("AGENTOS_WORKSPACE_ID") or ""

    def _request(self, path: str, method: str = "GET", body: Optional[Dict[str, Any]] = None) -> Any:
        url = f"{self.base_url}{path}"
        if self.workspace_id:
            separator = "&" if "?" in url else "?"
            url = f"{url}{separator}workspaceId={urllib.parse.quote(self.workspace_id)}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"content-type": "application/json"}
        if self.api_key:
            headers["authorization"] = f"Bearer {self.api_key}"
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.loads(response.read().decode("utf-8") or "{}")
        except urllib.error.HTTPError as error:
            payload = {}
            try:
                payload = json.loads(error.read().decode("utf-8") or "{}")
            except json.JSONDecodeError:
                pass
            raise AgentOSError(payload.get("error", f"HTTP {error.code}"), error.code, payload) from error

    def get_protocols(self) -> Dict[str, Any]:
        return self._request("/api/v2/protocols")

    def validate(self, manifest: Dict[str, Any]) -> Dict[str, Any]:
        return self._request(
            "/api/v2/developer/validate",
            "POST",
            {"workspaceId": self.workspace_id, "manifest": manifest},
        )

    def publish(
        self,
        manifest: Dict[str, Any],
        signature: Optional[str] = None,
        publisher_key_id: Optional[str] = None,
        changelog: str = "",
        tags: Optional[list[str]] = None,
    ) -> Dict[str, Any]:
        return self._request(
            "/api/v2/developer/publish",
            "POST",
            {
                "workspaceId": self.workspace_id,
                "manifest": manifest,
                **({"signature": signature} if signature else {}),
                **({"publisherKeyId": publisher_key_id} if publisher_key_id else {}),
                "changelog": changelog,
                "tags": tags or [],
            },
        )

    def list_marketplace(self, query: str = "") -> Dict[str, Any]:
        query_string = f"?query={urllib.parse.quote(query)}" if query else ""
        return self._request(f"/api/v2/marketplace{query_string}")

    def install(self, package_key: str, version: Optional[str] = None) -> Dict[str, Any]:
        return self._request(
            f"/api/v2/marketplace/{urllib.parse.quote(package_key)}/install",
            "POST",
            {"workspaceId": self.workspace_id, "version": version},
        )

    def review(self, package_key: str, rating: int, comment: str) -> Dict[str, Any]:
        return self._request(
            f"/api/v2/marketplace/{urllib.parse.quote(package_key)}/review",
            "POST",
            {"rating": rating, "comment": comment},
        )

    def rollback(self, package_key: str, target_version: Optional[str] = None) -> Dict[str, Any]:
        return self._request(
            f"/api/v2/marketplace/{urllib.parse.quote(package_key)}/rollback",
            "POST",
            {"workspaceId": self.workspace_id, "targetVersion": target_version},
        )

    def create_hybrid_endpoint(
        self,
        name: str,
        url: str,
        kind: str = "tool",
        local_fallback: str = "echo",
        local_first: bool = True,
        critical: bool = False,
    ) -> Dict[str, Any]:
        return self._request(
            "/api/v2/hybrid/endpoints",
            "POST",
            {
                "workspaceId": self.workspace_id,
                "name": name,
                "url": url,
                "kind": kind,
                "localFallback": local_fallback,
                "localFirst": local_first,
                "critical": critical,
            },
        )

    def invoke_hybrid(
        self,
        endpoint_id: str,
        payload: Dict[str, Any],
        mode: str = "local-first",
    ) -> Dict[str, Any]:
        return self._request(
            "/api/v2/hybrid/invoke",
            "POST",
            {
                "workspaceId": self.workspace_id,
                "endpointId": endpoint_id,
                "input": payload,
                "mode": mode,
            },
        )

    def migrate(self, manifest: Dict[str, Any]) -> Dict[str, Any]:
        return self._request("/api/v2/compat/migrate", "POST", {"manifest": manifest})
