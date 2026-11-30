"""Page work done in code before each AI step (page_prep): the parts that need no browser.

The real-browser tests are in tests/backend/cli/test_page_prep_live.py.
"""
import asyncio
import json

from core import page_prep


def test_standard_values_come_from_the_profile_and_leave_out_empty_ones():
    values = page_prep.standard_values({
        "name": "  Ada  Q.  Test ", "email": "ada@example.com", "phone": "5550100",
        "address": {"street": "12 Example St", "city": "", "zip": "62701"},
        "screening": {"linkedin_url": "https://www.linkedin.com/in/ada-test-example"}})
    assert values == {"first": "Ada Q.", "last": "Test", "full": "Ada Q. Test", "email": "ada@example.com",
                      "email2": "ada@example.com", "phone": "5550100", "street": "12 Example St", "zip": "62701",
                      "linkedin": "https://www.linkedin.com/in/ada-test-example"}
    # One word isn't a first and last name: no name field is filled from it.
    assert "first" not in page_prep.standard_values({"name": "Ada"})
    assert "full" not in page_prep.standard_values({"name": "Ada"})
    assert page_prep.standard_values(None) == {}
    assert page_prep.standard_values({"address": "not a dict", "screening": None}) == {}


def test_the_note_names_the_fields_filled_and_nothing_when_none_were():
    note = page_prep.filled_note([("first", "First Name"), ("email", "Email")])
    assert note.startswith("FILLED BY THE APP") and "'First Name', 'Email'" in note
    assert "user's instructions" in note
    assert page_prep.filled_note([]) == ""


class _Looks:
    """Stands in for the page: each look returns the next state (the last one repeats)."""

    def __init__(self, states):
        self.states, self.calls = list(states), 0

    async def __call__(self, session, function, *args, await_promise=False):
        assert await_promise
        self.calls += 1
        return json.dumps(self.states[min(self.calls, len(self.states)) - 1])


def test_a_loading_page_is_waited_for_and_a_settled_one_is_not(monkeypatch):
    looks = _Looks([{"busy": "DIV spinner", "changes": 0, "ready": "complete"}] * 3 +
                   [{"busy": "", "changes": 0, "ready": "complete"}])
    monkeypatch.setattr(page_prep.browser_policy, "evaluate", looks)
    ignored = set()
    asyncio.run(page_prep.wait_until_settled(object(), ignored, "jobs.example.com"))
    assert looks.calls == 4 and ignored == set()

    settled = _Looks([{"busy": "", "changes": 0, "ready": "complete"}])
    monkeypatch.setattr(page_prep.browser_policy, "evaluate", settled)
    asyncio.run(page_prep.wait_until_settled(object(), set(), "jobs.example.com"))
    assert settled.calls == 1                       # one look, no wait


def test_an_indicator_that_never_goes_away_is_waited_out_once_per_site(monkeypatch):
    monkeypatch.setattr(page_prep, "SETTLE_BUSY_SECONDS", 0.5)
    stuck = _Looks([{"busy": "DIV loading-spinner", "changes": 0, "ready": "complete"}])
    monkeypatch.setattr(page_prep.browser_policy, "evaluate", stuck)
    ignored = set()
    asyncio.run(page_prep.wait_until_settled(object(), ignored, "jobs.example.com"))
    assert ignored == {("jobs.example.com", "DIV loading-spinner")}
    first = stuck.calls
    asyncio.run(page_prep.wait_until_settled(object(), ignored, "jobs.example.com"))
    assert stuck.calls == first + 1                 # the next look doesn't wait for it again
    # Another site's same-looking indicator is still waited for.
    asyncio.run(page_prep.wait_until_settled(object(), ignored, "other.example.org"))
    assert ("other.example.org", "DIV loading-spinner") in ignored


def test_a_page_that_keeps_changing_is_waited_for_a_few_seconds_at_most(monkeypatch):
    monkeypatch.setattr(page_prep, "SETTLE_CHANGING_SECONDS", 0.3)
    busy = _Looks([{"busy": "", "changes": 50, "ready": "complete"}])
    monkeypatch.setattr(page_prep.browser_policy, "evaluate", busy)
    waited = asyncio.run(page_prep.wait_until_settled(object(), set(), "jobs.example.com"))
    assert 0.3 <= waited < 2


def test_a_page_that_cannot_be_read_is_not_waited_for(monkeypatch):
    async def broken(*args, **kwargs):
        raise RuntimeError("no page")

    monkeypatch.setattr(page_prep.browser_policy, "evaluate", broken)
    assert asyncio.run(page_prep.wait_until_settled(object(), set(), "jobs.example.com")) < 1
    assert asyncio.run(page_prep.fill_standard_fields(object(), {"email": "ada@example.com"})) == []
