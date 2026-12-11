"""Read-only: what Start would ask before a run of the Ready jobs, from the user's real jobs.json.

Writes nothing and makes no request. Questions from earlier runs (Q&A page) aren't included (no store).
Usage: .venv/Scripts/python -B scripts/check-start-questions.py
"""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
from core import run_checks  # noqa: E402

jobs = json.loads((Path(os.environ["APPDATA"]) / "langhirev2" / "jobs.json").read_text(encoding="utf-8"))
if isinstance(jobs, list):
    jobs = {j["url"]: j for j in jobs}
queued = [dict(j, url=u) for u, j in jobs.items() if j.get("status") == "pending"]
asked = run_checks.start_questions(queued, jobs, None, {})
print(f"ready jobs: {len(queued)}; questions Start would ask from waiting jobs: {len(asked)}")
for a in asked:
    print(f"  {a['jobs']:4}  {a['question'][:70]}")
