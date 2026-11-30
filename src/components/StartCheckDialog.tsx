import { useEffect, useRef, useState } from "react";
import { CircleAlert, CircleHelp } from "lucide-react";
import { answerQuestionEverywhere } from "../lib/api";
import { useDialog } from "../hooks/useDialog";
import type { StartCheck } from "../lib/types";
import QuestionFields from "./QuestionFields";

/**
 * What Start says before the first job. The user presses Start and walks away, so whatever would
 * stop the run is said then, once: what is missing (the AI sign-in or its limit, Gmail, the
 * CAPTCHA solver's balance, the resume, the job-site password), and the questions these jobs'
 * sites are known to ask that nothing answers yet. An answer given here is saved as the user's
 * own and is never asked again: it saves by itself when its field loses focus (a choice at once),
 * and stays saved whether the run then starts or not.
 */
export default function StartCheckDialog({ check, onDecide }: { check: StartCheck; onDecide: (start: boolean) => void }) {
  // Said once: Cancel while Start waits for a save doesn't start the run afterwards.
  const decided = useRef(false);
  const decide = (start: boolean) => {
    if (decided.current) return;
    decided.current = true;
    onDecide(start);
  };
  const panel = useDialog<HTMLDivElement>(true, () => decide(false));
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Answers whose save failed (what was sent): shown with Try again, and Start doesn't start.
  const [failed, setFailed] = useState<Record<string, string>>({});
  const failedNow = useRef<Record<string, string>>({});
  // What each answer's latest save sent (waiting, on its way or done), the answers waiting for the
  // save on its way, and that save (Start waits for it): one save at a time, in order.
  const sent = useRef<Record<string, string>>({});
  const queue = useRef<Record<string, string>>({});
  const running = useRef<Promise<void> | null>(null);

  const problems = check.problems ?? [];
  const questions = check.questions ?? [];
  const blocked = problems.some((p) => p.required);

  const markFailed = (next: Record<string, string>) => {
    failedNow.current = next;
    setFailed(next);
  };
  const withoutQuestion = (answersByQuestion: Record<string, string>, question: string) =>
    Object.fromEntries(Object.entries(answersByQuestion).filter(([q]) => q !== question));

  const drain = (): Promise<void> => {
    if (running.current === null) {
      // Started on the next tick, so `running` is set before the loop can finish.
      running.current = Promise.resolve().then(async () => {
        setSaving(true);
        try {
          for (let next = Object.entries(queue.current)[0]; next; next = Object.entries(queue.current)[0]) {
            const [question, given] = next;
            queue.current = withoutQuestion(queue.current, question);
            try {
              await answerQuestionEverywhere(question, given);
              setSaved(true);
              if (question in failedNow.current) markFailed(withoutQuestion(failedNow.current, question));
            } catch {
              // Kept in the field (never lost); leaving the field, Try again or Start sends it again.
              if (sent.current[question] === given) {
                delete sent.current[question];
                markFailed({ ...failedNow.current, [question]: given });
                setError("Couldn't save your answer. Try again, or clear it to start without it.");
              }
            }
          }
        } finally {
          running.current = null;
          setSaving(false);
        }
      });
    }
    return running.current;
  };

  const send = (given: Record<string, string>) => {
    let any = false;
    for (const [question, value] of Object.entries(given)) {
      if (!value.trim() || sent.current[question] === value) continue;
      sent.current[question] = value;
      queue.current = { ...queue.current, [question]: value };
      if (question in failedNow.current) markFailed(withoutQuestion(failedNow.current, question));
      any = true;
    }
    if (any) void drain();
  };

  const tryAgain = () => {
    const again = Object.fromEntries(Object.entries(failed).filter(([question]) => sent.current[question] === undefined));
    markFailed({});
    send(again);
  };

  // Start saves what is typed but not saved yet (the focus may still be in its field) and starts
  // only once every answer is saved: a save that fails says so and nothing starts.
  const start = async () => {
    if (starting || decided.current) return;
    setStarting(true);
    const typed = answers;
    send(typed);
    if (running.current) await running.current;
    setStarting(false);
    if (decided.current) return;
    const unsaved = Object.keys(failedNow.current).filter((question) => (typed[question] ?? "").trim() !== "");
    if (unsaved.length > 0) return;
    decide(true);
  };

  // Cancel, Escape or a click outside: what was typed but not saved yet is saved all the same.
  const unmountSave = useRef(() => {});
  useEffect(() => {
    unmountSave.current = () => send(answers);
  });
  useEffect(() => () => unmountSave.current(), []);

  const title = blocked ? "The run can't start yet" : problems.length ? "Before the run starts: something is missing" : "Before you walk away";
  const showError = error !== null && Object.keys(failed).length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={() => decide(false)}>
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
        className="bg-card rounded-2xl shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-border">
          <h3 className="text-sm font-bold text-foreground">{title}</h3>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {problems.length > 0 && (
            <section aria-label="What is missing" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
              <p className="flex items-center gap-1.5 text-[13px] font-semibold text-amber-700 dark:text-amber-300">
                <CircleAlert className="h-3.5 w-3.5" />
                {blocked ? "Nothing was started. Fix this first:" : "Nothing was started. These jobs would end up waiting for you:"}
              </p>
              <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm text-foreground">
                {problems.map((p) => <li key={p.id}>{p.message}</li>)}
              </ul>
            </section>
          )}
          {!blocked && questions.length > 0 && (
            <section aria-label="Questions these jobs will ask">
              <p className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
                <CircleHelp className="h-3.5 w-3.5" />
                {questions.length === 1
                  ? "One question these jobs will ask that nothing answers yet"
                  : `${questions.length} questions these jobs will ask that nothing answers yet`}
              </p>
              <p className="mt-0.5 text-[12px] text-muted-foreground">
                Answer now and the run won't stop for them. Each answer saves by itself when you leave its field, goes on the Q&amp;A page and is never asked again.
              </p>
              {questions.map((q) => (
                <div key={q.question} className="mt-3 rounded-xl border border-border p-3">
                  <QuestionFields questions={[q]} answers={answers} onChange={setAnswers}
                    onCommit={(question, value) => send({ [question]: value })} />
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {q.jobs === 1 ? "1 of these jobs" : `${q.jobs} of these jobs`}: {q.why}.
                  </p>
                </div>
              ))}
            </section>
          )}
          {showError && (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-sm text-destructive">{error}</p>
              <button type="button" onClick={tryAgain} className="btn-secondary !px-3 !py-1 text-[12px]">Try again</button>
            </div>
          )}
          {(saving || saved) && (
            <p role="status" className="text-[12px] text-muted-foreground">
              {saving ? "Saving…" : "Saved. Your answers are on the Q&A page and won't be asked again."}
            </p>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3">
          {blocked ? (
            <button onClick={() => decide(false)} className="btn-primary text-sm">Close</button>
          ) : (
            <>
              <button onClick={() => decide(false)} className="btn-secondary text-sm">Cancel</button>
              <button onClick={start} disabled={starting} className="btn-primary text-sm">
                {problems.length > 0 ? "Start anyway" : "Start"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
