import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Profile from "./Profile";
import { getProfile, patchProfile, getCountries, getSettings, saveSettings } from "../lib/api";
import type { CandidateProfile, CountryConfig } from "../lib/types";

// ── i18n: identity translator (returns the raw key) ────────────────────────
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
    i18n: { changeLanguage: vi.fn() },
  }),
}));

vi.mock("../lib/api", async (importOriginal) => ({
  apiErrorMessage: (await importOriginal<typeof import("../lib/api")>()).apiErrorMessage,
  getProfile: vi.fn(),
  patchProfile: vi.fn(),
  getCountries: vi.fn(),
  // Profile → Resume shares the one stored resume path with Settings → Applications.
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
}));

const mockGetProfile = vi.mocked(getProfile);
const mockSaveProfile = vi.mocked(patchProfile);  // Profile saves its own fields (PATCH)
const mockGetCountries = vi.mocked(getCountries);

const usConfig: CountryConfig = {
  name: "United States",
  flag: "🇺🇸",
  date_format: "MM/DD/YYYY",
  currency: "USD",
  salary_period: "annual",
  address_labels: { state: "State", zip: "ZIP" },
  work_auth_options: ["Citizen", "Green Card", "H-1B"],
  show_notice_period: false,
  show_nationality: false,
  show_cover_letter: false,
  show_photo: false,
  show_date_of_birth: false,
  phone_prefix: "+1",
  default_sources: ["linkedin"],
};

const deConfig: CountryConfig = {
  name: "Germany",
  flag: "🇩🇪",
  date_format: "DD.MM.YYYY",
  currency: "EUR",
  salary_period: "annual",
  address_labels: { state: "Bundesland", zip: "PLZ" },
  work_auth_options: ["EU Citizen", "Blue Card"],
  show_notice_period: true,
  show_nationality: true,
  show_cover_letter: true,
  show_photo: true,
  show_date_of_birth: true,
  phone_prefix: "+49",
  default_sources: ["linkedin"],
};

const sampleProfile: Partial<CandidateProfile> = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  country: "US",
  current_role: "Engineer",
  target_job_titles: ["Backend Engineer"],
  skills: ["Python", "Rust"],
  languages: ["English"],
};

// Profile fields Settings edits: Profile never sends them (the backend keeps what is saved).
const SETTINGS_FIELDS = ["target_job_titles", "target_locations", "search_area", "job_search", "notes"];

// Unmount here, before the global afterEach clears the mocks: leaving the page saves pending
// edits, and that save's calls would otherwise land in the next test.
afterEach(async () => {
  cleanup();
  await new Promise((done) => setTimeout(done, 0));
});

/** A save that stays on its way until the test lets it arrive. */
function holdNextSave() {
  const held = { arrive: () => {} };
  mockSaveProfile.mockImplementationOnce(() => new Promise((done) => {
    held.arrive = () => done({ success: true } as never);
  }));
  return held;
}

