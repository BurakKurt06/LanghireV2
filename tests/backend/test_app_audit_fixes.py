"""Fixes from the 79-check app audit (APP-AUDIT-RESULTS.md), each with the case that failed before.

All data is made up and lives in the per-test data folder; no network, no real accounts.
"""
import asyncio
import json
import os
import re
import time
import zipfile
from pathlib import Path
from types import SimpleNamespace

os.environ.setdefault("JOB_APPLICANT_TOKEN", "test-token-deadbeef")

import pytest
from fastapi.testclient import TestClient

import main  # noqa: E402

AUTH = {"Authorization": f"Bearer {main._API_TOKEN}"}
ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(autouse=True)
def _isolate_state(data_dir, monkeypatch):
    import core.shared_config as shared_config
    import memory.metrics as mem_metrics
    import memory.store as mem_store
    monkeypatch.setattr(shared_config, "DATA_DIR", data_dir)
    monkeypatch.setattr(shared_config, "JOBS_FILE", data_dir / "jobs.json")
    monkeypatch.setattr(shared_config, "JOBS_LOCK", data_dir / "jobs.json.lock")
    db = data_dir / "memory_store.db"
    monkeypatch.setattr(mem_store, "DB_PATH", db)
    monkeypatch.setattr(mem_metrics, "DB_PATH", db)
    monkeypatch.setattr(main, "_get_memory_store", lambda: mem_store.MemoryStore(db))
    monkeypatch.setattr(main, "_get_metrics_store", lambda: mem_metrics.MetricsStore(db))


@pytest.fixture
def api(data_dir):
    client = TestClient(main.app, base_url="http://127.0.0.1")
    client.headers.update(AUTH)
    return client


# ── Files: real types only, and the app's own copies (S1-02, S1-04 copies, S1-05) ──────────────
def pdf_file(path: Path, text: str = "Fake Person resume", pages: int = 1) -> Path:
    import fitz
    doc = fitz.open()
    for n in range(pages):
        doc.new_page().insert_text((72, 72), f"{text} Page {n + 1} marker")
    path.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(path))
    doc.close()
    return path


def png_file(path: Path) -> Path:
    import fitz
    pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 20, 20), False)
    path.write_bytes(pix.tobytes("png"))
    return path


def docx_file(path: Path, real: bool = True) -> Path:
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        if real:
            z.writestr("word/document.xml", "<w:document/>")
    return path


def error_message(resp) -> str:
    body = resp.json()
    return (body.get("error") or {}).get("message", "") if isinstance(body.get("error"), dict) else str(body)


class TestDocumentChecks:
    def test_a_program_renamed_to_pdf_is_refused_as_resume(self, api, tmp_path):
        fake = tmp_path / "files" / "resume.pdf"
        fake.parent.mkdir()
        fake.write_bytes(b"MZ\x90\x00\x03\x00\x00\x00" + b"\x00" * 200)
        resp = api.put("/settings", json={"resume_path": str(fake)})
        assert resp.status_code == 400
        assert "resume.pdf isn't really a PDF file" in error_message(resp)

    def test_a_real_pdf_resume_is_accepted(self, api, tmp_path):
        resume = pdf_file(tmp_path / "files" / "resume.pdf")
        assert api.put("/settings", json={"resume_path": str(resume)}).status_code == 200

    @pytest.mark.parametrize("name, make, why", [
        ("tool.exe", lambda p: p.write_bytes(b"MZ" + b"\x00" * 100), "isn't an allowed file type"),
        ("scan.pdf", png_file, "isn't really a PDF file"),
        ("letter.docx", lambda p: docx_file(p, real=False), "isn't really a DOCX file"),
        ("notes.txt", lambda p: p.write_bytes(b"MZ\x00\x00binary\x00"), "isn't really a TXT file"),
        ("photo.jpg", lambda p: p.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 50), "isn't really a JPG file"),
        ("empty.pdf", lambda p: p.write_bytes(b""), "is empty"),
        ("huge.pdf", lambda p: p.write_bytes(b"%PDF-1.4\n" + b"0" * (10 * 1024 * 1024)), "larger than 10 MB"),
    ])
    def test_other_documents_that_arent_what_their_names_say_are_refused(self, api, tmp_path, name, make, why):
        path = tmp_path / "files" / name
        path.parent.mkdir(exist_ok=True)
        make(path)
        resp = api.put("/settings", json={"other_documents": [{"label": "Transcript", "path": str(path)}]})
        assert resp.status_code == 400
        assert why in error_message(resp)
        assert error_message(resp).startswith("Transcript: ")

    def test_allowed_document_types_are_accepted(self, api, tmp_path):
        folder = tmp_path / "files"
        folder.mkdir()
        docs = [
            pdf_file(folder / "transcript.pdf"),
            png_file(folder / "scan.png"),
            docx_file(folder / "referral.docx"),
            folder / "accommodation.txt",
            folder / "photo.jpg",
            folder / "old.doc",
        ]
        docs[3].write_text("Fake accommodation note", encoding="utf-8")
        docs[4].write_bytes(b"\xff\xd8\xff\xe0" + b"\x00" * 64)
        docs[5].write_bytes(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 64)
        body = {"other_documents": [{"label": p.stem, "path": str(p)} for p in docs]}
        assert api.put("/settings", json=body).status_code == 200


