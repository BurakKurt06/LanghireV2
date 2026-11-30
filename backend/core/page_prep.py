"""Page work done in code before each AI step, so no AI request is spent on it (user, 2026-11-29).

In the user's own run logs, 7% of all AI steps did nothing but wait for a page that was still
loading (a Workday section, a sign-in, a resume import: the page already showed its header, so
the blank-page wait let it through), and thousands of typing actions went into the same few
profile fields. So, before the AI looks at a page:

- wait_until_settled: wait while the page shows a loading indicator (a spinner, an indeterminate
  progress bar, aria-busy, "Loading...") or is still changing. Bounded: at most
  SETTLE_BUSY_SECONDS for an indicator, and one that never goes away is not waited for again on
  that site (other indicators there still are); at most SETTLE_CHANGING_SECONDS for a page that
  keeps changing (a carousel, a clock).
- fill_standard_fields: type the profile's name, email, phone, street, city, ZIP and LinkedIn
  into an application form's EMPTY, visible fields with exactly those labels. Only on a page with
  a name field (not a job search or a job-alert box), only the first field of each kind (a
  reference's email further down stays empty), nothing under a heading about someone else (a
  reference, an emergency contact), no hidden anti-bot trap, never on a page with a password box,
  no email on a sign-in / sign-up page (those take the account email: the agent handles them),
  never a field the user changed, nothing longer than the field takes, no number written with its
  country code where the page asks for that code separately, and the page's own scripts get the
  usual input/change events.
"""
from __future__ import annotations

import asyncio
import json

from . import browser_policy

try:
    from core.config import split_name
except ImportError:  # pragma: no cover
    from backend.core.config import split_name

SETTLE_BUSY_SECONDS = 10.0
SETTLE_CHANGING_SECONDS = 3.0
SETTLE_CHANGES = 3          # nodes added/removed in one 0.4 s look that count as "still changing"

# One look at the page: the first visible loading indicator not in `ignored` (described, "" for
# none) and how much changed in 0.4 s. Open shadow roots (Workday) are looked into.
# Review of 2026-11-29: class names are matched as words (a "file-uploader" box or a "ui-spinner"
# number field isn't loading), something holding form fields isn't a loader, a faded-out overlay
# isn't shown, and a "Loading..." text is described without its animated dots.
_SETTLE_JS = r"""(ignored) => new Promise((resolve) => {
  const skip = new Set(ignored || []);
  const roots = [];
  const collect = (root) => { roots.push(root); for (const el of root.querySelectorAll('*')) if (el.shadowRoot) collect(el.shadowRoot); };
  collect(document);
  const vw = innerWidth, vh = innerHeight;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) return false;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement || (e.getRootNode && e.getRootNode().host) || null) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity || '1') < 0.05) return false;
    }
    return true;
  };
  const WORD = /(^|[-_])(spinner|spin|loader|loading|skeleton|shimmer)([-_]|$)/i;
  const NOT_LOADING = /upload|download|lazy|ui-spinner|spinbutton/i;
  const named = (value) => String(value || '').split(/\s+/).some((t) => WORD.test(t) && !NOT_LOADING.test(t));
  const indicator = (el) => {
    if (el === document.body || el === document.documentElement) return false;
    if (el.getAttribute('aria-busy') === 'true') return true;
    if (el.getAttribute('role') === 'progressbar' && !el.hasAttribute('aria-valuenow')) return true;
    if (el.tagName === 'PROGRESS' && !el.hasAttribute('value')) return true;
    const auto = el.getAttribute('data-automation-id') || '';
    if (!(/loading|spinner/i.test(auto) || named(el.getAttribute('class')) || named(el.id))) return false;
    return !el.querySelector('input, select, textarea, button');
  };
  const describe = (el) => (el.tagName + ' ' + (el.getAttribute('data-automation-id') || el.id || el.getAttribute('class') ||
    el.getAttribute('role') || '')).slice(0, 80);
  const WORDS = /^(loading|please wait|processing|uploading|saving|submitting|one moment)\b[\s.…!]*$/i;
  let busy = '';
  for (const root of roots) {
    for (const el of root.querySelectorAll('*')) {
      if (indicator(el)) {
        const d = describe(el);
        if (!skip.has(d) && shown(el)) { busy = d; break; }
      } else if (el.childElementCount === 0 && /^(DIV|SPAN|P|H1|H2|H3|H4|STRONG)$/.test(el.tagName)) {
        const words = (el.textContent || '').trim();
        if (WORDS.test(words)) {
          const d = describe(el) + ' ' + words.replace(/[\s.…!]+$/, '').toLowerCase();
          if (!skip.has(d) && shown(el)) { busy = d; break; }
        }
      }
    }
    if (busy) break;
  }
  let changes = 0;
  const watch = new MutationObserver((list) => {
    for (const m of list) changes += m.addedNodes.length + m.removedNodes.length + (m.type === 'characterData' ? 1 : 0);
  });
  for (const root of roots) watch.observe(root, { childList: true, subtree: true, characterData: true });
  setTimeout(() => { watch.disconnect(); resolve(JSON.stringify({ busy, changes, ready: document.readyState })); }, 400);
})"""


