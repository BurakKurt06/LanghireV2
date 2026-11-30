"""Code does the page work no AI step should be spent on. Real browser, local pages, scripted AI.

The user's request (2026-11-29): save usage by doing in code what needs no judgement. In their own
run logs, 7% of all AI steps did nothing but wait for a page that was still loading (a Workday
section, a sign-in, a resume import), and thousands of typing actions went into the same few
profile fields (email, phone, address, name, LinkedIn).
- Before each AI step, code waits while the page shows a loading indicator or is still changing
  (bounded: an indicator that never goes away is waited for once per site, not every step).
- Code types the standard profile fields into an application form before the AI looks: only
  empty ones, only the first field of each kind (a reference's email further down stays empty),
  never on a sign-in page, never on a site the job's link didn't lead to.
"""
import asyncio
import json
import os
import time

import pytest

from tests.backend import e2e_harness as lab
from tests.backend.test_main_api import _isolate_state  # noqa: F401

pytestmark = [pytest.mark.real_browser, pytest.mark.skipif(
    os.environ.get("LANGHIRE_REAL_BROWSER") != "1", reason="opt-in local browser")]

HEADER = f"<h1>Example Works careers</h1><p>{lab.FILLER}</p>"

# The page has its header and text at once (so it isn't blank), but its form arrives 4 s later,
# behind a spinner: what a Workday section, a sign-in or a resume import looks like meanwhile.
SPINNER_PAGE = f"""<!doctype html><title>Test Analyst at Example Works</title>{HEADER}
<div id="busy" class="loading-spinner" role="progressbar" style="width:40px;height:40px;border:4px solid #888"></div>
<div id="app"></div>
<script>setTimeout(() => {{ document.getElementById('busy').remove();
  document.getElementById('app').innerHTML = '<form><label for="school">School name</label><input id="school" name="school"></form>';
}}, 4000);</script>"""

# A spinner that never goes away (some sites leave one on the page for good).
STUCK_SPINNER_PAGE = f"""<!doctype html><title>Test Analyst at Example Works</title>{HEADER}
<div class="loading-spinner" role="progressbar" style="width:40px;height:40px;border:4px solid #888"></div>
<form><label for="school">School name</label><input id="school" name="school"></form>"""

FORM_PAGE = f"""<!doctype html><title>Test Analyst at Example Works</title>{HEADER}
<form method="post" action="/sent">
  <label for="fn">First Name *</label><input id="fn" name="fn">
  <label for="ln">Last Name *</label><input id="ln" name="ln">
  <label for="pn">Preferred Name</label><input id="pn" name="pn">
  <label for="em">Email</label><input id="em" name="em" type="email">
  <label for="ph">Phone</label><input id="ph" name="ph" type="tel">
  <label for="ct">City</label><input id="ct" name="ct" value="Chicago">
  <label for="zp">ZIP Code</label><input id="zp" name="zp">
  <label for="li">LinkedIn Profile (optional)</label><input id="li" name="li">
  <label for="why">Why do you want to work here?</label><textarea id="why" name="why"></textarea>
  <fieldset><legend>Reference</legend>
    <label for="rn">Full name</label><input id="rn" name="rn">
    <label for="re">Email</label><input id="re" name="re">
  </fieldset>
  <button type="submit">Submit application</button>
</form>
<script>window.seen = {{}}; document.addEventListener('input', (e) => {{ window.seen[e.target.id] = e.target.value; }});</script>"""

SIGN_IN_PAGE = f"""<!doctype html><title>Sign in</title>{HEADER}
<form method="post" action="/signin">
  <label for="em">Email</label><input id="em" name="em" type="email">
  <label for="fn">First Name</label><input id="fn" name="fn">
  <label for="pw">Password</label><input id="pw" name="pw" type="password">
  <button type="submit">Sign in</button>
</form>"""

PROFILE = {**lab.PROFILE, "screening": {"linkedin_url": "https://www.linkedin.com/in/ada-test-example"}}


async def _page_value(agent, expression: str):
    cdp = await agent.browser_session.get_or_create_cdp_session()
    result = await cdp.cdp_client.send.Runtime.evaluate(
        params={"returnByValue": True, "expression": expression}, session_id=cdp.session_id)
    return result["result"].get("value")


def _done():
    return {"done": {"text": "NEEDS YOU: the local test is over", "success": False}}


async def _run(monkeypatch, data_dir, pages: dict, decide, profile=None):
    site = lab.Site(pages)
    try:
        script = lab.Script(decide)
        apply_jobs, shared_config = lab.prepare(monkeypatch, data_dir, site, script, profile=profile)
        job = lab.add_job(shared_config, site.url("/job"))
        status = await asyncio.wait_for(lab.run_job(apply_jobs, job, profile), 180)
        return status, script, site
    finally:
        site.close()


async def test_the_ai_first_looks_once_the_loading_spinner_is_gone(data_dir, monkeypatch):
    seen = {}

    def decide(text, step):
        seen.setdefault("first_step", lab.browser_state(text))
        return _done()

    status, script, _ = await _run(monkeypatch, data_dir, {"/job": SPINNER_PAGE}, decide)
    assert status == "needs_you"
    assert script.calls == 1
    # Not a step spent seeing a spinner and deciding to wait: the form is there at the first look.
    assert "School name" in seen["first_step"] or "id=school" in seen["first_step"]


async def test_a_spinner_that_never_goes_away_is_waited_for_once_per_site(data_dir, monkeypatch):
    times = []

    def decide(text, step):
        times.append(time.monotonic())
        return None if step < 3 else _done()        # wait 1 s, twice

    status, script, _ = await _run(monkeypatch, data_dir, {"/job": STUCK_SPINNER_PAGE}, decide)
    assert status == "needs_you"
    assert len(times) == 3
    # The first look waited (at most about 10 s); the later ones don't wait for that spinner again.
    assert times[2] - times[1] < 6, times


