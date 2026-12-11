import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import QA from "./QA";
import DefaultAnswers from "../components/DefaultAnswers";
import {
  getQAList,
  getQAStats,
  updateQA,
  deleteQA,
  mergeQA,
  autoSquashQA,
  smartSquashQA,
  getDefaultAnswers,
  setDefaultAnswer,
} from "../lib/api";
import type { QAEntry } from "../lib/types";

// One t for every render, as react-i18next gives: a new one each render made the page fetch its
// list again after every render, which put the mocked list back over a just-saved answer.
vi.mock("react-i18next", () => {
  const t = (k: string, o?: Record<string, unknown>) => (o ? `${k}:${JSON.stringify(o)}` : k);
  const i18n = { changeLanguage: vi.fn() };
  return { useTranslation: () => ({ t, i18n }) };
});


vi.mock("../lib/api", async (importOriginal) => ({
  apiErrorMessage: (await importOriginal<typeof import("../lib/api")>()).apiErrorMessage,
  getQAList: vi.fn(),
  getQAStats: vi.fn(),
  updateQA: vi.fn(),
  deleteQA: vi.fn(),
  mergeQA: vi.fn(),
  autoSquashQA: vi.fn(),
  smartSquashQA: vi.fn(),
  getDefaultAnswers: vi.fn(),
  setDefaultAnswer: vi.fn(),
}));

const mockGetQAList = vi.mocked(getQAList);
const mockGetQAStats = vi.mocked(getQAStats);
const mockUpdateQA = vi.mocked(updateQA);
const mockDeleteQA = vi.mocked(deleteQA);
const mockMergeQA = vi.mocked(mergeQA);
const mockAutoSquashQA = vi.mocked(autoSquashQA);
const mockSmartSquashQA = vi.mocked(smartSquashQA);

const DEFAULTS = [
  { id: "worked_here", question: "Have you worked for this company before?", answer: "No", default: "No", changed: false },
  { id: "heard_about", question: "How did you hear about this job?", answer: "A friend",
    default: "The company's own careers website", changed: true },
];

function makeEntry(over: Partial<QAEntry> = {}): QAEntry {
  return {
    id: 1,
    question: "Why do you want this job?",
    normalized: "why do you want this job",
    answer: "Because I love it.",
    question_type: "freeform",
    source_domain: "greenhouse.io",
    times_seen: 2,
    merged_into_id: null,
    created_at: "2026-01-01",
    updated_at: "2026-01-02",
    ...over,
  };
}

const entries: QAEntry[] = [
  makeEntry({ id: 1, question: "Why do you want this job?" }),
  makeEntry({ id: 2, question: "What is your expected salary?", answer: "", times_seen: 1 }),
];

// Unmount here, before the global afterEach clears the mocks: leaving the page saves answers that
// were typed but not yet saved, and that save's calls would otherwise land in the next test.
afterEach(async () => {
  cleanup();
  await new Promise((done) => setTimeout(done, 0));
});

/** Lets the promise chains of a save (reply, then state updates) run while the clock is faked. */
async function settle() {
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
}

/** The default answers on their own, opened. */
async function openDefaultAnswers(user: ReturnType<typeof userEvent.setup>) {
  const view = render(<DefaultAnswers />);
  const section = await screen.findByRole("region", { name: "Default answers" });
  await user.click(within(section).getByRole("button", { name: /Default answers/ }));
  return { view, section };
}

/** One default answer's box, with its status line and buttons. */
const rowOf = (box: HTMLElement) => box.closest(".rounded-xl") as HTMLElement;

