#!/usr/bin/env python3
"""FreeCAD App Bridge 适配器。

由 App Bridge 以 `FreeCADCmd adapter.py` 启动；请求从 XIAOLUO_APP_REQUEST
指向的 JSON 文件读取，结果以一行 JSON 写到 stdout。
每次调用是一个独立进程，模型落在会话目录，靠 .FCStd 保持状态。
"""
from __future__ import annotations

import json
import os
import sys
import traceback
from pathlib import Path

# FreeCADCmd 在 Windows 上可能按控制台代码页输出；固定 UTF-8，宿主按 UTF-8 解析 JSON。
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

ARTIFACTS_DIR = Path(os.environ.get("XIAOLUO_APP_ARTIFACTS") or os.getcwd()).resolve()
MODEL_PATH = ARTIFACTS_DIR / "model.FCStd"


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def read_request() -> dict:
    request_path = os.environ.get("XIAOLUO_APP_REQUEST")
    if request_path and Path(request_path).is_file():
        return json.loads(Path(request_path).read_text(encoding="utf-8"))
    line = sys.stdin.readline()
    if not line.strip():
        raise RuntimeError("没有收到请求")
    return json.loads(line)


def import_freecad():
    try:
        import FreeCAD as App  # type: ignore
        import Part  # type: ignore
        import Import  # type: ignore
        return App, Part, Import
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(
            "当前进程无法导入 FreeCAD Python 模块。请确认适配器由 FreeCADCmd 启动，"
            "并且 FreeCAD 已正确安装。原始错误：" + str(exc)
        ) from exc


def open_document(App):
    if MODEL_PATH.exists():
        App.openDocument(str(MODEL_PATH))
        doc = App.ActiveDocument
        if doc is None:
            raise RuntimeError("FreeCAD 打开模型失败")
        return doc
    return App.newDocument("XiaoLuoModel")


def save_document(doc) -> None:
    doc.recompute()
    doc.saveAs(str(MODEL_PATH))


def tool_status() -> dict:
    App, _, _ = import_freecad()
    version = App.Version()
    if isinstance(version, (list, tuple)):
        version = ".".join(str(item) for item in version[:3])
    return {
        "ok": True,
        "result": "FreeCAD 可用，版本 " + str(version),
        "artifacts": [],
    }


def tool_create_box(args: dict) -> dict:
    App, Part, _ = import_freecad()
    name = str(args.get("name") or "Box").strip() or "Box"
    length = float(args["length"])
    width = float(args["width"])
    height = float(args["height"])
    for value, label in ((length, "length"), (width, "width"), (height, "height")):
        if value <= 0:
            raise ValueError(label + " 必须大于 0")

    doc = open_document(App)
    existing = doc.getObject(name)
    if existing is not None:
        doc.removeObject(name)
    box = doc.addObject("Part::Box", name)
    box.Length = length
    box.Width = width
    box.Height = height
    box.Placement.Base = App.Vector(0, 0, 0)
    save_document(doc)
    return {
        "ok": True,
        "result": "已创建长方体 {0}：{1} × {2} × {3} mm，体积 {4:.2f} mm³".format(
            name, length, width, height, box.Shape.Volume
        ),
        "artifacts": [{"name": "model.FCStd", "path": "model.FCStd", "kind": "model"}],
    }


def tool_list_objects() -> dict:
    App, _, _ = import_freecad()
    doc = open_document(App)
    rows = []
    for obj in doc.Objects:
        if not hasattr(obj, "Shape"):
            continue
        try:
            volume = float(obj.Shape.Volume)
        except Exception:  # noqa: BLE001
            volume = 0.0
        rows.append("{0} | {1} | {2:.2f} mm³".format(obj.Name, obj.TypeId, volume))
    return {
        "ok": True,
        "result": "当前模型对象：\n" + ("\n".join(rows) if rows else "（空）"),
        "artifacts": [{"name": "model.FCStd", "path": "model.FCStd", "kind": "model"}],
    }


def tool_export_model(args: dict) -> dict:
    App, _, Import = import_freecad()
    fmt = str(args.get("format") or "stl").lower()
    if fmt not in {"stl", "step", "obj"}:
        raise ValueError("只支持 stl / step / obj")
    doc = open_document(App)
    objects = [obj for obj in doc.Objects if hasattr(obj, "Shape")]
    if not objects:
        raise RuntimeError("当前模型没有可导出的对象，先 create_box")
    output = ARTIFACTS_DIR / ("model." + fmt)
    if fmt == "stl":
        objects[0].Shape.exportStl(str(output))
    elif fmt == "step":
        Import.export(objects, str(output))
    else:
        Import.export(objects, str(output))
    if not output.exists() or output.stat().st_size == 0:
        raise RuntimeError("导出失败，没有生成文件")
    return {
        "ok": True,
        "result": "已导出 {0}，{1} 字节".format(output.name, output.stat().st_size),
        "artifacts": [{"name": output.name, "path": output.name, "kind": "model"}],
    }


TOOLS = {
    "status": lambda _args: tool_status(),
    "create_box": tool_create_box,
    "list_objects": lambda _args: tool_list_objects(),
    "export_model": tool_export_model,
}


def main() -> int:
    try:
        request = read_request()
        tool = str(request.get("tool") or "")
        args = request.get("args") or {}
        handler = TOOLS.get(tool)
        if handler is None:
            raise RuntimeError("未知工具：" + tool)
        ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
        emit(handler(args))
        return 0
    except Exception as exc:  # noqa: BLE001
        detail = str(exc)
        if os.environ.get("XIAOLUO_APP_DEBUG") == "1":
            detail += "\n" + traceback.format_exc()
        emit({"ok": False, "error": detail, "artifacts": []})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
