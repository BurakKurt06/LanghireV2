import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import SettingsPage from "./Settings";
import {
  getSettings,
  saveSettings,
  getPlugins,
  togglePlugin,
  removePlugin,
  importPlugin,
  getBrowsers,
  getEmployerPasswordSites,
  revealEmployerPassword,
  forgetSiteAccount,
  getProfile,
  patchProfile,
  getInbox,
  setInboxSchedule,
  getRunsWithLogs,
} from "../lib/api";
import { SECRET_MASK } from "../lib/secrets";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import packageJson from "../../package.json";

// jsdom in this config does not provide a working localStorage; polyfill it.
function installLocalStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  });
}

// i18n: identity translator so assertions can use raw keys.
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { changeLanguage: vi.fn() } }),
}));


vi.mock("../lib/api", async () => ({
  // The real one: a save refused by the backend shows the backend's own reason.
  apiErrorMessage: (await vi.importActual<typeof import("../lib/api")>("../lib/api")).apiErrorMessage,
  getAuthStatus: vi.fn(async () => ({ linkedin: { logged_in: false }, gmail: { logged_in: true } })),
  launchLogin: vi.fn(),
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
  getPlugins: vi.fn(),
  togglePlugin: vi.fn(),
  removePlugin: vi.fn(),
  importPlugin: vi.fn(),
  getBrowsers: vi.fn(),
  getEmployerPasswordSites: vi.fn(async () => ({ sites: [] })),
  revealEmployerPassword: vi.fn(),
  forgetSiteAccount: vi.fn(),
  getProfile: vi.fn(),
  patchProfile: vi.fn(),
  getInbox: vi.fn(),
  setInboxSchedule: vi.fn(),
  // Decision 2: App & browser now holds the Logs section (LogsSection) and the saved-secret eye buttons.
  getRunsWithLogs: vi.fn(async () => []),
  getRunLogs: vi.fn(async () => []),
  revealSecret: vi.fn(),
}));

// The AI model form has its own tests (LLMSettingsForm.test.tsx); here only where it appears.
vi.mock("../components/forms/LLMSettingsForm", () => ({
  default: () => <div data-testid="llm-settings-form" />,
}));

/** Settings, opened on one category (the default is Applications, where the resume is). */
function renderSettings(section = "applications") {
  return render(
    <MemoryRouter initialEntries={[`/settings?section=${section}`]}>
      <SettingsPage />
    </MemoryRouter>,
  );
}

// Unmount here, before the global afterEach clears the mocks: leaving the page saves pending
// edits, and that save's calls would otherwise land in the next test.
afterEach(async () => {
  cleanup();
  await new Promise((done) => setTimeout(done, 0));
});

/** Lets the saves that came back (mock promises) finish, with the clock under control. */
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

const mockGetSettings = vi.mocked(getSettings);
const mockSaveSettings = vi.mocked(saveSettings);
const mockGetPlugins = vi.mocked(getPlugins);
const mockTogglePlugin = vi.mocked(togglePlugin);
const mockRemovePlugin = vi.mocked(removePlugin);
const mockImportPlugin = vi.mocked(importPlugin);
const mockGetBrowsers = vi.mocked(getBrowsers);
const mockOpenDialog = vi.mocked(openDialog);
const mockGetProfile = vi.mocked(getProfile);
const mockSaveProfile = vi.mocked(patchProfile);  // Settings saves its profile fields (PATCH)
const mockGetInbox = vi.mocked(getInbox);
const mockSetInboxSchedule = vi.mocked(setInboxSchedule);

const baseProfile = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  address: { street: "", city: "", state: "", zip: "10001", country: "USA" },
  salary_expectation: { min: 1, max: 2, currency: "USD", period: "annual" },
  target_job_titles: ["Backend Engineer"],
  target_locations: ["Boston, MA"],
  search_area: { center_zip: "", radius: "any" },
  notes: "Use Apply with resume first.",
  skills: ["Python"],
};

const baseSettings = {
  resume_path: "/home/me/resume.pdf",
  blocked_domains: ["spam.com"],
  sensitive_data: { email: "me@example.com", password: "secret" },
  max_failures: 8,
  data_dir: "/data",
  telemetry_enabled: true,
};

const builtinPlugin = {
  name: "linkedin",
  display_name: "LinkedIn",
  version: "1.0.0",
  author: "core",
  description: "LinkedIn jobs",
  countries: ["US", "GB"],
  website: "https://linkedin.com",
  requires_login: true,
  login_url: "https://linkedin.com/login",
  is_builtin: true,
  enabled: true,
  filters: [],
};

const communityPlugin = {
  ...builtinPlugin,
  name: "acme",
  display_name: "Acme Jobs",
  is_builtin: false,
  enabled: false,
};