async def wait_until_settled(browser_session, ignored: set, site: str) -> float:
    """Wait (in code) until the page has loaded what it's loading; the seconds waited.

    `ignored` holds (site, indicator) pairs already waited out to the limit: that indicator isn't
    waited for again on that site, while any other one still is (the caller keeps the set for the
    run, so the next job on the site doesn't pay for it again)."""
    loop = asyncio.get_running_loop()
    start = loop.time()
    while True:
        known = sorted(d for s, d in ignored if s == site)
        try:
            raw = await asyncio.wait_for(
                browser_policy.evaluate(browser_session, _SETTLE_JS, known, await_promise=True), 5)
            state = json.loads(raw) if isinstance(raw, str) else {}
            if not isinstance(state, dict):
                break
        except Exception:
            break
        elapsed = loop.time() - start
        busy = str(state.get("busy") or "")
        if busy and (site, busy) not in ignored:
            if elapsed < SETTLE_BUSY_SECONDS:
                await asyncio.sleep(0.2)
                continue
            ignored.add((site, busy))
        changing = int(state.get("changes") or 0) >= SETTLE_CHANGES or state.get("ready") == "loading"
        if not changing or elapsed >= SETTLE_CHANGING_SECONDS:
            break
    return loop.time() - start


def standard_values(profile: dict | None) -> dict[str, str]:
    """The profile's values for the standard fields (kind -> value), empty ones left out."""
    profile = profile or {}
    name = " ".join(str(profile.get("name") or "").split())
    first, last = split_name(name)
    address = profile.get("address") if isinstance(profile.get("address"), dict) else {}
    screening = profile.get("screening") if isinstance(profile.get("screening"), dict) else {}
    email = str(profile.get("email") or "").strip()
    values = {"first": first, "last": last, "full": name if first else "", "email": email, "email2": email,
              "phone": str(profile.get("phone") or "").strip(), "street": str(address.get("street") or "").strip(),
              "city": str(address.get("city") or "").strip(), "zip": str(address.get("zip") or "").strip(),
              "linkedin": str(screening.get("linkedin_url") or "").strip()}
    return {kind: value for kind, value in values.items() if value}


