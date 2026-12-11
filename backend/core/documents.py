"""The resume and Other documents: what they may be, and the app's own copy of each.

The user picks a file anywhere on the PC. The app checks that it really is what its name says
(a renamed program, or the wrong file, is refused) and keeps a copy in <data dir>/documents, so
applications still work after the original is moved or deleted. Before each use the copy is
refreshed when the original changed. Uploads keep the original file name.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import shutil
import zipfile
from pathlib import Path

try:
    from core.config import get_data_dir
except ImportError:  # pragma: no cover
    from backend.core.config import get_data_dir

MAX_BYTES = 10 * 1024 * 1024
RESUME_KINDS = (".pdf",)
DOCUMENT_KINDS = (".pdf", ".doc", ".docx", ".txt", ".jpg", ".jpeg", ".png")
_SOURCE = "source.json"
_log = logging.getLogger("documents")


def folder() -> Path:
    return get_data_dir() / "documents"


def _looks_like(suffix: str, path: Path) -> bool:
    """The file's bytes match its extension."""
    with path.open("rb") as f:
        head = f.read(8192)
    if suffix == ".pdf":
        return head.startswith(b"%PDF-")
    if suffix == ".png":
        return head.startswith(b"\x89PNG\r\n\x1a\n")
    if suffix in (".jpg", ".jpeg"):
        return head.startswith(b"\xff\xd8\xff")
    if suffix == ".doc":
        return head.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")
    if suffix == ".docx":
        if not head.startswith(b"PK\x03\x04"):
            return False
        try:  # only the archive's table of contents is read, nothing is unpacked
            with zipfile.ZipFile(path) as archive:
                names = set(archive.namelist())
        except (zipfile.BadZipFile, OSError, ValueError):
            return False
        return "[Content_Types].xml" in names and "word/document.xml" in names
    if suffix == ".txt":
        data = path.read_bytes()
        if b"\x00" in data and not data.startswith((b"\xff\xfe", b"\xfe\xff")):
            return False
        for encoding in ("utf-8-sig", "utf-16", "cp1252"):
            try:
                data.decode(encoding)
                return True
            except UnicodeDecodeError:
                continue
        return False
    return False


def problem(path: str, kinds: tuple[str, ...] = DOCUMENT_KINDS) -> str:
    """Why `path` can't be used as a resume/document ("" when it can)."""
    p = Path(path or "")
    name = p.name or str(path)
    if not str(path or "").strip():
        return "no file chosen"
    if not p.is_file():
        return f"{name} wasn't found"
    suffix = p.suffix.lower()
    if suffix not in kinds:
        allowed = ", ".join(k.lstrip(".").upper() for k in kinds if k != ".jpeg")
        return f"{name} isn't an allowed file type ({allowed})"
    try:
        size = p.stat().st_size
        if size == 0:
            return f"{name} is empty"
        if size > MAX_BYTES:
            return f"{name} is larger than {MAX_BYTES // (1024 * 1024)} MB"
        if not _looks_like(suffix, p):
            return f"{name} isn't really a {suffix.lstrip('.').upper()} file"
    except OSError as e:
        return f"{name} can't be read ({e.strerror or e})"
    return ""


MAX_PDF_PAGES = 10


def pdf_text(path: str, limit: int | None = None, max_pages: int = MAX_PDF_PAGES) -> str:
    """Text of a PDF's first pages ("" for a missing or oversized file).

    Stops after `max_pages` pages, or once about `limit` characters are in hand, so a huge or
    crafted PDF can't make every run, cover letter and tailoring slow.
    """
    p = Path(path or "")
    if not p.is_file() or p.stat().st_size > MAX_BYTES:
        return ""
    import fitz  # pymupdf
    parts, total = [], 0
    with fitz.open(str(p)) as doc:
        for number, page in enumerate(doc):
            if number >= max_pages:
                break
            text = page.get_text()
            parts.append(text)
            total += len(text)
            if limit is not None and total >= limit * 2:   # whitespace is squeezed afterwards
                break
    return "\n".join(parts)


def _key(original: str) -> str:
    resolved = os.path.normcase(str(Path(original).resolve()))
    return hashlib.sha256(resolved.encode("utf-8")).hexdigest()[:20]


def _copy_dir(original: str) -> Path:
    return folder() / _key(original)