describe("SettingsPage", () => {
  beforeEach(() => {
    installLocalStorage();
    mockGetSettings.mockResolvedValue(structuredClone(baseSettings) as never);
    mockSaveSettings.mockResolvedValue({ success: true } as never);
    mockGetPlugins.mockResolvedValue({
      success: true,
      plugins: [structuredClone(builtinPlugin), structuredClone(communityPlugin)],
    } as never);
    mockTogglePlugin.mockResolvedValue({ success: true } as never);
    mockRemovePlugin.mockResolvedValue({ success: true } as never);
    mockImportPlugin.mockResolvedValue({
      success: true,
      plugin: { name: "new", display_name: "New" },
    } as never);
    mockOpenDialog.mockResolvedValue(null as never);
    mockGetProfile.mockResolvedValue(structuredClone(baseProfile) as never);
    mockSaveProfile.mockResolvedValue({ success: true } as never);
    mockGetInbox.mockResolvedValue({ schedule: "weekly", emails: [] } as never);
    mockSetInboxSchedule.mockResolvedValue({ success: true } as never);
    mockGetBrowsers.mockResolvedValue({
      browsers: [
        { id: "chrome", name: "Google Chrome", path: "C:/chrome.exe", is_default: false },
        { id: "msedge", name: "Microsoft Edge", path: "C:/msedge.exe", is_default: true },
      ],
    } as never);
  });

  it("has an Accounts section to sign in to Gmail and LinkedIn once", async () => {
    renderSettings("accounts");
    expect(await screen.findByRole("heading", { name: "sections.accounts" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Sign in to LinkedIn/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Sign in again/ })).toBeInTheDocument(); // Gmail already signed in
  });

  it("lists installed browsers, marks the default, and saves the choice", async () => {
    const user = userEvent.setup();
    renderSettings("app");  // Decision 2: the browser choice lives in App & browser
    const select = await screen.findByLabelText("Browser the agent uses");
    expect(within(select).getByRole("option", { name: "Microsoft Edge (your default browser)" })).toBeInTheDocument();
    expect(within(select).getByRole("option", { name: "Google Chrome" })).toBeInTheDocument();

    await user.selectOptions(select, "msedge");
    // Saved by itself, 800 ms after the change (there is no Save button any more, 11-22).
    await waitFor(() =>
      expect(mockSaveSettings).toHaveBeenCalledWith(expect.objectContaining({ browser: "msedge" })),
    );
  });

  it("custom browser choice reveals a path input that is saved", async () => {
    const user = userEvent.setup();
    renderSettings("app");  // Decision 2: the browser choice lives in App & browser
    await user.selectOptions(await screen.findByLabelText("Browser the agent uses"), "custom");
    await user.type(screen.getByPlaceholderText(/browser\.exe/), "D:/Opera/opera.exe");
    // The last save: typing slower than the 800 ms wait (a slow machine) saves a part in between.
    await waitFor(() =>
      expect(mockSaveSettings.mock.lastCall?.[0]).toEqual(
        expect.objectContaining({ browser: "custom", browser_path: "D:/Opera/opera.exe" }),
      ),
    );
  });

  it("shows a loading spinner before settings load: no save status and nothing saved meanwhile", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      mockGetSettings.mockReturnValue(new Promise(() => {}) as never);   // still loading
      renderSettings();
      // Nothing can be saved over settings that aren't there yet.
      expect(screen.queryByRole("status", { name: "Save status" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Save Settings/ })).not.toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(5000); });
      expect(screen.queryByRole("status", { name: "Save status" })).not.toBeInTheDocument();
      expect(mockSaveSettings).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("loads and renders the settings values", async () => {
    renderSettings();
    expect(await screen.findByDisplayValue("/home/me/resume.pdf")).toBeInTheDocument();
    expect(screen.getByDisplayValue("me@example.com")).toBeInTheDocument();
    expect(screen.getByDisplayValue("secret")).toBeInTheDocument();
    expect(screen.getByDisplayValue(8)).toBeInTheDocument();
    // Blocked domain tag renders.
    expect(screen.getByText("spam.com")).toBeInTheDocument();
  });

  it("renders plugins, builtin badge, and the community remove button", async () => {
    renderSettings("job-sources");
    expect(await screen.findByText("LinkedIn")).toBeInTheDocument();
    expect(screen.getByText("Acme Jobs")).toBeInTheDocument();
    expect(screen.getByText("Built-in")).toBeInTheDocument();
  });

  it("sets how many jobs run at the same time (1 by default, up to 16)", async () => {
    const user = userEvent.setup();
    renderSettings();
    const select = await screen.findByLabelText("Jobs at the same time");
    expect(select).toHaveValue("1");
    expect([...(select as HTMLSelectElement).options].map((o) => o.value))
      .toEqual(Array.from({ length: 16 }, (_, i) => String(i + 1)));
    await user.selectOptions(select, "16");
    await waitFor(() =>
      expect(mockSaveSettings).toHaveBeenCalledWith(expect.objectContaining({ parallel_jobs: 16 })),
    );
    await user.selectOptions(select, "3");
    await waitFor(() =>
      expect(mockSaveSettings).toHaveBeenCalledWith(expect.objectContaining({ parallel_jobs: 3 })),
    );
  });

  it("saves settings with the current field values", async () => {
    const user = userEvent.setup();
    renderSettings();
    await screen.findByDisplayValue("/home/me/resume.pdf");

    // One change saves the whole page: the fields that weren't touched keep their loaded values.
    await user.selectOptions(screen.getByLabelText("Jobs at the same time"), "2");

    await waitFor(() =>
      expect(mockSaveSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          resume_path: "/home/me/resume.pdf",
          blocked_domains: ["spam.com"],
          sensitive_data: { email: "me@example.com", password: "secret" },
          max_failures: 8,
          telemetry_enabled: true,
          parallel_jobs: 2,
        }),
      ),
    );
    // The status line, where the Save Settings button was, says it's saved.
    await waitFor(() =>
      expect(screen.getByRole("status", { name: "Save status" })).toHaveTextContent("All changes saved"));
  });

  it("has no Save button: the status line says Saving… from a change until its save is back", async () => {
    // The user's request (11-22): "I don't want to have to press a save button".
    const user = userEvent.setup();
    let arrive = () => {};
    mockSaveSettings.mockImplementationOnce(() => new Promise((done) => {
      arrive = () => done({ success: true } as never);
    }));
    renderSettings("applications");
    const select = await screen.findByLabelText("Jobs at the same time");
    const status = screen.getByRole("status", { name: "Save status" });
    expect(status).toHaveTextContent("All changes saved");
    expect(screen.queryByRole("button", { name: /Save Settings|^Saved$/ })).not.toBeInTheDocument();

    await user.selectOptions(select, "2");
    expect(status).toHaveTextContent("Saving…");                    // waiting for the autosave
    await waitFor(() => expect(mockSaveSettings).toHaveBeenCalled());
    expect(status).toHaveTextContent("Saving…");                    // the save is on its way
    await act(async () => { arrive(); });
    await waitFor(() => expect(status).toHaveTextContent("All changes saved"));
    expect(mockSaveSettings.mock.lastCall![0].parallel_jobs).toBe(2);
  });

  it("a save the backend refuses shows the backend's reason (a document that isn't what its name says)", async () => {
    mockSaveSettings.mockRejectedValue(new Error(
      'API Error 400: {"error": {"code": "invalid_settings", "message": "Transcript: transcript.pdf isn\'t really a PDF file."}}'));
    const user = userEvent.setup();
    renderSettings();
    await screen.findByDisplayValue("/home/me/resume.pdf");

    await user.selectOptions(screen.getByLabelText("Jobs at the same time"), "2");
    expect(await screen.findByText("Transcript: transcript.pdf isn't really a PDF file.")).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Save status" })).toHaveTextContent("Not saved");
  });

  it("shows an error banner when saving fails", async () => {
    mockSaveSettings.mockRejectedValue(new Error("boom"));
    const user = userEvent.setup();
    renderSettings();
    await screen.findByDisplayValue("/home/me/resume.pdf");

    await user.selectOptions(screen.getByLabelText("Jobs at the same time"), "2");
    expect(await screen.findByText("Failed to save settings. Please try again.")).toBeInTheDocument();
    // The status line no longer says everything is saved, and the change is still on the page.
    expect(screen.getByRole("status", { name: "Save status" })).toHaveTextContent("Not saved");
    expect(screen.getByLabelText("Jobs at the same time")).toHaveValue("2");
  });

  it("a failed save offers Try again, which saves the same changes again", async () => {
    mockSaveSettings.mockRejectedValueOnce(new Error("synthetic save failure"));
    const user = userEvent.setup();
    renderSettings("applications");
    await user.selectOptions(await screen.findByLabelText("Jobs at the same time"), "3");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Failed to save settings. Please try again.");
    const failedSaves = mockSaveSettings.mock.calls.length;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(mockSaveSettings.mock.calls.length).toBeGreaterThan(failedSaves));
    expect(mockSaveSettings.mock.lastCall![0].parallel_jobs).toBe(3);
    await waitFor(() => expect(screen.queryByText("Failed to save settings. Please try again.")).not.toBeInTheDocument());
    expect(screen.getByRole("status", { name: "Save status" })).toHaveTextContent("All changes saved");
  });

  it("the crash-report switch remembers the choice (no usage analytics)", async () => {
    const user = userEvent.setup();
    renderSettings("appearance");
    await screen.findByDisplayValue("/home/me/resume.pdf");

    expect(screen.queryByRole("switch", { name: "Usage Analytics" })).not.toBeInTheDocument();
    const telemetryToggle = screen.getByRole("switch", { name: "Crash reports" });
    expect(telemetryToggle).toBeChecked();
    await user.click(telemetryToggle);
    expect(localStorage.getItem("langhire_telemetry")).toBe("false");
  });

  it("toggles a plugin on/off via the API", async () => {
    const user = userEvent.setup();
    renderSettings("job-search");
    // Decision 2: Job sources merged into Job search, which also has the job-type checkboxes,
    // so take the toggle from the Acme row itself instead of "the first unchecked checkbox".
    const acmeRow = (await screen.findByText("Acme Jobs")).closest("div.border") as HTMLElement;
    const acmeToggle = within(acmeRow).getByRole("checkbox");
    // The community plugin starts disabled (unchecked); toggle it on.
    expect(acmeToggle).not.toBeChecked();
    await user.click(acmeToggle);
    await waitFor(() => expect(mockTogglePlugin).toHaveBeenCalledWith("acme", true));
    expect(mockTogglePlugin).toHaveBeenCalledTimes(1);
    expect(acmeToggle).toBeChecked();
  });

  it("removes a community plugin", async () => {
    const user = userEvent.setup();
    renderSettings("job-sources");
    await screen.findByText("Acme Jobs");

    // Only the community plugin has a remove (Trash) button.
    const removeButtons = screen
      .getAllByRole("button")
      .filter((b) => b.querySelector("svg.lucide-trash2") || b.className.includes("text-destructive"));
    await user.click(removeButtons[0]);
    await waitFor(() => expect(mockRemovePlugin).toHaveBeenCalledWith("acme"));
    await waitFor(() => expect(screen.queryByText("Acme Jobs")).not.toBeInTheDocument());
  });

  it("adds a blocked domain via the tag input", async () => {
    const user = userEvent.setup();
    renderSettings("job-search");
    await screen.findByDisplayValue("/home/me/resume.pdf");

    const tagInput = screen.getByPlaceholderText("example.com");
    await user.type(tagInput, "blocked.io{Enter}");
    expect(await screen.findByText("blocked.io")).toBeInTheDocument();
  });

  it("imports a plugin when a file is chosen", async () => {
    mockOpenDialog.mockResolvedValue("/path/to/plugin.yaml" as never);
    const user = userEvent.setup();
    renderSettings("job-sources");
    await screen.findByText("Acme Jobs");

    await user.click(screen.getByRole("button", { name: /Import Plugin/ }));
    await waitFor(() => expect(mockImportPlugin).toHaveBeenCalledWith("/path/to/plugin.yaml"));
    // Plugins reload after import.
    await waitFor(() => expect(mockGetPlugins).toHaveBeenCalledTimes(2));
  });

  it("browses for a resume file and updates the path", async () => {
    mockOpenDialog.mockResolvedValue("/new/resume.pdf" as never);
    const user = userEvent.setup();
    renderSettings();
    await screen.findByDisplayValue("/home/me/resume.pdf");

    await user.click(screen.getByRole("button", { name: /Browse/ }));
    expect(await screen.findByDisplayValue("/new/resume.pdf")).toBeInTheDocument();
  });

  it("renders the theme toggle and persists a selection (#41)", async () => {
    const user = userEvent.setup();
    renderSettings("appearance");
    await screen.findByDisplayValue("/home/me/resume.pdf");

    const dark = screen.getByRole("radio", { name: /appearance\.dark/ });
    expect(screen.getByRole("radio", { name: /appearance\.light/ })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /appearance\.system/ })).toBeInTheDocument();

    await user.click(dark);
    // Applies immediately and mirrors to the backend.
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    await waitFor(() => expect(mockSaveSettings).toHaveBeenCalledWith({ theme: "dark" }));
    expect(dark).toHaveAttribute("aria-checked", "true");

    // Clean up the global <html> class so other tests aren't affected.
    document.documentElement.classList.remove("dark");
  });

  it("applies a theme loaded from backend settings (#41)", async () => {
    mockGetSettings.mockResolvedValue({ ...baseSettings, theme: "dark" } as never);
    renderSettings();
    await screen.findByDisplayValue("/home/me/resume.pdf");
    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));
    document.documentElement.classList.remove("dark");
  });

  // ── New feature switches ────────────────────────────────────────────────
  describe("feature switches", () => {
    const findSwitch = (name: string) =>
      screen.getByRole("switch", { name });

    it("defaults job board collection on and the rest off", async () => {
      const user = userEvent.setup();
      renderSettings("job-sources");
      await screen.findByDisplayValue("/home/me/resume.pdf");
      expect(findSwitch("Job board collection")).toBeChecked();
      // Decision 2: Browser & automation merged into App & browser.
      await user.click(screen.getByRole("button", { name: "sections.app" }));
      expect(findSwitch("Stealth mode")).not.toBeChecked();
      expect(findSwitch("Human-like delays")).not.toBeChecked();
      // Decision 2: the CAPTCHA group moved to Applications; with no key saved the solver is off and locked.
      await user.click(screen.getByRole("button", { name: "sections.applications" }));
      const captcha = findSwitch("Solve CAPTCHAs with 2Captcha");
      expect(captcha).not.toBeChecked();
      expect(captcha).toBeDisabled();
    });

    it("reflects saved switch values from the backend", async () => {
      mockGetSettings.mockResolvedValue({
        ...baseSettings,
        job_collection_enabled: false,
        stealth_enabled: true,
        human_delay_enabled: true,
        captcha_solver_enabled: true,
        captcha_api_key: SECRET_MASK,   // a saved key arrives as dots
      } as never);
      const user = userEvent.setup();
      renderSettings("job-search");     // Decision 2: Job sources merged into Job search
      await screen.findByDisplayValue("/home/me/resume.pdf");
      expect(findSwitch("Job board collection")).not.toBeChecked();
      await user.click(screen.getByRole("button", { name: "sections.app" }));  // Decision 2
      expect(findSwitch("Stealth mode")).toBeChecked();
      expect(findSwitch("Human-like delays")).toBeChecked();
      // Decision 2: the solver switch is in Applications and only counts as on with a saved key.
      await user.click(screen.getByRole("button", { name: "sections.applications" }));
      const captcha = findSwitch("Solve CAPTCHAs with 2Captcha");
      expect(captcha).toBeChecked();
      expect(captcha).toBeEnabled();
    });

    it("a saved CAPTCHA key with the solver turned off stays off", async () => {
      // Decision 2: with a key saved the solver is on by default; only an explicit false turns it off.
      mockGetSettings.mockResolvedValue({
        ...baseSettings, captcha_solver_enabled: false, captcha_api_key: SECRET_MASK,
      } as never);
      renderSettings("applications");
      await screen.findByDisplayValue("/home/me/resume.pdf");
      const captcha = findSwitch("Solve CAPTCHAs with 2Captcha");
      expect(captcha).not.toBeChecked();
      expect(captcha).toBeEnabled();
    });

    it("a key typed into the empty field turns the solver on, even over an old stored off", async () => {
      // Decision 4 (review 2026-11-12): older versions stored "off" with no key at all; the
      // first key saved must turn the solver on, as the screen says.
      const user = userEvent.setup();
      mockGetSettings.mockResolvedValue({ ...baseSettings, captcha_solver_enabled: false, captcha_api_key: "" } as never);
      renderSettings("applications");
      await screen.findByDisplayValue("/home/me/resume.pdf");
      expect(findSwitch("Solve CAPTCHAs with 2Captcha")).not.toBeChecked();
      await user.type(screen.getByLabelText("2Captcha API key"), "made-up-key");
      expect(findSwitch("Solve CAPTCHAs with 2Captcha")).toBeChecked();
      // Saved by itself (the last save: a slow machine may save a part of the key in between).
      await waitFor(() => expect(mockSaveSettings.mock.lastCall?.[0]).toEqual(
        expect.objectContaining({ captcha_api_key: "made-up-key", captcha_solver_enabled: true })));
    });

    it("persists every switch on save", async () => {
      const user = userEvent.setup();
      renderSettings("job-search");  // Decision 2: Job sources merged into Job search
      await screen.findByDisplayValue("/home/me/resume.pdf");

      await user.click(findSwitch("Job board collection"));
      // Edits are kept while switching categories; the autosave saves them all.
      await user.click(screen.getByRole("button", { name: "sections.app" }));  // Decision 2: App & browser
      await user.click(findSwitch("Stealth mode"));

      // The last save (an autosave may come between the steps on a slow machine).
      await waitFor(() => expect(mockSaveSettings.mock.lastCall?.[0].stealth_enabled).toBe(true));
      expect(mockSaveSettings.mock.lastCall![0].job_collection_enabled).toBe(false);
    });

    it("shows the delay window only when delays are enabled", async () => {
      const user = userEvent.setup();
      renderSettings("app");  // Decision 2: delays live in App & browser
      await screen.findByDisplayValue("/home/me/resume.pdf");
      expect(screen.queryByLabelText("Min seconds")).not.toBeInTheDocument();

      await user.click(findSwitch("Human-like delays"));
      expect(await screen.findByLabelText("Min seconds")).toHaveValue(5);
      expect(screen.getByLabelText("Max seconds")).toHaveValue(15);
    });

    it("warns when the delay window is inverted", async () => {
      const user = userEvent.setup();
      renderSettings("app");  // Decision 2: delays live in App & browser
      await screen.findByDisplayValue("/home/me/resume.pdf");
      await user.click(findSwitch("Human-like delays"));

      const min = await screen.findByLabelText("Min seconds");
      await user.clear(min);
      await user.type(min, "30");
      expect(await screen.findByText(/Max must be at least the min/)).toBeInTheDocument();
    });

    it("always shows the masked CAPTCHA key field; the solver turns on once a key is typed", async () => {
      // Decision 2: the 2Captcha key field is always visible (Applications -> CAPTCHAs); the switch needs a key.
      const user = userEvent.setup();
      renderSettings("applications");
      await screen.findByDisplayValue("/home/me/resume.pdf");
      const key = screen.getByLabelText("2Captcha API key");
      expect(key).toBeVisible();
      expect(key).toHaveAttribute("type", "password");
      const solver = findSwitch("Solve CAPTCHAs with 2Captcha");
      expect(solver).toBeDisabled();
      expect(solver).not.toBeChecked();

      await user.type(key, "fake-key");
      expect(solver).toBeEnabled();
      expect(solver).toBeChecked();
      expect(key).toHaveAttribute("type", "password");
    });

    it("persists the CAPTCHA API key, and the solver switch turned off", async () => {
      const user = userEvent.setup();
      renderSettings("applications");  // Decision 2: the CAPTCHA group moved to Applications
      await screen.findByDisplayValue("/home/me/resume.pdf");
      await user.type(screen.getByLabelText("2Captcha API key"), "abc123");

      // The last save, not a count: a step slower than the 800 ms autosave wait (the Windows CI
      // runner) saves in between, so how many saves there are depends on the machine.
      await waitFor(() => expect(mockSaveSettings.mock.lastCall?.[0].captcha_api_key).toBe("abc123"));
      expect(mockSaveSettings.mock.lastCall![0].captcha_solver_enabled).toBe(true);

      await user.click(findSwitch("Solve CAPTCHAs with 2Captcha"));
      await waitFor(() => expect(mockSaveSettings.mock.lastCall?.[0].captcha_solver_enabled).toBe(false));
      expect(mockSaveSettings.mock.lastCall![0].captcha_api_key).toBe("abc123");
    });

    it("keeps the account password field working", async () => {
      renderSettings("accounts");
      await screen.findByDisplayValue("/home/me/resume.pdf");
      const pw = screen.getByDisplayValue("secret");
      expect(pw).toHaveAttribute("type", "password");
      // Decision 2: the field is labelled "Password for job sites".
      expect(screen.getByLabelText("Password for job sites")).toBe(pw);
    });

    it("hides the language picker in this English-only build", async () => {
      renderSettings();
      await screen.findByDisplayValue("/home/me/resume.pdf");
      expect(screen.queryByText("language.title")).not.toBeInTheDocument();
    });
  });

  it("saves the fit check, cover-letter boxes and other documents (performance mode is gone)", async () => {
    const user = userEvent.setup();
    renderSettings();
    const fit = await screen.findByRole("switch", { name: "Fit check before applying" });
    // Decision 2: "Performance mode" was removed completely, so nothing locks the fit check any more.
    expect(screen.queryByText(/Performance mode/i)).not.toBeInTheDocument();
    expect(fit).toBeChecked();
    expect(fit).toBeEnabled();
    await user.click(fit);
    expect(fit).not.toBeChecked();
    await user.click(screen.getByRole("switch", { name: "Fill cover-letter boxes" }));
    await user.click(screen.getByRole("button", { name: "+ Add document" }));
    await user.type(screen.getByRole("textbox", { name: "Document name" }), "Transcript");
    await user.type(screen.getByRole("textbox", { name: "Document file" }), "C:/docs/transcript.pdf");
    await waitFor(() =>
      expect(mockSaveSettings.mock.lastCall?.[0]).toEqual(expect.objectContaining({
        fit_check_enabled: false,
        cover_letter_boxes: true,
        other_documents: [{ label: "Transcript", path: "C:/docs/transcript.pdf" }],
      })),
    );
    // Decision 2: performance mode is no longer saved at all.
    expect(mockSaveSettings.mock.calls.at(-1)![0]).not.toHaveProperty("performance_mode");
  });

  it("a failed settings load offers Retry, never a form whose defaults could be saved", async () => {
    const user = userEvent.setup();
    mockGetSettings.mockRejectedValueOnce(new Error("boom"));
    renderSettings();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your settings");
    // No save status (nothing is being saved) and no field to change.
    expect(screen.queryByRole("status", { name: "Save status" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Jobs at the same time")).not.toBeInTheDocument();
    await new Promise((done) => setTimeout(done, 1000));        // longer than the autosave wait
    expect(mockSaveSettings).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("status", { name: "Save status" })).toHaveTextContent("All changes saved");
    expect(screen.getByLabelText("Jobs at the same time")).toBeVisible();
    await new Promise((done) => setTimeout(done, 1000));
    expect(mockSaveSettings).not.toHaveBeenCalled();             // loading them again saves nothing
  });

  it("a change saves by itself: 'Jobs at the same time' set to 4 without pressing Save Settings", async () => {
    // The user's first 1.3.0 run: 4 was chosen, Save wasn't pressed, and every run used 1 worker.
    const user = userEvent.setup();
    renderSettings("applications");
    const select = await screen.findByLabelText("Jobs at the same time");
    expect(mockSaveSettings).not.toHaveBeenCalled();            // nothing is saved just by opening the page
    await user.selectOptions(select, "4");
    await waitFor(() => expect(mockSaveSettings).toHaveBeenCalledWith(expect.objectContaining({ parallel_jobs: 4 })),
      { timeout: 3000 });
    expect(screen.getByText("Changes are saved as you make them")).toBeInTheDocument();
  });

  it("Max Failures Per Job is a labelled field that says what counts as a failure", async () => {
    // The user's rule (2026-11): blank or no progress for 5 minutes = a failure, retried up to
    // this number, then skipped with "The page didn't load".
    renderSettings("applications");
    const field = await screen.findByLabelText("Max Failures Per Job");
    expect(field).toHaveAttribute("type", "number");
    expect(screen.getByText(/no\s+progress for 5 minutes/)).toHaveTextContent(/"The page didn't load"/);
  });

  it("the logs and Send feedback stay when the settings can't be read (they don't need them)", async () => {
    // Review 2026-11-12: the old Logs and Feedback pages never depended on the settings; inside
    // Settings they were hidden behind its load error, just when the user needs them.
    vi.mocked(getRunsWithLogs).mockClear();
    mockGetSettings.mockRejectedValue(new Error("boom"));
    renderSettings("logs");
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your settings");
    expect(screen.getByRole("heading", { name: "Logs" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Send feedback" })).toBeVisible();
    await waitFor(() => expect(getRunsWithLogs).toHaveBeenCalledWith(50));
    expect(screen.queryByRole("status", { name: "Save status" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Browser the agent uses")).not.toBeInTheDocument();   // nothing that could save defaults
    expect(mockSaveSettings).not.toHaveBeenCalled();
  });

  it("a failed plugin list alone still shows the settings", async () => {
    mockGetPlugins.mockRejectedValueOnce(new Error("boom"));
    renderSettings();
    expect(await screen.findByRole("status", { name: "Save status" })).toHaveTextContent("All changes saved");
    expect(screen.getByDisplayValue("/home/me/resume.pdf")).toBeVisible();
  });

  it("App & browser shows the app's version, the one in package.json", async () => {
    // The user's request (11-22): the version number under App & browser.
    renderSettings("app");
    const panel = await screen.findByRole("region", { name: "sections.app" });
    expect(within(panel).getByRole("heading", { name: "About" })).toBeVisible();
    expect(within(panel).getByText(`LangHireV2 version ${packageJson.version}`)).toBeVisible();
    expect(packageJson.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("the version stays when the settings can't be read (it doesn't need them)", async () => {
    mockGetSettings.mockRejectedValue(new Error("boom"));
    renderSettings("app");
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your settings");
    expect(screen.getByText(`LangHireV2 version ${packageJson.version}`)).toBeVisible();
  });

  it("lists the job sites where the app has an account, merged with their lengthened passwords, and can forget one", async () => {
    const user = userEvent.setup();
    vi.mocked(getEmployerPasswordSites).mockResolvedValue({
      sites: ["campus.example.net"],
      entries: [{ site: "campus.example.net", kind: "changed", saved_at: "2026-11-14T23:40:00Z" }],
      accounts: [
        { site: "campus.example.net", email: "ada@example.com", since: "2026-11-14T23:40:00Z", description: "created Nov 14, 2026" },
        { site: "acme.wd1.myworkdayjobs.com", email: "ada@example.com", since: "2026-11-13T10:00:00Z", description: "email verified Nov 13, 2026" },
      ],
    } as never);
    vi.mocked(forgetSiteAccount).mockResolvedValue({ success: true } as never);
    renderSettings("accounts");
    expect(await screen.findByText("Accounts on job sites")).toBeInTheDocument();
    expect(screen.getAllByText("campus.example.net")).toHaveLength(1);         // one row: account and password together
    expect(screen.getByText(/created Nov 14, 2026 · password with characters added/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show the password for campus.example.net" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show the password for acme.wd1.myworkdayjobs.com" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Forget the account on acme.wd1.myworkdayjobs.com" }));
    expect(forgetSiteAccount).toHaveBeenCalledWith("acme.wd1.myworkdayjobs.com");
    await waitFor(() => expect(screen.queryByText("acme.wd1.myworkdayjobs.com")).not.toBeInTheDocument());
  });

  it("lists the employer passwords the app made, each shown only on request", async () => {
    const user = userEvent.setup();
    vi.mocked(getEmployerPasswordSites).mockResolvedValue({ sites: ["acme.wd5.myworkdayjobs.com"] });
    vi.mocked(revealEmployerPassword).mockResolvedValue({ site: "acme.wd5.myworkdayjobs.com", password: "Fake-Pass-123" });
    renderSettings("accounts");
    expect(await screen.findByText("acme.wd5.myworkdayjobs.com")).toBeInTheDocument();
    expect(screen.queryByText("Fake-Pass-123")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show the password for acme.wd5.myworkdayjobs.com" }));
    expect(await screen.findByText("Fake-Pass-123")).toBeInTheDocument();
    expect(revealEmployerPassword).toHaveBeenCalledWith("acme.wd5.myworkdayjobs.com");
    await user.click(screen.getByRole("button", { name: "Hide the password for acme.wd5.myworkdayjobs.com" }));
    expect(screen.queryByText("Fake-Pass-123")).not.toBeInTheDocument();
  });
});

describe("Settings categories (reorganization, user-approved 11-01)", () => {
  beforeEach(() => {
    installLocalStorage();
    mockGetSettings.mockResolvedValue(structuredClone(baseSettings) as never);
    mockSaveSettings.mockResolvedValue({ success: true } as never);
    mockGetPlugins.mockResolvedValue({ success: true, plugins: [] } as never);
    mockGetBrowsers.mockResolvedValue({ browsers: [] } as never);
    mockGetProfile.mockResolvedValue(structuredClone(baseProfile) as never);
    mockSaveProfile.mockResolvedValue({ success: true } as never);
    mockGetInbox.mockResolvedValue({ schedule: "weekly", emails: [] } as never);
    mockSetInboxSchedule.mockResolvedValue({ success: true } as never);
  });

  it("lists the five categories and shows one at a time", async () => {
    // Decision 2: seven categories became five (Job sources -> Job search; Browser and Appearance -> App & browser).
    const user = userEvent.setup();
    renderSettings("applications");
    const nav = await screen.findByRole("navigation", { name: "Settings categories" });
    expect(within(nav).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "sections.aiModel", "sections.jobSearch", "sections.applications", "sections.accounts", "sections.app",
    ]);
    expect(within(nav).getByRole("button", { name: "sections.applications" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { name: "sections.applications" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "sections.app" })).not.toBeInTheDocument();  // hidden
    await user.click(within(nav).getByRole("button", { name: "sections.app" }));
    expect(within(nav).getByRole("button", { name: "sections.app" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { name: "sections.app" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "sections.applications" })).not.toBeInTheDocument();  // hidden
    expect(screen.getByLabelText("Browser the agent uses")).toBeVisible();
  });

  // Decision 2: the old category links open the category they were merged into.
  it.each([
    ["job-sources", "sections.jobSearch"],
    ["browser", "sections.app"],
    ["appearance", "sections.app"],
    ["logs", "sections.app"],
    ["feedback", "sections.app"],
  ])("the old link ?section=%s opens %s", async (old, label) => {
    renderSettings(old);
    const nav = await screen.findByRole("navigation", { name: "Settings categories" });
    expect(within(nav).getByRole("button", { name: label })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { name: label, level: 2 })).toBeVisible();
    expect(within(nav).getAllByRole("button").filter((b) => b.hasAttribute("aria-current"))).toHaveLength(1);
  });

  it("App & browser has Logs and Send feedback; logs are only fetched while it is open", async () => {
    // Decision 2/4: Logs and Send feedback left the sidebar for Settings -> App & browser.
    const user = userEvent.setup();
    vi.mocked(getRunsWithLogs).mockClear();
    renderSettings("applications");
    await screen.findByRole("status", { name: "Save status" });
    expect(screen.queryByRole("heading", { name: "Logs" })).not.toBeInTheDocument();
    expect(getRunsWithLogs).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "sections.app" }));
    expect(screen.getByRole("heading", { name: "Logs" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Send feedback" })).toBeVisible();
    await waitFor(() => expect(getRunsWithLogs).toHaveBeenCalledWith(50));
  });

  it("opens the AI model by default (and for an unknown link); its form saves itself, without the page's save status", async () => {
    renderSettings("nonsense");
    expect(await screen.findByRole("heading", { name: "sections.aiModel" })).toBeVisible();
    expect(screen.getByTestId("llm-settings-form")).toBeVisible();
    // The AI model form shows its own saving; the page's status line (the other categories) isn't there.
    expect(screen.queryByRole("status", { name: "Save status" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Save Settings/ })).not.toBeInTheDocument();
  });

  it("Job search edits the profile's search fields and saves only those (review R05: one atomic PATCH)", async () => {
    // Every PATCH holds only Settings' own fields and the last one all the edits. How many PATCHes
    // there are depends on the machine: a step slower than the 800 ms autosave wait (the Windows CI
    // runner, 11-22) saves what was there, and the next autosave the rest. The count is pinned, with
    // the clock under control, in "every profile edit restarts the autosave wait".
    const user = userEvent.setup();
    renderSettings("job-search");
    expect(await screen.findByText("Backend Engineer")).toBeVisible();
    expect(screen.getByText("Boston, MA")).toBeVisible();
    expect(screen.getByPlaceholderText("10001")).toBeVisible();             // the profile's ZIP as the hint
    await user.type(screen.getByPlaceholderText("targetJobTitles.placeholder"), "Data Analyst{Enter}");
    await user.selectOptions(screen.getByLabelText("searchArea.radius"), "50");
    await user.click(screen.getByRole("checkbox", { name: "Part-time" }));
    await waitFor(() => expect(mockSaveProfile.mock.lastCall?.[0].job_search?.job_types).toEqual(["part_time"]));
    for (const [sent] of mockSaveProfile.mock.calls) {
      // Only Settings' own profile fields: the backend keeps everything else as saved now.
      expect(Object.keys(sent).sort()).toEqual(["job_search", "notes", "search_area", "target_job_titles", "target_locations"]);
    }
    const saved = mockSaveProfile.mock.lastCall![0];
    expect(saved.target_job_titles).toEqual(["Backend Engineer", "Data Analyst"]);
    expect(saved.target_locations).toEqual(["Boston, MA"]);
    expect(saved.search_area).toEqual({ center_zip: "", radius: "50" });
    expect(saved.job_search).toEqual(expect.objectContaining({ job_types: ["part_time"], mode: "quick" }));
    expect(saved.notes).toBe("Use Apply with resume first.");
    expect(mockSaveSettings).toHaveBeenCalled();
  });

  it("every profile edit restarts the autosave wait: edits 500 ms apart are one PATCH, 800 ms after the last", async () => {
    // It used to come 800 ms after the first edit (the "changed" flag was already true), then again.
    renderSettings("job-search");
    await screen.findByText("Backend Engineer");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.change(screen.getByLabelText("searchArea.radius"), { target: { value: "50" } });
      act(() => { vi.advanceTimersByTime(500); });
      fireEvent.click(screen.getByRole("checkbox", { name: "Part-time" }));
      act(() => { vi.advanceTimersByTime(500); });
      fireEvent.change(screen.getByLabelText("searchArea.radius"), { target: { value: "25" } });
      await act(async () => { vi.advanceTimersByTime(500); });
      expect(mockSaveProfile).not.toHaveBeenCalled();                   // 1.5 s after the first edit
      await act(async () => { vi.advanceTimersByTime(300); });
      await act(async () => { await Promise.resolve(); });
      expect(mockSaveProfile).toHaveBeenCalledTimes(1);
      expect(mockSaveProfile.mock.calls[0][0]).toEqual(expect.objectContaining({
        search_area: { center_zip: "", radius: "25" },
        job_search: expect.objectContaining({ job_types: ["part_time"] }),
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("an edit made while an autosave is on its way is saved too (it used to be dropped)", async () => {
    const user = userEvent.setup();
    let arrive = () => {};
    mockSaveProfile.mockImplementationOnce(() => new Promise((done) => {
      arrive = () => done({ success: true } as never);
    }));
    renderSettings("job-search");
    await screen.findByText("Backend Engineer");
    await user.selectOptions(screen.getByLabelText("searchArea.radius"), "50");
    await waitFor(() => expect(mockSaveProfile).toHaveBeenCalledTimes(1), { timeout: 3000 });   // the autosave
    expect(mockSaveProfile.mock.calls[0][0].job_search?.job_types).not.toContain("part_time");
    await user.click(screen.getByRole("checkbox", { name: "Part-time" }));                       // while it's on its way
    await act(async () => { arrive(); });
    await waitFor(() => expect(mockSaveProfile.mock.lastCall?.[0]).toEqual(expect.objectContaining({
      search_area: { center_zip: "", radius: "50" },
      job_search: expect.objectContaining({ job_types: ["part_time"] }),
    })), { timeout: 3000 });
  });

  it("a settings change made while a save is on its way is saved too (it used to be dropped)", async () => {
    // Turned off, saved by itself; turned back on while that save was on its way: the page showed
    // it on, the backend kept it off.
    const user = userEvent.setup();
    let arrive = () => {};
    mockSaveSettings.mockImplementationOnce(() => new Promise((done) => {
      arrive = () => done({ success: true } as never);
    }));
    renderSettings("job-search");
    await screen.findByText("Backend Engineer");
    const collection = screen.getByRole("switch", { name: "Job board collection" });
    await user.click(collection);                                                   // off
    await waitFor(() => expect(mockSaveSettings).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(mockSaveSettings.mock.calls[0][0].job_collection_enabled).toBe(false);
    await user.click(collection);                                                   // on again, meanwhile
    await act(async () => { arrive(); });
    await waitFor(() => expect(mockSaveSettings.mock.lastCall?.[0].job_collection_enabled).toBe(true),
      { timeout: 3000 });
  });

  it("one change is one save: the same settings aren't sent again later", async () => {
    // Replaces "Save Settings doesn't send the same settings again a moment later" (the button
    // is gone, 11-22): with only the autosave left, a saved change isn't sent a second time.
    renderSettings("job-search");
    await screen.findByText("Backend Engineer");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(screen.getByRole("switch", { name: "Job board collection" }));
      await act(async () => { vi.advanceTimersByTime(799); });
      expect(mockSaveSettings).not.toHaveBeenCalled();
      await act(async () => { vi.advanceTimersByTime(1); });
      await settle();
      expect(mockSaveSettings).toHaveBeenCalledTimes(1);
      expect(mockSaveSettings.mock.calls[0][0].job_collection_enabled).toBe(false);
      await act(async () => { vi.advanceTimersByTime(5000); });
      await act(async () => { vi.advanceTimersByTime(5000); });
      expect(mockSaveSettings).toHaveBeenCalledTimes(1);   // nothing sent again once it was saved
      expect(mockSaveProfile).not.toHaveBeenCalled();      // no profile field changed
      expect(screen.getByRole("status", { name: "Save status" })).toHaveTextContent("All changes saved");
    } finally {
      vi.useRealTimers();
    }
  });

  it("Try again during the autosave wait saves once: the waiting autosave is cancelled", async () => {
    // What "Save Settings doesn't send the same settings again" checked, for the button that's left.
    mockSaveSettings.mockRejectedValueOnce(new Error("synthetic save failure"));
    renderSettings("job-search");
    await screen.findByText("Backend Engineer");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(screen.getByRole("switch", { name: "Job board collection" }));
      await act(async () => { vi.advanceTimersByTime(800); });
      await settle();
      expect(mockSaveSettings).toHaveBeenCalledTimes(1);   // the failed save
      const retry = within(screen.getByRole("alert")).getByRole("button", { name: "Try again" });
      fireEvent.click(screen.getByRole("switch", { name: "Stealth mode", hidden: true }));   // a change, then at once
      fireEvent.click(retry);
      await settle();
      expect(mockSaveSettings).toHaveBeenCalledTimes(2);
      expect(mockSaveSettings.mock.calls[1][0]).toEqual(expect.objectContaining({
        job_collection_enabled: false, stealth_enabled: true,
      }));
      await act(async () => { vi.advanceTimersByTime(5000); });
      expect(mockSaveSettings).toHaveBeenCalledTimes(2);   // the autosave that was waiting is cancelled
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaving the page within the autosave wait saves the change then", async () => {
    const view = renderSettings("job-search");
    await screen.findByText("Backend Engineer");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.change(screen.getByLabelText("searchArea.radius"), { target: { value: "50" } });
      fireEvent.click(screen.getByRole("switch", { name: "Job board collection" }));
      act(() => { vi.advanceTimersByTime(300); });
      expect(mockSaveSettings).not.toHaveBeenCalled();
      view.unmount();                                       // another page, 300 ms after the change
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(mockSaveSettings).toHaveBeenCalledWith(expect.objectContaining({ job_collection_enabled: false }));
      expect(mockSaveProfile).toHaveBeenCalledWith(expect.objectContaining({
        search_area: { center_zip: "", radius: "50" },
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("the profile isn't written when none of its fields changed", async () => {
    const user = userEvent.setup();
    renderSettings("job-search");
    await screen.findByText("Backend Engineer");
    await user.click(screen.getByRole("switch", { name: "Job board collection" }));   // a settings change only
    await waitFor(() => expect(mockSaveSettings).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole("status", { name: "Save status" })).toHaveTextContent("All changes saved"));
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("Applications has the instructions for the AI, saved with the profile", async () => {
    const user = userEvent.setup();
    renderSettings("applications");
    const notes = await screen.findByRole("textbox", { name: "notes.title" });
    expect(notes).toHaveValue("Use Apply with resume first.");
    await user.type(notes, " Then check every field.");
    // Saved by itself (the last PATCH: a slow machine may save a part of the text in between).
    await waitFor(() => expect(mockSaveProfile.mock.lastCall?.[0]).toEqual(expect.objectContaining({
      notes: "Use Apply with resume first. Then check every field.",
    })));
    for (const [sent] of mockSaveProfile.mock.calls) expect(sent).not.toHaveProperty("name");
  });

  it("a profile that couldn't be read hides its fields and is never written; the settings still save", async () => {
    const user = userEvent.setup();
    mockGetProfile.mockRejectedValueOnce(new Error("boom"));
    renderSettings("job-search");
    expect(await screen.findByRole("alert")).toHaveTextContent("loadError");
    expect(screen.queryByPlaceholderText("targetJobTitles.placeholder")).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("example.com")).toBeVisible();      // blocked domains are settings
    await user.type(screen.getByPlaceholderText("example.com"), "blocked.example{Enter}");
    await waitFor(() => expect(mockSaveSettings).toHaveBeenCalledWith(
      expect.objectContaining({ blocked_domains: ["spam.com", "blocked.example"] })));
    await waitFor(() =>
      expect(screen.getByRole("status", { name: "Save status" })).toHaveTextContent("All changes saved"));
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("Retry for a failed profile read keeps an unsaved settings edit (review R06)", async () => {
    const user = userEvent.setup();
    mockGetProfile.mockRejectedValueOnce(new Error("synthetic read failure"));
    renderSettings("applications");
    const resume = await screen.findByLabelText("resume.title");
    await user.clear(resume);
    await user.type(resume, "C:/synthetic/new.pdf");
    const panel = screen.getByRole("region", { name: "sections.applications" });
    await user.click(within(panel).getByRole("button", { name: "retry" }));
    expect(await screen.findByRole("textbox", { name: "notes.title" })).toHaveValue("Use Apply with resume first.");
    expect(screen.getByLabelText("resume.title")).toHaveValue("C:/synthetic/new.pdf");
    expect(mockGetSettings).toHaveBeenCalledTimes(1);   // only the failed source was read again
  });

  it("tailoring options moved here: saved at once in the same browser storage", async () => {
    const user = userEvent.setup();
    renderSettings("applications");
    await user.click(await screen.findByRole("checkbox", { name: /Job Title/ }));
    await user.click(screen.getByRole("checkbox", { name: /Auto-tailor before applying/ }));
    expect(JSON.parse(localStorage.getItem("langhire_tailor_options") || "{}")).toEqual(
      { skills: true, title: true, overview: false, experience: false });
    expect(localStorage.getItem("langhire_auto_tailor")).toBe("true");
    expect(mockSaveSettings).not.toHaveBeenCalled();
  });

  it("the Inbox's automatic checks moved here: changed at once through the same call", async () => {
    const user = userEvent.setup();
    renderSettings("accounts");
    const schedule = await screen.findByLabelText("Check automatically");
    await waitFor(() => expect(schedule).toHaveValue("weekly"));
    await user.selectOptions(schedule, "daily");
    expect(mockSetInboxSchedule).toHaveBeenCalledWith("daily");
    expect(mockSaveSettings).not.toHaveBeenCalled();
  });

  it("an Inbox schedule that can't be saved goes back and says why", async () => {
    const user = userEvent.setup();
    mockSetInboxSchedule.mockRejectedValueOnce(new Error("schedule must be off, daily or weekly"));
    renderSettings("accounts");
    const schedule = await screen.findByLabelText("Check automatically");
    await waitFor(() => expect(schedule).toHaveValue("weekly"));
    await user.selectOptions(schedule, "daily");
    expect(await screen.findByText("schedule must be off, daily or weekly")).toBeVisible();
    expect(schedule).toHaveValue("weekly");
  });
});
