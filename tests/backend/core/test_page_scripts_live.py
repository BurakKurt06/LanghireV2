"""page_prep's page scripts on made-up local pages in a real Chromium (no network, no accounts).

The cases come from the review of 2026-11-29, each reproduced before the fix: a references or
emergency-contact step headed by an h2/h3, hidden anti-bot traps, Lever's "✱" required mark, a job
search beside a job-alert box, field shapes (a split phone, a 5-digit ZIP box, a country-code
select, one box for the whole address), a sign-up step without a password box, a field the user
cleared; and for the wait: upload boxes and number fields that only look like loaders, a faded-out
loader, an animated "Loading..." text, and a real spinner behind one already ignored.
"""
import asyncio
import json
import os
import time

import pytest

import conftest
from core import page_prep

pytestmark = [pytest.mark.real_browser, pytest.mark.skipif(
    os.environ.get("LANGHIRE_REAL_BROWSER") != "1", reason="opt-in local browser")]

VALUES = page_prep.standard_values({
    "name": "Ada Test", "email": "ada@example.com", "phone": "5550100",
    "address": {"street": "12 Example St", "city": "Springfield", "zip": "62701"},
    "screening": {"linkedin_url": "https://www.linkedin.com/in/ada-test-example"}})
NAMES = '<label for="fn">First Name</label><input id="fn"><label for="ln">Last Name</label><input id="ln">'


class _Session:
    """What browser_policy.evaluate needs from a session without CDP: the current page, whose
    evaluate takes the function's arguments spread out (as browser_policy's CDP call passes them)."""

    def __init__(self, page):
        self.page = page

    async def get_current_page(self):
        return self

    async def evaluate(self, function, *args):
        return await self.page.evaluate(f"(args) => ({function})(...args)", list(args))


@pytest.fixture
async def page():
    from playwright.async_api import async_playwright
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(executable_path=conftest.live_browser(), headless=True,
                                           args=["--no-proxy-server", "--disable-background-networking"])
        try:
            yield await browser.new_page()
        finally:
            await browser.close()


async def _fill(page, body, values=VALUES, skip=()):
    await page.set_content(f"<!doctype html><html><body>{body}</body></html>")
    filled = await page_prep.fill_standard_fields(_Session(page), dict(values), list(skip))
    shown = await page.evaluate(
        "() => Object.fromEntries([...document.querySelectorAll('input')].map((e, i) => [e.id || e.name || String(i), e.value]))")
    return [kind for kind, _ in filled], shown


async def test_an_ordinary_application_form_is_filled(page):
    kinds, shown = await _fill(page, f"""<h1>Apply for Test Analyst</h1><form>{NAMES}
      <label for="em">Email</label><input id="em" type="email"><label for="ph">Phone</label><input id="ph" type="tel">
      <label for="st">Address Line 1</label><input id="st"><label for="ct">City</label><input id="ct">
      <label for="zp">Postal Code</label><input id="zp" maxlength="10"></form>""")
    assert shown == {"fn": "Ada", "ln": "Test", "em": "ada@example.com", "ph": "5550100", "st": "12 Example St",
                     "ct": "Springfield", "zp": "62701"}
    assert set(kinds) == {"first", "last", "email", "phone", "street", "city", "zip"}


@pytest.mark.parametrize("body", [
    # A references step on its own address, its sections headed by an h3 rather than a fieldset.
    """<h1>Step 4 of 6: References</h1><h3>Reference 1</h3>""" + NAMES +
    """<label for="re">Email</label><input id="re"><label for="rp">Phone</label><input id="rp">""",
    """<h2>Emergency contact</h2><div>""" + NAMES + """<label for="ep">Phone number</label><input id="ep"></div>""",
    # A careers page: a job search and a job-alert box, no application form.
    """<div><label for="kw">Keyword</label><input id="kw"><label for="c">City</label><input id="c"></div>
       <div><h3>Get job alerts</h3><label for="ae">Email</label><input id="ae" type="email"></div>""",
])
async def test_fields_for_someone_else_or_for_no_application_stay_empty(page, body):
    kinds, shown = await _fill(page, body)
    assert kinds == [] and set(shown.values()) == {""}


@pytest.mark.parametrize("trap", [
    '<div style="position:absolute;left:-9999px" aria-hidden="true"><label for="hp">Email</label><input id="hp" tabindex="-1"></div>',
    '<div style="opacity:0;position:absolute;top:0;left:0;z-index:-1"><label for="hp">Email</label><input id="hp"></div>',
    '<div style="display:none"><label for="hp">Email</label><input id="hp"></div>',
    '<label for="hp">Email (leave this field blank)</label><input id="hp">',
])
async def test_a_hidden_trap_is_never_filled_and_never_hides_the_real_field(page, trap):
    kinds, shown = await _fill(page, f'<form>{trap}{NAMES}<label for="em">Email</label><input id="em" type="email"></form>')
    assert shown["hp"] == "" and shown["em"] == "ada@example.com"