def _signature(path: Path) -> dict:
    st = path.stat()
    return {"size": st.st_size, "mtime_ns": st.st_mtime_ns}


def _existing_copy(directory: Path) -> Path | None:
    try:
        meta = json.loads((directory / _SOURCE).read_text(encoding="utf-8"))
        copy = directory / meta["name"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return copy if copy.is_file() else None


def refresh(original: str, kinds: tuple[str, ...] = DOCUMENT_KINDS) -> Path | None:
    """The app's copy of `original` to use now, or None when there is no usable file.

    A changed original is copied again (after the same checks); one that is gone, or no longer
    passes the checks, leaves the last good copy in use.
    """
    if not str(original or "").strip():
        return None
    directory = _copy_dir(original)
    copy = _existing_copy(directory)
    source = Path(original)
    if not source.is_file():
        return copy
    try:
        signature = _signature(source)
        meta = json.loads((directory / _SOURCE).read_text(encoding="utf-8")) if copy else {}
    except (OSError, ValueError):
        meta = {}
    if copy and meta.get("size") == signature["size"] and meta.get("mtime_ns") == signature["mtime_ns"] \
            and copy.name == source.name:
        return copy
    why = problem(original, kinds)
    if why:
        _log.warning(f"Not copying a document: {why}")
        return copy
    try:
        directory.mkdir(parents=True, exist_ok=True)
        target = directory / source.name
        partial = directory / (source.name + ".partial")
        shutil.copyfile(source, partial)
        os.replace(partial, target)
        if copy and copy != target:
            copy.unlink(missing_ok=True)
        (directory / _SOURCE).write_text(json.dumps(
            {"original": str(source.resolve()), "name": source.name, **signature}), encoding="utf-8")
        return target
    except OSError as e:
        _log.warning(f"Couldn't copy {source.name} into the app: {e}")
        return copy


def resume_file(settings: dict) -> str:
    """The resume file to read and upload ("" when there is none)."""
    copy = refresh(str(settings.get("resume_path") or "").strip(), RESUME_KINDS)
    return str(copy) if copy else ""


def document_files(settings: dict) -> list[dict]:
    """Other documents as [{"label", "path"}], each path the app's checked copy."""
    out = []
    for entry in settings.get("other_documents") or []:
        if not isinstance(entry, dict) or not str(entry.get("path") or "").strip():
            continue
        copy = refresh(str(entry["path"]).strip(), DOCUMENT_KINDS)
        if copy:
            out.append({"label": str(entry.get("label") or ""), "path": str(copy)})
    return out


def settings_problem(incoming: dict, stored: dict) -> str:
    """Why the resume/documents in a settings update can't be saved ("" when they can).

    Only a new or changed path is checked: a file saved earlier and since moved keeps its copy
    and doesn't block saving other settings.
    """
    if "resume_path" in incoming:
        path = str(incoming.get("resume_path") or "").strip()
        if path and path != str(stored.get("resume_path") or "").strip():
            why = problem(path, RESUME_KINDS)
            if why:
                return f"Resume: {why}."
    if "other_documents" in incoming:
        known = {str(d.get("path") or "").strip() for d in stored.get("other_documents") or [] if isinstance(d, dict)}
        for entry in incoming.get("other_documents") or []:
            if not isinstance(entry, dict) or not all(isinstance(entry.get(k, ""), str) for k in ("label", "path")):
                return "Each other document needs a label and a file path (text)."
            path = entry.get("path", "").strip()
            if path and path not in known:
                why = problem(path, DOCUMENT_KINDS)
                if why:
                    return f"{entry.get('label') or 'Document'}: {why}."
    return ""


def sync(settings: dict) -> None:
    """Copy what the settings name now, and delete copies nothing names any more."""
    keep = set()
    resume = str(settings.get("resume_path") or "").strip()
    if resume:
        refresh(resume, RESUME_KINDS)
        keep.add(_key(resume))
    for entry in settings.get("other_documents") or []:
        path = str(entry.get("path") or "").strip() if isinstance(entry, dict) else ""
        if path:
            refresh(path, DOCUMENT_KINDS)
            keep.add(_key(path))
    root = folder()
    if not root.is_dir():
        return
    for child in root.iterdir():
        if child.is_dir() and child.name not in keep:
            shutil.rmtree(child, ignore_errors=True)
