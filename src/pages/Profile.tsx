import { useState, useEffect, useCallback, useId, useRef } from "react";
import { Check, Loader2 } from "lucide-react";
import { getProfile, patchProfile, getCountries } from "../lib/api";
import type { CandidateProfile, CountryConfig } from "../lib/types";
import { PageHeader, PageSkeleton, Section } from "../components/ui";
import ProfileResume from "../components/ResumeFile";
import TagInputShared from "../components/ui/TagInput";
import { DEFAULT_JOB_SEARCH, withDefaults } from "../lib/jobSearch";
import { PROFILE_SETTINGS_FIELDS } from "../lib/profileFields";
import { settingsHref } from "../lib/settingsSections";
import { useTranslation } from "react-i18next";

const defaultProfile: CandidateProfile = {
  name: "",
  email: "",
  phone: "",
  phone_country_code: "+1",
  country: "US",
  address: { street: "", city: "", state: "", zip: "", country: "USA" },
  work_authorization: "",
  visa_sponsorship_needed: false,
  willing_to_relocate: false,
  preferred_work_mode: "hybrid",
  years_of_experience: 0,
  education: { degree: "", major: "", major_alternative: "", school: "", start_date: "", graduation: "" },
  current_role: "",
  target_job_titles: [],
  target_locations: [],
  languages: ["English"],
  skills: [],
  salary_expectation: { min: 50000, max: 100000, currency: "USD", period: "annual" },
  notice_period: "",
  nationality: "",
  date_of_birth: "",
  cover_letter: "",
  date_format: "MM/DD/YYYY",
  notes: "",
  screening: {
    start_date: "", gpa: "", linkedin_url: "", portfolio_url: "",
    gender: "", race_ethnicity: "", veteran_status: "", disability_status: "",
  },
  search_area: { center_zip: "", radius: "any" },
  job_search: DEFAULT_JOB_SEARCH,
};

/** This page's fields: job-search preferences and the AI instructions are edited in Settings.
 *  The backend updates just these, atomically, on the profile as saved now. */
const ownFields = (p: CandidateProfile): Partial<CandidateProfile> => Object.fromEntries(
  Object.entries(p).filter(([key]) => !(PROFILE_SETTINGS_FIELDS as readonly string[]).includes(key)),
) as Partial<CandidateProfile>;

/** Changes save by themselves this long after the last one (the same wait as Settings). */
const AUTOSAVE_MS = 800;

