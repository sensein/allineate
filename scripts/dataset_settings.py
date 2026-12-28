"""The settings file of a dataset: what its scripts must know and cannot measure (settings/README.md, issue #632)."""
import json


def load(path, section, required):
    """The part of the settings file for one step. Stops and names every value that is missing.

    `required`: names in the section; a dot goes one level down. A value that nobody knows is null, which is not the same as missing."""
    with open(path) as f:
        whole = json.load(f)
    missing = [k for k in ("v", "dataset", "subject") if not whole.get(k)]
    for name in required:
        at = whole.get(section)
        for k in name.split("."):
            if not isinstance(at, dict) or k not in at or at[k] == "":
                missing.append(f"{section}.{name}")
                break
            at = at[k]
    if missing:
        raise SystemExit(f"{path} does not say: {', '.join(missing)}. See settings/README.md. Nothing was written.")
    if whole["v"] != 1:
        raise SystemExit(f"{path}: version {whole['v']}, this script knows version 1")
    return whole[section]
