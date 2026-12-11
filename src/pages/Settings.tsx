import { useState, useEffect, useCallback, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import type { SiteAccount } from "../lib/api";
import { Check, Loader2, FolderOpen, X, Upload, Trash2, Sun, Moon, Monitor } from "lucide-react";
import {
  getSettings, saveSettings, getPlugins, togglePlugin, removePlugin, importPlugin, getBrowsers,
  getEmployerPasswordSites, revealEmployerPassword, forgetSiteAccount, getProfile, patchProfile, getInbox, setInboxSchedule, revealSecret,
  apiErrorMessage,
} from "../lib/api";
import { rememberCrashReportConsent } from "../lib/crashReports";
import { getStoredTheme, setTheme, type ThemeMode } from "../lib/theme";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { PageHeader, PageSkeleton, PasswordInput } from "../components/ui";
import TagInput from "../components/ui/TagInput";
import LoginCards from "../components/LoginCards";
import LLMSettingsForm from "../components/forms/LLMSettingsForm";
import JobSearchForm from "../components/JobSearchForm";
import { withDefaults } from "../lib/jobSearch";
import { INBOX_SCHEDULE_LABELS } from "../lib/inbox";
import { PROFILE_SETTINGS_FIELDS } from "../lib/profileFields";
import { SETTINGS_SECTIONS, resolveSection, type SettingsSectionId } from "../lib/settingsSections";
import LogsSection from "../components/LogsSection";
import { ResumePathInput } from "../components/ResumeFile";
import FeedbackSection from "../components/FeedbackSection";
import { TAILOR_OPTION_LABELS, loadAutoTailor, loadTailorOptions, saveAutoTailor, saveTailorOptions } from "../lib/tailoring";
import type {
  PluginConfig, InstalledBrowser, OtherDocument, CandidateProfile, InboxStatus, TailorOptions,
} from "../lib/types";

// The app's version, put in from package.json by vite.config.ts (`define`). Declared in
// src/vite-env.d.ts too; repeated here because the tests' tsconfig doesn't include that file.
declare const __APP_VERSION__: string;

type ProfileSettings = Pick<CandidateProfile, (typeof PROFILE_SETTINGS_FIELDS)[number]>;

/** The profile fields Settings edits and saves (the backend keeps the rest as it is). */
const ownProfileFields = (profile: CandidateProfile): Partial<CandidateProfile> =>
  Object.fromEntries(PROFILE_SETTINGS_FIELDS.map((key) => [key, profile[key]]));

/** Jobs at the same time: 1 to this (backend core.config.MAX_PARALLEL_JOBS). */
const MAX_PARALLEL_JOBS = 16;

export default function SettingsPage() {
  const { t } = useTranslation("settings");
  const { t: tp } = useTranslation("profile");
  const [params, setParams] = useSearchParams();
  const requested = params.get("section");
  // Old links (?section=job-sources, browser, appearance, logs, feedback) open the merged category.
  const section: SettingsSectionId = resolveSection(requested);

  const [resumePath, setResumePath] = useState("");
  const [blockedDomains, setBlockedDomains] = useState<string[]>([]);
  const [newDomain, setNewDomain] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [maxFailures, setMaxFailures] = useState(8);
  const [jobCollectionEnabled, setJobCollectionEnabled] = useState(true);
  const [stealthEnabled, setStealthEnabled] = useState(false);
  const [humanDelayEnabled, setHumanDelayEnabled] = useState(false);
  const [humanDelayMin, setHumanDelayMin] = useState(5);
  const [humanDelayMax, setHumanDelayMax] = useState(15);
  const [captchaEnabled, setCaptchaEnabled] = useState(false);
  const [captchaApiKey, setCaptchaApiKey] = useState("");
  const [telemetryEnabled, setTelemetryEnabled] = useState(false);
  const [theme, setThemeState] = useState<ThemeMode>(getStoredTheme());
  // Saves sent and not back yet (the status line says "Saving…" meanwhile).
  const [savesOnTheirWay, setSavesOnTheirWay] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Settings couldn't be read: no form (saving its defaults would replace them), just Retry.
  const [loadFailed, setLoadFailed] = useState(false);
  const [plugins, setPlugins] = useState<PluginConfig[]>([]);
  const [browser, setBrowser] = useState("");
  const [browserPath, setBrowserPath] = useState("");
  const [browsers, setBrowsers] = useState<InstalledBrowser[]>([]);
  const [otherDocuments, setOtherDocuments] = useState<OtherDocument[]>([]);
  const [fitCheckEnabled, setFitCheckEnabled] = useState(true);
  const [coverLetterBoxes, setCoverLetterBoxes] = useState(false);
  const [parallelJobs, setParallelJobs] = useState(1);
  // Profile fields edited here (job search, AI instructions); the profile's other fields are Profile's.
  // The profile couldn't be read: those fields aren't shown (saving them could replace the profile).
  const [profile, setProfile] = useState<CandidateProfile | null>(null);
  const [profileFailed, setProfileFailed] = useState(false);
  // What the backend has of the profile's Settings fields (set on load and after each save), so an
  // edit made while a save is on its way is still "changed" when that save comes back.
  const [savedProfileKey, setSavedProfileKey] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [newLocation, setNewLocation] = useState("");
  // Saved at once, as before: tailoring options (browser storage) and the Inbox schedule.
  const [autoTailor, setAutoTailor] = useState(loadAutoTailor);
  const [tailorOptions, setTailorOptions] = useState<TailorOptions>(loadTailorOptions);
  const [inboxSchedule, setInboxScheduleState] = useState<InboxStatus["schedule"] | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);

  // Each source loads (and retries) on its own: retrying one never replaces unsaved edits in another
  // (review R06). A source that failed shows its own error and Retry until it loads.
  const loadSettings = useCallback(() => getSettings().then((data) => {
        setResumePath(data.resume_path || "");
        setOtherDocuments(data.other_documents || []);
        setFitCheckEnabled(data.fit_check_enabled !== false);
        setCoverLetterBoxes(data.cover_letter_boxes === true);
        setParallelJobs(Math.max(1, Math.min(MAX_PARALLEL_JOBS, data.parallel_jobs || 1)));
        setBlockedDomains(data.blocked_domains || []);
        setMaxFailures(data.max_failures || 8);
        setTelemetryEnabled(data.telemetry_enabled === true);  // opt-in
        // Reconcile theme: a value saved on the backend wins over the local
        // default and is applied immediately.
        if (data.theme && data.theme !== getStoredTheme()) {
          setThemeState(data.theme);
          setTheme(data.theme);
        }
        const sens = data.sensitive_data || { email: "", password: "" };
        setEmail(sens.email || "");
        setPassword(sens.password || "");
        // New switches: fall back to the shipped defaults when absent, so an
        // older settings.json keeps today's behaviour.
        setJobCollectionEnabled(data.job_collection_enabled !== false);
        setStealthEnabled(data.stealth_enabled === true);
        setHumanDelayEnabled(data.human_delay_enabled === true);
        setHumanDelayMin(data.human_delay_min ?? 5);
        setHumanDelayMax(data.human_delay_max ?? 15);
        // On by default once a key is saved; off only when the user turned it off.
        setCaptchaEnabled(data.captcha_solver_enabled !== false);
        setCaptchaApiKey(data.captcha_api_key || "");
        setBrowser(data.browser || "");
        setBrowserPath(data.browser_path || "");
        setLoadFailed(false);
      }).catch(() => setLoadFailed(true)), []);
  const loadProfile = useCallback(() => getProfile().then((data) => {
        // The same defaults Profile fills in, so a save never writes a partial object.
        const loaded: CandidateProfile = {
          ...data,
          target_job_titles: data.target_job_titles || [],
          target_locations: data.target_locations || [],
          search_area: { center_zip: "", radius: "any", ...(data.search_area || {}) },
          job_search: withDefaults(data.job_search),
          notes: data.notes || "",
        };
        setProfile(loaded);
        setSavedProfileKey(JSON.stringify(ownProfileFields(loaded)));
        setProfileFailed(false);
      }).catch(() => setProfileFailed(true)), []);
  const loadLists = useCallback(() => Promise.all([
    getPlugins().then((res) => setPlugins(res.plugins || [])).catch(() => {}),
    getBrowsers().then((res) => setBrowsers(res.browsers || [])).catch(() => {}),
  ]), []);
  useEffect(() => {
    Promise.all([
      loadSettings(),
      loadProfile(),
      getInbox().then((data) => setInboxScheduleState(data.schedule)).catch(() => {}),
      loadLists(),
    ]).finally(() => setLoading(false));
  }, [loadSettings, loadProfile, loadLists]);
  useEffect(() => {
    const anchor = requested === "logs" ? "settings-logs" : requested === "feedback" ? "settings-feedback" : "";
    if (anchor && !loading) document.getElementById(anchor)?.scrollIntoView?.({ block: "start" });
  }, [requested, loading]);
  const retrySettings = () => { void loadSettings(); void loadLists(); };
  const retryProfile = () => { void loadProfile(); };

  const updateProfile = <K extends keyof ProfileSettings>(key: K, value: ProfileSettings[K]) => {
    setProfile((p) => (p ? { ...p, [key]: value } : p));
  };

  const addToList = (key: "target_job_titles" | "target_locations", value: string, clear: () => void) => {
    const text = value.trim();
    if (!text || !profile) return;
    if (!profile[key].includes(text)) updateProfile(key, [...profile[key], text]);
    clear();
  };

  const handleTogglePlugin = async (name: string, enabled: boolean) => {
    await togglePlugin(name, enabled);
    setPlugins((prev) => prev.map((p) => p.name === name ? { ...p, enabled } : p));
  };

  const handleRemovePlugin = async (name: string) => {
    await removePlugin(name);
    setPlugins((prev) => prev.filter((p) => p.name !== name));
  };

  const handleImportPlugin = async () => {
    const file = await open({ filters: [{ name: "YAML Plugin", extensions: ["yaml", "yml"] }] });
    if (file) {
      try {
        await importPlugin(file as string);
        const res = await getPlugins();
        setPlugins(res.plugins || []);
      } catch (e) {
        alert(e instanceof Error ? e.message : "Failed to import plugin");
      }
    }
  };

  const handleThemeChange = (mode: ThemeMode) => {
    setThemeState(mode);
    setTheme(mode); // apply + persist locally immediately
    saveSettings({ theme: mode }).catch(() => {}); // mirror to backend
  };

  const handleAutoTailorToggle = () => {
    const value = !autoTailor;
    setAutoTailor(value);
    saveAutoTailor(value);
  };

  const handleTailorOptionChange = (key: keyof TailorOptions) => {
    const updated = { ...tailorOptions, [key]: !tailorOptions[key] };
    setTailorOptions(updated);
    saveTailorOptions(updated);
  };

  const handleScheduleChange = async (schedule: InboxStatus["schedule"]) => {
    setScheduleError(null);
    const previous = inboxSchedule;
    setInboxScheduleState(schedule);
    try {
      await setInboxSchedule(schedule);
    } catch (e) {
      setInboxScheduleState(previous);
      setScheduleError(e instanceof Error ? e.message : String(e));
    }
  };

  const addDomain = () => {
    if (newDomain.trim() && !blockedDomains.includes(newDomain.trim())) {
      setBlockedDomains([...blockedDomains, newDomain.trim()]);
      setNewDomain("");
    }
  };

  const removeDomain = (d: string) => {
    setBlockedDomains(blockedDomains.filter((x) => x !== d));
  };

  // Everything this page saves by itself (the profile's fields go separately).
  const settingsPayload = {
        resume_path: resumePath,
        blocked_domains: blockedDomains,
        sensitive_data: { email, password },
        max_failures: maxFailures,
        telemetry_enabled: telemetryEnabled,
        theme,
        job_collection_enabled: jobCollectionEnabled,
        stealth_enabled: stealthEnabled,
        human_delay_enabled: humanDelayEnabled,
        human_delay_min: humanDelayMin,
        human_delay_max: humanDelayMax,
        captcha_solver_enabled: captchaEnabled,
        captcha_api_key: captchaApiKey,
        browser,
        browser_path: browserPath,
        other_documents: otherDocuments.filter((d) => d.path.trim()),
        fit_check_enabled: fitCheckEnabled,
        cover_letter_boxes: coverLetterBoxes,
        parallel_jobs: parallelJobs,
  };
  const payloadKey = JSON.stringify(settingsPayload);
  const savedKey = useRef<string | null>(null);
  // Set when a settings save comes back, only so that the autosave effect looks again: a change
  // made while that save was on its way was otherwise never saved (savedKey is a ref).
  const [settingsSentKey, setSettingsSentKey] = useState<string | null>(null);
  const profileKey = profile ? JSON.stringify(ownProfileFields(profile)) : null;
  const profileChanged = profileKey !== null && savedProfileKey !== null && profileKey !== savedProfileKey;
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleSave = async () => {
    if (autosaveTimer.current !== null) {
      clearTimeout(autosaveTimer.current);   // saving now (Try again): not the same save again in a moment
      autosaveTimer.current = null;
    }
    setSavesOnTheirWay((n) => n + 1);
    try {
      setSaveError(null);
      const sentKey = payloadKey;
      await saveSettings(settingsPayload);
      savedKey.current = sentKey;
      setSettingsSentKey(sentKey);
      if (profile && profileChanged) {
        // Only these fields, updated atomically by the backend: what Profile saved meanwhile is kept.
        const own = ownProfileFields(profile);
        await patchProfile(own as Partial<CandidateProfile>);
        setSavedProfileKey(JSON.stringify(own));   // what was sent, not what the page shows now
      }
    } catch (e) {
      // The backend says what it refused (a resume that isn't a PDF, a document of another type).
      setSaveError(apiErrorMessage(e, "Failed to save settings. Please try again."));
      console.error("Failed to save settings:", e);
    } finally {
      setSavesOnTheirWay((n) => n - 1);
    }
  };

  // Changes save by themselves, a moment after the last one (the AI model, tailoring and Inbox
  // parts always did; "Jobs at the same time" set to 4 without pressing Save did nothing).
  // profileKey is a dependency so that every profile edit restarts the wait (a flag that was
  // already true didn't: the save came 800 ms after the first edit, then again for the rest).
  const saveNow = useRef(handleSave);
  const unsaved = useRef(false);
  useEffect(() => {
    saveNow.current = handleSave;
    unsaved.current = !loading && !loadFailed && savedKey.current !== null
      && (payloadKey !== savedKey.current || profileChanged);
  });
  useEffect(() => {
    if (loading || loadFailed) return;
    if (savedKey.current === null) {
      savedKey.current = payloadKey;      // what was loaded
      return;
    }
    if (payloadKey === savedKey.current && !profileChanged) return;
    const timer = setTimeout(() => { autosaveTimer.current = null; void saveNow.current(); }, 800);
    autosaveTimer.current = timer;
    return () => {
      clearTimeout(timer);
      if (autosaveTimer.current === timer) autosaveTimer.current = null;
    };
  }, [payloadKey, settingsSentKey, profileKey, profileChanged, loading, loadFailed]);
  // Leaving the page within 800 ms of the last change saves it then (the wait restarts with every
  // edit, so steady typing followed by a click elsewhere would otherwise save nothing).
  useEffect(() => () => {
    if (unsaved.current) void saveNow.current();
  }, []);

  // The status line (no Save button, the user's request of 11-22): "Saving…" from a change until
  // its save is back, so it never says "All changes saved" during the 800 ms wait. The settings as
  // loaded, then what each save sent: the same as savedKey, kept as state so the page can show it.
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  if (!loading && !loadFailed && loadedKey === null) setLoadedKey(payloadKey);
  const backendKey = settingsSentKey ?? loadedKey;
  const changesWaiting = !loading && !loadFailed && backendKey !== null
    && (payloadKey !== backendKey || profileChanged);
  const saveStatus = saveError ? "Not saved"
    : savesOnTheirWay > 0 || changesWaiting ? "Saving…" : "All changes saved";

  if (loading) return <PageSkeleton cards={0} rows={4} />;

  const loadError = (
    <div role="alert" className="error-banner flex items-center justify-between gap-3">
      <span>Couldn't load your settings, so they can't be changed right now (saving could replace them with defaults).</span>
      <button type="button" onClick={retrySettings} className="btn-secondary">Try again</button>
    </div>
  );
  const profileError = (
    <div role="alert" className="error-banner flex items-center justify-between gap-3">
      <span>{tp("loadError")}</span>
      <button type="button" onClick={retryProfile} className="btn-secondary">{tp("retry")}</button>
    </div>
  );
  const label = (id: SettingsSectionId) => {
    const entry = SETTINGS_SECTIONS.find((s) => s.id === id)!;
    return t(entry.labelKey, entry.label);
  };
  const panel = (id: SettingsSectionId, content: React.ReactNode) => (
    <section key={id} id={`settings-${id}`} aria-label={label(id)} hidden={section !== id} className="card">
      <h2 className="text-base font-bold text-foreground mb-4">{label(id)}</h2>
      {content}
    </section>
  );

  return (
    <div className="page-form">
      <PageHeader
        title="Settings"
        subtitle="Changes are saved as you make them"
        actions={section !== "ai-model" && !loadFailed ? (
          <p role="status" aria-label="Save status"
            className={`flex items-center gap-1.5 text-[13px] ${saveError ? "text-destructive" : "text-muted-foreground"}`}>
            {saveStatus === "Saving…" && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            {saveStatus === "All changes saved" && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
            {saveStatus}
          </p>
        ) : undefined}
      />
      {saveError && (
        // Stays until a save works (Try again, or the next change): the edits are kept meanwhile.
        <div role="alert" className="error-banner mb-5 flex items-center justify-between gap-3">
          <span>{saveError}</span>
          <button type="button" onClick={() => void handleSave()} className="btn-secondary">Try again</button>
        </div>
      )}

      <div className="flex gap-6 items-start">
        <nav aria-label="Settings categories" className="w-48 flex-shrink-0">
          <ul className="space-y-1">
            {SETTINGS_SECTIONS.map(({ id }) => (
              <li key={id}>
                <button
                  type="button"
                  aria-current={section === id ? "page" : undefined}
                  onClick={() => setParams({ section: id })}
                  className={`w-full text-left px-3 py-2 rounded-lg text-sm ${
                    section === id ? "bg-secondary font-semibold text-foreground" : "text-muted-foreground hover:bg-secondary/60"
                  }`}
                >
                  {label(id)}
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <div className="flex-1 min-w-0">
          {panel("ai-model", (
            <>
              <p className="text-[13px] text-muted-foreground mb-4">{t("aiModelHint", "The AI model saves as you change it.")}</p>
              <LLMSettingsForm />
            </>
          ))}
          {panel("job-search", loadFailed ? loadError : (
            <>
              {profileFailed || !profile ? profileError : (
                <>
                  <Group label={tp("targetJobTitles.title")} first>
                    <TagInput tags={profile.target_job_titles} value={newTitle} onChange={setNewTitle}
                      onAdd={() => addToList("target_job_titles", newTitle, () => setNewTitle(""))}
                      onRemove={(v) => updateProfile("target_job_titles", profile.target_job_titles.filter((x) => x !== v))}
                      placeholder={tp("targetJobTitles.placeholder")} />
                  </Group>
                  <Group label={tp("targetLocations.title")}>
                    <TagInput tags={profile.target_locations} value={newLocation} onChange={setNewLocation}
                      onAdd={() => addToList("target_locations", newLocation, () => setNewLocation(""))}
                      onRemove={(v) => updateProfile("target_locations", profile.target_locations.filter((x) => x !== v))}
                      placeholder={tp("targetLocations.placeholder")} />
                  </Group>
                  <Group label={tp("searchArea.title")}>
                    <p className="text-[13px] text-muted-foreground mb-3">{tp("searchArea.hint")}</p>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="search-center" className="block text-sm font-semibold text-foreground mb-1.5">{tp("searchArea.centerZip")}</label>
                        <input id="search-center" value={profile.search_area?.center_zip ?? ""}
                          placeholder={profile.address?.zip || "e.g. 10001"}
                          onChange={(e) => updateProfile("search_area", { ...(profile.search_area ?? { center_zip: "", radius: "any" }), center_zip: e.target.value })}
                          className="input-base" />
                      </div>
                      <div>
                        <label htmlFor="search-radius" className="block text-sm font-semibold text-foreground mb-1.5">{tp("searchArea.radius")}</label>
                        <select id="search-radius" value={profile.search_area?.radius ?? "any"}
                          onChange={(e) => updateProfile("search_area", { ...(profile.search_area ?? { center_zip: "", radius: "any" }), radius: e.target.value as NonNullable<CandidateProfile["search_area"]>["radius"] })}
                          className="input-base">
                          <option value="25">{tp("searchArea.under", { miles: 25 })}</option>
                          <option value="50">{tp("searchArea.under", { miles: 50 })}</option>
                          <option value="100">{tp("searchArea.under", { miles: 100 })}</option>
                          <option value="any">{tp("searchArea.any")}</option>
                        </select>
                      </div>
                    </div>
                  </Group>
                  <Group label={tp("jobSearch.title")}>
                    <p className="text-[13px] text-muted-foreground mb-3">{tp("jobSearch.hint")}</p>
                    <JobSearchForm value={withDefaults(profile.job_search)} onChange={(v) => updateProfile("job_search", v)}
                      currency={profile.salary_expectation?.currency || "USD"} />
                  </Group>
                </>
              )}
              <Group label={t("blockedDomains.title")} first={profileFailed || !profile}>
                <p className="text-[13px] text-muted-foreground mb-4">{t("blockedDomains.description")}</p>
                <TagInput
                  tags={blockedDomains}
                  value={newDomain}
                  onChange={setNewDomain}
                  onAdd={addDomain}
                  onRemove={removeDomain}
                  placeholder="example.com"
                  variant="destructive"
                />
                {blockedDomains.length === 0 && (
                  <p className="text-[13px] text-muted-foreground mt-2">No blocked domains</p>
                )}
              </Group>
              <Group label="Job sources">
                <SettingSwitch
                  label="Job board collection"
                  checked={jobCollectionEnabled}
                  onChange={setJobCollectionEnabled}
                  description="Let the agent search job boards (LinkedIn, Indeed, Handshake, Intern Insider and the other plugins) for listings. When off, the Collect controls are disabled and the collect script exits — pasting links still works."
                  className=""
                />
              </Group>
              <Group label="Job Source Plugins">
                <p className="text-[13px] text-muted-foreground mb-4">
                  Manage job source plugins. Built-in plugins provide LinkedIn, Indeed, Glassdoor, Handshake, ZipRecruiter, Intern Insider, Reed, StepStone, SEEK and Naukri.
                  Import community plugins (.yaml files) for additional job sites.
                </p>
                <div className="space-y-3 mb-4">
                  {plugins.map((plugin) => (
                    <div key={plugin.name} className="flex items-center justify-between p-3 border border-border rounded-lg">
                      <div className="flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">{plugin.display_name}</span>
                          <span className="text-[11px] px-1.5 py-0.5 rounded bg-secondary text-muted-foreground">
                            v{plugin.version}
                          </span>
                          {plugin.is_builtin && (
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-primary/10 text-primary">Built-in</span>
                          )}
                        </div>
                        <p className="text-[12px] text-muted-foreground mt-0.5">
                          {plugin.description} &middot; {plugin.countries.join(", ")}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 ml-4">
                        <label className="relative inline-flex items-center cursor-pointer">
                          <input
                            type="checkbox"
                            checked={plugin.enabled}
                            onChange={(e) => handleTogglePlugin(plugin.name, e.target.checked)}
                            className="sr-only peer"
                          />
                          <div className="w-9 h-5 bg-secondary peer-focus:ring-2 peer-focus:ring-primary/20 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-primary"></div>
                        </label>
                        {!plugin.is_builtin && (
                          <button onClick={() => handleRemovePlugin(plugin.name)} aria-label={`Remove ${plugin.name}`} className="text-destructive hover:text-destructive/80">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <button onClick={handleImportPlugin} className="btn-secondary">
                  <Upload className="w-4 h-4" /> Import Plugin
                </button>
              </Group>
            </>
          ))}
          {panel("applications", loadFailed ? loadError : (
            <>
              {profileFailed || !profile ? profileError : (
                <Group label={tp("notes.title")} first>
                  <p className="text-[13px] text-muted-foreground mb-2">{tp("notes.hint")}</p>
                  <textarea aria-label={tp("notes.title")} value={profile.notes} onChange={(e) => updateProfile("notes", e.target.value)}
                    rows={8} className="input-base"
                    placeholder={tp("notes.placeholder")} />
                </Group>
              )}
              <Group first={profileFailed || !profile}>
                <label htmlFor="resume-path" className="block text-sm font-semibold text-foreground mb-1.5">{t("resume.title", "Resume")}</label>
                <ResumePathInput id="resume-path" value={resumePath} onChange={setResumePath} />
                <p className="text-[13px] text-muted-foreground mt-2">
                  PDF resume file used for job applications. It is the same file as Profile → Resume.
                </p>

                <div className="mt-5">
                  <p className="text-sm font-semibold text-foreground">Other documents</p>
                  <p className="text-[13px] text-muted-foreground mt-1 mb-2">
                    Files the agent may upload when a form asks for them, like a transcript or a writing sample.
                    When a form requires a file you haven't added, the job is marked "Needs you".
                    PDF, Word, text, JPG or PNG, up to 10 MB each. The app keeps its own copy of each file (and
                    of your resume), so moving or deleting the original doesn't stop applications.
                  </p>
                  {otherDocuments.map((doc, i) => (
                    <div key={i} className="flex gap-2 mb-2">
                      <input
                        value={doc.label}
                        aria-label="Document name"
                        placeholder="e.g. Transcript"
                        onChange={(e) => setOtherDocuments(otherDocuments.map((d, j) => (j === i ? { ...d, label: e.target.value } : d)))}
                        className="input-base !w-44"
                      />
                      <input
                        value={doc.path}
                        aria-label="Document file"
                        placeholder="/path/to/file.pdf"
                        onChange={(e) => setOtherDocuments(otherDocuments.map((d, j) => (j === i ? { ...d, path: e.target.value } : d)))}
                        className="input-base flex-1"
                      />
                      <button onClick={async () => {
                          const file = await open({ filters: [{ name: "Documents", extensions: ["pdf", "doc", "docx", "txt", "jpg", "jpeg", "png"] }] });
                          if (file) setOtherDocuments(otherDocuments.map((d, j) => (j === i ? { ...d, path: file as string } : d)));
                        }}
                        className="btn-secondary">
                        <FolderOpen className="w-4 h-4" /> Browse
                      </button>
                      <button
                        onClick={() => setOtherDocuments(otherDocuments.filter((_, j) => j !== i))}
                        className="p-2 text-muted-foreground hover:text-destructive"
                        aria-label={`Remove ${doc.label || "document"}`}
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                  <button onClick={() => setOtherDocuments([...otherDocuments, { label: "", path: "" }])} className="btn-secondary text-xs">
                    + Add document
                  </button>
                </div>
              </Group>
              <Group>
                <div className="mb-5">
                  <label htmlFor="parallel-jobs" className="block text-sm font-semibold text-foreground mb-1.5">Jobs at the same time</label>
                  <select id="parallel-jobs" value={parallelJobs} onChange={(e) => setParallelJobs(Number(e.target.value))}
                    className="input-base !w-32">
                    {Array.from({ length: MAX_PARALLEL_JOBS }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                  <p className="text-[13px] text-muted-foreground mt-1.5">
                    How many applications run at once, each in its own browser window with your sign-ins. Each window uses
                    about 1 GB of memory, so a computer with 16 GB handles about 4-6; more than it can hold slows every job
                    down. Your AI plan's usage goes up as fast. Two jobs on the same site never run at once. Applies from
                    the next run.
                  </p>
                </div>
                <div>
                  <label htmlFor="max-failures" className="block text-sm font-semibold text-foreground mb-1.5">Max Failures Per Job</label>
                  <input id="max-failures" type="number" value={maxFailures} onChange={(e) => {
                      const val = Number(e.target.value);
                      setMaxFailures(Math.max(1, Math.min(50, isNaN(val) ? 8 : val)));
                    }}
                    min={1} max={50} className="input-base !w-32" />
                  <p className="text-[13px] text-muted-foreground mt-1.5">
                    How many times in a row something may go wrong on one job before the app gives it up and moves to the
                    next one. This covers failed steps and pages that don't respond: a page that is blank or shows no
                    progress for 5 minutes is reloaded and the job tried again, up to this number, then skipped with
                    "The page didn't load".
                  </p>
                </div>
              </Group>
              <Group>
                <SettingSwitch
                  label="Fit check before applying"
                  checked={fitCheckEnabled}
                  onChange={setFitCheckEnabled}
                  description={
                    "For jobs the collector found: reads each posting first (one small AI request) and skips jobs with a hard " +
                    "requirement you don't meet: degree level (MBA / Master's / PhD only), graduation year, citizenship or " +
                    "clearance, or location outside your search area. Skipped jobs show the reason, and you can still apply by " +
                    "hand. Links you paste or add yourself are never checked or skipped: you chose them."
                  }
                />
                <SettingSwitch
                  label="Fill cover-letter boxes"
                  checked={coverLetterBoxes}
                  onChange={setCoverLetterBoxes}
                  description={
                    "A required cover letter is always written for the job (from your resume, profile and the posting). " +
                    "With this on, optional cover letter text boxes are filled too; otherwise optional ones are skipped."
                  }
                />
              </Group>
              <Group label="CAPTCHAs (2Captcha)">
                <label htmlFor="captcha-key" className="block text-sm font-semibold text-foreground mb-1.5">
                  2Captcha API key
                </label>
                <PasswordInput
                  id="captcha-key"
                  value={captchaApiKey}
                  onChange={(e) => {
                    // A key typed into an empty field turns the solver on (the user can still switch it off).
                    if (captchaApiKey.trim() === "" && e.target.value.trim() !== "") setCaptchaEnabled(true);
                    setCaptchaApiKey(e.target.value);
                  }}
                  reveal={() => revealSecret("settings", ["captcha_api_key"]).then((r) => r.value)}
                  onRevealed={setCaptchaApiKey}
                  placeholder="Paste your 2Captcha API key"
                  className="input-base"
                />
                <p className="text-[13px] text-muted-foreground mt-1.5 mb-3">
                  With a key saved, CAPTCHAs are sent to 2Captcha automatically (at most 2 attempts per application). If it
                  can't solve one, or no key is saved, the run waits up to 5 minutes for you to solve it in the open browser
                  window, then keeps the job as "Needs you" and moves on. The key is saved encrypted and never shown to the AI.
                </p>
                <SettingSwitch
                  label="Solve CAPTCHAs with 2Captcha"
                  checked={captchaEnabled && captchaApiKey.trim() !== ""}
                  disabled={captchaApiKey.trim() === ""}
                  onChange={setCaptchaEnabled}
                  description={captchaApiKey.trim() === "" ? "On as soon as a key is saved." : "On by default when a key is saved. Turn it off to always solve CAPTCHAs yourself."}
                  className=""
                />
              </Group>
              <Group label="Tailoring Options">
                <p className="text-[13px] text-muted-foreground mb-3">{t("tailoringHint", "Saved as you change them. Review & Apply uses them when it tailors a resume.")}</p>
                <label className="flex items-center gap-2 mb-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoTailor}
                    onChange={handleAutoTailorToggle}
                    className="w-4 h-4 rounded border-border text-primary focus:ring-primary"
                  />
                  <span className="text-sm text-foreground">
                    Auto-tailor before applying
                  </span>
                </label>
                <div className="flex flex-wrap gap-4">
                  {TAILOR_OPTION_LABELS.map(({ key, label }) => (
                    <label
                      key={key}
                      className="flex items-center gap-1.5 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={tailorOptions[key]}
                        onChange={() => handleTailorOptionChange(key)}
                        className="w-3.5 h-3.5 rounded border-border text-primary focus:ring-primary"
                      />
                      <span className="text-[13px] text-muted-foreground">
                        {label}
                      </span>
                    </label>
                  ))}
                </div>
              </Group>
            </>
          ))}
          {panel("accounts", loadFailed ? loadError : (
            <>
              <Group first>
                <LoginCards />
              </Group>
              <Group label="Account Credentials">
                <p className="text-[13px] text-muted-foreground mb-4">
                  The email and password the app uses on hiring sites (Workday, SuccessFactors, iCIMS, Greenhouse, an
                  employer's own careers site, ...): it signs in when an account exists for this email and creates one
                  otherwise, with this one password everywhere. If a site rejects the password for its rules (length,
                  symbols), the app adds characters to the end and lists that site below. Never typed on email sites, job
                  boards or pages the job link didn't lead to. Saved encrypted for your Windows account.
                </p>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="account-email" className="block text-sm font-semibold text-foreground mb-1.5">Email</label>
                    <input id="account-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                      className="input-base" />
                  </div>
                  <div>
                    <label htmlFor="account-password" className="block text-sm font-semibold text-foreground mb-1.5">Password for job sites</label>
                    <PasswordInput id="account-password" value={password} onChange={(e) => setPassword(e.target.value)}
                      reveal={() => revealSecret("settings", ["sensitive_data", "password"]).then((r) => r.value)}
                      onRevealed={setPassword}
                      className="input-base" />
                  </div>
                </div>
                <EmployerPasswords />
              </Group>
              <Group>
                <label htmlFor="inbox-schedule" className="block text-sm font-semibold text-foreground mb-1.5">Check automatically</label>
                <select
                  id="inbox-schedule"
                  value={inboxSchedule ?? "off"}
                  disabled={inboxSchedule === null}
                  onChange={(e) => void handleScheduleChange(e.target.value as InboxStatus["schedule"])}
                  className="input-base !w-32"
                >
                  {(Object.keys(INBOX_SCHEDULE_LABELS) as InboxStatus["schedule"][]).map((value) => (
                    <option key={value} value={value}>{INBOX_SCHEDULE_LABELS[value]}</option>
                  ))}
                </select>
                <p className="text-[13px] text-muted-foreground mt-1.5">
                  {t("inboxHint", "How often the Inbox reads job emails from Gmail by itself. Saved as you change it.")}
                </p>
                {scheduleError && <p role="alert" className="text-[13px] text-destructive mt-1">{scheduleError}</p>}
              </Group>
            </>
          ))}
          {panel("app", (
            <>
              {/* The version comes from package.json when the app is built (vite.config.ts). */}
              <Group label="About" first>
                <p className="text-[13px] text-muted-foreground">LangHireV2 version {__APP_VERSION__}</p>
              </Group>
              {/* The version, Logs and Send feedback don't need the settings: they stay when the settings can't be read. */}
              {loadFailed ? <div className="mt-5">{loadError}</div> : (
              <>
              <Group>
                <div>
                  <label htmlFor="browser-choice" className="block text-sm font-semibold text-foreground mb-1.5">
                    Browser the agent uses
                  </label>
                  <select
                    id="browser-choice"
                    value={browser}
                    onChange={(e) => setBrowser(e.target.value)}
                    className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card max-w-sm"
                  >
                    <option value="">Automatic (the app's own Chromium)</option>
                    {browsers.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}{b.is_default ? " (your default browser)" : ""}
                      </option>
                    ))}
                    {/* Keep a saved choice visible even if that browser is no longer found. */}
                    {browser && browser !== "custom" && !browsers.some((b) => b.id === browser) && (
                      <option value={browser}>{browser} (not found, using Automatic)</option>
                    )}
                    <option value="custom">Other Chromium browser (enter path)…</option>
                  </select>
                  {browser === "custom" && (
                    <input
                      value={browserPath}
                      onChange={(e) => setBrowserPath(e.target.value)}
                      placeholder="C:\Program Files\...\browser.exe"
                      className="input-base font-mono mt-2"
                    />
                  )}
                  <p className="text-[13px] text-muted-foreground mt-1.5">
                    Only Chromium-based browsers (Chrome, Edge, Brave, Vivaldi…) can be automated. The agent opens its own
                    window with a separate profile for each browser, not your everyday one, so sign in again (Accounts
                    &amp; email) after switching. In a test on 14 real job sites every one of them loaded the pages equally
                    well (Chrome was slightly quicker), so keep the one you already signed in with.
                  </p>
                </div>
              </Group>
              <Group>
                <SettingSwitch
                  label="Stealth mode"
                  checked={stealthEnabled}
                  onChange={setStealthEnabled}
                  description="Hide the signals that mark the browser as automated (navigator.webdriver, missing plugins, headless WebGL fingerprints) and drop the automation launch flags. The browser already runs visibly, not headless."
                  className=""
                />

                <SettingSwitch
                  label="Human-like delays"
                  checked={humanDelayEnabled}
                  onChange={setHumanDelayEnabled}
                  description="Wait a random amount of time between applications instead of starting the next one immediately. Slows a run down by roughly the average delay per job."
                  className="mt-5 pt-5 border-t border-border"
                />

                {humanDelayEnabled && (
                  <div className="flex items-end gap-3 mt-4">
                    <div>
                      <label htmlFor="delay-min" className="block text-sm font-semibold text-foreground mb-1.5">
                        Min seconds
                      </label>
                      <input
                        id="delay-min"
                        type="number"
                        min={0}
                        max={300}
                        value={humanDelayMin}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setHumanDelayMin(Math.max(0, Math.min(300, isNaN(v) ? 5 : v)));
                        }}
                        className="input-base !w-28"
                      />
                    </div>
                    <div>
                      <label htmlFor="delay-max" className="block text-sm font-semibold text-foreground mb-1.5">
                        Max seconds
                      </label>
                      <input
                        id="delay-max"
                        type="number"
                        min={0}
                        max={300}
                        value={humanDelayMax}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setHumanDelayMax(Math.max(0, Math.min(300, isNaN(v) ? 15 : v)));
                        }}
                        className="input-base !w-28"
                      />
                    </div>
                    {humanDelayMax < humanDelayMin && (
                      <p className="text-[13px] text-destructive pb-2">Max must be at least the min.</p>
                    )}
                  </div>
                )}
              </Group>
              <Group>
                <label className="block text-sm font-semibold text-foreground mb-2">{t("appearance.theme", "Theme")}</label>
                <div className="flex gap-2" role="radiogroup" aria-label={t("appearance.theme", "Theme")}>
                  {([
                    { mode: "light" as const, label: t("appearance.light", "Light"), Icon: Sun },
                    { mode: "dark" as const, label: t("appearance.dark", "Dark"), Icon: Moon },
                    { mode: "system" as const, label: t("appearance.system", "System"), Icon: Monitor },
                  ]).map(({ mode, label, Icon }) => (
                    <button
                      key={mode}
                      role="radio"
                      aria-checked={theme === mode}
                      onClick={() => handleThemeChange(mode)}
                      className={`filter-tab flex items-center gap-1.5 ${theme === mode ? "filter-tab-active" : "filter-tab-inactive"}`}
                    >
                      <Icon className="w-3.5 h-3.5" /> {label}
                    </button>
                  ))}
                </div>
                <p className="text-[13px] text-muted-foreground mt-2">{t("appearance.description", "Choose light, dark, or follow your system setting.")}</p>
              </Group>
              <Group>
                <SettingSwitch
                  label="Crash reports"
                  checked={telemetryEnabled}
                  onChange={(on) => {
                    setTelemetryEnabled(on);
                    rememberCrashReportConsent(on);
                  }}
                  description="Off unless you turn it on. Sends a report to Sentry when the app crashes (an error message can include a page or file name). Never your profile, resume, answers or job list, and no usage statistics. Only in builds set up with a crash-report key."
                  className=""
                />
              </Group>
              </>
              )}
              <Group label="Logs">
                <div id="settings-logs">
                  {/* Only loaded while App & browser is open: the other categories never fetch logs. */}
                  {section === "app" && <LogsSection />}
                </div>
              </Group>
              <Group label="Send feedback">
                <div id="settings-feedback">
                  <FeedbackSection />
                </div>
              </Group>
            </>
          ))}
        </div>
      </div>
    </div>
  );
}


/** One block of a category: an optional label (a setting's own name), separated from the one above. */
function Group({ label, first = false, children }: { label?: string; first?: boolean; children: React.ReactNode }) {
  return (
    <div className={first ? "" : "mt-5 pt-5 border-t border-border"}>
      {label && <h3 className="text-sm font-semibold text-foreground mb-2">{label}</h3>}
      {children}
    </div>
  );
}


function SettingSwitch({ label, description, checked, onChange, disabled = false, className = "py-2" }: {
  label: string; description: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean;
  className?: string;
}) {
  return (
    <div className={`flex items-center justify-between ${className}`}>
      <div>
        <p className="text-sm font-semibold text-foreground">{label}</p>
        <p className="text-[13px] text-muted-foreground mt-1">{description}</p>
      </div>
      <label className={`relative inline-flex items-center flex-shrink-0 ml-4 ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}>
        <input
          type="checkbox"
          role="switch"
          aria-label={label}
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="sr-only peer"
        />
        <div className="w-11 h-6 bg-secondary peer-focus:ring-2 peer-focus:ring-primary/20 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
      </label>
    </div>
  );
}


/** Sites whose account uses another password than the one above: names listed, each shown only when asked. */
/** Settings → Accounts & email: the job sites where the app has an account (its memory of them),
 *  and the sites whose password got characters added for their rules. One list, one row per site. */
function EmployerPasswords() {
  const [passwords, setPasswords] = useState<{ site: string; kind: "changed" | "generated" }[]>([]);
  const [accounts, setAccounts] = useState<SiteAccount[]>([]);
  const [shown, setShown] = useState<Record<string, string>>({});
  const [error, setError] = useState("");

  useEffect(() => {
    getEmployerPasswordSites()
      .then((r) => {
        setPasswords(r.entries ?? (r.sites || []).map((site) => ({ site, kind: "generated" as const })));
        setAccounts(r.accounts ?? []);
      })
      .catch(() => {});
  }, []);

  const toggle = async (site: string) => {
    setError("");
    if (shown[site]) {
      setShown((prev) => {
        const next = { ...prev };
        delete next[site];
        return next;
      });
      return;
    }
    try {
      const { password } = await revealEmployerPassword(site);
      setShown((prev) => ({ ...prev, [site]: password }));
    } catch {
      setError(`Couldn't read the password for ${site}.`);
    }
  };

  const forget = async (site: string) => {
    setError("");
    try {
      await forgetSiteAccount(site);
      setAccounts((prev) => prev.filter((a) => a.site !== site));
    } catch {
      setError(`Couldn't forget the account on ${site}.`);
    }
  };

  // One row per site: an account the app remembers, a lengthened password, or both.
  const passwordFor = (site: string) => passwords.find((p) => p.site === site || site.startsWith(`${p.site}/`));
  const rows = [
    ...accounts.map((a) => ({ site: a.site, account: a, password: passwordFor(a.site) })),
    ...passwords.filter((p) => !accounts.some((a) => a.site === p.site || a.site.startsWith(`${p.site}/`)))
      .map((p) => ({ site: p.site, account: undefined as SiteAccount | undefined, password: p })),
  ];
  if (rows.length === 0) return null;
  return (
    <div className="mt-5">
      <h3 className="text-sm font-semibold text-foreground mb-1">Accounts on job sites</h3>
      <p className="text-[13px] text-muted-foreground mb-2">
        Sites where the app has an account for your application email. It signs in there instead of registering
        again. Where a site needed characters added to your password, Show gives the version it uses there.
      </p>
      {error && <p role="alert" className="text-[13px] text-destructive mb-2">{error}</p>}
      <ul className="space-y-1.5">
        {rows.map(({ site, account, password }) => (
          <li key={site} className="flex items-center justify-between gap-3 text-[13px]">
            <span className="min-w-0">
              <span className="font-mono truncate">{site}</span>
              <span className="ml-2 text-muted-foreground">
                {[account?.description,
                  password && (password.kind === "changed" ? "password with characters added for this site's rules"
                    : "password made by an earlier version of the app")].filter(Boolean).join(" · ")}
              </span>
            </span>
            <span className="flex items-center gap-2">
              {password && shown[password.site] && <code className="font-mono select-all">{shown[password.site]}</code>}
              {password && (
                <button type="button" className="btn-secondary" onClick={() => toggle(password.site)}
                  aria-label={`${shown[password.site] ? "Hide" : "Show"} the password for ${password.site}`}>
                  {shown[password.site] ? "Hide" : "Show"}
                </button>
              )}
              {account && (
                <button type="button" className="btn-secondary" onClick={() => forget(account.site)}
                  title="The app forgets this account (for example, you deleted it): next time it registers again"
                  aria-label={`Forget the account on ${account.site}`}>
                  Forget
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