describe("Profile page", () => {
  beforeEach(() => {
    mockGetProfile.mockResolvedValue(sampleProfile as CandidateProfile);
    mockGetCountries.mockResolvedValue({
      success: true,
      countries: { US: usConfig, DE: deConfig },
      notice_period_options: ["Immediate", "1 month", "3 months"],
    } as never);
    mockSaveProfile.mockResolvedValue({ success: true } as never);
    vi.mocked(getSettings).mockResolvedValue({ resume_path: "C:/Docs/resume-old.pdf" } as never);
    vi.mocked(saveSettings).mockResolvedValue({ success: true } as never);
  });

  it("Resume shows the file Settings → Applications uses and saves only that setting", async () => {
    const user = userEvent.setup();
    render(<Profile />);
    const field = await screen.findByLabelText("Resume file (PDF)");
    expect(field).toHaveValue("C:/Docs/resume-old.pdf");
    expect(screen.getByText(/same file as in Settings → Applications/)).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, "C:/Docs/resume-new.pdf");
    await user.tab();   // leaving the field saves it
    await waitFor(() => expect(vi.mocked(saveSettings)).toHaveBeenCalledWith({ resume_path: "C:/Docs/resume-new.pdf" }));
    expect(vi.mocked(saveSettings)).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(mockSaveProfile).not.toHaveBeenCalled();   // the profile itself isn't written for this
  });

  it("leaving the resume field unchanged saves nothing, and a failed save says so", async () => {
    vi.mocked(saveSettings).mockRejectedValue(new Error("API Error 500: disk full"));
    const user = userEvent.setup();
    render(<Profile />);
    const field = await screen.findByLabelText("Resume file (PDF)");
    await user.click(field);
    await user.tab();
    expect(vi.mocked(saveSettings)).not.toHaveBeenCalled();
    await user.type(field, "x");
    await user.tab();
    expect(await screen.findByRole("alert")).toHaveTextContent(/disk full|Couldn't save the resume path/);
  });

  it("shows a loading spinner before data resolves, then renders the form", async () => {
    render(<Profile />);
    // The save status (a stable form landmark) is not present while loading.
    expect(screen.queryByText("allSaved")).not.toBeInTheDocument();

    await waitFor(() => expect(mockGetProfile).toHaveBeenCalled());
    expect(await screen.findByText("allSaved")).toBeInTheDocument();
  });

  it("edits screening answers, saved by themselves", async () => {
    mockGetProfile.mockResolvedValue({ ...sampleProfile, screening: { gpa: "3.2" } } as CandidateProfile);
    const user = userEvent.setup();
    render(<Profile />);
    expect(await screen.findByText("screening.title")).toBeInTheDocument();
    const gpa = screen.getByDisplayValue("3.2");
    await user.clear(gpa);
    await user.type(gpa, "3.6");
    await waitFor(() =>
      expect(mockSaveProfile.mock.lastCall?.[0]).toEqual(
        expect.objectContaining({ screening: expect.objectContaining({ gpa: "3.6", start_date: "" }) }),
      ),
    );
  });

  it("shows date of birth for US profiles too; the AI instructions and job search are linked in Settings", async () => {
    mockGetProfile.mockResolvedValue({ ...sampleProfile, notes: "Use Apply with resume first." } as CandidateProfile);
    render(<Profile />);
    expect(await screen.findByText("personal.dateOfBirth")).toBeInTheDocument();
    // Moved to Settings (Applications, Job search); tested in Settings.test.tsx.
    expect(screen.queryByText("notes.title")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("Use Apply with resume first.")).not.toBeInTheDocument();
    expect(screen.queryByText("jobSearch.title")).not.toBeInTheDocument();
    expect(screen.queryByText("searchArea.title")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "movedJobSearch" })).toHaveAttribute("href", "#/settings?section=job-search");
    expect(screen.getByRole("link", { name: "movedInstructions" })).toHaveAttribute("href", "#/settings?section=applications");
  });

  it("renders fetched profile values into the inputs", async () => {
    render(<Profile />);
    expect(await screen.findByDisplayValue("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByDisplayValue("ada@example.com")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Engineer")).toBeInTheDocument();
    // Tags from the loaded profile render (target job titles are in Settings → Job search now).
    expect(screen.getByText("Python")).toBeInTheDocument();
  });

  it("warns when the email isn't an email address, and not when it is", async () => {
    const user = userEvent.setup();
    render(<Profile />);
    const email = await screen.findByDisplayValue("ada@example.com");
    expect(screen.queryByText("personal.emailInvalid")).not.toBeInTheDocument();

    await user.clear(email);
    await user.type(email, "Zork");
    expect(screen.getByRole("alert")).toHaveTextContent("personal.emailInvalid");

    await user.type(email, "@example.com");
    expect(screen.queryByText("personal.emailInvalid")).not.toBeInTheDocument();
  });

  it("populates the country dropdown from getCountries and reflects the selection", async () => {
    render(<Profile />);
    await screen.findByText("allSaved");

    const countrySelect = screen.getByDisplayValue("🇺🇸 United States") as HTMLSelectElement;
    expect(countrySelect.value).toBe("US");
    expect(within(countrySelect).getByRole("option", { name: /Germany/ })).toBeInTheDocument();
  });

  it("an edited field saves by itself, with the updated payload (there is no Save button)", async () => {
    const user = userEvent.setup();
    render(<Profile />);
    await screen.findByDisplayValue("Ada Lovelace");
    expect(screen.queryByRole("button", { name: "save" })).not.toBeInTheDocument();

    const nameInput = screen.getByDisplayValue("Ada Lovelace");
    await user.clear(nameInput);
    await user.type(nameInput, "Grace Hopper");

    await waitFor(() =>
      expect(mockSaveProfile.mock.lastCall?.[0]).toEqual(expect.objectContaining({ name: "Grace Hopper" })),
    );
    // Once it has come back, the status line says so.
    expect(await screen.findByText("allSaved")).toHaveAttribute("role", "status");
  });

  it("adds and removes a tag, each change saved by itself", async () => {
    const user = userEvent.setup();
    render(<Profile />);
    await screen.findByDisplayValue("Ada Lovelace");

    // Add a new skill via the skills TagInput.
    const skillInput = screen.getByPlaceholderText("skills.placeholder");
    await user.type(skillInput, "TypeScript{Enter}");
    expect(await screen.findByText("TypeScript")).toBeInTheDocument();
    await waitFor(() => expect(mockSaveProfile.mock.lastCall?.[0].skills).toEqual(["Python", "Rust", "TypeScript"]));

    // Remove an existing skill ("Python") — its remove button is the sibling of the tag text.
    const pythonTag = screen.getByText("Python").closest("span")!;
    await user.click(within(pythonTag).getByRole("button"));
    await waitFor(() => expect(screen.queryByText("Python")).not.toBeInTheDocument());

    await waitFor(() => {
      const payload = mockSaveProfile.mock.lastCall![0];
      expect(payload.skills).toContain("TypeScript");
      expect(payload.skills).not.toContain("Python");
    });
  });

  it("changing country reveals country-conditional fields (Germany: notice period, nationality)", async () => {
    const user = userEvent.setup();
    render(<Profile />);
    await screen.findByText("allSaved");

    const countrySelect = screen.getByDisplayValue("🇺🇸 United States");
    await user.selectOptions(countrySelect, "DE");

    // Germany config turns on nationality + notice period.
    expect(await screen.findByText("personal.nationality")).toBeInTheDocument();
    expect(screen.getByText("work.noticePeriod")).toBeInTheDocument();
    expect(screen.getByText("coverLetter.title")).toBeInTheDocument();
  });

  it("a new country brings its currency unless the user picked one", async () => {
    const user = userEvent.setup();
    render(<Profile />);
    await screen.findByText("allSaved");
    await user.selectOptions(screen.getByDisplayValue("🇺🇸 United States"), "DE");
    await waitFor(() => expect(mockSaveProfile.mock.lastCall?.[0].country).toBe("DE"));
    const saved = mockSaveProfile.mock.lastCall![0];
    expect(saved.salary_expectation!.currency).toBe("EUR");     // was the US default: follows the country
    expect(saved.salary_expectation!.period).toBe("annual");
  });

  it("a currency the user chose stays when the country changes", async () => {
    mockGetProfile.mockResolvedValue({
      ...sampleProfile, salary_expectation: { min: 1, max: 2, currency: "GBP", period: "annual" },
    } as CandidateProfile);
    const user = userEvent.setup();
    render(<Profile />);
    await screen.findByText("allSaved");
    await user.selectOptions(screen.getByDisplayValue("🇺🇸 United States"), "DE");
    await waitFor(() => expect(mockSaveProfile.mock.lastCall?.[0].country).toBe("DE"));
    expect(mockSaveProfile.mock.lastCall![0].salary_expectation!.currency).toBe("GBP");
  });

  it("a failed save shows the error with Try again, isn't sent again by itself, and Try again saves", async () => {
    mockSaveProfile.mockRejectedValueOnce(new Error("network down"));
    render(<Profile />);
    const name = await screen.findByDisplayValue("Ada Lovelace");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.change(name, { target: { value: "Grace Hopper" } });
      await act(async () => { vi.advanceTimersByTime(800); });
      await act(async () => { await Promise.resolve(); });
      expect(mockSaveProfile).toHaveBeenCalledTimes(1);
      expect(screen.getByText("saveError").closest("[role=alert]")).not.toBeNull();
      expect(screen.queryByText("allSaved")).not.toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(5000); });
      expect(mockSaveProfile).toHaveBeenCalledTimes(1);                 // not every 800 ms by itself
      // The page stays, with what was typed.
      expect(screen.getByDisplayValue("Grace Hopper")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "retry" }));
      await act(async () => { await Promise.resolve(); });
      expect(mockSaveProfile).toHaveBeenCalledTimes(2);
      expect(mockSaveProfile.mock.lastCall![0]).toEqual(expect.objectContaining({ name: "Grace Hopper" }));
      expect(screen.queryByText("saveError")).not.toBeInTheDocument();
      expect(screen.getByText("allSaved")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("every change restarts the wait: changes 500 ms apart are one save, 800 ms after the last", async () => {
    render(<Profile />);
    const name = await screen.findByDisplayValue("Ada Lovelace");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.change(name, { target: { value: "Grace" } });
      act(() => { vi.advanceTimersByTime(500); });
      fireEvent.click(screen.getByRole("checkbox", { name: "work.willingToRelocate" }));
      act(() => { vi.advanceTimersByTime(500); });
      fireEvent.change(name, { target: { value: "Grace Hopper" } });
      expect(screen.getByText("saving")).toHaveAttribute("role", "status");
      await act(async () => { vi.advanceTimersByTime(500); });
      expect(mockSaveProfile).not.toHaveBeenCalled();                   // 1.5 s after the first change
      await act(async () => { vi.advanceTimersByTime(300); });
      await act(async () => { await Promise.resolve(); });
      expect(mockSaveProfile).toHaveBeenCalledTimes(1);
      expect(mockSaveProfile.mock.calls[0][0]).toEqual(expect.objectContaining({
        name: "Grace Hopper", willing_to_relocate: true,
      }));
      expect(screen.getByText("allSaved")).toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(5000); });
      expect(mockSaveProfile).toHaveBeenCalledTimes(1);                 // and nothing more by itself
    } finally {
      vi.useRealTimers();
    }
  });

  it("a change made while a save is on its way is saved after it", async () => {
    const held = holdNextSave();
    render(<Profile />);
    const name = await screen.findByDisplayValue("Ada Lovelace");
    fireEvent.change(name, { target: { value: "Grace Hopper" } });
    await waitFor(() => expect(mockSaveProfile).toHaveBeenCalled());   // the autosave, still on its way
    expect(mockSaveProfile.mock.calls[0][0]).toEqual(expect.objectContaining({ name: "Grace Hopper", current_role: "Engineer" }));
    expect(screen.getByText("saving")).toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue("Engineer"), { target: { value: "Lead Engineer" } });
    await act(async () => { held.arrive(); });
    await waitFor(() => expect(mockSaveProfile.mock.lastCall?.[0]).toEqual(expect.objectContaining({
      name: "Grace Hopper", current_role: "Lead Engineer",
    })));
    expect(await screen.findByText("allSaved")).toBeInTheDocument();
  });

  it("leaving the page within 800 ms of a change saves it then", async () => {
    const view = render(<Profile />);
    const name = await screen.findByDisplayValue("Ada Lovelace");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.change(name, { target: { value: "Grace Hopper" } });
      act(() => { vi.advanceTimersByTime(300); });
      expect(mockSaveProfile).not.toHaveBeenCalled();
      view.unmount();                                       // another page, 300 ms after the change
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(mockSaveProfile).toHaveBeenCalledTimes(1);
      const sent = mockSaveProfile.mock.calls[0][0];
      expect(sent).toEqual(expect.objectContaining({ name: "Grace Hopper", email: "ada@example.com" }));
      for (const field of SETTINGS_FIELDS) expect(sent).not.toHaveProperty(field);
      act(() => { vi.advanceTimersByTime(5000); });
      expect(mockSaveProfile).toHaveBeenCalledTimes(1);     // the wait was cancelled: not twice
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaving the page while a save is on its way saves the newer change after that save", async () => {
    const held = holdNextSave();
    const view = render(<Profile />);
    const name = await screen.findByDisplayValue("Ada Lovelace");
    fireEvent.change(name, { target: { value: "Grace Hopper" } });
    await waitFor(() => expect(mockSaveProfile).toHaveBeenCalled());   // on its way
    fireEvent.change(screen.getByDisplayValue("Engineer"), { target: { value: "Lead Engineer" } });
    view.unmount();
    expect(mockSaveProfile).toHaveBeenCalledTimes(1);                   // not alongside it
    held.arrive();
    await waitFor(() => expect(mockSaveProfile.mock.lastCall?.[0]).toEqual(expect.objectContaining({
      name: "Grace Hopper", current_role: "Lead Engineer",
    })));
  });

  it("nothing is saved when nothing changed: loading, waiting, a change undone, leaving", async () => {
    const view = render(<Profile />);
    const name = await screen.findByDisplayValue("Ada Lovelace");
    expect(screen.getByText("allSaved")).toHaveAttribute("role", "status");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      act(() => { vi.advanceTimersByTime(5000); });
      fireEvent.change(name, { target: { value: "Ada" } });
      expect(screen.getByText("saving")).toBeInTheDocument();      // about to be saved
      fireEvent.change(name, { target: { value: "Ada Lovelace" } });   // changed back
      expect(screen.getByText("allSaved")).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(5000); });
      view.unmount();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(mockSaveProfile).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed profile load offers Retry, never a form whose blanks could be saved", async () => {
    const user = userEvent.setup();
    mockGetProfile.mockRejectedValueOnce(new Error("boom"));
    render(<Profile />);

    expect(await screen.findByText("loadError")).toBeInTheDocument();
    expect(screen.queryByText("personal.title")).not.toBeInTheDocument();
    expect(screen.queryByText("allSaved")).not.toBeInTheDocument();
    expect(mockSaveProfile).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "retry" }));
    expect(await screen.findByDisplayValue("Ada Lovelace")).toBeInTheDocument();
  });

  it("a failed load never saves, even when the page is left", async () => {
    mockGetProfile.mockRejectedValueOnce(new Error("boom"));
    const view = render(<Profile />);
    expect(await screen.findByText("loadError")).toBeInTheDocument();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      act(() => { vi.advanceTimersByTime(5000); });
      view.unmount();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(mockSaveProfile).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("after a failed load and Retry, loading saves nothing and a change saves onto the loaded profile", async () => {
    mockGetProfile.mockRejectedValueOnce(new Error("boom"));
    render(<Profile />);
    fireEvent.click(await screen.findByRole("button", { name: "retry" }));
    const role = await screen.findByDisplayValue("Engineer");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => { vi.advanceTimersByTime(5000); });
      expect(mockSaveProfile).not.toHaveBeenCalled();                   // loading alone never saves
      fireEvent.change(role, { target: { value: "Lead Engineer" } });
      await act(async () => { vi.advanceTimersByTime(800); });
      expect(mockSaveProfile).toHaveBeenCalledTimes(1);
      // The loaded profile plus the change, never the blank defaults the page started with.
      expect(mockSaveProfile.mock.calls[0][0]).toEqual(expect.objectContaining({
        name: "Ada Lovelace", email: "ada@example.com", current_role: "Lead Engineer", skills: ["Python", "Rust"],
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed country list alone still shows the profile", async () => {
    mockGetCountries.mockRejectedValueOnce(new Error("boom"));
    render(<Profile />);
    expect(await screen.findByDisplayValue("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText("allSaved")).toBeInTheDocument();
  });

  it("sets a field-of-study fallback (the search area is in Settings → Job search)", async () => {
    const user = userEvent.setup();
    render(<Profile />);
    await screen.findByDisplayValue("Ada Lovelace");
    await user.type(screen.getByPlaceholderText("education.majorAlternativePlaceholder"), "Finance");
    await waitFor(() =>
      expect(mockSaveProfile.mock.lastCall?.[0]).toEqual(expect.objectContaining({
        education: expect.objectContaining({ major_alternative: "Finance" }),
      })),
    );
  });
});

describe("Profile labels", () => {
  beforeEach(() => {
    mockGetProfile.mockResolvedValue(sampleProfile as CandidateProfile);
  });

  it("each field is named by its label (screen readers)", async () => {
    render(<Profile />);
    await screen.findByText("allSaved");
    expect(screen.getByLabelText("country.label")).toHaveValue("US");
    expect(screen.getAllByLabelText(/./).length).toBeGreaterThan(5);
  });

  it("saves only Profile's own fields, never Settings' job search or AI instructions (review R05)", async () => {
    const user = userEvent.setup();
    mockGetProfile.mockResolvedValue({
      ...sampleProfile, target_job_titles: ["Data Analyst"], notes: "Old instructions",
      job_search: { mode: "detailed" }, search_area: { center_zip: "02139", radius: "25" },
    } as unknown as CandidateProfile);
    render(<Profile />);
    const name = await screen.findByDisplayValue("Ada Lovelace");
    await user.clear(name);
    await user.type(name, "Grace Hopper");
    await waitFor(() => expect(mockSaveProfile.mock.lastCall?.[0].name).toBe("Grace Hopper"));
    for (const [saved] of mockSaveProfile.mock.calls) {
      for (const field of SETTINGS_FIELDS) {
        expect(saved).not.toHaveProperty(field);   // the backend keeps what is saved for these
      }
    }
  });
});