describe("QA page", () => {
  beforeEach(() => {
    mockGetQAList.mockResolvedValue(entries as never);
    mockGetQAStats.mockResolvedValue({ total: 2, answered: 1, unanswered: 1 } as never);
    mockUpdateQA.mockResolvedValue({ success: true } as never);
    mockDeleteQA.mockResolvedValue({ success: true } as never);
    mockMergeQA.mockResolvedValue({ success: true } as never);
    mockAutoSquashQA.mockResolvedValue({ success: true, merged: 3 } as never);
    mockSmartSquashQA.mockResolvedValue({ success: true, merged: 1 } as never);
    vi.mocked(getDefaultAnswers).mockResolvedValue({ answers: DEFAULTS } as never);
    vi.mocked(setDefaultAnswer).mockResolvedValue({ success: true, answers: DEFAULTS } as never);
  });

  it("lists the default answers in one place, folded until opened", async () => {
    const user = userEvent.setup();
    render(<QA />);
    const section = await screen.findByRole("region", { name: "Default answers" });
    expect(within(section).getByText(/2 answers, 1 changed by you/)).toBeInTheDocument();
    expect(within(section).queryByLabelText("Have you worked for this company before?")).not.toBeInTheDocument();
    await user.click(within(section).getByRole("button", { name: /Default answers/ }));
    expect(within(section).getByLabelText("Have you worked for this company before?")).toHaveValue("No");
    expect(within(section).getByLabelText("How did you hear about this job?")).toHaveValue("A friend");
    expect(within(section).getAllByText("Built-in answer")).toHaveLength(1);
    expect(within(section).getAllByText("Changed by you")).toHaveLength(1);
  });

  it("changes a default answer when its box is left (no Save button) and can put the built-in one back", async () => {
    vi.mocked(setDefaultAnswer)
      .mockResolvedValueOnce({ success: true, answers: [{ ...DEFAULTS[0], answer: "Yes, as an intern", changed: true }, DEFAULTS[1]] } as never)
      .mockResolvedValueOnce({ success: true, answers: [{ ...DEFAULTS[0], answer: "Yes, as an intern", changed: true },
        { ...DEFAULTS[1], answer: DEFAULTS[1].default, changed: false }] } as never);
    const user = userEvent.setup();
    render(<QA />);
    const section = await screen.findByRole("region", { name: "Default answers" });
    await user.click(within(section).getByRole("button", { name: /Default answers/ }));

    const worked = within(section).getByLabelText("Have you worked for this company before?");
    await user.clear(worked);
    await user.type(worked, "Yes, as an intern");
    expect(within(section).queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    expect(vi.mocked(setDefaultAnswer)).not.toHaveBeenCalled();                  // never while typing
    await user.tab();                                                             // leaves the box
    await waitFor(() => expect(vi.mocked(setDefaultAnswer)).toHaveBeenCalledWith("worked_here", "Yes, as an intern"));
    const workedRow = rowOf(worked);
    await waitFor(() => expect(within(workedRow).getByRole("status")).toHaveTextContent("Saved"));
    await waitFor(() => expect(within(section).getAllByText("Changed by you")).toHaveLength(2));   // both are now the user's

    await user.click(within(section).getByRole("button", { name: 'Reset "How did you hear about this job?" to the built-in answer' }));
    expect(vi.mocked(setDefaultAnswer)).toHaveBeenLastCalledWith("heard_about", "");
    await waitFor(() =>
      expect(within(section).getByLabelText("How did you hear about this job?")).toHaveValue("The company's own careers website"));
    expect(within(section).getAllByText("Changed by you")).toHaveLength(1);
    expect(within(section).getByLabelText("Have you worked for this company before?")).toHaveValue("Yes, as an intern");
  });

  it("clearing a changed default answer and leaving its box puts the built-in answer back", async () => {
    vi.mocked(setDefaultAnswer).mockResolvedValueOnce({ success: true, answers: [DEFAULTS[0],
      { ...DEFAULTS[1], answer: DEFAULTS[1].default, changed: false }] } as never);
    const user = userEvent.setup();
    const { section } = await openDefaultAnswers(user);
    const heard = within(section).getByLabelText("How did you hear about this job?");
    await user.clear(heard);
    expect(vi.mocked(setDefaultAnswer)).not.toHaveBeenCalled();
    await user.tab();
    await waitFor(() => expect(vi.mocked(setDefaultAnswer)).toHaveBeenLastCalledWith("heard_about", ""));
    await waitFor(() => expect(heard).toHaveValue("The company's own careers website"));
    expect(within(section).getAllByText("Built-in answer")).toHaveLength(2);
    expect(within(section).queryByText("Changed by you")).not.toBeInTheDocument();
  });

  it("a failed default answer save keeps the text, says so, and Try again sends it again", async () => {
    vi.mocked(setDefaultAnswer)
      .mockRejectedValueOnce(new Error("API Error 500: down"))
      .mockResolvedValueOnce({ success: true, answers: [{ ...DEFAULTS[0], answer: "Yes", changed: true }, DEFAULTS[1]] } as never);
    const user = userEvent.setup();
    const { section } = await openDefaultAnswers(user);
    const worked = within(section).getByLabelText("Have you worked for this company before?");
    await user.clear(worked);
    await user.type(worked, "Yes");
    await user.tab();
    const row = rowOf(worked);
    expect(await within(row).findByRole("alert")).toHaveTextContent("Couldn't save that default answer.");
    expect(worked).toHaveValue("Yes");                                             // not lost
    await user.click(within(row).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(within(row).getByRole("status")).toHaveTextContent("Saved"));
    // Saves happen on leaving the box and on Try again only (no timer), so the calls are exact.
    expect(vi.mocked(setDefaultAnswer).mock.calls).toEqual([["worked_here", "Yes"], ["worked_here", "Yes"]]);
    expect(within(row).queryByRole("alert")).not.toBeInTheDocument();
    expect(worked).toHaveValue("Yes");
  });

  it("text typed into another default answer while one is saving stays", async () => {
    let arrive = () => {};
    vi.mocked(setDefaultAnswer).mockImplementationOnce(() => new Promise((done) => {
      arrive = () => done({ success: true, answers: [{ ...DEFAULTS[0], answer: "Yes", changed: true }, DEFAULTS[1]] } as never);
    }));
    const user = userEvent.setup();
    const { section } = await openDefaultAnswers(user);
    const worked = within(section).getByLabelText("Have you worked for this company before?");
    const heard = within(section).getByLabelText("How did you hear about this job?");
    await user.clear(worked);
    await user.type(worked, "Yes");
    await user.click(heard);                                                       // leaves the first box
    const row = rowOf(worked);
    await waitFor(() => expect(within(row).getByRole("status")).toHaveTextContent("Saving…"));
    await user.type(heard, " and a recruiter");                                   // while that save is on its way
    await act(async () => { arrive(); });
    await waitFor(() => expect(within(row).getByRole("status")).toHaveTextContent("Saved"));
    expect(worked).toHaveValue("Yes");
    expect(heard).toHaveValue("A friend and a recruiter");
    expect(vi.mocked(setDefaultAnswer)).not.toHaveBeenCalledWith("heard_about", expect.anything());   // still in its box
  });

  it("leaving the page with a default answer typed but its box not yet left saves it then", async () => {
    const user = userEvent.setup();
    const { view, section } = await openDefaultAnswers(user);
    const worked = within(section).getByLabelText("Have you worked for this company before?");
    await user.clear(worked);
    await user.type(worked, "Yes");
    expect(vi.mocked(setDefaultAnswer)).not.toHaveBeenCalled();
    view.unmount();                                                                // another page
    await waitFor(() => expect(vi.mocked(setDefaultAnswer)).toHaveBeenCalledWith("worked_here", "Yes"));
  });

  it("an answer filled in from the default answers is labelled as one", async () => {
    mockGetQAList.mockResolvedValue([makeEntry({ id: 9, question: "Are you related to anyone here?", answer: "No", source: "default" })] as never);
    render(<QA />);
    expect(await screen.findByText("card.origin.default")).toBeInTheDocument();
  });

  it("marks who answered, and says how many questions need an answer", async () => {
    mockGetQAList.mockResolvedValue([
      makeEntry({ id: 1, question: "Q user?", source: "user" }),
      makeEntry({ id: 2, question: "Q ai?", source: "agent" }),
      makeEntry({ id: 3, question: "Q open?", answer: "" }),
      makeEntry({ id: 4, question: "Q guess?", source: "guess" }),
      makeEntry({ id: 5, question: "Q paused?", source: "observed" }),
    ] as never);
    mockGetQAStats.mockResolvedValue({ total: 4, answered: 3, unanswered: 1, guessed: 1 } as never);
    render(<QA />);
    expect(await screen.findByText("card.origin.yours")).toBeInTheDocument();
    expect(screen.getByText("card.origin.fromAI")).toBeInTheDocument();
    expect(screen.getByText("card.origin.needsAnswer")).toBeInTheDocument();
    expect(screen.getByText("card.origin.guess")).toBeInTheDocument();
    expect(screen.getByText("card.origin.observed")).toBeInTheDocument();
    expect(await screen.findByRole("status")).toHaveTextContent('toCheckBanner:{"count":2}');
  });

  it("a guess says what it was worked out from; the user's own answer and other answers don't", async () => {
    mockGetQAList.mockResolvedValue([
      makeEntry({ id: 4, question: "Graduation date", answer: "05/15/2028", source: "guess", basis: "profile: May 2028" }),
      makeEntry({ id: 5, question: "Plain guess?", answer: "No", source: "guess" }),
      makeEntry({ id: 6, question: "Mine?", answer: "Yes", source: "user", basis: "left over" }),
    ] as never);
    render(<QA />);
    expect(await screen.findByText("guessed from profile: May 2028")).toBeInTheDocument();
    expect(screen.getAllByText(/^guessed from /)).toHaveLength(1);
  });

  it("an option chip fills in the answer", async () => {
    mockGetQAList.mockResolvedValue([
      makeEntry({ id: 7, question: "Clearance?", answer: "", options: "Yes\nNo" }),
    ] as never);
    const user = userEvent.setup();
    render(<QA />);
    await user.click(await screen.findByRole("button", { name: "No" }));
    expect(screen.getByDisplayValue("No")).toBeInTheDocument();
    await waitFor(() => expect(mockUpdateQA).toHaveBeenCalledWith(7, "No"), { timeout: 2000 });
  });

  it("shows the loading spinner before the list resolves", () => {
    mockGetQAList.mockReturnValue(new Promise(() => {}) as never);
    render(<QA />);
    expect(screen.queryByText("title")).not.toBeInTheDocument();
  });

  it("renders the question list after load", async () => {
    render(<QA />);
    expect(await screen.findByText("Why do you want this job?")).toBeInTheDocument();
    expect(screen.getByText("What is your expected salary?")).toBeInTheDocument();
    // times_seen badge for the first entry.
    expect(screen.getByText("2x")).toBeInTheDocument();
  });

  it("filters to unanswered, re-fetching with the unanswered flag", async () => {
    const user = userEvent.setup();
    render(<QA />);
    await screen.findByText("Why do you want this job?");

    await user.click(screen.getByRole("button", { name: /filter\.toCheck/ }));

    await waitFor(() =>
      expect(mockGetQAList).toHaveBeenCalledWith(
        expect.objectContaining({ unanswered: true }),
      ),
    );
  });

  it("searching re-fetches the list with the search term", async () => {
    const user = userEvent.setup();
    render(<QA />);
    await screen.findByText("Why do you want this job?");

    await user.type(screen.getByPlaceholderText("searchPlaceholder"), "salary");

    await waitFor(() =>
      expect(mockGetQAList).toHaveBeenCalledWith(
        expect.objectContaining({ search: "salary" }),
      ),
    );
    // Once typing pauses, not once per key: no request for "s", "sa", "sal", ...
    const searched = mockGetQAList.mock.calls.map(([p]) => p?.search ?? "");
    expect(searched.filter((s) => s && s !== "salary")).toEqual([]);
  });

  it("an older search answer arriving after a newer one is dropped", async () => {
    const answers: Array<(v: unknown) => void> = [];
    render(<QA />);
    await screen.findByText("Why do you want this job?");
    mockGetQAList.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }) as never);
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText("searchPlaceholder"), "old");
    await waitFor(() => expect(answers).toHaveLength(1));
    await user.clear(screen.getByPlaceholderText("searchPlaceholder"));
    await user.type(screen.getByPlaceholderText("searchPlaceholder"), "new");
    await waitFor(() => expect(answers.length).toBeGreaterThanOrEqual(2));
    await act(async () => { answers[answers.length - 1]([makeEntry({ id: 21, question: "Newest question?" })]); });
    expect(await screen.findByText("Newest question?")).toBeInTheDocument();
    await act(async () => { answers[0]([makeEntry({ id: 20, question: "Stale question?" })]); });
    expect(screen.queryByText("Stale question?")).not.toBeInTheDocument();
    expect(screen.getByText("Newest question?")).toBeInTheDocument();
  });

  it("editing an answer debounce-saves via updateQA", async () => {
    const user = userEvent.setup();
    render(<QA />);
    await screen.findByText("Why do you want this job?");

    const textareas = screen.getAllByPlaceholderText("card.answerPlaceholder");
    await user.type(textareas[0], "!");

    await waitFor(
      () => expect(mockUpdateQA).toHaveBeenCalledWith(1, expect.stringContaining("Because I love it.!")),
      { timeout: 2000 },
    );
  });

  it("correcting a guess makes it your answer and refreshes the counts", async () => {
    mockGetQAList.mockResolvedValue([makeEntry({ id: 4, question: "Q guess?", source: "guess", answer: "Yes" })] as never);
    const user = userEvent.setup();
    render(<QA />);
    expect(await screen.findByText("card.origin.guess")).toBeInTheDocument();
    const statsCalls = mockGetQAStats.mock.calls.length;
    await user.type(screen.getByPlaceholderText("card.answerPlaceholder"), "!");
    expect(await screen.findByText("card.origin.yours", {}, { timeout: 2000 })).toBeInTheDocument();
    expect(mockGetQAStats.mock.calls.length).toBeGreaterThan(statsCalls);
  });

  it("a failed save is shown instead of silently dropped", async () => {
    mockUpdateQA.mockRejectedValueOnce(new Error("API Error 500: down"));
    const user = userEvent.setup();
    render(<QA />);
    await screen.findByText("Why do you want this job?");
    await user.type(screen.getAllByPlaceholderText("card.answerPlaceholder")[0], "!");
    expect(await screen.findByText("toast.saveFailed", {}, { timeout: 2000 })).toBeInTheDocument();
  });

  it("a saved answer saves 800 ms after its last change, not its first", async () => {
    render(<QA />);
    await screen.findByText("Why do you want this job?");
    const box = screen.getAllByPlaceholderText("card.answerPlaceholder")[0];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.change(box, { target: { value: "A" } });
      act(() => { vi.advanceTimersByTime(500); });
      fireEvent.change(box, { target: { value: "AB" } });
      act(() => { vi.advanceTimersByTime(500); });
      expect(mockUpdateQA).not.toHaveBeenCalled();                                // 1 s after the first change
      await act(async () => { vi.advanceTimersByTime(300); });
      expect(mockUpdateQA.mock.calls).toEqual([[1, "AB"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an answer changed while its save is on its way is saved after that save, not alongside it", async () => {
    // Two saves at once could reach the backend in either order; the older one landing last put the
    // old answer back, and the card said "Unsaved" for good.
    let arrive = () => {};
    mockUpdateQA.mockImplementationOnce(() => new Promise((done) => { arrive = () => done({ success: true } as never); }));
    render(<QA />);
    await screen.findByText("Why do you want this job?");
    const box = screen.getAllByPlaceholderText("card.answerPlaceholder")[0];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.change(box, { target: { value: "First" } });
      await act(async () => { vi.advanceTimersByTime(800); });
      expect(mockUpdateQA.mock.calls).toEqual([[1, "First"]]);
      fireEvent.change(box, { target: { value: "Second" } });                     // while "First" is on its way
      await act(async () => { vi.advanceTimersByTime(2000); });
      expect(mockUpdateQA.mock.calls).toEqual([[1, "First"]]);                    // not sent alongside it
      await act(async () => { arrive(); });
      await settle();
      await act(async () => { vi.advanceTimersByTime(800); });
      await settle();
      expect(mockUpdateQA.mock.calls).toEqual([[1, "First"], [1, "Second"]]);
      expect(box).toHaveValue("Second");
      expect(screen.queryByText("card.unsaved")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaving the page within the wait saves the answer at once", async () => {
    const view = render(<QA />);
    await screen.findByText("Why do you want this job?");
    const box = screen.getAllByPlaceholderText("card.answerPlaceholder")[0];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.change(box, { target: { value: "Changed" } });
      act(() => { vi.advanceTimersByTime(300); });
      expect(mockUpdateQA).not.toHaveBeenCalled();
      view.unmount();                                                             // another page, 300 ms after the change
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(mockUpdateQA).toHaveBeenCalledWith(1, "Changed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaving the page while a save is on its way saves the newer answer after it", async () => {
    let arrive = () => {};
    mockUpdateQA.mockImplementationOnce(() => new Promise((done) => { arrive = () => done({ success: true } as never); }));
    const view = render(<QA />);
    await screen.findByText("Why do you want this job?");
    const box = screen.getAllByPlaceholderText("card.answerPlaceholder")[0];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.change(box, { target: { value: "First" } });
      await act(async () => { vi.advanceTimersByTime(800); });
      fireEvent.change(box, { target: { value: "Second" } });
      view.unmount();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(mockUpdateQA.mock.calls).toEqual([[1, "First"]]);                    // waits for "First"
      arrive();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(mockUpdateQA.mock.calls).toEqual([[1, "First"], [1, "Second"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("after a failed save the answer is kept, isn't retried over and over, and Try again sends it", async () => {
    mockUpdateQA.mockRejectedValueOnce(new Error("API Error 500: down"));
    render(<QA />);
    await screen.findByText("Why do you want this job?");
    const box = screen.getAllByPlaceholderText("card.answerPlaceholder")[0];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.change(box, { target: { value: "Changed" } });
      await act(async () => { vi.advanceTimersByTime(800); });
      await settle();
      expect(screen.getByText("toast.saveFailed")).toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(5000); });
      await settle();
      expect(mockUpdateQA.mock.calls).toEqual([[1, "Changed"]]);                  // no retry loop
      expect(box).toHaveValue("Changed");
      expect(screen.getByText("card.unsaved")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await settle();
      expect(mockUpdateQA.mock.calls).toEqual([[1, "Changed"], [1, "Changed"]]);
      expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
      expect(screen.queryByText("card.unsaved")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("deleting a question calls deleteQA and refetches", async () => {
    const user = userEvent.setup();
    render(<QA />);
    await screen.findByText("Why do you want this job?");

    const firstCard = screen.getByText("Why do you want this job?").closest(".card") as HTMLElement;
    await user.click(within(firstCard).getByTitle("card.deleteTitle"));

    await waitFor(() => expect(mockDeleteQA).toHaveBeenCalledWith(1));
    // fetchData runs again after delete (≥ the initial load).
    expect(mockGetQAList.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("auto-squash calls the API and shows a result toast", async () => {
    const user = userEvent.setup();
    render(<QA />);
    await screen.findByText("Why do you want this job?");

    await user.click(screen.getByRole("button", { name: /actions\.autoSquash/ }));

    await waitFor(() => expect(mockAutoSquashQA).toHaveBeenCalled());
    expect(await screen.findByText(/toast\.squashResult/)).toBeInTheDocument();
  });

  it("smart-squash calls the API and tracks the event", async () => {
    const user = userEvent.setup();
    render(<QA />);
    await screen.findByText("Why do you want this job?");

    await user.click(screen.getByRole("button", { name: /actions\.smartSquash/ }));

    await waitFor(() => expect(mockSmartSquashQA).toHaveBeenCalled());
  });

  it("merge flow: starting merge shows a banner; picking a target calls mergeQA", async () => {
    const user = userEvent.setup();
    render(<QA />);
    await screen.findByText("Why do you want this job?");

    const firstCard = screen.getByText("Why do you want this job?").closest(".card") as HTMLElement;
    await user.click(within(firstCard).getByTitle("card.mergeTitle"));

    // Merge banner appears.
    expect(await screen.findByText("mergeMode.label")).toBeInTheDocument();

    // Clicking the OTHER card (a merge target) triggers mergeQA(source=1, target=2).
    const secondCard = screen.getByText("What is your expected salary?").closest(".card") as HTMLElement;
    await user.click(secondCard);

    await waitFor(() => expect(mockMergeQA).toHaveBeenCalledWith(1, 2));
  });

  it("a refused merge shows the backend's reason, not a success", async () => {
    mockMergeQA.mockRejectedValueOnce(new Error(
      'API Error 409: {"error":{"code":"invalid_merge","message":"The two questions have different answers; make them the same first."}}'));
    const user = userEvent.setup();
    render(<QA />);
    await screen.findByText("Why do you want this job?");
    const firstCard = screen.getByText("Why do you want this job?").closest(".card") as HTMLElement;
    await user.click(within(firstCard).getByTitle("card.mergeTitle"));
    await user.click(screen.getByText("What is your expected salary?").closest(".card") as HTMLElement);
    expect(await screen.findByText(/different answers; make them the same first/)).toBeInTheDocument();
    expect(screen.queryByText("toast.merged")).not.toBeInTheDocument();
  });

  it("renders an empty state when there are no questions", async () => {
    mockGetQAList.mockResolvedValue([] as never);
    mockGetQAStats.mockResolvedValue({ total: 0, answered: 0, unanswered: 0 } as never);
    render(<QA />);
    expect(await screen.findByText("emptyState.noQuestions")).toBeInTheDocument();
  });

  it("shows an error banner when the load fails", async () => {
    mockGetQAList.mockRejectedValue(new Error("API Error 500: boom"));
    render(<QA />);
    expect(await screen.findByText("API Error 500: boom")).toBeInTheDocument();
  });
});