class TestDocumentCopies:
    def test_the_resume_is_copied_and_the_copy_is_used_after_the_original_is_gone(self, api, tmp_path, data_dir):
        from core import documents
        from core.config import load_settings
        resume = pdf_file(tmp_path / "files" / "Fake Resume.pdf")
        assert api.put("/settings", json={"resume_path": str(resume)}).status_code == 200
        copy = Path(documents.resume_file(load_settings()))
        assert copy.name == "Fake Resume.pdf"                  # employers see the original name
        assert copy.is_relative_to(data_dir / "documents")
        assert copy.read_bytes() == resume.read_bytes()

        resume.unlink()
        assert documents.resume_file(load_settings()) == str(copy)
        # A stored resume whose original is gone doesn't block saving other settings.
        assert api.put("/settings", json={"resume_path": str(resume), "max_failures": 3}).status_code == 200

    def test_a_changed_original_is_copied_again(self, api, tmp_path):
        from core import documents
        from core.config import load_settings
        resume = pdf_file(tmp_path / "files" / "resume.pdf", text="Old version")
        api.put("/settings", json={"resume_path": str(resume)})
        first = Path(documents.resume_file(load_settings())).read_bytes()
        pdf_file(resume, text="New version with more")
        os.utime(resume, ns=(time.time_ns(), time.time_ns() + 5_000_000_000))
        second = Path(documents.resume_file(load_settings())).read_bytes()
        assert second != first and second == resume.read_bytes()

    def test_removing_a_document_deletes_its_copy(self, api, tmp_path, data_dir):
        doc = pdf_file(tmp_path / "files" / "disability-letter.pdf")
        api.put("/settings", json={"other_documents": [{"label": "Letter", "path": str(doc)}]})
        assert list((data_dir / "documents").rglob("disability-letter.pdf"))
        api.put("/settings", json={"other_documents": []})
        assert not list((data_dir / "documents").rglob("disability-letter.pdf"))

    def test_the_agent_gets_the_checked_copies(self, api, tmp_path, data_dir, monkeypatch):
        from cli import apply_jobs
        good = pdf_file(tmp_path / "files" / "transcript.pdf")
        settings = {"other_documents": [{"label": "Transcript", "path": str(good)},
                                        {"label": "Missing", "path": str(tmp_path / "nope.pdf")}]}
        monkeypatch.setattr(apply_jobs.config, "load_runtime_settings", lambda: settings)
        docs = apply_jobs.other_documents()
        assert [d["label"] for d in docs] == ["Transcript"]
        assert Path(docs[0]["path"]).is_relative_to(data_dir / "documents")
        assert Path(docs[0]["path"]).name == "transcript.pdf"


