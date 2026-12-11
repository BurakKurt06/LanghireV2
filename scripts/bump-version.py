"""Raise the app's version everywhere a publish needs it (AGENTS.md: Installer releases).

Usage: python scripts/bump-version.py OLD NEW   (e.g. 1.3.7 1.3.8)
Fails without changing anything if a file doesn't hold the old version where expected.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
old, new = sys.argv[1], sys.argv[2]

# file -> (text to find, how many times it must appear)
TARGETS = {
    "package.json": (f'"version": "{old}"', 1),
    "package-lock.json": (f'"version": "{old}"', 2),   # the top level and the root package entry
    "src-tauri/tauri.conf.json": (f'"version": "{old}"', 1),
    "backend/main.py": (f'version="{old}"', 1),
    "src/main.tsx": (f'release: "langhirev2@{old}"', 1),
}
EXTRA = {"backend/main.py": (f'"version": "{old}"', 1)}

changes = {}
for rel, (needle, count) in TARGETS.items():
    path = ROOT / rel
    text = path.read_bytes().decode("utf-8")
    found = text.count(needle)
    if rel == "package-lock.json":
        # Only the first two occurrences belong to this package; dependencies may share the number.
        if found < count:
            sys.exit(f"{rel}: expected {count}x {needle!r}, found {found}")
        updated = text.replace(needle, needle.replace(old, new), count)
    else:
        if found != count:
            sys.exit(f"{rel}: expected {count}x {needle!r}, found {found}")
        updated = text.replace(needle, needle.replace(old, new))
    if rel in EXTRA:
        extra, n = EXTRA[rel]
        if updated.count(extra) != n:
            sys.exit(f"{rel}: expected {n}x {extra!r}, found {updated.count(extra)}")
        updated = updated.replace(extra, extra.replace(old, new))
    changes[path] = updated

for path, updated in changes.items():
    path.write_bytes(updated.encode("utf-8"))
    print(f"{path.relative_to(ROOT)}: {old} -> {new}")
