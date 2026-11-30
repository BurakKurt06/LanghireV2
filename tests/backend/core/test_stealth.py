"""Tests for the anti-detection helpers and the settings switches that gate them.

Covers only the new behaviour: stealth launch flags, the injected patch script,
randomised human delays, and that every new switch defaults to preserving the
app's previous behaviour.
"""
import asyncio

import pytest

import core.shared_config as shared_config
from core.config import load_settings, save_settings
from core.stealth import (
    STEALTH_ARGS,
    human_delay,
    human_delay_seconds,
)


# ── Defaults: new switches must not change existing behaviour ───────────────
class TestSettingsDefaults:
    def test_job_collection_is_on_by_default(self, data_dir):
        assert load_settings()["job_collection_enabled"] is True

    def test_stealth_is_off_by_default(self, data_dir):
        assert load_settings()["stealth_enabled"] is False

    def test_human_delay_is_off_by_default(self, data_dir):
        assert load_settings()["human_delay_enabled"] is False

    def test_human_delay_window_defaults_to_5_15(self, data_dir):
        s = load_settings()
        assert s["human_delay_min"] == 5
        assert s["human_delay_max"] == 15

    def test_captcha_is_off_by_default_with_no_key(self, data_dir):
        # Off because no key is saved, not because of a stored switch: the user's decision
        # (2026-11) is 2Captcha by default once a key is saved, and a stored False read as
        # "switched off" kept it off after a key was saved (core.captcha.solver_enabled).
        from core.captcha import solver_enabled
        s = load_settings()
        assert "captcha_solver_enabled" not in s
        assert s["captcha_api_key"] == ""
        assert solver_enabled(s) is False


class TestSettingsPersistence:
    def test_switches_round_trip(self, data_dir):
        save_settings({
            "job_collection_enabled": False,
            "stealth_enabled": True,
            "human_delay_enabled": True,
            "human_delay_min": 3,
            "human_delay_max": 9,
            "captcha_solver_enabled": True,
            "captcha_api_key": "k-123",
        })
        s = load_settings()
        assert s["job_collection_enabled"] is False
        assert s["stealth_enabled"] is True
        assert s["human_delay_enabled"] is True
        assert s["human_delay_min"] == 3
        assert s["human_delay_max"] == 9
        assert s["captcha_solver_enabled"] is True
        assert s["captcha_api_key"] == "k-123"

    def test_delay_bounds_are_clamped(self, data_dir):
        save_settings({"human_delay_min": -5, "human_delay_max": 9999})
        s = load_settings()
        assert s["human_delay_min"] == 0
        assert s["human_delay_max"] == 300

    def test_max_below_min_is_corrected(self, data_dir):
        """An inverted window would otherwise produce an empty range."""
        save_settings({"human_delay_min": 20, "human_delay_max": 5})
        s = load_settings()
        assert s["human_delay_max"] >= s["human_delay_min"]


# ── Launch flags ────────────────────────────────────────────────────────────
class TestStealthLaunchArgs:
    def test_no_extra_args_when_stealth_off(self, data_dir, monkeypatch):
        monkeypatch.setattr(shared_config, "load_runtime_settings", lambda: {"stealth_enabled": False})
        # Only the always-on removal of the flag Chrome warns about, the network guard, and the
        # request for English pages (2026-11: whatever language the computer is set to).
        from core import net_guard
        kwargs = shared_config.build_browser_kwargs()
        assert kwargs["ignore_default_args"] == ["--extensions-on-chrome-urls"]
        assert kwargs["args"] == net_guard.direct_args(block_mail=True) + list(net_guard.ENGLISH_ARGS)

    def test_launch_args_have_no_chrome_warning_flag(self, data_dir, monkeypatch):
        """Chrome shows an 'unsupported command-line flag' bar for --extensions-on-chrome-urls."""
        from browser_use.browser.profile import BrowserProfile
        for stealth in (False, True):
            monkeypatch.setattr(shared_config, "load_runtime_settings", lambda s=stealth: {"stealth_enabled": s})
            args = BrowserProfile(**shared_config.build_browser_kwargs()).get_args()
            assert "--extensions-on-chrome-urls" not in args

    def test_args_added_when_stealth_on(self, data_dir, monkeypatch):
        monkeypatch.setattr(shared_config, "load_runtime_settings", lambda: {"stealth_enabled": True})
        kwargs = shared_config.build_browser_kwargs()
        assert "args" in kwargs
        assert "--disable-blink-features=AutomationControlled" in kwargs["args"]

    def test_automation_controlled_flag_is_present(self):
        """The single most important flag: without it Chrome self-identifies."""
        joined = " ".join(STEALTH_ARGS)
        assert "AutomationControlled" in joined

    def test_args_list_is_copied_not_shared(self, data_dir, monkeypatch):
        """Callers must not be able to mutate the module-level list."""
        monkeypatch.setattr(shared_config, "load_runtime_settings", lambda: {"stealth_enabled": True})
        kwargs = shared_config.build_browser_kwargs()
        kwargs["args"].append("--poisoned")
        assert "--poisoned" not in STEALTH_ARGS