# Fills the standard fields it finds (see the module docstring). Arguments: {kind: value} and the
# keys (id, name or label) of fields the user changed. Returns {"filled": [[kind, label]], "kinds": n,
# "password": bool}.
_FILL_JS = r"""(values, skip) => {
  const text = (el) => (el ? (el.innerText || el.textContent || '') : '').replace(/\s+/g, ' ').trim();
  const clean = (label) => String(label || '').toLowerCase().replace(/[*✱∗⁎＊]/g, ' ')
    .replace(/\((required|optional)\)/g, ' ').replace(/\b(required|optional)$/g, ' ').replace(/[: ]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const fields = [];
  const roots = [];
  const walk = (root) => {
    roots.push(root);
    for (const el of root.querySelectorAll('*')) {
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') fields.push([el, root]);
      if (el.shadowRoot) walk(el.shadowRoot);
      if (el.tagName === 'IFRAME') { try { if (el.contentDocument) walk(el.contentDocument); } catch (e) {} }
    }
  };
  walk(document);
  const labelOf = (el, root) => {
    if (el.id) {
      const sel = 'label[for="' + CSS.escape(el.id) + '"]';
      const l = (root.querySelector && root.querySelector(sel)) || document.querySelector(sel);
      if (l && text(l)) return text(l);
    }
    const wrap = el.closest('label');
    if (wrap && text(wrap)) return text(wrap);
    const ids = el.getAttribute('aria-labelledby');
    if (ids) {
      const t = ids.split(/\s+/).map((id) => text((root.getElementById && root.getElementById(id)) || document.getElementById(id))).join(' ').trim();
      if (t) return t;
    }
    return el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
  };
  // Visible to a person: not hidden, faded out, aria-hidden, inert, tiny or off the page (an anti-bot trap).
  const docWidth = Math.max(document.documentElement.scrollWidth, innerWidth);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.right <= 0 || r.bottom <= 0 || r.left >= docWidth) return false;
    if (el.getAttribute('tabindex') === '-1') return false;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement || (e.getRootNode && e.getRootNode().host) || null) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity || '1') < 0.05) return false;
      if (e.getAttribute('aria-hidden') === 'true' || e.inert || e.hidden) return false;
    }
    return true;
  };
  const PASSWORD = /pass(word|wort|code)|\bpwd\b|kennwort|contrase|mot de passe|wachtwoord|parola|[şs]ifre/i;
  for (const [el, root] of fields) {
    if (el.tagName !== 'INPUT') continue;
    const type = (el.getAttribute('type') || '').toLowerCase();
    const auto = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (type === 'password' || /(current|new)-password/.test(auto) ||
        PASSWORD.test(labelOf(el, root) + ' ' + (el.name || '') + ' ' + (el.id || '')))
      return JSON.stringify({ filled: [], kinds: 0, password: true });
  }
  const KINDS = [
    ['first', /^(legal |your )?(first|given) name(\(s\))?( \(legal\))?$/, ['given-name']],
    ['last', /^(legal |your )?(last|family) name( \(legal\))?$|^surname$/, ['family-name']],
    ['full', /^(your )?(full|legal|full legal) name$/, ['name']],
    ['email2', /^(confirm|re-?enter|verify|repeat|retype) (your )?e-?mail( address)?$/, []],
    ['email', /^(your |personal )?e-?mail( address)?$/, ['email']],
    ['phone', /^(mobile |cell |primary |personal )?(phone|telephone|mobile|cell)( phone)?( number)?$/, ['tel', 'tel-national']],
    ['street', /^(street )?address( line)?( 1)?$|^street( address)?$/, ['address-line1', 'street-address']],
    ['city', /^(city|town|city\/town|city or town)$/, ['address-level2']],
    ['zip', /^(zip|postal|zip\/postal|postal\/zip)( code)?$|^postcode$/, ['postal-code']],
    ['linkedin', /^linkedin( profile)?( url| link| address)?$/, []],
  ];
  const NOT_MINE = /prefer|nick|middle|maiden|former|previous|other|alternat|secondary|local|kana|phonetic|refer|emergency|manager|supervisor|parent|guardian|spouse|company|employer|recruiter|school|university|college/;
  // A heading over the field about someone else, or about something that isn't the application.
  const SOMEONE_ELSE = /refer|emergency|contact person|next of kin|supervisor|manager|guardian|parent|spouse|recruiter|job alert|newsletter|subscri|talent (community|network|pool)|search/i;
  const HONEYPOT = /honeypot|robots only|leave (this )?(field )?(blank|empty)|do not (fill|enter)|if you'?re human/i;
  const headings = new Map();
  for (const root of roots) headings.set(root, Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6, legend, [role="heading"]')));
  const headingOver = (el, root) => {
    let last = null;
    for (const h of headings.get(root) || []) {
      if (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) last = h; else break;
    }
    return last ? text(last) : '';
  };
  const group = (el) => {
    const box = el.closest('fieldset, section, [role="group"], [role="region"]');
    if (!box) return '';
    const legend = box.querySelector('legend');
    return (legend ? text(legend) : '') + ' ' + (box.getAttribute('aria-label') || '');
  };
  // Sign-in / sign-up pages take the account email: no email is filled there (a button or heading says so).
  const ACCOUNT = /\b(sign ?in|log ?in|sign ?up|register|create (an |your |new )?account)\b/i;
  let accountPage = false;
  for (const root of roots) {
    for (const el of root.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"], h1, h2, h3, [role="heading"]')) {
      if (ACCOUNT.test(text(el) || el.value || '') && visible(el)) { accountPage = true; break; }
    }
    if (accountPage) break;
  }
  // The page asks for the phone's country code in a field of its own (a select, or Workday's list
  // button "Country Phone Code"): a number written with its country code is left to the agent.
  let phoneCode = false;
  const CODE = /(country|phone|dial(l?ing)?)( phone)? code|country\/region/i;
  for (const root of roots) {
    for (const el of root.querySelectorAll('label, legend, select, [role="combobox"], button[aria-haspopup]')) {
      if (CODE.test(text(el) + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.name || '') + ' ' + (el.id || ''))) {
        phoneCode = true;
        break;
      }
    }
    if (phoneCode) break;
  }
  const skipped = new Set((skip || []).map(clean).filter(Boolean));
  const first = {};          // kind -> [el, label, placeholder]: the first visible field of each kind decides
  for (const [el, root] of fields) {
    if (el.tagName !== 'INPUT' || !visible(el)) continue;
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (!['', 'text', 'email', 'tel', 'url'].includes(type)) continue;
    const raw = labelOf(el, root);
    const label = clean(raw);
    if (HONEYPOT.test(raw + ' ' + (el.name || '') + ' ' + (el.id || ''))) continue;
    const auto = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).pop();
    const kind = (KINDS.find(([, re, tokens]) => re.test(label) || (auto && tokens.includes(auto))) || [])[0];
    if (!kind || first[kind]) continue;
    if (NOT_MINE.test(label) || SOMEONE_ELSE.test(group(el)) || SOMEONE_ELSE.test(headingOver(el, root))) continue;
    first[kind] = [el, raw.replace(/\s*[*✱∗⁎＊]\s*/g, ' ').trim(), clean(el.getAttribute('placeholder'))];
  }
  const kinds = Object.keys(first).length;
  const filled = [];
  // An application form asks for the name: a job search or a job-alert box doesn't.
  if (kinds < 2 || !(first.first || first.last || first.full)) return JSON.stringify({ filled, kinds, password: false });
  for (const [kind, [el, label, placeholder]] of Object.entries(first)) {
    const value = values[kind];
    if (!value || (el.value || '').trim() || el.disabled || el.readOnly) continue;
    if ((kind === 'email' || kind === 'email2') && accountPage) continue;
    if (kind === 'phone' && phoneCode && /^\s*(\+|00)/.test(value)) continue;
    // One "Address" box may want the whole address; the street goes only beside a city or ZIP field.
    if (kind === 'street' && (!(first.city || first.zip) || /city|zip|postal|state/.test(placeholder))) continue;
    if (el.maxLength > 0 && value.length > el.maxLength) continue;      // a split phone, a 5-digit ZIP box
    if (el.getAttribute('role') === 'combobox' || /list|both/.test(el.getAttribute('aria-autocomplete') || '') || el.hasAttribute('list')) continue;
    if (el.closest('[role="search"]')) continue;
    if (skipped.has(clean(el.id)) || skipped.has(clean(el.name)) || skipped.has(clean(label))) continue;
    const proto = Object.getPrototypeOf(el);
    const setter = (Object.getOwnPropertyDescriptor(proto, 'value') ||
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')).set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new FocusEvent('blur'));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
    if (el.value === value) filled.push([kind, label.slice(0, 60)]);
  }
  return JSON.stringify({ filled, kinds, password: false });
}"""


async def fill_standard_fields(browser_session, values: dict[str, str], skip: list[str] | None = None) -> list[tuple[str, str]]:
    """Fill the page's empty standard fields from `values`; the (kind, label) pairs filled."""
    if not values:
        return []
    try:
        raw = await asyncio.wait_for(browser_policy.evaluate(browser_session, _FILL_JS, values, list(skip or [])), 8)
        result = json.loads(raw) if isinstance(raw, str) else {}
    except Exception:
        return []
    if not isinstance(result, dict):
        return []
    return [(str(kind), str(label)) for kind, label in result.get("filled") or []]


def filled_note(filled: list[tuple[str, str]]) -> str:
    """The next step's note naming the fields code just filled ("" for none)."""
    if not filled:
        return ""
    names = ", ".join(f"'{label}'" for _kind, label in filled)
    return (f"FILLED BY THE APP from the profile, just now: {names}. These are done: don't type them again. Change "
            "one only if the FORM CHECK says it's wrong or the user's instructions ask for another value.")
