"""P7 公共协议常量与组件定义器。"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

PROTOCOL_VERSION = "1.0.0"
PACKAGE_SCHEMA_VERSION = "2.0"

PROTOCOL_SLUGS = [
    "agent",
    "app",
    "skill",
    "plugin",
    "tool",
    "workflow",
    "event",
    "permission",
    "data",
    "capability",
]

_ID_PATTERN = re.compile(r"^[a-z0-9]+(?:[._-][a-z0-9]+){1,}$")
_SEMVER_PATTERN = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$")


def _assert_base(item: Dict[str, Any]) -> None:
    if not _ID_PATTERN.match(str(item.get("id", ""))):
        raise ValueError("id 必须是稳定命名空间，例如 dev.skill.example")
    if not _SEMVER_PATTERN.match(str(item.get("version", "1.0.0"))):
        raise ValueError("version 必须是 SemVer")
    if not str(item.get("name", "")).strip():
        raise ValueError("name 不能为空")


def _base(
    item: Dict[str, Any],
    package_type: str,
    runtime: Optional[Dict[str, Any]] = None,
    permissions: Optional[List[str]] = None,
) -> Dict[str, Any]:
    _assert_base(item)
    result: Dict[str, Any] = {
        "schemaVersion": PACKAGE_SCHEMA_VERSION,
        "protocolVersion": PROTOCOL_VERSION,
        "id": item["id"],
        "name": item["name"],
        "version": item.get("version", "1.0.0"),
        "description": item.get("description", ""),
        "type": package_type,
        "access": {"scope": item.get("access", "marketplace")},
        "runtime": runtime or {"type": "declarative"},
        "permissions": permissions or item.get("permissions", []),
        "contributes": {},
    }
    if item.get("dependencies"):
        result["dependencies"] = {"packages": item["dependencies"]}
    return result


def _contribution(item: Dict[str, Any], fallback_id: str) -> Dict[str, Any]:
    return {
        "id": item.get("id") or fallback_id,
        "title": item.get("title") or item.get("name") or fallback_id,
        "description": item.get("description", ""),
        "modality": item.get("modality", "text"),
        "inputSchema": item.get("inputSchema", {"type": "object"}),
        "outputSchema": item.get("outputSchema", {"type": "object"}),
    }


def define_skill(
    item: Dict[str, Any],
    instructions: str,
    input_schema: Optional[Dict[str, Any]] = None,
    output_schema: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    manifest = _base(
        item,
        "skill",
        {"type": "declarative"},
        item.get("permissions") or ["models:list", "models:invoke"],
    )
    contribution = _contribution(
        {
            **item,
            "inputSchema": input_schema or {"type": "object"},
            "outputSchema": output_schema or {"type": "object"},
        },
        f"{item['id']}.main",
    )
    contribution["x-xiaoluo-instructions"] = instructions
    manifest["contributes"] = {"skills": [contribution]}
    return manifest


def define_agent(
    item: Dict[str, Any],
    instructions: str,
    capabilities: Optional[List[str]] = None,
) -> Dict[str, Any]:
    manifest = _base(
        item,
        "agent",
        {"type": "declarative"},
        item.get("permissions") or ["models:list", "models:invoke"],
    )
    manifest["agent"] = {
        "instructions": instructions,
        "memoryScope": item.get("memoryScope", "project"),
        "maxSteps": item.get("maxSteps", 8),
        "evaluator": {"mode": "text", "criteria": "按验收条件产出可复核结果"},
    }
    contribution = _contribution(item, f"{item['id']}.main")
    if capabilities:
        contribution["x-xiaoluo-capabilities"] = capabilities
    manifest["contributes"] = {"agents": [contribution]}
    return manifest


def define_plugin(
    item: Dict[str, Any],
    nodes: List[Dict[str, Any]],
    runtime: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    manifest = _base(item, "plugin", runtime or {"type": "declarative"})
    manifest["contributes"] = {
        "nodes": [_contribution(node, f"{item['id']}.node{index + 1}") for index, node in enumerate(nodes)]
    }
    return manifest


def define_app(item: Dict[str, Any], app: Dict[str, Any]) -> Dict[str, Any]:
    manifest = _base(item, "plugin", {"type": "declarative"})
    manifest["app"] = app
    manifest["contributes"] = {
        "nodes": [
            _contribution(
                {
                    "id": f"{item['id']}.app",
                    "title": item["name"],
                    "description": item.get("description", ""),
                },
                f"{item['id']}.app",
            )
        ]
    }
    return manifest


def define_workflow(
    item: Dict[str, Any],
    steps: List[Dict[str, Any]],
    checkpoint: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if len(steps) < 2:
        raise ValueError("Workflow 至少需要两个步骤")
    manifest = _base(item, "workflow", {"type": "declarative"})
    contribution = _contribution(item, f"{item['id']}.main")
    contribution["x-xiaoluo-workflow"] = {
        "steps": steps,
        "checkpoint": checkpoint
        or {"enabled": True, "everyStep": True, "store": "run"},
        "gates": ["all-steps-succeeded"],
    }
    manifest["contributes"] = {"workflows": [contribution]}
    return manifest


def define_tool(
    tool_id: str,
    name: str,
    description: str,
    input_schema: Dict[str, Any],
    output_schema: Dict[str, Any],
    mode: str = "declarative",
    handler: Optional[str] = None,
) -> Dict[str, Any]:
    if not tool_id or not name:
        raise ValueError("Tool 需要 id 与 name")
    return {
        "id": tool_id,
        "name": name,
        "description": description,
        "inputSchema": input_schema,
        "outputSchema": output_schema,
        "execution": {
            "mode": mode,
            **({"handler": handler} if handler else {}),
        },
        "permissions": [],
    }
