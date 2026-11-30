import { useEffect, useRef, useState } from "react";
import { Hand } from "lucide-react";
import { answerJobQuestions } from "../lib/api";
import type { Job } from "../lib/types";
import QuestionFields from "./QuestionFields";

/** The answers without these questions. */
function without(answers: Record<string, string>, questions: string[]): Record<string, string> {
  const next = { ...answers };
  for (const question of questions) delete next[question];
  return next;
}

/**
 * The questions a job is waiting on, answerable right on its card.
 *
 * Each answer saves by itself (no Save button): a typed one when its field loses focus, never
 * while typing (a saved answer can move the job back to "Ready to apply", and its card out of
 * "Needs you", mid-sentence), a choice at once, and anything typed but not yet saved when the card
 * goes away. The answers are saved as the user's own (Q&A), so every later application uses them
 * too. When the run is still waiting on this job it continues at once; otherwise the job goes back
 * to "Ready to apply" once nothing is left to answer, and the next run tries it again. Nothing
 * starts by itself.
 */
export default function JobQuestions({ job, onAnswered }: {
  job: Job;
  /** Called with what happened, each time answers are saved (the card may then leave "Needs you"). */
  onAnswered?: (message: string) => void;
}) {
  const questions = job.pending_questions ?? [];
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Answers whose save failed (what was sent), for Try again. A newer answer replaces its entry.
  const [failed, setFailed] = useState<Record<string, string>>({});
  // What each answer's latest save sent (waiting, on its way or done): leaving the field again
  // without a change sends nothing.
  const sent = useRef<Record<string, string>>({});
  // Answers waiting for the save on its way: one save at a time, in the order they were given.
  const queue = useRef<Record<string, string>>({});
  const running = useRef(false);

  const save = async () => {
    if (running.current) return;          // the save on its way sends these next
    running.current = true;
    setSaving(true);
    try {
      for (let batch = queue.current; Object.keys(batch).length > 0; batch = queue.current) {
        queue.current = {};
        try {
          const res = await answerJobQuestions(job.url, batch);
          const left = res.remaining ?? 0;
          const message = res.continued
            ? "Thanks, the run is continuing with your answer."
            : res.ready
            ? "Saved. The job is ready to apply again; start a run when you like."
            : res.may_have_been_sent
            ? "Saved. This application may already have been sent, so it isn't tried again by itself: check the site, then use Retry if it wasn't."
            : left > 0
            ? `Saved. ${left === 1 ? "One more question" : `${left} more questions`} to answer before it can be tried again.`
            : "Saved for this and later applications.";
          setResult(message);
          // Only what was sent and hasn't changed since: text typed meanwhile (here or in another
          // field) stays, and is saved when its field loses focus.
          setAnswers((previous) => without(previous, Object.keys(batch).filter((q) => previous[q] === batch[q])));
          setFailed((previous) => without(previous, Object.keys(batch)));
          onAnswered?.(message);
        } catch (e) {
          // Kept in the field (never lost); leaving the field or Try again sends it again.
          const again: Record<string, string> = {};
          for (const [question, value] of Object.entries(batch)) {
            if (sent.current[question] !== value) continue;      // a newer answer is already on its way
            delete sent.current[question];
            again[question] = value;
          }
          if (Object.keys(again).length > 0) {
            setFailed((previous) => ({ ...previous, ...again }));
            setError(e instanceof Error ? e.message : "Couldn't save the answer. Try again.");
          }
        }
      }
    } finally {
      running.current = false;
      setSaving(false);
    }
  };

  const send = (given: Record<string, string>) => {
    let any = false;
    for (const [question, value] of Object.entries(given)) {
      if (!value.trim() || sent.current[question] === value) continue;
      sent.current[question] = value;
      queue.current = { ...queue.current, [question]: value };
      any = true;
    }
    if (!any) return;
    setFailed((previous) => without(previous, Object.keys(given)));
    void save();
  };

  const tryAgain = () => {
    const again = Object.fromEntries(Object.entries(failed).filter(([question]) => sent.current[question] === undefined));
    setFailed({});
    send(again);
  };

  // Leaving the page (or the card leaving "Needs you") saves what was typed but not saved yet.
  const unmountSave = useRef(() => {});
  useEffect(() => {
    unmountSave.current = () => send(answers);
  });
  useEffect(() => () => unmountSave.current(), []);

  if (!questions.length) return null;
  const showError = error !== null && Object.keys(failed).length > 0;

  return (
    <section aria-label={`Questions for ${job.title || "this job"}`}
      className="mt-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
      <p className="flex items-center gap-1.5 text-[13px] font-semibold text-amber-700 dark:text-amber-300">
        <Hand className="h-3.5 w-3.5" />
        {questions.length === 1 ? "This application needs one answer from you" : `This application needs ${questions.length} answers from you`}
      </p>
      <QuestionFields questions={questions} answers={answers} onChange={setAnswers}
        onCommit={(question, value) => send({ [question]: value })} />
      <p className="mt-2 text-[11px] text-muted-foreground">
        Each answer saves by itself when you leave its field (a choice at once). It goes on the Q&amp;A page and is used for later applications too.
      </p>
      {showError && (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-destructive">{error}</p>
          <button type="button" onClick={tryAgain} className="btn-secondary !px-3 !py-1 text-[12px]">Try again</button>
        </div>
      )}
      {(saving || result) && (
        <p role="status" className="mt-1 text-sm text-foreground">{saving ? "Saving…" : result}</p>
      )}
    </section>
  );
}