class TestPdfAndImageLimits:
    def test_resume_text_reads_only_the_first_pages(self, tmp_path):
        from cli.apply_jobs import resume_text
        pdf = pdf_file(tmp_path / "long.pdf", pages=15)
        text = resume_text(str(pdf), limit=100_000)
        assert "Page 10 marker" in text
        assert "Page 11 marker" not in text

    def test_an_oversized_pdf_isnt_parsed(self, tmp_path):
        from core.documents import pdf_text
        big = tmp_path / "big.pdf"
        big.write_bytes(pdf_file(tmp_path / "small.pdf").read_bytes() + b"%" + b"0" * (10 * 1024 * 1024))
        assert pdf_text(str(big)) == ""

    def test_a_page_picture_beyond_the_pixel_cap_isnt_converted(self, tmp_path, monkeypatch):
        from core import job_screenshots
        png = png_file(tmp_path / "page.png").read_bytes()
        assert job_screenshots.as_jpeg(png).startswith(b"\xff\xd8")        # control: 20x20 converts
        monkeypatch.setattr(job_screenshots, "MAX_PIXELS", 100)
        assert job_screenshots.as_jpeg(png) is None


# ── Plugins (S1-04, S3-17) ──────────────────────────────────────────────────────────────────────
PLUGIN = """name: {name}
display_name: Fake {name}
version: "1"
author: tester
countries: [US]
website: https://example.test
search_url: "{search_url}"
collection_prompt: "Open {{search_url}} and collect {{max_jobs}} jobs"
apply_prompt: "Apply at {{job_url}}"
"""


def plugin_file(path: Path, name: str, search_url: str = "https://example.test/s?q={title}") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(PLUGIN.format(name=name, search_url=search_url), encoding="utf-8")
    return path


class TestPluginImport:
    @pytest.mark.parametrize("template", ["{title:>5000000}", "{title.__class__.__mro__}", "{title!r}",
                                          "{unknown}", "{title[0]}"])
    def test_plugin_templates_cant_run_format_specs_or_reach_objects(self, data_dir, tmp_path, template):
        from sources.registry import PluginRegistry
        path = plugin_file(tmp_path / "bad.yaml", "bad", search_url="https://example.test/s?q=" + template)
        with pytest.raises(ValueError, match="only these placeholders are allowed"):
            PluginRegistry().import_plugin(str(path))

    def test_every_built_in_plugin_still_loads(self, data_dir):
        from sources.registry import PluginRegistry
        names = {p.name for p in PluginRegistry().get_all() if p.is_builtin}
        assert len(names) == 10

    def test_two_plugins_with_the_same_file_name_dont_replace_each_other(self, data_dir, tmp_path):
        from sources.registry import PluginRegistry
        registry = PluginRegistry()
        registry.import_plugin(str(plugin_file(tmp_path / "a" / "plugin.yaml", "alpha")))
        registry.import_plugin(str(plugin_file(tmp_path / "b" / "plugin.yaml", "beta")))
        registry.reload()
        assert {"alpha", "beta"} <= {p.name for p in registry.get_all()}

    def test_a_yml_plugin_survives_a_reload(self, data_dir, tmp_path):
        from sources.registry import PluginRegistry
        registry = PluginRegistry()
        registry.import_plugin(str(plugin_file(tmp_path / "gamma.yml", "gamma")))
        registry.reload()
        assert "gamma" in {p.name for p in registry.get_all()}

    def test_the_import_route_says_what_is_wrong(self, api, tmp_path):
        path = plugin_file(tmp_path / "bad.yaml", "bad", search_url="https://example.test/{title:>99}")
        resp = api.post("/plugins/import", json={"file_path": str(path)})
        assert resp.status_code == 400
        assert "{title:>99}" in error_message(resp)


# ── Slow patterns on page text (S3-07) ──────────────────────────────────────────────────────────
class TestSlowPatterns:
    def test_an_employer_name_padded_with_spaces_is_cleaned_at_once(self):
        from core.job_page import clean_company
        started = time.perf_counter()
        assert clean_company("Acme" + " " * 20_000 + "Co") == "Acme Co"
        assert time.perf_counter() - started < 0.5        # was 6.8 s at 4,000 spaces
        assert clean_company("Stark Global, LLC") == "Stark Global"     # control: suffixes still go

    def test_agent_text_full_of_spaces_is_stripped_of_notes_at_once(self):
        from cli.apply_jobs import strip_markers
        started = time.perf_counter()
        strip_markers(" " * 20_000 + "end")
        assert time.perf_counter() - started < 0.2        # was 0.9 s

    @pytest.mark.parametrize("text", [
        'Done. @@LEARNING: {"a": 1}',
        'Text   @@QUESTION: {"q": "x"} more\n\n\n\nafter',
        '@@JOB_APPLIED: {}\n  @@LEARNING: {"b": 2}  tail',
        "no notes here",
    ])
    def test_notes_are_removed_exactly_as_before(self, text):
        from cli.apply_jobs import strip_markers
        old = re.compile(r"\s*@@(?:LEARNING|QUESTION|JOB_APPLIED):\s*\{[^{}]*\}")
        expected = re.sub(r"\n{3,}", "\n\n", old.sub("", text)).strip()
        assert strip_markers(text) == expected