export default function Profile() {
  const uid = useId();  // links each label to its field
  const { t } = useTranslation("profile");
  const [profile, setProfile] = useState<CandidateProfile>(defaultProfile);
  const [countries, setCountries] = useState<Record<string, CountryConfig>>({});
  const [noticePeriodOptions, setNoticePeriodOptions] = useState<string[]>([]);
  const [newSkill, setNewSkill] = useState("");
  const [newLanguage, setNewLanguage] = useState("");
  const [loading, setLoading] = useState(true);
  // The profile couldn't be read: no form (saving its blanks would replace it), just Retry.
  const [loadFailed, setLoadFailed] = useState(false);
  // What the backend has of this page's fields: set on load, and when a save comes back to what that
  // save SENT (not what the page shows by then), so an edit made while it was on its way still
  // differs and is saved next. null until the profile has loaded: nothing is saved before that.
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // What a failed save sent: not sent again by itself (every 800 ms) until the next change or Try again.
  const [failedKey, setFailedKey] = useState<string | null>(null);
  // The save on its way and what it sent (for leaving the page while it is).
  const inFlight = useRef<{ request: Promise<unknown>; key: string } | null>(null);

  const countryConfig = profile.country ? countries[profile.country] : null;

  const load = useCallback(() => {
    Promise.all([
      getProfile().then((data) => {
        const loaded: CandidateProfile = {
          ...defaultProfile,
          ...data,
          screening: { ...defaultProfile.screening!, ...(data.screening || {}) },
          search_area: { ...defaultProfile.search_area!, ...(data.search_area || {}) },
          job_search: withDefaults(data.job_search),
          education: { ...defaultProfile.education, ...(data.education || {}) },
        };
        setProfile(loaded);
        setSavedKey(JSON.stringify(ownFields(loaded)));   // loading alone never saves
      }).catch(() => setLoadFailed(true)),
      getCountries().then((data) => {
        setCountries(data.countries);
        setNoticePeriodOptions(data.notice_period_options || []);
      }).catch(() => {}),
    ]).finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(); }, [load]);
  const retry = () => {
    setLoading(true);
    setLoadFailed(false);
    setSavedKey(null);
    load();
  };

  const handleCountryChange = (code: string) => {
    const config = countries[code];
    if (!config) return;
    setProfile((p) => {
      // The old country's defaults follow the country; anything the user picked stays.
      // (Switching from the US to Germany used to keep USD but switch the period.)
      const previous = countries[p.country];
      const salary = p.salary_expectation;
      return {
        ...p,
        country: code,
        phone_country_code: config.phone_prefix,
        date_format: config.date_format,
        salary_expectation: {
          ...salary,
          currency: !salary.currency || salary.currency === previous?.currency ? config.currency : salary.currency,
          period: (!salary.period || salary.period === previous?.salary_period
            ? config.salary_period : salary.period) as "annual" | "monthly",
        },
      };
    });
  };

  const update = (field: string, value: unknown) => {
    setProfile((p) => ({ ...p, [field]: value }));
  };

  const updateNested = (parent: keyof Pick<CandidateProfile, "address" | "education" | "salary_expectation" | "screening" | "search_area">, field: string, value: unknown) => {
    setProfile((p) => {
      const current = p[parent];
      if (typeof current === "object" && current !== null) {
        return { ...p, [parent]: { ...current, [field]: value } };
      }
      return p;
    });
  };

  const addToList = (field: keyof CandidateProfile, value: string, setter: (v: string) => void) => {
    if (!value.trim()) return;
    const list = profile[field] as string[];
    if (!list.includes(value.trim())) {
      update(field, [...list, value.trim()]);
    }
    setter("");
  };

  const removeFromList = (field: keyof CandidateProfile, value: string) => {
    update(field, (profile[field] as string[]).filter((v) => v !== value));
  };

  const own = ownFields(profile);
  const ownKey = JSON.stringify(own);
  // Something on the page isn't saved yet. Never before the profile has loaded or after it failed
  // to: saving then could replace it with defaults.
  const changed = !loading && !loadFailed && savedKey !== null && ownKey !== savedKey;
  // The last save of exactly what the page shows failed: the error and Try again show.
  const failed = changed && !saving && ownKey === failedKey;

  // Sends this page's fields as they are now (one PATCH; the Settings fields stay as saved).
  const handleSave = async () => {
    const key = ownKey;
    setSaving(true);
    setFailedKey(null);
    let request: Promise<unknown> | null = null;
    try {
      request = Promise.resolve(patchProfile(own));
      inFlight.current = { request, key };
      await request;
      setSavedKey(key);   // what was sent, not what the page shows now
    } catch (e) {
      setFailedKey(key);
      console.error("Failed to save profile:", e);
    } finally {
      if (inFlight.current?.request === request) inFlight.current = null;
      setSaving(false);
    }
  };

  // Changes save by themselves 800 ms after the last one; every change restarts the wait. One save
  // at a time: a change made while a save is on its way is saved when that save has come back.
  const saveNow = useRef(handleSave);
  const latest = useRef({ changed, own, ownKey });
  useEffect(() => {
    saveNow.current = handleSave;
    latest.current = { changed, own, ownKey };
  });
  useEffect(() => {
    if (!changed || saving || ownKey === failedKey) return;
    const timer = setTimeout(() => { void saveNow.current(); }, AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [changed, saving, ownKey, failedKey]);
  // Leaving the page within 800 ms of the last change (or while a save is on its way) saves the
  // rest then; steady typing followed by a click on another page would otherwise save nothing.
  useEffect(() => () => {
    const { changed: unsaved, own: fields, ownKey: key } = latest.current;
    if (!unsaved) return;
    const send = () => {
      Promise.resolve(patchProfile(fields)).catch((e: unknown) => console.error("Failed to save profile:", e));
    };
    const pending = inFlight.current;
    if (!pending) send();
    else if (pending.key === key) pending.request.catch(send);   // that save has it: again only if it fails
    else pending.request.then(send, send);                       // after it, so the newer one lands last
  }, []);

  if (loading) return <PageSkeleton cards={0} rows={4} />;

  if (loadFailed) {
    return (
      <div className="page-form">
        <div role="alert" className="error-banner flex items-center justify-between gap-3">
          <span>{t("loadError")}</span>
          <button type="button" onClick={retry} className="btn-secondary">{t("retry")}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="page-form">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          <span role="status" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
            {!failed && (saving || changed) && <><Loader2 className="w-4 h-4 animate-spin" aria-hidden />{t("saving")}</>}
            {!failed && !saving && !changed && <><Check className="w-4 h-4" aria-hidden />{t("allSaved")}</>}
          </span>
        }
      />
      {failed && (
        <div role="alert" className="error-banner mb-5 flex items-center justify-between gap-3">
          <span>{t("saveError")}</span>
          <button type="button" onClick={() => void handleSave()} className="btn-secondary">{t("retry")}</button>
        </div>
      )}
      <p className="text-[13px] text-muted-foreground mb-5">
        {t("movedToSettings")}{" "}
        <a href={settingsHref("job-search")} className="text-primary font-medium hover:underline">{t("movedJobSearch")}</a>
        {" · "}
        <a href={settingsHref("applications")} className="text-primary font-medium hover:underline">{t("movedInstructions")}</a>
      </p>

      {/* Resume: the same stored value as Settings → Applications → Resume */}
      <Section title="Resume">
        <ProfileResume />
      </Section>

      {/* Country Selection */}
      <Section title={t("country.title")}>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-semibold text-foreground mb-1.5" htmlFor={`${uid}-f1`}>{t("country.label")}</label>
            <select id={`${uid}-f1`}
              value={profile.country}
              onChange={(e) => handleCountryChange(e.target.value)}
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card"
            >
              <option value="">{t("country.selectPlaceholder")}</option>
              {Object.entries(countries).map(([code, config]) => (
                <option key={code} value={code}>{config.flag} {config.name}</option>
              ))}
            </select>
          </div>
          {countryConfig && (
            <div className="flex items-end">
              <p className="text-sm text-muted-foreground">
                {t("country.dateFormat", { format: countryConfig.date_format })} &middot; {t("country.currency", { currency: countryConfig.currency })}
              </p>
            </div>
          )}
        </div>
      </Section>

      {/* Personal Info */}
      <Section title={t("personal.title")}>
        <div className="grid grid-cols-2 gap-4">
          <Input label={t("personal.fullName")} value={profile.name} onChange={(v) => update("name", v)} />
          <div>
            <Input label={t("personal.email")} type="email" value={profile.email} onChange={(v) => update("email", v)} />
            {profile.email.trim() !== "" && !looksLikeEmail(profile.email) && (
              <p role="alert" className="text-[12px] text-destructive mt-1">{t("personal.emailInvalid")}</p>
            )}
          </div>
          <div>
            <label className="block text-sm font-semibold text-foreground mb-1.5">{t("personal.phone")}</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={profile.phone_country_code}
                onChange={(e) => update("phone_country_code", e.target.value)}
                className="input-base w-20"
                placeholder={t("personal.phonePrefix")}
              />
              <input
                type="text"
                value={profile.phone}
                onChange={(e) => update("phone", e.target.value)}
                className="input-base flex-1"
                placeholder={t("personal.phonePlaceholder")}
              />
            </div>
          </div>
          <Input label={t("personal.currentRole")} value={profile.current_role} onChange={(v) => update("current_role", v)} />
          {countryConfig?.show_nationality && (
            <Input label={t("personal.nationality")} value={profile.nationality} onChange={(v) => update("nationality", v)} />
          )}
          <Input label={t("personal.dateOfBirth")} value={profile.date_of_birth} onChange={(v) => update("date_of_birth", v)} placeholder={countryConfig?.date_format || "MM/DD/YYYY"} />
        </div>
      </Section>

      {/* Address */}
      <Section title={t("address.title")}>
        <div className="grid grid-cols-2 gap-4">
          <Input label={t("address.street")} value={profile.address.street} onChange={(v) => updateNested("address", "street", v)} className="col-span-2" />
          <Input label={t("address.city")} value={profile.address.city} onChange={(v) => updateNested("address", "city", v)} />
          <Input label={countryConfig?.address_labels?.state || t("address.state")} value={profile.address.state} onChange={(v) => updateNested("address", "state", v)} />
          <Input label={countryConfig?.address_labels?.zip || t("address.zip")} value={profile.address.zip} onChange={(v) => updateNested("address", "zip", v)} />
          <Input label={t("address.country")} value={profile.address.country} onChange={(v) => updateNested("address", "country", v)} />
        </div>
      </Section>

      {/* Work Preferences */}
      <Section title={t("work.title")}>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-semibold text-foreground mb-1.5">{t("work.workAuth")}</label>
            {countryConfig?.work_auth_options ? (
              <select
                value={profile.work_authorization}
                onChange={(e) => update("work_authorization", e.target.value)}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card"
              >
                <option value="">{t("work.workAuthPlaceholder")}</option>
                {countryConfig.work_auth_options.map((opt) => (
                  <option key={opt} value={opt}>{opt}</option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={profile.work_authorization}
                onChange={(e) => update("work_authorization", e.target.value)}
                className="input-base"
              />
            )}
          </div>
          <div>
            <label className="block text-sm font-semibold text-foreground mb-1.5" htmlFor={`${uid}-f2`}>{t("work.workMode")}</label>
            <select id={`${uid}-f2`}
              value={profile.preferred_work_mode}
              onChange={(e) => update("preferred_work_mode", e.target.value)}
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card"
            >
              <option value="remote">{t("work.remote")}</option>
              <option value="hybrid">{t("work.hybrid")}</option>
              <option value="onsite">{t("work.onsite")}</option>
              <option value="any">{t("work.any")}</option>
            </select>
          </div>
          <Checkbox label={t("work.visaSponsorship")} checked={profile.visa_sponsorship_needed} onChange={(v) => update("visa_sponsorship_needed", v)} />
          <Checkbox label={t("work.willingToRelocate")} checked={profile.willing_to_relocate} onChange={(v) => update("willing_to_relocate", v)} />
          <Input label={t("work.yearsOfExperience")} type="number" value={String(profile.years_of_experience)} onChange={(v) => update("years_of_experience", Number(v))} />
          {countryConfig?.show_notice_period && (
            <div>
              <label className="block text-sm font-semibold text-foreground mb-1.5" htmlFor={`${uid}-f3`}>{t("work.noticePeriod")}</label>
              <select id={`${uid}-f3`}
                value={profile.notice_period}
                onChange={(e) => update("notice_period", e.target.value)}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card"
              >
                <option value="">{t("work.noticePeriodPlaceholder")}</option>
                {noticePeriodOptions.map((opt) => (
                  <option key={opt} value={opt}>{opt}</option>
                ))}
              </select>
            </div>
          )}
        </div>
      </Section>

      {/* Education */}
      <Section title={t("education.title")}>
        <div className="grid grid-cols-2 gap-4">
          <Input label={t("education.degree")} value={profile.education.degree} onChange={(v) => updateNested("education", "degree", v)} />
          <Input label={t("education.major")} value={profile.education.major ?? ""} onChange={(v) => updateNested("education", "major", v)} />
          <Input label={t("education.majorAlternative")} value={profile.education.major_alternative ?? ""} placeholder={t("education.majorAlternativePlaceholder")} onChange={(v) => updateNested("education", "major_alternative", v)} />
          <Input label={t("education.school")} value={profile.education.school} onChange={(v) => updateNested("education", "school", v)} />
          <Input label={t("education.startDate")} value={profile.education.start_date ?? ""} placeholder={t("education.startDatePlaceholder")} onChange={(v) => updateNested("education", "start_date", v)} />
          <Input label={t("education.graduation")} value={profile.education.graduation} onChange={(v) => updateNested("education", "graduation", v)} />
        </div>
      </Section>

      {/* Salary */}
      <Section title={t("salary.title")}>
        <div className="grid grid-cols-2 gap-4">
          <Input label={t("salary.minimum")} type="number" value={String(profile.salary_expectation.min)} onChange={(v) => updateNested("salary_expectation", "min", Number(v))} />
          <Input label={t("salary.maximum")} type="number" value={String(profile.salary_expectation.max)} onChange={(v) => updateNested("salary_expectation", "max", Number(v))} />
          <Input label={t("salary.currency")} value={profile.salary_expectation.currency} onChange={(v) => updateNested("salary_expectation", "currency", v)} />
          <div>
            <label className="block text-sm font-semibold text-foreground mb-1.5" htmlFor={`${uid}-f4`}>{t("salary.period")}</label>
            <select id={`${uid}-f4`}
              value={profile.salary_expectation.period}
              onChange={(e) => updateNested("salary_expectation", "period", e.target.value)}
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card"
            >
              <option value="annual">{t("salary.annual")}</option>
              <option value="monthly">{t("salary.monthly")}</option>
              <option value="hourly">{t("salary.hourly")}</option>
            </select>
          </div>
        </div>
      </Section>

      {/* Screening answers */}
      <Section title={t("screening.title")}>
        <p className="text-[13px] text-muted-foreground mb-3">{t("screening.hint")}</p>
        <div className="grid grid-cols-2 gap-4">
          <Input label={t("screening.startDate")} value={profile.screening?.start_date ?? ""} onChange={(v) => updateNested("screening", "start_date", v)} placeholder={t("screening.startDatePlaceholder")} />
          <Input label={t("screening.gpa")} value={profile.screening?.gpa ?? ""} onChange={(v) => updateNested("screening", "gpa", v)} placeholder="3.6" />
          <Input label={t("screening.linkedin")} value={profile.screening?.linkedin_url ?? ""} onChange={(v) => updateNested("screening", "linkedin_url", v)} placeholder="https://linkedin.com/in/..." />
          <Input label={t("screening.portfolio")} value={profile.screening?.portfolio_url ?? ""} onChange={(v) => updateNested("screening", "portfolio_url", v)} placeholder="https://github.com/..." />
          <Input label={t("screening.gender")} value={profile.screening?.gender ?? ""} onChange={(v) => updateNested("screening", "gender", v)} placeholder={t("screening.declinePlaceholder")} />
          <Input label={t("screening.race")} value={profile.screening?.race_ethnicity ?? ""} onChange={(v) => updateNested("screening", "race_ethnicity", v)} placeholder={t("screening.declinePlaceholder")} />
          <Input label={t("screening.veteran")} value={profile.screening?.veteran_status ?? ""} onChange={(v) => updateNested("screening", "veteran_status", v)} placeholder={t("screening.declinePlaceholder")} />
          <Input label={t("screening.disability")} value={profile.screening?.disability_status ?? ""} onChange={(v) => updateNested("screening", "disability_status", v)} placeholder={t("screening.declinePlaceholder")} />
        </div>
      </Section>

      {/* Cover Letter (conditional) */}
      {countryConfig?.show_cover_letter && (
        <Section title={t("coverLetter.title")}>
          <p className="text-sm text-muted-foreground mb-2">
            {t("coverLetter.description")}
          </p>
          <textarea value={profile.cover_letter} onChange={(e) => update("cover_letter", e.target.value)}
            rows={6} className="input-base"
            placeholder={t("coverLetter.placeholder")} />
        </Section>
      )}

      <Section title={t("skills.title")}>
        <TagInputShared tags={Array.isArray(profile.skills) ? profile.skills : []} value={newSkill} onChange={setNewSkill}
          onAdd={() => addToList("skills", newSkill, setNewSkill)}
          onRemove={(v) => removeFromList("skills", v)} placeholder={t("skills.placeholder")} />
      </Section>

      <Section title={t("languages.title")}>
        <TagInputShared tags={profile.languages} value={newLanguage} onChange={setNewLanguage}
          onAdd={() => addToList("languages", newLanguage, setNewLanguage)}
          onRemove={(v) => removeFromList("languages", v)} placeholder={t("languages.placeholder")} />
      </Section>

    </div>
  );
}

/** Same rule the apply agent uses (cli/apply_jobs.py _looks_like_email). */
function looksLikeEmail(value: string): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value.trim());
}

function Input({ label, value, onChange, type = "text", className = "", placeholder = "" }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; className?: string; placeholder?: string;
}) {
  const id = useId();
  return (
    <div className={className}>
      <label className="block text-sm font-semibold text-foreground mb-1.5" htmlFor={id}>{label}</label>
      <input id={id} type={type} value={value} onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder} className="input-base" />
    </div>
  );
}

function Checkbox({ label, checked, onChange }: {
  label: string; checked: boolean; onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2.5 cursor-pointer">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)}
        className="w-4 h-4 rounded-md border-border accent-primary" />
      <span className="text-sm text-foreground">{label}</span>
    </label>
  );
}
