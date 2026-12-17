"""python -m hwseg.train CONFIG.yaml [key.sub=value ...] [--print-config] [--run-dir]

Exit codes: 0 done (or already done), 3 stopped after a checkpoint (requeue me), anything else is an error."""
from __future__ import annotations

import argparse
import sys

from . import config as C


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m hwseg.train", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("config")
    ap.add_argument("overrides", nargs="*", help="key.sub=value (value parsed as YAML)")
    ap.add_argument("--print-config", action="store_true", help="print the resolved config and its hash, then exit")
    ap.add_argument("--run-dir", action="store_true", help="print the run directory, then exit")
    a = ap.parse_intermixed_args(argv)            # options after the overrides: parse_args refuses them on Python 3.11
    cfg = C.load_config(a.config, a.overrides)
    if a.run_dir:
        print(C.run_dir(cfg))
        return 0
    if a.print_config:
        import yaml
        print(yaml.safe_dump(cfg, sort_keys=False), end="")
        print(f"# config_hash: {C.config_hash(cfg)}")
        return 0
    from .loop import train
    return train(cfg)


if __name__ == "__main__":
    sys.exit(main())