# ── Lists, limits and response sizes (S2-05, S2-24, S4-17) ────────────────────────────────────────
def write_jobs(data_dir: Path, jobs: dict) -> None:
    (data_dir / "jobs.json").write_text(json.dumps(jobs), encoding="utf-8")


def fake_jobs(n: int, status: str = "pending") -> dict:
    return {f"https://example.test/job/{i}": {
        "title": f"Fake {i}", "company": "Fake Co", "status": status,
        "collected_at": f"2026-11-{(i % 28) + 1:02d}T00:00:{i % 60:02d}+00:00",
        "description": "Fake posting text. " * 50,
    } for i in range(n)}


class TestJobLists:
    @pytest.mark.parametrize("limit", [0, -1, 10_001, 1_000_000])
    def test_page_sizes_are_bounded(self, api, limit):
        assert api.get(f"/jobs?limit={limit}").status_code == 422

    @pytest.mark.parametrize("path", ["/logs/recent?limit=-1", "/logs/runs?limit=100000", "/metrics/runs?limit=-5",
                                      "/memory/search?limit=100000", "/memory/domain/x.test?limit=-1",
                                      "/logs/runs/abc?limit=999999", "/qa?limit=0"])
    def test_other_lists_refuse_unbounded_limits(self, api, path):
        assert api.get(path).status_code == 422

    def test_paging_reaches_the_501st_job(self, api, data_dir):
        write_jobs(data_dir, fake_jobs(600))
        first = api.get("/jobs?limit=500").json()
        rest = api.get("/jobs?limit=500&offset=500").json()
        assert len(first) == 500 and len(rest) == 100
        assert not {j["url"] for j in first} & {j["url"] for j in rest}

    def test_applied_jobs_are_left_out_before_the_limit(self, api, data_dir):
        jobs = {**fake_jobs(5, "applied"), **{f"https://example.test/p/{i}": {
            "title": "Ready", "status": "pending", "collected_at": "2026-01-01T00:00:00+00:00"} for i in range(3)}}
        write_jobs(data_dir, jobs)
        listed = api.get("/jobs?exclude_status=applied&limit=3").json()
        assert [j["status"] for j in listed] == ["pending"] * 3

    def test_summaries_leave_out_posting_texts_and_detail_has_them(self, api, data_dir):
        write_jobs(data_dir, fake_jobs(500))
        full = api.get("/jobs?limit=500").content
        summary = api.get("/jobs?limit=500&summary=true")
        assert len(summary.content) * 5 < len(full)
        job = summary.json()[0]
        assert "description" not in job and job["has_description"] is True
        detail = api.get("/jobs/detail", params={"url": job["url"]}).json()
        assert detail["description"].startswith("Fake posting text.")
        assert api.get("/jobs/detail", params={"url": "https://example.test/none"}).status_code == 404

    def test_qa_list_pages(self, api):
        store = main._get_memory_store()
        for i in range(6):
            store.qa_set_answer(f"Fake question number {i} about something?", "Yes")
        assert len(api.get("/qa?limit=4").json()) == 4
        assert len(api.get("/qa?limit=4&offset=4").json()) == 2