async def test_lever_required_marks_are_read(page):
    question = ('<li><label><div class="application-label">{0}<span class="required">✱</span></div>'
                '<div class="application-field"><input type="text" name="{1}"></div></label></li>')
    kinds, shown = await _fill(page, "<form><ul>" + question.format("Full name", "name") +
                               question.format("Email", "email") + question.format("Phone", "phone") + "</ul></form>")
    assert shown == {"name": "Ada Test", "email": "ada@example.com", "phone": "5550100"}


async def test_values_that_dont_fit_the_field_are_left_to_the_agent(page):
    # A split phone (3 + 3 + 4 boxes) and a 5-character ZIP box for a ZIP+4.
    kinds, shown = await _fill(page, f"""<form>{NAMES}<label for="p1">Phone</label><input id="p1" maxlength="3">
      <input id="p2" maxlength="3"><input id="p3" maxlength="4"><label for="zp">ZIP</label><input id="zp" maxlength="5"></form>""",
                               {**VALUES, "zip": "62701-1234"})
    assert (shown["p1"], shown["p2"], shown["p3"], shown["zp"]) == ("", "", "", "")
    # One "Address" box that wants the whole address, and one with no city or ZIP beside it.
    for box in ('<label for="ad">Address</label><input id="ad" placeholder="Street, city, state and ZIP">'
                '<label for="ct">City</label><input id="ct">', '<label for="ad">Address</label><input id="ad">'):
        kinds, shown = await _fill(page, f"<form>{NAMES}{box}</form>")
        assert shown["ad"] == "" and "street" not in kinds


async def test_a_number_with_its_country_code_isnt_typed_beside_a_country_code_picker(page):
    picker = (f'<form>{NAMES}<label for="cc">Country Phone Code</label><select id="cc"><option>+1</option></select>'
              '<label for="ph">Phone Number</label><input id="ph" type="tel"></form>')
    _, shown = await _fill(page, picker, {**VALUES, "phone": "+1 555 010 0100"})
    assert shown["ph"] == ""
    _, shown = await _fill(page, picker)                    # the number alone fits beside it
    assert shown["ph"] == "5550100"


async def test_a_sign_up_step_without_a_password_box_gets_no_email(page):
    kinds, shown = await _fill(page, f"""<h1>Create your account</h1><form><label for="em">Email</label><input id="em">
      {NAMES}<button type="submit">Create account</button></form>""")
    assert shown == {"em": "", "fn": "Ada", "ln": "Test"}


async def test_a_field_the_user_cleared_stays_empty(page):
    body = f'<form>{NAMES}<label>Phone *<input class="p" type="tel"></label></form>'
    _, shown = await _fill(page, body, skip=["Phone *"])        # the watcher's key for it keeps the "*"
    assert shown["2"] == ""
    _, shown = await _fill(page, body)
    assert shown["2"] == "5550100"


async def _settle(page, ignored, site="jobs.example.com"):
    return await page_prep.wait_until_settled(_Session(page), ignored, site)


@pytest.mark.parametrize("extra", [
    '<div class="file-uploader" style="width:300px;height:60px;border:1px dashed">Attach resume</div>',
    '<label>Years</label><span class="ui-spinner"><input type="number" style="width:80px"></span>',
    '<div class="page-loader" style="position:fixed;inset:0;opacity:0;pointer-events:none">'
    '<div class="spin" style="width:40px;height:40px"></div></div>',
])
async def test_things_that_only_look_like_loaders_are_not_waited_for(page, extra):
    await page.set_content(f"<h1>Apply</h1><form>{NAMES}</form>{extra}")
    assert await _settle(page, set()) < 2


async def test_an_animated_loading_text_that_never_goes_is_waited_for_once(page, monkeypatch):
    monkeypatch.setattr(page_prep, "SETTLE_BUSY_SECONDS", 2.0)
    await page.set_content(f"""<h1>Apply</h1><form>{NAMES}</form><span id="d">Loading</span>
      <script>let n = 0; setInterval(() => {{ document.getElementById('d').textContent = 'Loading' + '.'.repeat(++n % 4); }}, 300);</script>""")
    ignored = set()
    assert await _settle(page, ignored) >= 2
    later = [await _settle(page, ignored) for _ in range(3)]
    assert max(later) < 1.5, later


async def test_a_real_spinner_behind_an_ignored_one_is_still_waited_for(page):
    await page.set_content(f"""<h1>Apply</h1><div class="loading-spinner" style="width:40px;height:40px"></div>
      <div id="sp" class="page-loader" style="width:40px;height:40px"></div><div id="app"></div>
      <script>setTimeout(() => {{ document.getElementById('sp').remove();
        document.getElementById('app').innerHTML = '<input id="late">'; }}, 3000);</script>""")
    ignored = {("jobs.example.com", "DIV loading-spinner")}
    start = time.monotonic()
    await _settle(page, ignored)
    assert time.monotonic() - start >= 2.5
    assert await page.evaluate("!!document.getElementById('late')")
