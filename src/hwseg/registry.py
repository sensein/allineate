"""Model registry (demo/models/registry.json): loader, validator and menu selection.

The validator implements the subset of JSON Schema that registry.schema.json uses (same subset as demo/registry.js), so the
package needs no jsonschema dependency. Menu rule (issue #6): stable models are listed, experimental ones only when the
person opts in, retired ones never."""
from __future__ import annotations

import hashlib
import json
import math
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MODELS_DIR = ROOT / "demo" / "models"
STATUSES = ("stable", "experimental", "retired")


def _type_ok(t, v):
    if t == "integer":   # as in JS (Number.isInteger): 1.0 is an integer
        return (isinstance(v, int) and not isinstance(v, bool)) or (isinstance(v, float) and v.is_integer())
    if t == "number":
        return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
    if t == "array":
        return isinstance(v, list)
    if t == "object":
        return isinstance(v, dict)
    if t == "string":
        return isinstance(v, str)
    if t == "boolean":
        return isinstance(v, bool)
    if t == "null":
        return v is None
    raise ValueError(f"unsupported type {t}")


def validate(schema: dict, value, root: dict | None = None, path: str = "$") -> list[str]:
    """Errors of `value` against `schema` (JSON Schema subset: type, enum, required, properties, additionalProperties false,
    items, minItems, maxItems, minLength, pattern, minimum, maximum, $ref)."""
    root = root if root is not None else schema
    if "$ref" in schema:
        s = root
        for k in schema["$ref"].lstrip("#/").split("/"):
            s = s[k]
        return validate(s, value, root, path)
    if "type" in schema and not _type_ok(schema["type"], value):
        return [f"{path}: expected {schema['type']}"]
    errs = []
    if "enum" in schema and not any(e == value and isinstance(e, bool) == isinstance(value, bool) for e in schema["enum"]):   # 1 == 1.0, as in JS
        errs.append(f"{path}: {json.dumps(value)} not in {json.dumps(schema['enum'])}")
    if isinstance(value, str):
        if "minLength" in schema and len(value) < schema["minLength"]:
            errs.append(f"{path}: shorter than {schema['minLength']}")
        if "pattern" in schema and not re.search(schema["pattern"], value):
            errs.append(f"{path}: does not match {schema['pattern']}")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errs.append(f"{path}: below {schema['minimum']}")
        if "maximum" in schema and value > schema["maximum"]:
            errs.append(f"{path}: above {schema['maximum']}")
    if isinstance(value, list):
        if "minItems" in schema and len(value) < schema["minItems"]:
            errs.append(f"{path}: fewer than {schema['minItems']} items")
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            errs.append(f"{path}: more than {schema['maxItems']} items")
        if "items" in schema:
            for i, v in enumerate(value):
                errs += validate(schema["items"], v, root, f"{path}[{i}]")
    if isinstance(value, dict):
        errs += [f"{path}: missing {k}" for k in schema.get("required", []) if k not in value]
        props = schema.get("properties", {})
        for k, v in value.items():
            if k in props:
                errs += validate(props[k], v, root, f"{path}.{k}")
            elif schema.get("additionalProperties") is False:
                errs.append(f"{path}: unexpected property {k}")
    return errs


def check_registry(reg: dict, schema: dict | None = None, check_files: bool = False) -> list[str]:
    """Schema errors plus the rules the schema cannot express (mirrors checkRegistry in demo/registry.js). With
    check_files, local weight files must exist and match their sha256."""
    errs = validate(schema, reg) if schema else []
    if errs:
        return errs
    ids = [m["id"] for m in reg["models"]]
    errs += [f"{i}: duplicate id" for i in sorted({i for i in ids if ids.count(i) > 1})]
    for m in reg["models"]:
        errs += [f"{m['id']}: unknown component {c}" for c in m.get("components", []) if c not in ids]
        if m["backend"] == "composite" and not m.get("components"):
            errs.append(f"{m['id']}: composite without components")
        if m["backend"] in ("webgpu-program", "webgpu-hier", "onnx", "onnxruntime-web") and not m["files"]:
            errs.append(f"{m['id']}: {m['backend']} needs files")
        if (m["backend"] == "onnx") != bool(m.get("onnx")):
            errs.append(f"{m['id']}: an onnx block goes with backend onnx, and only with it")
        for f in m["files"]:
            if sum(bool(f.get(k)) for k in ("path", "url", "name")) != 1:   # an empty string counts as missing, as in JS
                errs.append(f"{m['id']}: each file needs exactly one of path / url / name")
            elif check_files and f.get("path"):
                p = MODELS_DIR.parent / f["path"]
                if not p.exists():
                    errs.append(f"{m['id']}: missing file {f['path']}")
                elif hashlib.sha256(p.read_bytes()).hexdigest() != f["sha256"]:
                    errs.append(f"{m['id']}: sha256 mismatch for {f['path']}")
        if m["role"] == "menu" and m["status"] != "retired" and "menu" not in m:
            errs.append(f"{m['id']}: listed models need a menu block")
        if m["status"] == "stable" and not (m.get("gate_report") and m.get("card")):
            errs.append(f"{m['id']}: stable models need a card and a gate report")
        z = m.get("zoom_um_per_px")
        if z and z[0] > z[1]:
            errs.append(f"{m['id']}: zoom range reversed")
        if m["input"]["spacing_um"][0] > m["input"]["spacing_um"][1]:
            errs.append(f"{m['id']}: spacing range reversed")
    return errs


def load_registry(models_dir: Path | str = MODELS_DIR, check_files: bool = True) -> dict:
    d = Path(models_dir)
    reg = json.loads((d / "registry.json").read_text())
    schema = json.loads((d / "registry.schema.json").read_text())
    errs = check_registry(reg, schema, check_files=check_files)
    if errs:
        raise ValueError("model registry is invalid: " + "; ".join(errs[:5]))
    return reg


def menu_entries(reg: dict, experimental: bool = False) -> list[dict]:
    """Same selection and order as menuEntries in demo/registry.js."""
    ok = ("stable", "experimental") if experimental else ("stable",)
    return [{"key": m["id"], "status": m["status"], "stains": m["input"]["stains"]} for m in reg["models"] if m["role"] == "menu" and m["status"] in ok]


def get(reg: dict, model_id: str) -> dict:
    for m in reg["models"]:
        if m["id"] == model_id:
            return m
    raise KeyError(model_id)
