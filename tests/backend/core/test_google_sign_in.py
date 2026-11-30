"""The Google sign-in and the application browsers (the user's choice, 2026-11-23).

Agent and application browsers keep the Google sign-in: "Sign in with Google" applications and invisible
CAPTCHAs need it. Gmail's own hosts and Google's account pages stay out of their reach; the mail reader
gets its own copy of the sign-in. Whether Gmail is really signed in comes from the cookies (not expired)
and from what the app's own Gmail reading last saw.

Profiles here are made-up folders with real SQLite cookie stores; no browser runs.
"""
import sqlite3
import time

import pytest

from core import net_guard, shared_config

CHROME_EPOCH = 11644473600
GOOGLE = [(".google.com", "SID", "made-up-sid"), (".google.com", "HSID", "made-up-hsid"),
          (".google.com", "SSID", "made-up-ssid"), ("accounts.google.com", "LSID", "made-up-lsid")]
OTHERS = [(".linkedin.com", "li_at", "made-up-li"), ("careers.acme.example", "session", "made-up-acme")]


def _profile(path, cookies, layout="Default/Network/Cookies", expires=0, created=None):
    db = path / layout
    db.parent.mkdir(parents=True, exist_ok=True)
    (path / "Local State").write_text("{}")
    made = int(((created if created is not None else time.time()) + CHROME_EPOCH) * 1_000_000)
    conn = sqlite3.connect(db)
    conn.execute("CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, "
                 "expires_utc INTEGER, creation_utc INTEGER)")
    conn.executemany("INSERT INTO cookies (host_key, name, value, expires_utc, creation_utc) VALUES (?, ?, ?, ?, ?)",
                     [(h, n, v, expires, made) for h, n, v in cookies])
    conn.commit()
    conn.close()
    return path


def _cookies(path, layout="Default/Network/Cookies"):
    conn = sqlite3.connect(path / layout)
    try:
        return sorted(conn.execute("SELECT host_key, name, value FROM cookies").fetchall())
    finally:
        conn.close()


@pytest.fixture
def profiles(tmp_path, monkeypatch):
    base = tmp_path / "browser_profile"
    monkeypatch.setattr(shared_config, "selected_browser", lambda settings=None: (None, base))
    return base


def test_application_browsers_keep_the_google_sign_in_and_the_mail_reader_gets_a_copy(profiles):
    _profile(profiles, GOOGLE + OTHERS)
    mail = shared_config.prepare_mail_profile()
    assert mail == profiles.parent / "browser_profile_mail"
    assert _cookies(profiles) == sorted(GOOGLE + OTHERS)              # nothing taken from the agents' profile
    assert set(GOOGLE) <= set(_cookies(mail))
    assert shared_config.google_signed_in(profiles) and shared_config.google_signed_in(mail)


@pytest.mark.parametrize("purpose, mail", [("mail", True), ("inbox", False), ("application", False),
                                           ("agent", False), ("collection", False)])
def test_only_the_verification_reader_uses_its_own_copy(profiles, monkeypatch, purpose, mail):
    monkeypatch.setattr(net_guard, "limit_webrtc", lambda path: True)
    monkeypatch.setattr(net_guard, "restore_webrtc", lambda path: True)
    monkeypatch.setattr(net_guard, "prefer_english", lambda path: True)
    _profile(profiles, GOOGLE)                     # a signed-in profile starts as before: nothing refused
    kwargs = shared_config.build_browser_kwargs(purpose=purpose)
    assert kwargs["user_data_dir"].endswith("browser_profile_mail") is mail


@pytest.mark.parametrize("host", ["myaccount.google.com", "MYACCOUNT.google.com.", "passwords.google.com",
                                  "takeout.google.com", "pay.google.com", "photos.google.com", "mail.google.com"])
def test_googles_account_pages_are_out_of_the_agents_reach(host):
    """Signed in as the user, a page-steered agent could otherwise open the user's Google account itself:
    its settings, saved passwords, data export, payments, photos, contacts. No application needs them."""
    from core import egress_proxy
    assert set(net_guard.GOOGLE_ACCOUNT_HOSTS) <= set(net_guard.AGENT_BLOCKED_HOSTS)
    for script in (net_guard.direct_pac_script(block_mail=True), net_guard.pac_script(block_mail=True)):
        assert '"myaccount.google.com"' in script and "var BLOCK_MAIL = true" in script
    with pytest.raises(ValueError, match="unavailable to the application agent"):
        egress_proxy._address_for(host, 443, True, ())


def test_control_sign_in_forms_drive_and_recaptcha_stay_reachable():
    """"Sign in with Google", Google Forms, Drive uploads and reCAPTCHA are used by hiring sites."""
    for host in ("accounts.google.com", "docs.google.com", "drive.google.com", "www.google.com",
                 "www.gstatic.com", "recaptcha.net"):
        assert not any(host == h or host.endswith("." + h) for h in net_guard.AGENT_BLOCKED_HOSTS), host


def test_an_expired_sign_in_is_no_sign_in(tmp_path):
    """Chromium keeps expired cookies until it cleans up: they don't count (times are microseconds since
    1601; 0 means a session cookie)."""
    past = int((time.time() - 3600 + CHROME_EPOCH) * 1_000_000)
    profile = _profile(tmp_path / "p", GOOGLE, expires=past)
    assert shared_config.google_sign_in_since(profile) is None
    assert shared_config.google_sign_in_since(_profile(tmp_path / "q", GOOGLE, expires=0)) is not None


def test_the_sign_in_time_is_its_newest_cookie(tmp_path):
    profile = _profile(tmp_path / "p", GOOGLE, created=1_700_000_000)
    assert abs(shared_config.google_sign_in_since(profile) - 1_700_000_000) < 1


def test_an_unreadable_store_counts_as_no_sign_in(tmp_path):
    profile = tmp_path / "p"
    (profile / "Default/Network").mkdir(parents=True)
    (profile / "Default/Network/Cookies").write_text("not a database")
    assert shared_config.google_sign_in_since(profile) is None and not shared_config.google_signed_in(profile)


def test_the_readers_finding_is_kept_until_it_reads_gmail_fine_again(data_dir):
    from core import inbox
    assert inbox.gmail_signed_out_at() is None
    inbox.note_gmail_session(False)
    first = inbox.gmail_signed_out_at()
    assert first is not None
    inbox.note_gmail_session(False)
    assert inbox.gmail_signed_out_at() == first                   # the first time it was seen is kept
    inbox.note_gmail_session(True)
    assert inbox.gmail_signed_out_at() is None


def test_every_gmail_reading_reports_what_it_saw():
    """The Inbox check, the verification-code reader and the confirmation reader all note a signed-out
    Gmail (and a fine one), so the status follows whichever ran last."""
    import inspect
    from core import inbox
    source = inspect.getsource(inbox)
    assert source.count('if listing.get("signedOut"):\n') == source.count("note_gmail_session(False)") == 3
    assert source.count("note_gmail_session(True)") == 3
