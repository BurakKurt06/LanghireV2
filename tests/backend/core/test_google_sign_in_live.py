"""The mail reader's copy of the Google sign-in works in a real Chromium; the agents' profile keeps it.

Opt-in (LANGHIRE_REAL_BROWSER=1). Made-up cookies are set through Chromium itself (no network:
every request goes to a dead proxy), so the cookie store has Chromium's real layout and encrypted
values. See test_google_sign_in.py for the rules.
"""
import asyncio
import os
import time

import pytest

import conftest

from core import net_guard, shared_config

pytestmark = [pytest.mark.real_browser, pytest.mark.skipif(
    os.environ.get("LANGHIRE_REAL_BROWSER") != "1", reason="opt-in browser")]

OFFLINE = ["--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=<-loopback>",
           "--host-resolver-rules=MAP * ~NOTFOUND", "--disable-quic"]
FAR = time.time() + 365 * 24 * 3600   # persistent cookies (session cookies never reach the disk)
GOOGLE = [{"name": n, "value": f"made-up-{n.lower()}", "domain": ".google.com", "path": "/", "secure": True,
           "httpOnly": True, "expires": FAR} for n in ("SID", "HSID", "SSID")]
LINKEDIN = [{"name": "li_at", "value": "made-up-li", "domain": ".linkedin.com", "path": "/", "secure": True,
             "expires": FAR}]


async def _with_browser(profile, action):
    from browser_use import BrowserSession
    shared_config._OWN_PROFILES.add(shared_config._profile_key(profile))   # used in place, not copied
    browser = BrowserSession(executable_path=conftest.live_browser(), user_data_dir=str(profile),
                             headless=True, permissions=[], enable_default_extensions=False, args=OFFLINE)
    await browser.start()
    try:
        return await action(browser)
    finally:
        await browser.kill()
        for _ in range(100):                       # Chromium writes its cookies as it closes
            if not net_guard._profile_in_use(profile):
                break
            await asyncio.sleep(0.1)


async def _set(browser, cookies):
    await browser.cdp_client.send.Storage.setCookies(params={"cookies": cookies})


async def _get(browser):
    found = await browser.cdp_client.send.Storage.getCookies(params={})
    return {(c["domain"], c["name"], c["value"]) for c in found["cookies"]}


async def test_the_mail_readers_copy_of_a_real_sign_in_works_and_the_agents_keep_theirs(tmp_path, monkeypatch):
    base = tmp_path / "browser_profile"
    monkeypatch.setattr(shared_config, "selected_browser", lambda settings=None: (None, base))
    await _with_browser(base, lambda b: _set(b, GOOGLE + LINKEDIN))
    assert shared_config.google_signed_in(base)               # Chromium's own layout, read by the app

    mail = await asyncio.to_thread(shared_config.prepare_mail_profile)
    assert shared_config.google_signed_in(mail) and shared_config.google_signed_in(base)

    kept = await _with_browser(base, _get)
    assert {(".google.com", c["name"], c["value"]) for c in GOOGLE} <= kept      # the agents keep it, readable
    moved = await _with_browser(mail, _get)
    assert {(".google.com", c["name"], c["value"]) for c in GOOGLE} <= moved   # the copy decrypts in Chromium