# ── Injected patch script ───────────────────────────────────────────────────
class TestStealthScript:
    @pytest.mark.parametrize("signal", [
        "webdriver",           # the most-checked automation flag
        "languages",
        "plugins",
        "chrome",
        "getParameter",        # WebGL vendor/renderer spoof
        "hardwareConcurrency",
    ])
    def test_script_patches_known_detection_signals(self, signal):
        from core.stealth import _STEALTH_JS
        assert signal in _STEALTH_JS

    def test_script_is_self_invoking(self):
        from core.stealth import _STEALTH_JS
        assert _STEALTH_JS.strip().startswith("(()")

    async def test_apply_stealth_never_raises(self):
        """A browser failure must not abort an application run."""
        from core.stealth import apply_stealth

        class Boom:
            async def _cdp_add_init_script(self, script):
                raise RuntimeError("no cdp")

        assert await apply_stealth(Boom()) is False

    async def test_apply_stealth_returns_true_on_success(self):
        from core.stealth import apply_stealth
        captured = {}

        class Fake:
            async def _cdp_add_init_script(self, script):
                captured["script"] = script
                return "id-1"

        assert await apply_stealth(Fake()) is True
        assert "webdriver" in captured["script"]


# ── Randomised delays ───────────────────────────────────────────────────────
class TestHumanDelay:
    def test_delay_falls_inside_the_window(self):
        for _ in range(50):
            assert 5.0 <= human_delay_seconds(5, 15) <= 15.0

    def test_delay_varies(self):
        """A constant delay would defeat the point."""
        values = {round(human_delay_seconds(5, 15), 4) for _ in range(30)}
        assert len(values) > 1

    def test_inverted_window_does_not_raise(self):
        assert human_delay_seconds(15, 5) == 15.0

    def test_negative_min_is_floored_at_zero(self):
        assert human_delay_seconds(-10, 0) == 0.0

    async def test_zero_window_does_not_sleep(self):
        delay = await human_delay(0, 0)
        assert delay == 0.0

    async def test_maybe_human_delay_is_a_noop_when_disabled(self, monkeypatch):
        monkeypatch.setattr(
            shared_config, "load_runtime_settings", lambda: {"human_delay_enabled": False}
        )
        assert await shared_config.maybe_human_delay() == 0.0

    async def test_maybe_human_delay_sleeps_when_enabled(self, monkeypatch):
        monkeypatch.setattr(
            shared_config,
            "load_runtime_settings",
            lambda: {"human_delay_enabled": True, "human_delay_min": 0.01, "human_delay_max": 0.02},
        )
        delay = await shared_config.maybe_human_delay("test")
        assert 0.01 <= delay <= 0.02


class TestWorkerStagger:
    """Worker launches are spaced out by the one delay system."""

    async def test_uses_the_fixed_pause_when_delays_are_off(self, monkeypatch):
        monkeypatch.setattr(
            shared_config, "load_runtime_settings", lambda: {"human_delay_enabled": False}
        )
        slept = {}

        async def fake_sleep(s):
            slept["for"] = s

        monkeypatch.setattr(shared_config.asyncio, "sleep", fake_sleep)
        out = await shared_config.worker_stagger(default_seconds=5)
        assert out == 5
        assert slept["for"] == 5

    async def test_uses_the_randomised_window_when_delays_are_on(self, monkeypatch):
        monkeypatch.setattr(
            shared_config,
            "load_runtime_settings",
            lambda: {"human_delay_enabled": True, "human_delay_min": 0.01, "human_delay_max": 0.02},
        )
        out = await shared_config.worker_stagger(default_seconds=5)
        assert 0.01 <= out <= 0.02


class TestStaggerDelayRemoved:
    """The dead `stagger_delay` setting is gone; one delay system remains."""

    def test_not_in_defaults(self, data_dir):
        assert "stagger_delay" not in load_settings()

    def test_human_delay_settings_are_the_replacement(self, data_dir):
        s = load_settings()
        assert "human_delay_enabled" in s
        assert "human_delay_min" in s
        assert "human_delay_max" in s


# ── Stealth gating ──────────────────────────────────────────────────────────
class TestMaybeApplyStealth:
    async def test_skipped_when_disabled(self, monkeypatch):
        monkeypatch.setattr(
            shared_config, "load_runtime_settings", lambda: {"stealth_enabled": False}
        )
        started = {"n": 0}

        class Fake:
            async def start(self):
                started["n"] += 1

        assert await shared_config.maybe_apply_stealth(Fake()) is False
        # Must not even start the browser when the switch is off.
        assert started["n"] == 0

    async def test_browser_failure_is_swallowed(self, monkeypatch):
        monkeypatch.setattr(
            shared_config, "load_runtime_settings", lambda: {"stealth_enabled": True}
        )

        class Boom:
            async def start(self):
                raise RuntimeError("launch failed")

        assert await shared_config.maybe_apply_stealth(Boom()) is False


