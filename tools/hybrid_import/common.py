import hashlib, json, os, re, sys, urllib.request
from dataclasses import dataclass, field

CHUNK = 80  # Worker accepts ≤ 90 records per request (D1 parameter + subrequest limits)
MAX_FILE_BYTES = 25 * 1024 * 1024


def file_sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def check_file(path: str, exts: tuple[str, ...]) -> None:
    if not path.lower().endswith(exts):
        raise SystemExit(f"Refusing {path}: expected {', '.join(exts)}")
    if os.path.getsize(path) > MAX_FILE_BYTES:
        raise SystemExit(f"Refusing {path}: larger than 25 MB")


_num = re.compile(r"^-?\d+(\.\d+)?$")
_comma_dec = re.compile(r"^-?\d+,\d+$")


def parse_number(v):
    """Returns (value, issue_kind, proposed). Missing markers ('-', '', None) are None, never 0."""
    if v is None or isinstance(v, bool):
        return None, None, None
    if isinstance(v, (int, float)):
        return float(v), None, None
    s = str(v).strip()
    if s in ("", "-", "–", "—", "n/a", "N/A"):
        return None, None, None
    if re.match(r"^-?\d{1,3}(,\d{3})+(\.\d+)?$", s):
        return float(s.replace(",", "")), None, None          # thousands separator: 2,450
    if _comma_dec.match(s):
        return None, "non_numeric", s.replace(",", ".")       # comma decimal: '64,3' -> propose 64.3
    if _num.match(s):
        return float(s), None, None
    return None, "non_numeric", None


@dataclass
class Batch:
    source: str
    file_name: str
    file_sha256: str
    records: list = field(default_factory=list)
    issues: list = field(default_factory=list)

    def add(self, rec: dict):
        self.records.append({k: v for k, v in rec.items() if v is not None})

    def issue(self, **kw):
        self.issues.append({k: v for k, v in kw.items() if v is not None})

    def chunks(self):
        def key(r):
            return r.get("local_date") or r.get("effective_from") or r.get("start_date") or "9999"
        recs = sorted(self.records, key=key)
        groups = [recs[i:i + CHUNK] for i in range(0, len(recs), CHUNK)] or [[]]
        his = [max(key(r) for r in g) if g else "9999" for g in groups]
        assigned = [[] for _ in groups]
        for x in self.issues:   # each issue travels with the first chunk that reaches its date (undated -> last chunk)
            d = x.get("local_date")
            idx = next((i for i, h in enumerate(his) if d is not None and d <= h), len(groups) - 1)
            assigned[idx].append(x)
        out = []
        for i, g in enumerate(groups):
            out.append({"source": self.source, "job": {"file_name": self.file_name, "file_sha256": self.file_sha256, "chunk": i, "of": len(groups)},
                        "records": g, "issues": assigned[i]})
        return out

    def summary(self) -> dict:
        by = {}
        for r in self.records:
            by[r["type"]] = by.get(r["type"], 0) + 1
        iss = {}
        for x in self.issues:
            iss[x["issue"]] = iss.get(x["issue"], 0) + 1
        return {"source": self.source, "file": self.file_name, "sha256": self.file_sha256, "records": len(self.records), "by_type": by,
                "issues": len(self.issues), "issues_by_kind": iss, "chunks": len(self.chunks())}


def post(batch: Batch, url: str, token: str):
    if not (url.startswith("https://") or url.startswith("http://localhost") or url.startswith("http://127.0.0.1")):
        raise SystemExit("Refusing to send health data over plain HTTP to a non-local host.")
    totals = {"inserted": 0, "updated": 0, "unchanged": 0, "conflicts": 0, "issues": 0}
    for ch in batch.chunks():
        req = urllib.request.Request(url.rstrip("/") + "/ingest/batch", data=json.dumps(ch).encode(), method="POST",
                                     headers={"Content-Type": "application/json", "Authorization": "Bearer " + token,
                                              "User-Agent": "hybrid-import/0.2"})  # Cloudflare blocks the default Python-urllib agent (error 1010)
        with urllib.request.urlopen(req, timeout=60) as r:
            res = json.load(r)
        if res.get("duplicate_file"):
            print("This exact file was already imported; nothing to do.", file=sys.stderr)
            return {**totals, "duplicate_file": True}
        for k in totals:
            totals[k] += res.get(k, 0)
    return totals
