import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import { getDefaultAnswers, setDefaultAnswer, apiErrorMessage, type DefaultAnswer } from "../lib/api";

type RowStatus =
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "failed"; value: string; message: string };

/**
 * Default answers: what the agent answers when your profile, notes and saved answers say nothing
 * special (Q&A page). Edit one to change it for every later application; clear it, or press
 * Reset, to put the built-in answer back. Your own saved answers on this page always win.
 *
 * There is no Save button: a changed answer is saved when its box is left (never while typing),
 * and when the page is left with one still unsaved.
 */
export default function DefaultAnswers() {
  const [rows, setRows] = useState<DefaultAnswer[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  // What was typed into each answer and isn't saved yet.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<Record<string, RowStatus>>({});
  // Saves go one after another: each reply carries the whole list, so an older reply arriving
  // last would put an answer back the way it was.
  const queue = useRef<Promise<void>>(Promise.resolve());
  // Per answer: the value its latest save sends (queued or on its way), and a count of its saves.
  const sending = useRef<Record<string, string>>({});
  const saves = useRef<Record<string, number>>({});

  useEffect(() => {
    getDefaultAnswers()
      .then((res) => setRows(res.answers || []))
      .catch(() => setFailed(true));
  }, []);

  const save = useCallback((id: string, answer: string) => {
    const mine = (saves.current[id] ?? 0) + 1;
    saves.current[id] = mine;
    sending.current[id] = answer;
    setStatus((s) => ({ ...s, [id]: { kind: "saving" } }));
    // saves.current[id] === mine: no newer save of this answer is queued behind this one.
    const run = async () => {
      try {
        const res = await setDefaultAnswer(id, answer);
        setRows(res.answers);
        // Only this answer, and only if it wasn't changed again meanwhile: what was typed into
        // another answer (or into this one since) stays.
        setDrafts((d) => {
          if (d[id] !== answer) return d;
          const next = { ...d };
          delete next[id];
          return next;
        });
        if (saves.current[id] === mine) setStatus((s) => ({ ...s, [id]: { kind: "saved" } }));
      } catch (e) {
        // The typed text stays in its box; Try again sends it again.
        if (saves.current[id] === mine) {
          setStatus((s) => ({ ...s, [id]: { kind: "failed", value: answer,
            message: apiErrorMessage(e, "Couldn't save that default answer. Your text is kept.") } }));
        }
      } finally {
        if (saves.current[id] === mine) delete sending.current[id];
      }
    };
    queue.current = queue.current.then(run);
    return queue.current;
  }, []);

  // Saves a typed answer if it differs from what is saved (or already on its way).
  const saveTyped = useCallback((row: DefaultAnswer, draft: string | undefined) => {
    if (draft === undefined) return;
    const onItsWay = sending.current[row.id];
    if (onItsWay === draft) return;
    if (onItsWay === undefined && draft === row.answer) {
      // Typed back to what is saved: nothing to send (and an earlier failure no longer matters).
      setDrafts((d) => {
        if (d[row.id] !== draft) return d;
        const next = { ...d };
        delete next[row.id];
        return next;
      });
      setStatus((s) => {
        if (s[row.id]?.kind !== "failed") return s;
        const next = { ...s };
        delete next[row.id];
        return next;
      });
      return;
    }
    void save(row.id, draft);
  }, [save]);

  // Leaving the page with an answer typed but not yet left saves it then.
  const latest = useRef({ rows, drafts });
  useEffect(() => { latest.current = { rows, drafts }; });
  useEffect(() => () => {
    const { rows: shown, drafts: typed } = latest.current;
    for (const row of shown ?? []) saveTyped(row, typed[row.id]);
  }, [saveTyped]);

  if (failed) {
    return <p role="alert" className="error-banner mt-4">Couldn't load the default answers.</p>;
  }
  if (!rows) return null;
  const changed = rows.filter((r) => r.changed).length;

  return (
    <section aria-label="Default answers" className="card mt-5">
      <button onClick={() => setOpen(!open)} aria-expanded={open}
        className="w-full flex items-center justify-between text-left">
        <span>
          <span className="section-title inline-flex items-center gap-1.5">
            {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            Default answers
          </span>
          <span className="block text-[12px] text-muted-foreground mt-0.5">
            What the agent answers when your profile and notes say nothing special, without asking you;
            facts about you it never assumes are asked once instead
            ({rows.length} answers{changed ? `, ${changed} changed by you` : ""}).
          </span>
        </span>
      </button>
      {open && (
        <div className="mt-4 space-y-3">
          <p className="text-[12px] text-muted-foreground">
            Your profile, your notes and your own answers below always come first. Change a default and it is used for
            every later application; clear it to put the built-in answer back. A change is saved when you leave its box.
          </p>
          {rows.map((row) => {
            const draft = drafts[row.id] ?? row.answer;
            const dirty = draft !== row.answer;
            const inputId = `default-answer-${row.id}`;
            const st = status[row.id];
            const busy = st?.kind === "saving";
            return (
              <div key={row.id} className="rounded-xl border border-border p-3">
                <label htmlFor={inputId} className="block text-[13px] font-semibold text-foreground">{row.question}</label>
                <textarea id={inputId} rows={2} value={draft}
                  onChange={(e) => setDrafts((d) => ({ ...d, [row.id]: e.target.value }))}
                  onBlur={() => saveTyped(row, drafts[row.id])}
                  className="input-base mt-1.5 text-sm" />
                <div className="mt-1.5 flex items-center gap-2 text-[11px] text-muted-foreground">
                  <span>{row.changed ? "Changed by you" : "Built-in answer"}</span>
                  <span role="status" className="text-primary">
                    {busy ? "Saving…" : st?.kind === "saved" && !dirty ? "Saved" : ""}
                  </span>
                  {row.changed && !dirty && !busy && (
                    <button type="button" onClick={() => void save(row.id, "")}
                      className="btn-secondary !px-2.5 !py-1 !text-[11px]"
                      aria-label={`Reset "${row.question}" to the built-in answer`}>
                      <RotateCcw className="w-3 h-3" /> Reset
                    </button>
                  )}
                </div>
                {st?.kind === "failed" && (
                  <div role="alert" className="mt-1.5 flex items-center gap-2 text-[12px] text-destructive">
                    <span>{st.message}</span>
                    <button type="button"
                      onClick={() => {
                        // What the box holds now (it may have been changed since), else what failed.
                        const value = drafts[row.id] ?? st.value;
                        if (sending.current[row.id] !== value) void save(row.id, value);
                      }}
                      className="btn-secondary !px-2.5 !py-1 !text-[11px]">
                      Try again
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