def test_stealth_keeps_site_isolation():
    """Turning off IsolateOrigins/site-per-process would let one site's page read another's data in memory."""
    from core import stealth
    joined = " ".join(stealth.STEALTH_ARGS)
    assert "IsolateOrigins" not in joined and "site-per-process" not in joined
    assert "--disable-site-isolation-trials" not in joined and "--disable-web-security" not in joined
    assert "--disable-blink-features=AutomationControlled" in stealth.STEALTH_ARGS


def test_the_application_browsers_rule_script_keeps_gmail_and_private_addresses_out_of_reach():
    """The application browser connects by itself (no proxy, no gate); this script is what keeps
    the agent out of Gmail. Run as a browser runs it (a PAC script), without any name lookups."""
    import json
    import shutil
    import subprocess
    from core import net_guard
    node = shutil.which("node")
    if node is None:
        import pytest
        pytest.skip("node not installed")
    helpers = r"""
    const vm = require('vm');
    const ctx = { dnsDomainIs: (h, s) => h.endsWith(s),
      shExpMatch: (h, p) => new RegExp('^' + p.replace(/\./g, '\\.').replace(/\*/g, '.*') + '$').test(h),
      dnsResolve: () => { throw new Error('no lookups'); }, dnsResolveEx: () => { throw new Error('no lookups'); } };
    vm.createContext(ctx);
    """
    blocked = ["mail.google.com", "MAIL.GOOGLE.COM.", "gmail.com", "inbox.google.com", "x.mail.google.com",
               "10.0.0.5", "192.168.1.1", "172.16.0.9", "169.254.169.254", "127.0.0.1", "[::1]", "2130706433",
               "0x7f000001", "intranet", "printer.local", "nas.internal", "localhost",
               # Google's account pages too (2026-11-23): agent browsers are signed in to Google.
               "myaccount.google.com", "passwords.google.com", "takeout.google.com", "MYACCOUNT.GOOGLE.COM."]
    direct = ["acme.wd5.myworkdayjobs.com", "career4.successfactors.com", "job-boards.greenhouse.io",
              "accounts.google.com", "docs.google.com", "drive.google.com", "www.google.com", "8.8.8.8", "notgmail.com", "mail.google.com.example.org"]

    def run(script, hosts):
        program = (helpers + "vm.runInContext(" + json.dumps(script) + ", ctx);"
                   + "console.log(JSON.stringify(" + json.dumps(hosts) + ".map(h => ctx.FindProxyForURL('https://' + h + '/', h))));")
        return json.loads(subprocess.run([node, "-e", program], capture_output=True, text=True, check=True).stdout)

    agent = net_guard.direct_pac_script(block_mail=True)
    assert run(agent, blocked) == [net_guard.DEAD_PROXY] * len(blocked)
    assert run(agent, direct) == ["DIRECT"] * len(direct)
    # The app's own email reader reaches Gmail; an address the user allowed is reachable.
    reader = net_guard.direct_pac_script(block_mail=False, allowed_hosts=["nas.internal"])
    assert run(reader, ["mail.google.com", "nas.internal", "10.0.0.5"]) == ["DIRECT", "DIRECT", net_guard.DEAD_PROXY]


def test_the_gmail_rule_ignores_a_trailing_dot():
    """'mail.google.com.' is the same host; the proxy script used to send it DIRECT."""
    import json
    import shutil
    import subprocess
    from core import net_guard
    node = shutil.which("node")
    if node is None:
        import pytest
        pytest.skip("node not installed")
    helpers = r"""
    const vm = require('vm');
    const ipv4 = x => x.split('.').reduce((v, p) => (v * 256 + Number(p)) >>> 0, 0);
    const ctx = { dnsDomainIs: (h, s) => h.endsWith(s), isPlainHostName: h => !h.includes('.'),
      shExpMatch: (h, p) => new RegExp('^' + p.replace(/\./g, '\.').replace(/\*/g, '.*') + '$').test(h),
      dnsResolveEx: h => '142.250.190.5', isInNet: (a, b, m) => ((ipv4(a) & ipv4(m)) >>> 0) === ((ipv4(b) & ipv4(m)) >>> 0) };
    vm.createContext(ctx);
    """
    hosts = ["mail.google.com", "mail.google.com.", "MAIL.GOOGLE.COM..", "localhost.", "jobs.example.com."]
    program = (helpers + "vm.runInContext(" + json.dumps(net_guard.pac_script(True)) + ", ctx);"
               + "console.log(JSON.stringify(" + json.dumps(hosts) + ".map(h => ctx.FindProxyForURL('https://' + h + '/', h))));")
    results = json.loads(subprocess.run([node, "-e", program], capture_output=True, text=True, check=True).stdout)
    assert results[:4] == [net_guard.DEAD_PROXY] * 4
    assert results[4] == "DIRECT"