# ── AI time limit (S2-12) and PDF reading off the event loop (S2-07) ───────────────────────────────
class TestAiAndBlocking:
    def test_a_one_shot_ai_call_gives_up_after_its_time_limit(self):
        from core.llm_factory import ainvoke_with_fallback

        class NeverAnswers:
            async def ainvoke(self, messages, **kwargs):
                await asyncio.sleep(30)

        started = time.perf_counter()
        with pytest.raises(TimeoutError, match="didn't answer within"):
            asyncio.run(ainvoke_with_fallback(NeverAnswers(), {}, ["hi"], timeout=0.2))
        assert time.perf_counter() - started < 5

    def test_the_default_time_limit_is_five_minutes(self):
        from core import llm_factory
        assert llm_factory.ONE_SHOT_TIMEOUT_SECONDS == 300

    def test_parse_resume_reads_the_pdf_off_the_event_loop(self, api, tmp_path, monkeypatch):
        from core import documents
        seen = []

        def spy(path, *args, **kwargs):
            try:
                asyncio.get_running_loop()
                seen.append("event loop")
            except RuntimeError:
                seen.append("worker thread")
            return ""
        resume = pdf_file(Path.home() / "files" / "resume.pdf")    # parsing needs it inside the home folder
        assert api.put("/settings", json={"resume_path": str(resume)}).status_code == 200
        monkeypatch.setattr(documents, "pdf_text", spy)
        api.post("/profile/parse-resume")
        assert seen == ["worker thread"]


# ── Requests: timing, headers, constant-time token (S2-18, S4-18, S3-14) ─────────────────────────
class TestRequests:
    def test_slow_requests_are_logged_with_their_time(self, api, monkeypatch, caplog):
        monkeypatch.setattr(main, "SLOW_REQUEST_SECONDS", 0)
        with caplog.at_level("INFO", logger="backend"):
            api.get("/health")
        assert any(re.search(r"SLOW GET /health -> 200 in \d+\.\d+ s", r.getMessage()) for r in caplog.records)

    @pytest.mark.parametrize("path", ["/health", "/settings"])
    def test_responses_forbid_mime_sniffing(self, api, path):
        assert api.get(path).headers.get("x-content-type-options") == "nosniff"

    def test_the_api_token_is_compared_in_constant_time(self, api, monkeypatch):
        calls = []
        real = main._secrets.compare_digest
        monkeypatch.setattr(main._secrets, "compare_digest", lambda a, b: calls.append(1) or real(a, b))
        assert api.get("/settings").status_code == 200
        wrong = "x" * len(main._API_TOKEN)
        assert api.get("/settings", headers={"Authorization": f"Bearer {wrong}"}).status_code == 401
        assert len(calls) == 2

    def test_the_sign_in_state_is_compared_in_constant_time(self, monkeypatch):
        from core import chatgpt_auth
        calls = []
        real = chatgpt_auth.secrets.compare_digest
        monkeypatch.setattr(chatgpt_auth.secrets, "compare_digest", lambda a, b: calls.append(1) or real(a, b))
        login = SimpleNamespace(state="right-state-value", error=None, done=False)
        ok, message = chatgpt_auth._Login.handle_callback(login, {"state": ["wrong-state-value"]})
        assert ok is False and "out of date" in message and calls == [1]


# ── Fields the client may not set (S4-08) ─────────────────────────────────────────────────────────
class TestFieldTampering:
    def test_a_manually_added_job_is_always_manual(self, api, data_dir, monkeypatch):
        monkeypatch.setattr(main, "_schedule_posting_details", lambda urls: None)
        url = "https://www.linkedin.com/jobs/view/987654"
        assert api.post("/jobs/add", json={"url": url, "source": "linkedin"}).status_code == 200
        assert json.loads((data_dir / "jobs.json").read_text())[url]["source"] == "manual"

    def test_settings_the_page_doesnt_edit_cant_be_written(self, api):
        from core.config import load_settings
        assert api.put("/settings", json={"theme": "dark", "browser_allowed_local_hosts": ["localhost"]}).status_code == 200
        stored = load_settings()
        assert stored.get("theme") == "dark"
        assert "browser_allowed_local_hosts" not in stored


# ── Unused packages gone (S2-11) ──────────────────────────────────────────────────────────────────
def test_unused_langchain_packages_are_neither_required_nor_bundled():
    deps = (ROOT / "pyproject.toml").read_text(encoding="utf-8").split("[dependency-groups]")[0]
    assert "langchain" not in deps and "pyinstaller" not in deps
    for script in ("scripts/build-backend.ps1", "scripts/build-backend.sh"):
        assert "langchain" not in (ROOT / script).read_text(encoding="utf-8")
