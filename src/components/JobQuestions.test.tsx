import { describe, it, expect, afterEach, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import JobQuestions from "./JobQuestions";
import { answerJobQuestions } from "../lib/api";
import type { Job } from "../lib/types";

// Answers on a "Needs you" card save by themselves (user, 2026-11-22: "I don't want to have to
// press a save button"): typed ones when the field loses focus, never while typing; choices at
// once. Made-up job and questions; the backend is a stand-in.

vi.mock("../lib/api", () => ({ answerJobQuestions: vi.fn() }));
const mockAnswer = vi.mocked(answerJobQuestions);

// Unmount here, before the global afterEach clears the mocks: leaving the card saves typed answers,
// and that save's calls would otherwise land in the next test.
afterEach(async () => {
  cleanup();
  await new Promise((done) => setTimeout(done, 0));
});

const PROJECT = "Describe a project you are proud of.";
const ALLOWED = "Are you legally allowed to work in this country?";
const NOTICE = "What is your notice period?";
const TOOLS = "Which of these tools have you used?";
const job: Job = {
  url: "https://jobs.example/needs-you", title: "Data Analyst", company: "Example Works", location: "Remote",
  easy_apply: false, status: "needs_you",
  pending_questions: [
    { question: PROJECT, section: "About you" },
    { question: ALLOWED, section: "Eligibility", options: ["Yes", "No"] },
    { question: NOTICE, options: ["Two weeks", "One month"] },
    { question: TOOLS, options: ["SQL", "Excel", "Tableau"], field_type: "checkbox" },
  ],
} as Job;
const oneLeft = { success: true, continued: false, ready: false, remaining: 1 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const card = () => screen.getByRole("region", { name: "Questions for Data Analyst" });

describe("JobQuestions", () => {
  it("a typed answer is saved when its field loses focus, never while typing, and not again without a change", async () => {
    mockAnswer.mockResolvedValue(oneLeft);
    const onAnswered = vi.fn();
    const user = userEvent.setup();
    render(<JobQuestions job={job} onAnswered={onAnswered} />);
    expect(within(card()).queryByRole("button", { name: /Save/ })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(PROJECT), "A dashboard for a made-up bakery");
    expect(mockAnswer).not.toHaveBeenCalled();                       // still typing
    await user.tab();                                                // leaves the field
    await waitFor(() => expect(mockAnswer).toHaveBeenCalledWith(job.url, { [PROJECT]: "A dashboard for a made-up bakery" }));
    await waitFor(() => expect(within(card()).getByRole("status"))
      .toHaveTextContent("Saved. One more question to answer before it can be tried again."));
    expect(onAnswered).toHaveBeenLastCalledWith("Saved. One more question to answer before it can be tried again.");

    // Into the field and out again with nothing typed: nothing is sent again.
    await user.click(screen.getByLabelText(PROJECT));
    await user.tab();
    expect(mockAnswer).toHaveBeenCalledTimes(1);
  });

  it("a picked choice is saved at once, and a tick box with every box ticked so far", async () => {
    mockAnswer.mockResolvedValue(oneLeft);
    const user = userEvent.setup();
    render(<JobQuestions job={job} />);

    await user.selectOptions(screen.getByLabelText(ALLOWED), "Yes");
    await waitFor(() => expect(mockAnswer).toHaveBeenCalledWith(job.url, { [ALLOWED]: "Yes" }));

    await user.click(screen.getByRole("checkbox", { name: "SQL" }));
    await waitFor(() => expect(mockAnswer).toHaveBeenLastCalledWith(job.url, { [TOOLS]: "SQL" }));
    await user.click(screen.getByRole("checkbox", { name: "Tableau" }));
    await waitFor(() => expect(mockAnswer).toHaveBeenLastCalledWith(job.url, { [TOOLS]: "SQL, Tableau" }));
  });

  it("a choice typed under a dropdown is saved when its field loses focus, not when \"type it\" is picked", async () => {
    mockAnswer.mockResolvedValue(oneLeft);
    const user = userEvent.setup();
    render(<JobQuestions job={job} />);

    await user.selectOptions(screen.getByLabelText(NOTICE), "Something else (type it)");
    const own = screen.getByLabelText(`Your answer: ${NOTICE}`);
    await user.type(own, "Six weeks");
    expect(mockAnswer).not.toHaveBeenCalled();
    await user.tab();
    await waitFor(() => expect(mockAnswer).toHaveBeenCalledWith(job.url, { [NOTICE]: "Six weeks" }));
  });

  it("text typed while a save is on its way survives it, in another field and in the one being saved", async () => {
    const first = deferred<typeof oneLeft>();
    mockAnswer.mockReturnValueOnce(first.promise).mockResolvedValue(oneLeft);
    const user = userEvent.setup();
    render(<JobQuestions job={job} />);
    const project = screen.getByLabelText(PROJECT);

    await user.type(project, "A dashboard");
    await user.tab();                                                // its save is on its way
    expect(mockAnswer).toHaveBeenCalledWith(job.url, { [PROJECT]: "A dashboard" });
    expect(within(card()).getByRole("status")).toHaveTextContent("Saving…");
    await user.selectOptions(screen.getByLabelText(NOTICE), "Something else (type it)");
    await user.type(screen.getByLabelText(`Your answer: ${NOTICE}`), "Six weeks");   // the focus stays here
    fireEvent.change(project, { target: { value: "A dashboard for a made-up bakery" } });   // and the one being saved changes

    await act(async () => { first.resolve(oneLeft); });
    expect(screen.getByLabelText(`Your answer: ${NOTICE}`)).toHaveValue("Six weeks");
    expect(project).toHaveValue("A dashboard for a made-up bakery");
    expect(mockAnswer).toHaveBeenCalledTimes(1);                     // neither was saved while typing
    // Leaving each field sends what it says now (one save at a time).
    await user.click(project);
    await user.tab();
    await waitFor(() => expect(mockAnswer).toHaveBeenCalledWith(job.url, { [NOTICE]: "Six weeks" }));
    await waitFor(() => expect(mockAnswer).toHaveBeenLastCalledWith(job.url, { [PROJECT]: "A dashboard for a made-up bakery" }));
  });

  it("a save that fails keeps the answer, says why, and Try again sends it again", async () => {
    mockAnswer.mockRejectedValueOnce(new Error("The app's backend isn't answering")).mockResolvedValue({
      success: true, continued: false, ready: true });
    const onAnswered = vi.fn();
    const user = userEvent.setup();
    render(<JobQuestions job={job} onAnswered={onAnswered} />);

    await user.type(screen.getByLabelText(PROJECT), "A dashboard for a made-up bakery");
    await user.tab();
    expect(await within(card()).findByRole("alert")).toHaveTextContent("The app's backend isn't answering");
    expect(screen.getByLabelText(PROJECT)).toHaveValue("A dashboard for a made-up bakery");   // never lost
    expect(onAnswered).not.toHaveBeenCalled();

    await user.click(within(card()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(mockAnswer).toHaveBeenLastCalledWith(job.url, { [PROJECT]: "A dashboard for a made-up bakery" }));
    await waitFor(() => expect(within(card()).getByRole("status")).toHaveTextContent("Saved. The job is ready to apply again"));
    expect(within(card()).queryByRole("alert")).not.toBeInTheDocument();
    expect(onAnswered).toHaveBeenCalledWith("Saved. The job is ready to apply again; start a run when you like.");
  });

  it("leaving the page saves an answer typed but not saved yet", async () => {
    mockAnswer.mockResolvedValue(oneLeft);
    const view = render(<JobQuestions job={job} />);
    // The focus is still in the field (no blur) when the card goes away.
    fireEvent.change(screen.getByLabelText(PROJECT), { target: { value: "A dashboard for a made-up bakery" } });
    expect(mockAnswer).not.toHaveBeenCalled();
    view.unmount();
    expect(mockAnswer).toHaveBeenCalledWith(job.url, { [PROJECT]: "A dashboard for a made-up bakery" });
  });

  it("leaving the page doesn't send again an answer whose save is on its way", async () => {
    const first = deferred<typeof oneLeft>();
    mockAnswer.mockReturnValueOnce(first.promise).mockResolvedValue(oneLeft);
    const user = userEvent.setup();
    const view = render(<JobQuestions job={job} />);
    await user.type(screen.getByLabelText(PROJECT), "A dashboard");
    await user.tab();
    view.unmount();
    await act(async () => { first.resolve(oneLeft); });
    expect(mockAnswer).toHaveBeenCalledTimes(1);
  });
});
