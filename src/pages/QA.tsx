import { useState, useEffect, useCallback, useRef } from "react";
import { Search, Trash2, Merge, Sparkles, Zap, HelpCircle, X } from "lucide-react";
import { getQAList, getQAStats, updateQA, deleteQA, mergeQA, autoSquashQA, smartSquashQA, apiErrorMessage } from "../lib/api";
import DefaultAnswers from "../components/DefaultAnswers";
import type { QAEntry, QAStats } from "../lib/types";
import { useTranslation } from "react-i18next";
import { ListSkeleton, ShowMoreButton } from "../components/ui";
import { useShowMore } from "../hooks/useShowMore";

/** How long typing must pause before the Q&A search is sent. */
const SEARCH_DEBOUNCE_MS = 300;

export default function QA() {
  const { t } = useTranslation("qa");
  const [questions, setQuestions] = useState<QAEntry[]>([]);
  const [stats, setStats] = useState<QAStats>({ total: 0, answered: 0, unanswered: 0 });
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "unanswered">("all");
  // Questions without an answer, plus answers the agent had to guess.
  const toCheck = stats.unanswered + (stats.guessed ?? 0);
  const [loading, setLoading] = useState(true);
  const [squashing, setSquashing] = useState(false);
  const [smartSquashing, setSmartSquashing] = useState(false);
  const [mergeSource, setMergeSource] = useState<QAEntry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // The search goes to the server once typing pauses (not on every key), and an answer that
  // arrives after a newer search was sent is dropped (fast typing showed older results last).
  const [searchSent, setSearchSent] = useState(search);
  useEffect(() => {
    const timer = setTimeout(() => setSearchSent(search), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);
  const latestLoad = useRef(0);
  const fetchData = useCallback(async () => {
    const load = ++latestLoad.current;
    try {
      const [qs, st] = await Promise.all([
        getQAList({ search: searchSent, unanswered: filter === "unanswered" }),
        getQAStats(),
      ]);
      if (load !== latestLoad.current) return;
      setQuestions(qs);
      setStats(st);
      setError(null);
    } catch (e) {
      if (load !== latestLoad.current) return;
      setError(e instanceof Error ? e.message : t("error.loadFailed"));
    } finally {
      if (load === latestLoad.current) setLoading(false);
    }
  }, [searchSent, filter, t]);
  const { visible: shownQuestions, hidden: hiddenQuestions, showMore: showMoreQuestions } = useShowMore(questions);

  useEffect(() => { fetchData(); }, [fetchData]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3000);
  };

  const handleUpdate = async (id: number, answer: string): Promise<boolean> => {
    try {
      await updateQA(id, answer);
    } catch (e) {
      showToast(apiErrorMessage(e, t("toast.saveFailed")));
      return false;
    }
    // Saved answers are the user's own: the label and the "to check" count follow at once.
    setQuestions(prev => prev.map(q => q.id === id ? { ...q, answer, source: "user", basis: "" } : q));
    getQAStats().then(setStats).catch(() => {});
    return true;
  };

  const handleDelete = async (id: number) => {
    await deleteQA(id);
    fetchData();
    showToast(t("toast.deleted"));
  };

  const handleMerge = async (targetId: number) => {
    if (!mergeSource) return;
    try {
      await mergeQA(mergeSource.id, targetId);
      showToast(t("toast.merged"));
    } catch (e) {
      // Refused by the backend: a self-merge, a loop, or two different answers.
      showToast(apiErrorMessage(e, t("toast.mergeFailed")));
    }
    setMergeSource(null);
    fetchData();
  };

  const handleAutoSquash = async () => {
    setSquashing(true);
    try {
      const res = await autoSquashQA();
      fetchData();
      showToast(res.merged > 0 ? t("toast.squashResult", { count: res.merged }) : t("toast.noDuplicates"));
    } catch { showToast(t("toast.autoSquashFailed")); }
    finally { setSquashing(false); }
  };

  const handleSmartSquash = async () => {
    setSmartSquashing(true);
    try {
      const res = await smartSquashQA();
      fetchData();
      showToast(res.merged > 0 ? t("toast.smartSquashResult", { count: res.merged }) : t("toast.noSemanticDuplicates"));
    } catch (e) {
      showToast(e instanceof Error ? e.message : t("toast.smartSquashFailed"));
    }
    finally { setSmartSquashing(false); }
  };

  if (loading) {
    return <ListSkeleton rows={6} />;
  }

  return (
    <div className="page-form">
      <div className="flex items-start justify-between mb-1">
        <div>
          <h1 className="text-2xl font-bold text-foreground tracking-tight">{t("title")}</h1>
          <p className="text-[13px] text-muted-foreground mt-1">
            {stats.total !== 1
              ? t("subtitle_plural", { total: stats.total, answered: stats.answered, unanswered: stats.unanswered })
              : t("subtitle", { total: stats.total, answered: stats.answered, unanswered: stats.unanswered })}
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={handleAutoSquash} disabled={squashing} className="btn-secondary text-xs" title={t("actions.autoSquashTitle")}>
            <Zap className="w-3.5 h-3.5" />
            {squashing ? t("actions.squashing") : t("actions.autoSquash")}
          </button>
          <button onClick={handleSmartSquash} disabled={smartSquashing} className="btn-secondary text-xs" title={t("actions.smartSquashTitle")}>
            <Sparkles className="w-3.5 h-3.5" />
            {smartSquashing ? t("actions.analyzing") : t("actions.smartSquash")}
          </button>
        </div>
      </div>

      {error && <div className="error-banner mt-4 mb-4">{error}</div>}

      <DefaultAnswers />

      {toCheck > 0 && (
        <p role="status" className="mt-4 rounded-xl border border-primary/40 bg-primary/5 px-4 py-3 text-[13px] text-foreground">
          {t("toCheckBanner", { count: toCheck })}
        </p>
      )}

      {/* Search + Filter */}
      <div className="flex items-center gap-3 mt-5 mb-4">
        <div className="flex-1 relative">
          <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("searchPlaceholder")}
            className="input-base pl-9"
          />
        </div>
        <div className="flex gap-1">
          {(["all", "unanswered"] as const).map(f => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`px-3 py-2 rounded-xl text-xs font-semibold transition-all ${
                filter === f
                  ? "bg-foreground text-background"
                  : "bg-secondary text-muted-foreground hover:bg-border"
              }`}
            >
              {f === "all" ? t("filter.all", { count: stats.total }) : t("filter.toCheck", { count: toCheck })}
            </button>
          ))}
        </div>
      </div>

      {/* Merge mode banner */}
      {mergeSource && (
        <div className="bg-primary/10 border border-primary/20 rounded-xl px-4 py-3 mb-4 flex items-center justify-between">
          <p className="text-sm text-foreground">
            <strong>{t("mergeMode.label")}</strong> {t("mergeMode.banner", { question: mergeSource.question.substring(0, 60) })}
          </p>
          <button onClick={() => setMergeSource(null)} aria-label="Cancel merge" className="text-muted-foreground hover:text-foreground">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Question list */}
      {questions.length === 0 ? (
        <div className="card text-center py-16">
          <HelpCircle className="w-10 h-10 text-border mx-auto mb-3" />
          <p className="text-muted-foreground text-sm">
            {search || filter === "unanswered"
              ? t("emptyState.noMatching")
              : t("emptyState.noQuestions")}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {shownQuestions.map(q => (
            <QACard
              key={q.id}
              entry={q}
              onUpdate={handleUpdate}
              onDelete={handleDelete}
              onMergeStart={() => setMergeSource(q)}
              onMergeTarget={() => handleMerge(q.id)}
              isMerging={!!mergeSource}
              isMergeSource={mergeSource?.id === q.id}
            />
          ))}
          <ShowMoreButton hidden={hiddenQuestions} onClick={showMoreQuestions} />
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-6 right-6 bg-foreground text-background px-4 py-2.5 rounded-xl text-sm font-semibold shadow-lg z-50 animate-in fade-in">
          {toast}
        </div>
      )}
    </div>
  );
}

