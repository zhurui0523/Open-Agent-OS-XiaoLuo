"""P7 SDK 本地测试工具。"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Dict, List

_ID_PATTERN = re.compile(r"^[a-z0-9]+(?:[._-][a-z0-9]+){1,}$")
_SEMVER_PATTERN = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$")


@dataclass
class ManifestTestResult:
    passed: bool
    issues: List[str] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)


def test_manifest(manifest: Dict[str, Any]) -> ManifestTestResult:
    issues: List[str] = []
    warnings: List[str] = []
    if manifest.get("schemaVersion") != "2.0":
        warnings.append("非 Package 2.0，发布前需要迁移")
    if not _ID_PATTERN.match(str(manifest.get("id", ""))):
        issues.append("id 格式无效")
    if not _SEMVER_PATTERN.match(str(manifest.get("version", ""))):
        issues.append("version 不是 SemVer")
    if not str(manifest.get("name", "")).strip():
        issues.append("name 为空")
    contributes = manifest.get("contributes") or {}
    capability_count = sum(
        len(contributes.get(key) or [])
        for key in ("skills", "agents", "workflows", "nodes")
    )
    if capability_count == 0:
        issues.append("至少需要一个能力贡献")
    permissions = manifest.get("permissions") or []
    if not isinstance(permissions, list):
        issues.append("permissions 必须是数组")
    return ManifestTestResult(
        passed=not issues,
        issues=issues,
        warnings=warnings,
    )
