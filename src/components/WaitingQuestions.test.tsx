import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import WaitingQuestions from "./WaitingQuestions";
import { answerQuestionEverywhere, getWaitingQuestions } from "../lib/api";

// One answer for a question several jobs wait on saves by itself (user, 2026-11-22): typed, when
// its field loses focus (never while typing); a choice, at once. Made-up jobs; stand-in backend.

vi.mock("../lib/api", () => ({ answerQuestionEverywhere: vi.fn(), getWaitingQuestions: vi.fn() }));
const mockAnswer = vi.mocked(answerQuestionEverywhere);
const mockWaiting = vi.mocked(getWaitingQuestions);

// Unmount here, before the global afterEach clears the mocks: leaving the page saves typed answers,
// and that save's calls would otherwise land in the next test.
afterEach(async () => {
  cleanup();
  await new Promise((done) => setTimeout(done, 0));
});

const NOTICE = "What is your notice period in weeks?";
const RELOCATE = "Are you willing to relocate?";
const two = [{ url: "https://jobs.example/a", title: "A", company: "X" }, { url: "https://jobs.example/b", title: "B", company: "Y" }];
const shared = [
  { question: NOTICE, section: "About you", options: [], field_type: "text", jobs: two },
  { question: RELOCATE, section: "", options: ["Yes", "No"], field_type: "select", jobs: two },
];
const twoReady = { success: true, ready: 2, still_waiting: 0, continued: 0 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("WaitingQuestions", () => {
  beforeEach(() => {
    mockWaiting.mockResolvedValue({ questions: shared } as never);
  });

  it("a shared answer is saved when its field loses focus, never while typing, with no button to press", async () => {
    mockAnswer.mockResolvedValue(twoReady);
    const onAnswered = vi.fn();
    const user = userEvent.setup();
    render(<WaitingQuestions onAnswered={onAnswered} />);
    const panel = await screen.findByRole("region", { name: "Questions your jobs are waiting on" });
    expect(within(panel).queryByRole("button", { name: "Answer for all" })).not.toBeInTheDocument();
    expect(within(panel).getAllByText("2 jobs wait on this")).toHaveLength(2);

    await user.type(within(panel).getByLabelText(NOTICE), "2 weeks");
    expect(mockAnswer).not.toHaveBeenCalled();                          // still typing
    await user.tab();
    await waitFor(() => expect(mockAnswer).toHaveBeenCalledWith(NOTICE, "2 weeks"));
    await waitFor(() => expect(onAnswered).toHaveBeenCalledWith("Saved. 2 jobs are ready to apply again."));
    await waitFor(() => expect(mockWaiting).toHaveBeenCalledTimes(2));   // the questions are read again
  });

  it("a picked choice is saved at once", async () => {
    mockAnswer.mockResolvedValue(twoReady);
    const user = userEvent.setup();
    render(<WaitingQuestions />);
    await user.selectOptions(await screen.findByLabelText(RELOCATE), "No");
    await waitFor(() => expect(mockAnswer).toHaveBeenCalledWith(RELOCATE, "No"));
  });

  it("shows Saving… while the answer is on its way, and keeps text typed in another question meanwhile", async () => {
    const first = deferred<typeof twoReady>();
    mockAnswer.mockReturnValueOnce(first.promise).mockResolvedValue(twoReady);
    const user = userEvent.setup();
    render(<WaitingQuestions />);
    const panel = await screen.findByRole("region", { name: "Questions your jobs are waiting on" });
    await user.selectOptions(within(panel).getByLabelText(RELOCATE), "Yes");
    expect(within(panel).getByRole("status")).toHaveTextContent("Saving…");
    await user.type(within(panel).getByLabelText(NOTICE), "4 weeks");     // the focus stays here
    await act(async () => { first.resolve(twoReady); });
    expect(within(panel).getByLabelText(NOTICE)).toHaveValue("4 weeks");
    expect(mockAnswer).toHaveBeenCalledTimes(1);
  });

  it("a save that fails keeps the answer, says why, and Try again sends it again", async () => {
    mockAnswer.mockRejectedValueOnce(new Error("The app's backend isn't answering")).mockResolvedValue(twoReady);
    const onAnswered = vi.fn();
    const user = userEvent.setup();
    render(<WaitingQuestions onAnswered={onAnswered} />);
    const panel = await screen.findByRole("region", { name: "Questions your jobs are waiting on" });
    await user.type(within(panel).getByLabelText(NOTICE), "2 weeks");
    await user.tab();
    expect(await within(panel).findByRole("alert")).toHaveTextContent("The app's backend isn't answering");
    expect(within(panel).getByLabelText(NOTICE)).toHaveValue("2 weeks");   // never lost
    expect(onAnswered).not.toHaveBeenCalled();

    await user.click(within(panel).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(onAnswered).toHaveBeenCalledWith("Saved. 2 jobs are ready to apply again."));
    expect(mockAnswer).toHaveBeenLastCalledWith(NOTICE, "2 weeks");
    expect(within(panel).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("leaving the page saves an answer typed but not saved yet", async () => {
    mockAnswer.mockResolvedValue(twoReady);
    const view = render(<WaitingQuestions />);
    fireEvent.change(await screen.findByLabelText(NOTICE), { target: { value: "3 weeks" } });   // no blur
    expect(mockAnswer).not.toHaveBeenCalled();
    view.unmount();
    expect(mockAnswer).toHaveBeenCalledWith(NOTICE, "3 weeks");
  });
});