function QACard({
  entry,
  onUpdate,
  onDelete,
  onMergeStart,
  onMergeTarget,
  isMerging,
  isMergeSource,
}: {
  entry: QAEntry;
  onUpdate: (id: number, answer: string) => Promise<boolean>;
  onDelete: (id: number) => void;
  onMergeStart: () => void;
  onMergeTarget: () => void;
  isMerging: boolean;
  isMergeSource: boolean;
}) {
  const { t } = useTranslation("qa");
  const [answer, setAnswer] = useState(entry.answer);
  // What the backend has: the loaded answer, then what the last save that went through sent.
  const [saved, setSaved] = useState(entry.answer);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  // The save on its way. One at a time: two at once could reach the backend in either order, and
  // the older one landing last put the old answer back (the card then said "Unsaved" for good).
  const onItsWay = useRef<{ value: string; done: Promise<void> } | null>(null);
  const options = (entry.options || "").split("\n").filter(Boolean);
  const origin = !entry.answer ? "needsAnswer"
    : entry.source === "user" ? "yours"
    : entry.source === "guess" ? "guess"
    : entry.source === "default" ? "default"
    : entry.source === "observed" ? "observed"
    : "fromAI";

  const save = (value: string): Promise<void> => {
    setSaving(true);
    setFailed(false);
    const done: Promise<void> = onUpdate(entry.id, value)
      .then((ok) => { if (ok) setSaved(value); else setFailed(true); }, () => setFailed(true))
      .finally(() => {
        if (onItsWay.current?.done === done) onItsWay.current = null;
        setSaving(false);
      });
    onItsWay.current = { value, done };
    return done;
  };

  // An answer saves by itself 800 ms after the last change (each change restarts the wait); a
  // change made while a save is on its way is saved when that one is back. After a failed save it
  // waits for the next change or Try again, instead of failing again every 800 ms.
  const latest = useRef({ save, answer, saved });
  useEffect(() => { latest.current = { save, answer, saved }; });
  useEffect(() => {
    if (saving || failed || answer === saved) return;
    const timer = setTimeout(() => { void latest.current.save(answer); }, 800);
    return () => clearTimeout(timer);
  }, [answer, saved, saving, failed]);
  // Leaving the page (or the card leaving the list) within that wait saves the answer then, after
  // any save still on its way.
  useEffect(() => () => {
    const { save: saveNow, answer: shown, saved: stored } = latest.current;
    const pending = onItsWay.current;
    if (shown === (pending ? pending.value : stored)) return;
    void (pending ? pending.done.then(() => saveNow(shown)) : saveNow(shown));
  }, []);

  const handleChange = (val: string) => {
    setAnswer(val);
    setFailed(false);
  };

  return (
    <div
      className={`card transition-all ${isMerging && !isMergeSource ? "cursor-pointer hover:border-primary hover:shadow-md" : ""} ${isMergeSource ? "opacity-50" : ""}`}
      onClick={isMerging && !isMergeSource ? onMergeTarget : undefined}
    >
      <div className="flex items-start justify-between gap-3 mb-3">
        <p className="text-sm font-semibold text-foreground leading-snug flex-1">{entry.question}</p>
        <div className="flex items-center gap-1.5 shrink-0">
          {entry.times_seen > 1 && (
            <span className="px-2 py-0.5 bg-secondary rounded text-[10px] font-bold text-muted-foreground">
              {entry.times_seen}x
            </span>
          )}
          <span className="px-2 py-0.5 bg-secondary rounded text-[10px] font-semibold text-muted-foreground">
            {entry.question_type}
          </span>
        </div>
      </div>

      {options.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2">
          {options.map((option) => (
            <button
              key={option}
              type="button"
              onClick={(e) => { e.stopPropagation(); handleChange(option); }}
              className={`px-2 py-1 rounded-lg border text-[11px] ${answer === option ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:border-primary"}`}
            >
              {option}
            </button>
          ))}
        </div>
      )}

      <textarea
        value={answer}
        onChange={(e) => handleChange(e.target.value)}
        placeholder={t("card.answerPlaceholder")}
        rows={2}
        className="input-base resize-y text-sm mb-2"
        onClick={(e) => e.stopPropagation()}
      />

      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
          <span className={origin === "needsAnswer" || origin === "guess" || origin === "observed" ? "font-semibold text-primary" : ""}>{t(`card.origin.${origin}`)}</span>
          {/* What a guess was worked out from ("resume: May 2028"), so it can be checked at a glance. */}
          {origin === "guess" && entry.basis && <span>guessed from {entry.basis}</span>}
          {entry.source_domain && <span>{entry.source_domain}</span>}
          {saving && <span className="text-primary">{t("card.saving")}</span>}
          {!saving && answer !== entry.answer && <span className="text-primary">{t("card.unsaved")}</span>}
          {failed && !saving && (
            <button type="button" onClick={(e) => { e.stopPropagation(); void save(answer); }}
              className="btn-secondary !px-2 !py-0.5 !text-[10px]">
              Try again
            </button>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={(e) => { e.stopPropagation(); onMergeStart(); }}
            className="p-1.5 rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
            title={t("card.mergeTitle")}
          >
            <Merge className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); onDelete(entry.id); }}
            className="p-1.5 rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors"
            title={t("card.deleteTitle")}
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