async def test_standard_profile_fields_are_typed_by_code_before_the_ai_looks(data_dir, monkeypatch):
    seen = {}

    async def decide(text, step):
        agent = next(iter(apply_jobs_module()._running_agents))
        seen["text"] = text
        seen["values"] = json.loads(await _page_value(agent, (
            "JSON.stringify(Object.fromEntries(Array.from(document.querySelectorAll('input, textarea'))"
            ".map((el) => [el.id, el.value])))")))
        seen["page_saw"] = json.loads(await _page_value(agent, "JSON.stringify(window.seen)"))
        return _done()

    status, script, _ = await _run(monkeypatch, data_dir, {"/job": FORM_PAGE}, decide, PROFILE)
    assert status == "needs_you"
    values = seen["values"]
    assert values["fn"] == "Ada" and values["ln"] == "Test"
    assert values["em"] == "ada@example.com" and values["ph"] == "5550100"
    assert values["zp"] == "62701"
    assert values["li"] == "https://www.linkedin.com/in/ada-test-example"
    assert values["ct"] == "Chicago"                    # already filled: never typed over
    assert values["pn"] == "" and values["why"] == ""   # not a standard field
    assert values["rn"] == "" and values["re"] == ""    # the reference's name and email: not the user's
    # The page's own scripts saw the typing (a React or Workday form keeps only what it was told).
    assert seen["page_saw"]["em"] == "ada@example.com" and seen["page_saw"]["fn"] == "Ada"
    # And the AI is told which fields are done, so it doesn't type them again.
    assert "FILLED BY THE APP" in seen["text"]
    assert "'Email'" in seen["text"] and "'Reference'" not in seen["text"]


async def test_a_sign_in_page_is_left_to_the_agent(data_dir, monkeypatch):
    seen = {}

    async def decide(text, step):
        agent = next(iter(apply_jobs_module()._running_agents))
        seen["em"] = await _page_value(agent, "document.getElementById('em').value")
        seen["fn"] = await _page_value(agent, "document.getElementById('fn').value")
        seen["text"] = text
        return _done()

    status, _, _ = await _run(monkeypatch, data_dir, {"/job": SIGN_IN_PAGE}, decide, PROFILE)
    assert status == "needs_you"
    # Sign-in and account pages take the account email, and the agent handles them.
    assert seen == {"em": "", "fn": "", "text": seen["text"]}
    assert "FILLED BY THE APP" not in seen["text"]


async def test_a_site_the_job_link_did_not_lead_to_gets_nothing(data_dir, monkeypatch):
    other = lab.Site({"/form": FORM_PAGE})
    seen = {}

    async def decide(text, step):
        if step == 1:
            return {"navigate": {"url": other.url("/form")}}    # an address the agent made up
        agent = next(iter(apply_jobs_module()._running_agents))
        seen["em"] = await _page_value(agent, "document.getElementById('em') && document.getElementById('em').value")
        return _done()

    try:
        status, _, _ = await _run(monkeypatch, data_dir, {"/job": f"<!doctype html><title>Job</title>{HEADER}"},
                                  decide, PROFILE)
    finally:
        other.close()
    assert status == "needs_you"
    assert seen["em"] == ""


async def test_a_user_click_during_the_wait_means_nothing_is_typed_under_their_hands(data_dir, monkeypatch):
    """Review of 2026-11-29, reproduced before the fix: one click into the form while the app waited
    for a spinner, then the app filled First/Last/Email anyway, and those values were locked and
    pinned as the user's own edits ("keeping your 3 edits")."""
    from core import run_watch
    monkeypatch.setattr(run_watch, "USER_IDLE_SECONDS", 2.0)
    page = f"""<!doctype html><title>Test Analyst at Example Works</title>{HEADER}
<div class="loading-spinner" role="progressbar" style="width:40px;height:40px;border:4px solid #888"></div>
<form method="post" action="/sent">
  <label for="fn">First Name</label><input id="fn" name="fn">
  <label for="ln">Last Name</label><input id="ln" name="ln">
  <label for="em">Email</label><input id="em" name="em" type="email">
  <label for="why">Why do you want to work here?</label><textarea id="why" name="why"></textarea>
</form>"""
    site = lab.Site({"/job": page})
    seen = {}

    def decide(text, step):
        if step == 1:
            return None         # wait 1 s: the user's changes are taken before the next step
        agent = next(iter(apply_jobs._running_agents))
        seen["locked"] = dict(agent._langhire_ref["watch"].locked)
        seen["pinned"] = dict(getattr(agent, "_langhire_user_fields", {}) or {})
        return _done()

    try:
        script = lab.Script(decide)
        apply_jobs, shared_config = lab.prepare(monkeypatch, data_dir, site, script)
        job = lab.add_job(shared_config, site.url("/job"))
        task = asyncio.ensure_future(lab.run_job(apply_jobs, job))
        agent = await lab.running_agent(apply_jobs, site.url("/job"))
        for _ in range(100):            # the page is there; the app now waits on its spinner (~10 s)
            if await lab.field_value(agent, "#why") is not None:
                break
            await asyncio.sleep(0.1)
        await asyncio.sleep(3)
        await lab.as_the_user(agent, "click #why")
        status = await asyncio.wait_for(task, 180)
    finally:
        site.close()
    assert status == "needs_you"
    mine = {"Ada", "Test", "ada@example.com"}
    assert not mine & set(seen["locked"].values()), seen["locked"]
    assert not mine & set(seen["pinned"].values()), seen["pinned"]


def apply_jobs_module():
    from cli import apply_jobs
    return apply_jobs
