"""Usage (run from the repo root; data files live under private/, never on the import path):

  python3 -m tools.hybrid_import workbook  "private/source/PHAMISHED Coaching.xlsx" --dry-run
  python3 -m tools.hybrid_import cronometer private/source/dailysummary.csv --out private/out/cron.json
  python3 -m tools.hybrid_import profile   private/profile.json --post https://hybrid.<you>.workers.dev
  HYBRID_TOKEN=... python3 -m tools.hybrid_import workbook FILE --post URL

--dry-run prints the import summary (records by type, issues by kind) without sending anything.
"""
import argparse, json, os, sys

from . import cronometer, workbook
from .common import Batch, file_sha256


def profile(path: str) -> Batch:
    """Seed file (kept in private/): {"records": [ {type: profile|preference|goal|training_plan|phase|context, ...}, ... ]}."""
    with open(path) as f:
        data = json.load(f)
    b = Batch("profile_seed", os.path.basename(path), file_sha256(path))
    for r in data["records"]:
        b.add(r)
    return b


def main(argv=None):
    ap = argparse.ArgumentParser(prog="hybrid_import")
    ap.add_argument("kind", choices=["workbook", "cronometer", "profile"])
    ap.add_argument("path")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--dry-run", action="store_true")
    g.add_argument("--out", help="write the chunked batches to a JSON file")
    g.add_argument("--post", metavar="URL", help="send to a HYBRID Worker (token from $HYBRID_TOKEN)")
    a = ap.parse_args(argv)

    b = {"workbook": workbook.parse, "cronometer": cronometer.parse, "profile": profile}[a.kind](a.path)
    summary = b.summary()
    if a.dry_run:
        print(json.dumps(summary, indent=2))
        for x in b.issues[:40]:
            print(f"  [{x['issue']}] {x.get('local_date', '')} {x.get('field')} raw={x.get('raw_value')} → {x.get('proposed_value', '—')}  ({x.get('source_ref', '')})")
        if len(b.issues) > 40:
            print(f"  … {len(b.issues) - 40} more")
    elif a.out:
        os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
        with open(a.out, "w") as f:
            json.dump(b.chunks(), f)
        print(json.dumps(summary, indent=2))
    else:
        tok = os.environ.get("HYBRID_TOKEN")
        if not tok:
            sys.exit("Set HYBRID_TOKEN.")
        print(json.dumps({"summary": summary, "result": post_batches(b, a.post, tok)}, indent=2))


def post_batches(b, url, tok):
    from .common import post
    return post(b, url, tok)


if __name__ == "__main__":
    main()
