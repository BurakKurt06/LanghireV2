import { useEffect, useRef, useState } from "react";
import { Hand } from "lucide-react";
import { answerQuestionEverywhere, getWaitingQuestions } from "../lib/api";
import type { WaitingQuestion } from "../lib/types";
import QuestionFields from "./QuestionFields";

/**
 * The questions jobs are waiting on, each shown once with how many jobs wait on it. One answer
 * goes to all of them: it is saved as the user's own (never asked again, on any site), and every
 * job that waited only on it is ready to apply again.
 *
 * An answer saves by itself (no button): typed, when its field loses focus (never while typing);
 * a choice, at once; typed but not saved yet, when the page is left.
 */
export default function WaitingQuestions({ refreshKey, onAnswered }: {
  /** Changes when the job list changed: the questions are read again. */
  refreshKey?: unknown;
  onAnswered?: (message: string) => void;
}) {
  const [questions, setQuestions] = useState<WaitingQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Answers whose save failed (what was sent), for Try again. A newer answer replaces its entry.
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(0);
  // What each answer's latest save sent (waiting, on its way or done), and the answers waiting
  // for the save on its way: one save at a time, in the order they were given.
  const sent = useRef<Record<string, string>>({});
  const queue = useRef<Record<string, string>>({});
  const running = useRef(false);

  useEffect(() => {
    let active = true;
    getWaitingQuestions()
      .then((data) => { if (active) setQuestions(data?.questions ?? []); })
      .catch(() => { /* the job cards still show each job's own questions */ });
    return () => { active = false; };
  }, [refreshKey, loaded]);

  const save = async () => {
    if (running.current) return;          // the save on its way sends these next
    running.current = true;
    try {
      for (let next = Object.entries(queue.current)[0]; next; next = Object.entries(queue.current)[0]) {
        const [question, given] = next;
        queue.current = Object.fromEntries(Object.entries(queue.current).filter(([q]) => q !== question));
        setSaving(question);
        try {
          const res = await answerQuestionEverywhere(question, given);
          const ready = res.ready ?? 0;
          const message = res.continued
            ? "Thanks, the run is continuing with your answer."
            : ready > 0
            ? `Saved. ${ready === 1 ? "1 job is" : `${ready} jobs are`} ready to apply again${res.still_waiting ? `; ${res.still_waiting} still wait on another question` : ""}.`
            : "Saved for this and later applications.";
          // Only this answer, and only if it wasn't changed meanwhile: text typed in another
          // field during the save stays.
          setAnswers((previous) => {
            if (previous[question] !== given) return previous;
            const rest = { ...previous };
            delete rest[question];
            return rest;
          });
          setFailed((previous) => {
            const rest = { ...previous };
            delete rest[question];
            return rest;
          });
          setLoaded((n) => n + 1);
          onAnswered?.(message);
        } catch (e) {
          // Kept in the field (never lost); leaving the field or Try again sends it again.
          if (sent.current[question] === given) {
            delete sent.current[question];
            setFailed((previous) => ({ ...previous, [question]: given }));
            setError(e instanceof Error ? e.message : "Couldn't save the answer. Try again.");
          }
        }
      }
    } finally {
      running.current = false;
      setSaving(null);
    }
  };

  const send = (given: Record<string, string>) => {
    let any = false;
    for (const [question, value] of Object.entries(given)) {
      if (!value.trim() || sent.current[question] === value) continue;
      sent.current[question] = value;
      queue.current = { ...queue.current, [question]: value };
      setFailed((previous) => {
        const rest = { ...previous };
        delete rest[question];
        return rest;
      });
      any = true;
    }
    if (any) void save();
  };

  const tryAgain = () => {
    const again = Object.fromEntries(Object.entries(failed).filter(([question]) => sent.current[question] === undefined));
    setFailed({});
    send(again);
  };

  // Leaving the page saves what was typed but not saved yet.
  const unmountSave = useRef(() => {});
  useEffect(() => {
    unmountSave.current = () => send(answers);
  });
  useEffect(() => () => unmountSave.current(), []);

  // One question on one job is answered on that job's card; this is for what several jobs share.
  const shared = questions.filter((q) => q.jobs.length > 1);
  if (shared.length === 0) return null;
  const showError = error !== null && Object.keys(failed).length > 0;

  return (
    <section aria-label="Questions your jobs are waiting on"
      className="mb-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
      <p className="flex items-center gap-1.5 text-[13px] font-semibold text-amber-700 dark:text-amber-300">
        <Hand className="h-3.5 w-3.5" />
        {shared.length === 1 ? "One question several jobs are waiting on" : `${shared.length} questions several jobs are waiting on`}
      </p>
      <p className="mt-0.5 text-[11px] text-muted-foreground">
        Answer once: it saves by itself when you leave the field, goes to every job that asks it, is saved on the Q&amp;A page and is never asked again.
      </p>
      {shared.map((q) => (
        <div key={q.question} className="mt-2.5 rounded-lg bg-background/60 p-2.5">
          <QuestionFields questions={[q]} answers={answers} onChange={setAnswers}
            onCommit={(question, value) => send({ [question]: value })} />
          <div className="mt-1.5 flex items-center justify-between gap-3">
            <span className="text-[11px] text-muted-foreground" title={q.jobs.map((j) => `${j.title} at ${j.company}`).join("\n")}>
              {q.jobs.length} jobs wait on this
            </span>
            {saving === q.question && (
              <span role="status" className="text-[12px] text-foreground">Saving…</span>
            )}
          </div>
        </div>
      ))}
      {showError && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-destructive">{error}</p>
          <button type="button" onClick={tryAgain} className="btn-secondary !px-3 !py-1 text-[12px]">Try again</button>
        </div>
      )}
    </section>
  );
}
