"""P7 Python SDK 快速开始。"""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agentos import PROTOCOL_VERSION, AgentOSClient, define_skill, test_manifest

skill = define_skill(
    {
        "id": "dev.skill.p7-python",
        "name": "P7 Python Skill",
        "version": "1.0.0",
        "description": "验证 Python SDK 定义与协议读取。",
    },
    "读取输入，输出一句摘要。",
    {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]},
    {"type": "object", "properties": {"summary": {"type": "string"}}, "required": ["summary"]},
)

result = test_manifest(skill)
print(
    json.dumps(
        {
            "protocolVersion": PROTOCOL_VERSION,
            "manifest": skill["id"],
            "localTest": {"passed": result.passed, "issues": result.issues},
        },
        ensure_ascii=False,
        indent=2,
    )
)

if os.getenv("AGENTOS_API_KEY"):
    client = AgentOSClient()
    protocols = client.get_protocols()
    validation = client.validate(skill)
    print(
        json.dumps(
            {
                "protocolCount": len(protocols.get("protocols", [])),
                "validationOk": validation.get("ok"),
            },
            ensure_ascii=False,
            indent=2,
        )
    )
