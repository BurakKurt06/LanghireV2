import { useState, useEffect, useRef, useMemo } from "react";
import { useDialog } from "../../hooks/useDialog";
import { useShowMore } from "../../hooks/useShowMore";
import { JOBS_PAGE_MAX } from "../../lib/jobLimits";
import { ListSkeleton, ShowMoreButton } from "../../components/ui";
import {
  Briefcase,
  Search,
  ExternalLink,
  Loader2,
  CheckCircle,
  XCircle,
  Clock,
  Ban,
  Play,
  FileText,
  X,
  Copy,
  Save,
  MoreVertical,
  Trash2,
  CheckSquare,
  Wand2,
  ChevronDown,
  ChevronRight,
  Sparkles,
  Send,
  Lock,
  Hand,
  SkipForward,
  ScrollText,
  Image as ImageIcon,
} from "lucide-react";
import {
  getJobs,
  getJobDetail,
  startApplying,
  getApplyStatus,
  generateCoverLetter,
  saveJobCoverLetter,
  updateJobStatus,
  deleteJobs,
  tailorResumes,
  saveJobNote,
  refineTailoredResume,
  getTailoredResumeContent,
} from "../../lib/api";
import type { Job, JobStatus, JobStats, TailorOptions } from "../../lib/types";
import AutomationDialog from "../../components/AutomationDialog";
import ApplyModeToggle from "../../components/ApplyModeToggle";
import InboxBadge from "../../components/InboxBadge";
import JobLogDialog from "../../components/JobLogDialog";
import JobQuestions from "../../components/JobQuestions";
import LastPageDialog from "../../components/LastPageDialog";
import { useStartCheck } from "../../hooks/useStartCheck";
import WaitingQuestions from "../../components/WaitingQuestions";
import { loadApplyMode, saveApplyMode, type ApplyMode } from "../../lib/applyMode";
import { TAILOR_OPTION_LABELS, loadAutoTailor, loadTailorOptions } from "../../lib/tailoring";
import { settingsHref } from "../../lib/settingsSections";
import { JOB_TYPE_LABELS, SORT_KEYS, WORK_MODE_LABELS, formatPay, sortJobs, type SortKey } from "../../lib/jobSearch";
import { useTranslation } from "react-i18next";

const SORT_STORAGE = "langhire_jobs_sort";

function loadSort(): SortKey {
  try {
    const saved = localStorage.getItem(SORT_STORAGE) as SortKey | null;
    return saved && SORT_KEYS.includes(saved) ? saved : "newest";
  } catch {
    return "newest";
  }
}

/** Open a tailored resume PDF in the default app; says why when the app refuses or can't. */
async function openTailoredPdf(path: string) {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_file", { path });
  } catch (e) {
    alert(`Couldn't open the PDF: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const STATUS_ICONS: Record<JobStatus, typeof CheckCircle> = {
  pending: Clock,
  applied: CheckCircle,
  failed: XCircle,
  blocked: Ban,
  in_progress: Loader2,
  closed: Lock,
  needs_you: Hand,
  skipped: SkipForward,
};

const STATUS_STYLES: Record<JobStatus, { color: string; bg: string }> = {
  pending: { color: "text-amber-700", bg: "bg-amber-50 dark:bg-amber-500/15 dark:text-amber-300" },
  applied: { color: "text-success", bg: "bg-[#F0FFF0] dark:bg-green-500/15 dark:text-green-400" },
  failed: { color: "text-destructive", bg: "bg-[#FFF0F0] dark:bg-red-500/15 dark:text-red-400" },
  blocked: { color: "text-muted-foreground", bg: "bg-muted" },
  in_progress: { color: "text-primary", bg: "bg-[#FFF0F3] dark:bg-primary/15" },
  closed: { color: "text-muted-foreground", bg: "bg-muted" },
  needs_you: { color: "text-amber-700", bg: "bg-amber-50 dark:bg-amber-500/15 dark:text-amber-300" },
  skipped: { color: "text-muted-foreground", bg: "bg-muted" },
};

// Jobs that Apply / Retry can start.
const STARTABLE = (status: JobStatus) =>
  status === "pending" || status === "failed" || status === "needs_you" || status === "skipped";

interface PendingTabProps {
  onJobsChanged: () => void;
  stats: JobStats;
}

export default function PendingTab({ onJobsChanged, stats }: PendingTabProps) {
  const { t } = useTranslation("jobs");

  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [sortBy, setSortBy] = useState<SortKey>(loadSort);
  // Sorted once per change of the list or the order (not on every keystroke in the search box),
  // and drawn 50 at a time.
  const sortedJobs = useMemo(() => sortJobs(jobs, sortBy), [jobs, sortBy]);
  const { visible: shownJobs, hidden: hiddenJobs, showMore: showMoreJobs } = useShowMore(sortedJobs);
  const changeSort = (key: SortKey) => {
    setSortBy(key);
    try {
      localStorage.setItem(SORT_STORAGE, key);
    } catch {
      /* the order just isn't remembered */
    }
  };

  // Apply state
  const [applyingUrl, setApplyingUrl] = useState<string | null>(null);
  const [showConfirmDialog, setShowConfirmDialog] = useState(false);
  const [applyMode, setApplyMode] = useState<ApplyMode>(loadApplyMode);
  // A note for the agent on the job being started (e.g. how to get past its last error).
  const [applyNote, setApplyNote] = useState("");
  // A job's retry note saves by itself: when its field loses focus, when it is closed, and when the
  // page is left (no Save button).
  const [noteJobUrl, setNoteJobUrl] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteSaved, setNoteSaved] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  // The open note as typed and as last saved, and the save on its way (Close waits for it).
  const noteOpen = useRef<{ url: string | null; draft: string; saved: string }>({ url: null, draft: "", saved: "" });
  const noteRun = useRef<Promise<boolean> | null>(null);
  const changeApplyMode = (mode: ApplyMode) => {
    setApplyMode(mode);
    saveApplyMode(mode);
  };
  const [pendingApplyUrl, setPendingApplyUrl] = useState<string | null>(null);

  // Cover letter state
  const [coverLetterJob, setCoverLetterJob] = useState<Job | null>(null);
  const coverLetterPanel = useDialog<HTMLDivElement>(coverLetterJob !== null, () => setCoverLetterJob(null));
  const [generatedLetter, setGeneratedLetter] = useState("");
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [manualDescription, setManualDescription] = useState("");
  const [letterSaved, setLetterSaved] = useState(false);

  // Multi-select state
  const [selectedJobs, setSelectedJobs] = useState<Set<string>>(new Set());

  // The job whose own log is open ("View log" on its card)
  const [logJob, setLogJob] = useState<Job | null>(null);
  // The job whose last-page picture is open ("Last page" on a job that didn't finish)
  const [pictureJob, setPictureJob] = useState<Job | null>(null);
  // Before any run starts: what is missing, and what these jobs' sites will ask (see StartCheck).
  const startCheck = useStartCheck();
  // What happened to the answers given on a card: kept here because the card itself usually
  // leaves "Needs you" (and a "Needs you" filter) as soon as they are saved.
  const [answerNotice, setAnswerNotice] = useState<string | null>(null);

  // Status dropdown state
  const [statusMenuJob, setStatusMenuJob] = useState<string | null>(null);

  // Batch apply state
  const [batchApplying, setBatchApplying] = useState(false);

  // Tailoring options (changed in Settings → Applications; same browser storage)
  const [autoTailor] = useState(loadAutoTailor);
  const [tailorOptions] = useState<TailorOptions>(loadTailorOptions);

  // Expanded job detail (resume preview + refine)
  const [expandedJob, setExpandedJob] = useState<string | null>(null);
  const [tailoredContent, setTailoredContent] = useState<Record<string, string>>({});
  const [refineInput, setRefineInput] = useState<Record<string, string>>({});
  const [refining, setRefining] = useState<Record<string, boolean>>({});
  const [contentLoading, setContentLoading] = useState<Record<string, boolean>>({});

  const STATUS_LABELS: Record<JobStatus, string> = {
    pending: t("status.pending"),
    applied: t("status.applied"),
    failed: t("status.failed"),
    blocked: t("status.blocked"),
    in_progress: t("status.inProgress"),
    closed: t("status.closed"),
    needs_you: t("status.needsYou"),
    skipped: t("status.skipped"),
  };

  // Each load is numbered: an answer that arrives after a newer request was sent (a search typed
  // meanwhile, a poll started with the old search) is dropped instead of replacing the newer one.
  const latestLoad = useRef(0);
  const lastListKey = useRef("");
  const fetchJobs = (isBackgroundRefresh = false) => {
    if (!isBackgroundRefresh) {
      setLoading(true);
    }
    const load = ++latestLoad.current;
    getJobs({
      // Applied jobs show in History, unless asked for here; the server leaves them out before its
      // page limit, so they can't push other jobs off the list.
      ...(statusFilter ? { status: statusFilter } : { excludeStatus: "applied" }),
      ...(searchQuery ? { search: searchQuery } : {}),
      limit: JOBS_PAGE_MAX,
      summary: true,   // no posting texts: a cover letter loads its job's text when asked
    })
      .then((jobsData) => {
        if (load !== latestLoad.current) return;
        const list = jobsData || [];
        const key = JSON.stringify(list);
        if (key === lastListKey.current) return;   // nothing changed: no redraw
        lastListKey.current = key;
        setJobs(list);
      })
      .catch(() => {})
      .finally(() => {
        if (load === latestLoad.current) setLoading(false);
      });
  };

  // Pollers below call the latest fetchJobs, so they always see the current search.
  const fetchJobsRef = useRef(fetchJobs);
  useEffect(() => {
    fetchJobsRef.current = fetchJobs;
  });

  useEffect(() => {
    fetchJobsRef.current();
  }, [statusFilter]);

  // The counts changed (a run moved jobs along): reload the list so it matches them.
  const statsKey = JSON.stringify(stats);
  const firstStats = useRef(true);
  useEffect(() => {
    if (firstStats.current) {
      firstStats.current = false;
      return;
    }
    fetchJobsRef.current(true);
  }, [statsKey]);

  // Poll apply status for single apply
  useEffect(() => {
    if (!applyingUrl) return;
    let active = true;
    const poll = setInterval(async () => {
      try {
        const s = await getApplyStatus();
        if (active && !s.running) {
          setApplyingUrl(null);
          fetchJobsRef.current(true);
          onJobsChanged();
        }
      } catch {
        /* ignore */
      }
    }, 2000);
    return () => {
      active = false;
      clearInterval(poll);
    };
  }, [applyingUrl, onJobsChanged]);

  // Poll apply status during batch apply
  useEffect(() => {
    if (!batchApplying) return;
    let active = true;
    const poll = setInterval(async () => {
      if (!active) return;
      try {
        const s = await getApplyStatus();
        fetchJobsRef.current(true);
        if (!s.running) {
          setBatchApplying(false);
          onJobsChanged();
        }
      } catch {
        /* ignore */
      }
    }, 2000);
    return () => {
      active = false;
      clearInterval(poll);
    };
  }, [batchApplying, onJobsChanged]);

  // Close status menu on outside click
  useEffect(() => {
    if (!statusMenuJob) return;
    const handleClick = () => setStatusMenuJob(null);
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, [statusMenuJob]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    fetchJobs();
  };

  // "Auto-tailor before applying": tailor the jobs that have no tailored resume
  // yet. The apply run picks a tailored resume up by itself; a job that can't
  // be tailored is applied to with the base resume.
  const tailorBeforeApplying = async (urls: string[]) => {
    if (!autoTailor) return;
    const todo = urls.filter((url) => !jobs.find((j) => j.url === url)?.tailored_resume_path);
    if (todo.length === 0) return;
    setTailoring(true);
    try {
      await tailorResumes(todo, tailorOptions);
    } catch {
      /* apply with the base resume */
    } finally {
      setTailoring(false);
    }
  };

  const handleApplySingle = (jobUrl: string) => {
    setPendingApplyUrl(jobUrl);
    // The job's note as it is open now: its save may still be on its way.
    const open = noteOpen.current;
    setApplyNote(open.url === jobUrl ? open.draft : jobs.find((j) => j.url === jobUrl)?.user_note ?? "");
    setShowConfirmDialog(true);
  };

  /**
   * Saves the open retry note if it changed since it was last saved; resolves true when it is
   * saved (or there was nothing to save). One save at a time. `untilSaved` (closing it) saves again
   * what was typed while a save was on its way; leaving the field saves once (never while typing).
   */
  const saveRetryNote = async (untilSaved = false): Promise<boolean> => {
    for (;;) {
      while (noteRun.current) await noteRun.current;
      const { url, draft, saved } = noteOpen.current;
      if (!url || draft === saved) return true;
      // Started on the next tick, so noteRun is set before the save can finish.
      const run: Promise<boolean> = Promise.resolve().then(async () => {
        setNoteSaving(true);
        setNoteSaved(false);
        setNoteError(null);
        try {
          const result = await saveJobNote(url, draft);
          if (!result.success) throw new Error("The note could not be saved. Please retry.");
          if (noteOpen.current.url === url) noteOpen.current.saved = draft;
          setJobs((previous) => previous.map((job) => job.url === url ? { ...job, user_note: draft } : job));
          setNoteSaved(true);
          return true;
        } catch (error) {
          setNoteError(error instanceof Error ? error.message : "The note could not be saved. Please retry.");
          return false;
        } finally {
          setNoteSaving(false);
          if (noteRun.current === run) noteRun.current = null;
        }
      });
      noteRun.current = run;
      if (!(await run)) return false;
      if (!untilSaved) return true;
    }
  };

  const changeRetryNote = (text: string) => {
    setNoteDraft(text);
    noteOpen.current.draft = text;
  };

  const openRetryNote = async (job: Job) => {
    if (noteOpen.current.url === job.url) return;
    // The note open now is saved first; when it can't be, it stays open with the error.
    if (!(await saveRetryNote(true))) return;
    noteOpen.current = { url: job.url, draft: job.user_note ?? "", saved: job.user_note ?? "" };
    setNoteJobUrl(job.url);
    setNoteDraft(job.user_note ?? "");
    setNoteError(null);
    setNoteSaved(false);
  };

  // Close saves a changed note first; when that fails it stays open with the error and Try again.
  const closeRetryNote = async () => {
    const url = noteOpen.current.url;
    if (!(await saveRetryNote(true)) || noteOpen.current.url !== url) return;
    noteOpen.current = { url: null, draft: "", saved: "" };
    setNoteJobUrl(null);
    setNoteError(null);
    setNoteSaved(false);
  };

  // Leaving the page saves a note typed but not saved yet.
  const leaveRetryNote = useRef(() => {});
  useEffect(() => {
    leaveRetryNote.current = () => { void saveRetryNote(true); };
  });
  useEffect(() => () => leaveRetryNote.current(), []);

  const confirmApplySingle = async () => {
    if (!pendingApplyUrl) return;
    try {
      const job = jobs.find((j) => j.url === pendingApplyUrl);
      const acknowledgeUnknown = Boolean(job?.submit_attempted_at);
      if (acknowledgeUnknown && !confirm("An earlier request may already have submitted this application. Have you checked the employer's site or email and confirmed you want to retry despite the duplicate risk?")) return;
      if (applyNote.trim() !== (job?.user_note ?? "").trim()) {
        const result = await saveJobNote(pendingApplyUrl, applyNote);
        if (!result.success) throw new Error("The note could not be saved. Please retry.");
        setJobs((previous) => previous.map((item) => item.url === pendingApplyUrl ? { ...item, user_note: applyNote } : item));
        if (noteOpen.current.url === pendingApplyUrl) {
          // Its retry note is open too: it shows (and later saves from) what was just saved.
          noteOpen.current = { url: pendingApplyUrl, draft: applyNote, saved: applyNote };
          setNoteDraft(applyNote);
        }
      }
      if (!(await startCheck.confirmStart([pendingApplyUrl]))) return;
      await tailorBeforeApplying([pendingApplyUrl]);
      const res = await startApplying({
        job_url: pendingApplyUrl,
        workers: 1,
        mode: "all",
        run_mode: applyMode,
        acknowledge_unknown: acknowledgeUnknown,
      });
      if (!res.success) {
        alert(res.message);
        return;
      }
      setApplyingUrl(pendingApplyUrl);
      setShowConfirmDialog(false);
      setPendingApplyUrl(null);
    } catch (e) {
      alert(e instanceof Error ? e.message : "Failed to start");
    }
  };

  const handleGenerateCoverLetter = async (job: Job) => {
    setCoverLetterJob(job);
    setGeneratedLetter("");
    setGenerateError(null);
    setLetterSaved(false);
    setManualDescription("");

    // The list holds summaries: the posting text is loaded for this one job now.
    let description = job.description;
    if (!description && job.has_description) {
      setGenerating(true);
      try {
        const full = await getJobDetail(job.url);
        description = full.description;
        setCoverLetterJob({ ...job, description });
      } catch {
        description = undefined;   // the dialog asks for the text by hand, as for a job without one
      } finally {
        setGenerating(false);
      }
    }
    if (!description) return;

    setGenerating(true);
    try {
      const res = await generateCoverLetter(description, job.title, job.company);
      if (res.success) {
        setGeneratedLetter(res.cover_letter);
      } else {
        setGenerateError(t("coverLetterModal.failedGenerate"));
      }
    } catch (e) {
      setGenerateError(e instanceof Error ? e.message : "Generation failed");
    } finally {
      setGenerating(false);
    }
  };

  const handleGenerateFromManual = async () => {
    if (!manualDescription.trim() || !coverLetterJob) return;
    setGenerating(true);
    setGenerateError(null);
    try {
      const res = await generateCoverLetter(
        manualDescription,
        coverLetterJob.title,
        coverLetterJob.company
      );
      if (res.success) {
        setGeneratedLetter(res.cover_letter);
      } else {
        setGenerateError(t("coverLetterModal.failedGenerate"));
      }
    } catch (e) {
      setGenerateError(e instanceof Error ? e.message : "Generation failed");
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveCoverLetter = async () => {
    if (!coverLetterJob) return;
    try {
      // On this job only: the profile's letter is used for every application.
      await saveJobCoverLetter(coverLetterJob.url, generatedLetter);
      setLetterSaved(true);
      setTimeout(() => setLetterSaved(false), 3000);
    } catch {
      setGenerateError(t("coverLetterModal.failedSave"));
    }
  };

  // Multi-select helpers
  // "Select all" leaves out Skipped jobs: applying to one overrides the fit
  // check, so that should be a deliberate choice (its own checkbox or Apply).
  const selectableJobs = jobs.filter(
    (j) => STARTABLE(j.status) && j.status !== "skipped"
  );
  const allSelectableSelected =
    selectableJobs.length > 0 &&
    selectableJobs.every((j) => selectedJobs.has(j.url));

  const toggleSelectJob = (url: string) => {
    setSelectedJobs((prev) => {
      const next = new Set(prev);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (allSelectableSelected) {
      setSelectedJobs(new Set());
    } else {
      setSelectedJobs(new Set(selectableJobs.map((j) => j.url)));
    }
  };

  // Batch apply selected jobs
  // "Start": every job that is ready to apply, one click (paste links, press Start, walk away).
  const readyJobs = jobs.filter((j) => j.status === "pending");
  const handleStartAll = () => startApply(readyJobs.map((j) => j.url));
  const handleBatchApply = () => startApply([...selectedJobs]);

  const startApply = async (urls: string[]) => {
    if (urls.length === 0) return;
    const acknowledgeUnknown = jobs.some(j => urls.includes(j.url) && j.submit_attempted_at);
    if (acknowledgeUnknown && !confirm("Some selected jobs may already have been submitted. Have you checked their employer sites or emails and confirmed you want to retry despite the duplicate risk?")) return;
    // Said once, before the first job: what is missing, and what these jobs' sites will ask.
    if (!(await startCheck.confirmStart(urls))) return;
    setBatchApplying(true);
    try {
      await tailorBeforeApplying(urls);
      // No workers: the backend uses Settings → Jobs at the same time.
      const res = await startApplying({
        job_urls: urls,
        mode: "all",
        run_mode: applyMode,
        acknowledge_unknown: acknowledgeUnknown,
      });
      if (!res.success) {
        alert(res.message);
        setBatchApplying(false);
      } else {
        setSelectedJobs(new Set());
      }
    } catch (e) {
      alert(e instanceof Error ? e.message : "Failed to start batch apply");
      setBatchApplying(false);
    }
  };

  // Batch delete selected jobs
  const handleBatchDelete = async () => {
    if (selectedJobs.size === 0) return;
    if (!confirm(`Delete ${selectedJobs.size} selected job(s)? This cannot be undone.`))
      return;
    try {
      await deleteJobs([...selectedJobs]);
      setSelectedJobs(new Set());
      fetchJobs();
      onJobsChanged();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Failed to delete jobs");
    }
  };

  // Batch tailor resumes
  const [tailoring, setTailoring] = useState(false);
  const handleBatchTailor = async () => {
    if (selectedJobs.size === 0) return;
    setTailoring(true);
    try {
      const res = await tailorResumes([...selectedJobs], tailorOptions);
      if (res.success) {
        const done = res.results.filter(r => r.status === "done").length;
        const failed = res.results.filter(r => r.status === "error").length;
        // Store content from successful tailoring results
        const newContent: Record<string, string> = { ...tailoredContent };
        for (const r of res.results) {
          if (r.status === "done" && r.content) {
            newContent[r.url] = r.content;
          }
        }
        setTailoredContent(newContent);
        alert(`Tailored ${done} resume(s)${failed ? `, ${failed} failed` : ""}`);
        setSelectedJobs(new Set());
        fetchJobs();
      }
    } catch (e) {
      alert(e instanceof Error ? e.message : "Failed to tailor resumes");
    } finally {
      setTailoring(false);
    }
  };

  // Status change handler
  const handleStatusChange = async (jobUrl: string, newStatus: string) => {
    setStatusMenuJob(null);
    try {
      await updateJobStatus(jobUrl, newStatus);
      fetchJobs(true);
      onJobsChanged();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Failed to update status");
    }
  };

  // Expand/collapse job detail for resume preview
  const handleToggleExpand = async (jobUrl: string) => {
    if (expandedJob === jobUrl) {
      setExpandedJob(null);
      return;
    }
    setExpandedJob(jobUrl);

    // If we already have content cached, no need to fetch
    if (tailoredContent[jobUrl]) return;

    // Fetch the tailored content
    setContentLoading((prev) => ({ ...prev, [jobUrl]: true }));
    try {
      const res = await getTailoredResumeContent(jobUrl);
      if (res.success) {
        setTailoredContent((prev) => ({ ...prev, [jobUrl]: res.content }));
      }
    } catch {
      // Content not available, that is fine
    } finally {
      setContentLoading((prev) => ({ ...prev, [jobUrl]: false }));
    }
  };

  // Refine handler
  const handleRefine = async (jobUrl: string) => {
    const instruction = refineInput[jobUrl]?.trim();
    if (!instruction) return;

    setRefining((prev) => ({ ...prev, [jobUrl]: true }));
    try {
      const res = await refineTailoredResume(jobUrl, instruction);
      if (res.success) {
        setTailoredContent((prev) => ({ ...prev, [jobUrl]: res.content }));
        setRefineInput((prev) => ({ ...prev, [jobUrl]: "" }));
      }
    } catch (e) {
      alert(e instanceof Error ? e.message : "Refinement failed");
    } finally {
      setRefining((prev) => ({ ...prev, [jobUrl]: false }));
    }
  };

  return (
    <div>
      {/* Tailoring options: a summary; they are changed in Settings → Applications */}
      <div className="card mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="flex items-center gap-2 font-semibold text-foreground">
          <Wand2 className="w-4 h-4 text-primary" />
          Tailoring Options
        </span>
        <span className="text-[13px] text-muted-foreground">
          Auto-tailor before applying: {autoTailor ? "on" : "off"} · Tailors:{" "}
          {TAILOR_OPTION_LABELS.filter(({ key }) => tailorOptions[key]).map(({ label }) => label).join(", ") || "nothing"}
        </span>
        <a href={settingsHref("applications")} className="text-[13px] text-primary font-medium hover:underline">
          Change in Settings
        </a>
      </div>

      {/* Status Filter Sub-tabs */}
      <div className="flex gap-2 mb-5">
        {[
          { value: "", label: t("filter.all"), count: stats.total - (stats.applied || 0) },
          { value: "pending", label: t("status.pending"), count: stats.pending },
          { value: "failed", label: t("status.failed"), count: stats.failed },
          { value: "needs_you", label: t("status.needsYou"), count: stats.needs_you ?? 0 },
          { value: "blocked", label: t("status.blocked"), count: stats.blocked },
          { value: "skipped", label: t("status.skipped"), count: stats.skipped ?? 0 },
          { value: "closed", label: t("status.closed"), count: stats.closed ?? 0 },
        ].map(({ value, label, count }) => (
          <button
            key={value}
            onClick={() => setStatusFilter(value)}
            className={`filter-tab ${
              statusFilter === value ? "filter-tab-active" : "filter-tab-inactive"
            }`}
          >
            {label} {count !== undefined ? `(${count})` : ""}
          </button>
        ))}
      </div>

      {/* Search */}
      <form onSubmit={handleSearch} className="card mb-5">
        <div className="flex items-center gap-3">
          <div className="flex-1 relative">
            <Search className="w-4 h-4 absolute left-4 top-3.5 text-muted-foreground" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("searchPlaceholder")}
              className="input-base !pl-10"
            />
          </div>
          <button type="submit" className="btn-primary">
            {t("search")}
          </button>
          <select aria-label={t("sort.label")} value={sortBy} onChange={(e) => changeSort(e.target.value as SortKey)}
            className="input-base !w-40 !flex-initial">
            {SORT_KEYS.map((key) => <option key={key} value={key}>{t(`sort.${key}`)}</option>)}
          </select>
        </div>
      </form>

      {/* Select All Toggle */}
      {!loading && jobs.length > 0 && selectableJobs.length > 0 && (
        <div className="flex items-center gap-4 mb-3">
          {readyJobs.length > 0 && (
            <>
              <button
                onClick={handleStartAll}
                disabled={batchApplying || applyingUrl !== null}
                className="btn-primary text-sm"
                title="Apply to every job that is ready, one after another. You can walk away: it only waits for you 5 minutes at a time."
              >
                <Play className="w-4 h-4" /> Start ({readyJobs.length} ready)
              </button>
              {/* One mode switch on screen at a time: the start dialog and the selection bar have their own. */}
              {!showConfirmDialog && selectedJobs.size === 0 && (
                <ApplyModeToggle value={applyMode} onChange={changeApplyMode} compact />
              )}
            </>
          )}
          <button
            onClick={toggleSelectAll}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            <CheckSquare className="w-4 h-4" />
            {allSelectableSelected ? "Deselect All" : "Select All"} (
            {selectableJobs.length})
          </button>
        </div>
      )}

      <WaitingQuestions refreshKey={statsKey} onAnswered={(message) => {
        setAnswerNotice(message);
        fetchJobs(true);
        onJobsChanged();
      }} />

      {answerNotice && (
        <div role="status" className="mb-3 flex items-start justify-between gap-3 rounded-xl border border-border bg-secondary/60 px-4 py-2.5 text-[13px] text-foreground">
          <span>{answerNotice}</span>
          <button onClick={() => setAnswerNotice(null)} aria-label="Dismiss" className="text-muted-foreground hover:text-foreground">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Jobs List */}
      {loading ? (
        <ListSkeleton />
      ) : jobs.length === 0 ? (
        <div className="card">
          <div className="text-center py-12">
            <Briefcase className="w-12 h-12 text-muted-foreground mx-auto mb-3" />
            <h3 className="section-title mb-1">
              {searchQuery || statusFilter
                ? t("emptyState.noMatching")
                : t("emptyState.noJobsYet")}
            </h3>
            <p className="text-[13px] text-muted-foreground mb-5">
              {searchQuery || statusFilter
                ? t("emptyState.tryChanging")
                : t("emptyState.clickCollect")}
            </p>
          </div>
        </div>
      ) : (
        <div className="bg-card rounded-2xl border border-border shadow-sm divide-y divide-border">
          {shownJobs.map((job) => {
            const icon = STATUS_ICONS[job.status] || STATUS_ICONS.pending;
            const styles = STATUS_STYLES[job.status] || STATUS_STYLES.pending;
            const StatusIcon = icon;
            const isSelectable = STARTABLE(job.status);
            const hasTailoredResume = !!job.tailored_resume_path;
            const isExpanded = expandedJob === job.url;
            return (
              <div key={job.url}>
                <div className="p-5 hover:bg-secondary/50 transition-colors">
                  <div className="flex items-start justify-between">
                    <div className="flex items-start gap-3 flex-1 min-w-0">
                      {/* Checkbox for selectable jobs */}
                      {isSelectable && (
                        <input
                          type="checkbox"
                          checked={selectedJobs.has(job.url)}
                          onChange={() => toggleSelectJob(job.url)}
                          className="mt-1 w-4 h-4 rounded border-border text-primary focus:ring-primary cursor-pointer flex-shrink-0"
                        />
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-1">
                          <h4 className="text-sm font-semibold text-foreground truncate">
                            {job.title || t("jobItem.untitled")}
                          </h4>
                          {job.easy_apply && (
                            <span className="px-2 py-0.5 bg-[#FFF0F3] dark:bg-primary/15 text-primary rounded-full text-[10px] font-semibold flex-shrink-0">
                              {t("jobItem.easyApply")}
                            </span>
                          )}
                          {hasTailoredResume && (
                            <span className="px-2 py-0.5 bg-primary/10 text-primary rounded-full text-[10px] font-semibold flex-shrink-0 inline-flex items-center gap-0.5">
                              <Sparkles className="w-2.5 h-2.5" />
                              Tailored
                            </span>
                          )}
                        </div>
                        <p className="text-[13px] text-muted-foreground">
                          {job.company || t("jobItem.unknown")} ·{" "}
                          {job.location || "—"}
                        </p>
                        <JobFacts job={job} />

                        {job.error && (
                          <JobReason
                            text={job.error}
                            // Not an error: why it's closed or skipped, or what the user needs to do.
                            neutral={job.status === "closed" || job.status === "needs_you" || job.status === "pending" || job.status === "skipped"}
                            prefix={t("jobItem.errorPrefix")}
                          />
                        )}
                        {job.status === "needs_you" && (
                          <JobQuestions job={job} onAnswered={(message) => {
                            setAnswerNotice(`${job.title || "Job"}: ${message}`);
                            fetchJobs(true);
                            onJobsChanged();
                          }} />
                        )}
                        {job.collected_at && (
                          <p className="text-[11px] text-muted-foreground mt-1">
                            {t("jobItem.collected", {
                              date: new Date(job.collected_at).toLocaleDateString(),
                            })}
                            {job.applied_at &&
                              t("jobItem.applied", {
                                date: new Date(job.applied_at).toLocaleDateString(),
                              })}
                          </p>
                        )}
                        <InboxBadge status={job.inbox_status} subject={job.inbox_subject} />
                        {job.practised_at && job.status === "pending" && (
                          <p className="text-[11px] text-muted-foreground mt-1">
                            Practised {new Date(job.practised_at).toLocaleDateString()} (trial, not submitted)
                          </p>
                        )}
                        {/* Clickable expand button for tailored jobs */}
                        {hasTailoredResume && (
                          <button
                            onClick={() => handleToggleExpand(job.url)}
                            className="mt-1.5 text-[11px] text-primary hover:text-primary/80 font-medium inline-flex items-center gap-1 transition-colors"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-3 h-3" />
                            ) : (
                              <ChevronRight className="w-3 h-3" />
                            )}
                            {isExpanded ? "Hide" : "View"} tailored resume
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 ml-4 flex-shrink-0">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold ${styles.bg} ${styles.color}`}
                      >
                        <StatusIcon className="w-3 h-3" />{" "}
                        {STATUS_LABELS[job.status] || STATUS_LABELS.pending}
                      </span>
                      {STARTABLE(job.status) && (
                        <>
                          <button
                            onClick={() => { void openRetryNote(job); }}
                            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold border border-border hover:bg-secondary"
                            aria-label={`Edit retry note for ${job.title}`}
                          >
                            <FileText className="w-3 h-3" /> {job.user_note ? "Edit note" : "Add note"}
                          </button>
                          <button
                            onClick={() => handleGenerateCoverLetter(job)}
                            title={t("jobItem.coverLetterTitle")}
                            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold border border-border text-foreground hover:bg-secondary transition-all"
                          >
                            <FileText className="w-3 h-3" /> {t("jobItem.coverLetter")}
                          </button>
                          <button
                            onClick={() => handleApplySingle(job.url)}
                            disabled={applyingUrl !== null}
                            title={
                              applyingUrl
                                ? t("jobItem.applyRunningTitle")
                                : job.status !== "pending"
                                ? t("jobItem.retryTitle")
                                : t("jobItem.applyTitle")
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold bg-foreground text-background hover:bg-foreground/90 disabled:opacity-40 transition-all"
                          >
                            {applyingUrl === job.url ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Play className="w-3 h-3" />
                            )}
                            {applyingUrl === job.url
                              ? t("jobItem.applying")
                              : job.status !== "pending"
                              ? t("jobItem.retry")
                              : t("jobItem.apply")}
                          </button>
                        </>
                      )}
                      <button
                        onClick={() => setLogJob(job)}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold border border-border hover:bg-secondary"
                        aria-label={`View log for ${job.title || "this job"}`}
                        title="What the app did on this job, attempt after attempt"
                      >
                        <ScrollText className="w-3 h-3" /> View log
                      </button>
                      {job.screenshot_at && (job.status === "failed" || job.status === "needs_you") && (
                        <button
                          onClick={() => setPictureJob(job)}
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold border border-border hover:bg-secondary"
                          aria-label={`Last page of ${job.title || "this job"}`}
                          title="What the page looked like when this job stopped"
                        >
                          <ImageIcon className="w-3 h-3" /> Last page
                        </button>
                      )}
                      {/* Three-dot status menu */}
                      <div className="relative">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setStatusMenuJob(
                              statusMenuJob === job.url ? null : job.url
                            );
                          }}
                          className="p-1.5 text-muted-foreground hover:text-foreground transition-colors"
                          title="Change status"
                        >
                          <MoreVertical className="w-4 h-4" />
                        </button>
                        {statusMenuJob === job.url && (
                          <div
                            className="absolute right-0 top-8 z-50 bg-card border border-border rounded-lg shadow-lg py-1 min-w-[160px]"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {(
                              ["pending", "applied", "failed", "blocked", "closed"] as const
                            ).map((s) => (
                              <button
                                key={s}
                                onClick={() => handleStatusChange(job.url, s)}
                                disabled={job.status === s}
                                className="w-full text-left px-3 py-1.5 text-sm hover:bg-secondary disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                              >
                                Mark as {s.charAt(0).toUpperCase() + s.slice(1)}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <a
                        href={job.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-1.5 text-muted-foreground hover:text-primary transition-colors"
                        title={t("jobItem.openPosting", "Open the job posting")}
                      >
                        <ExternalLink className="w-4 h-4" />
                      </a>
                    </div>
                  </div>
                </div>
                {noteJobUrl === job.url && (
                  <div className="px-5 pb-4 space-y-2">
                    <label htmlFor="job-retry-note" className="block text-sm font-medium">Retry note for {job.title}</label>
                    <textarea id="job-retry-note" rows={3} maxLength={10000} value={noteDraft}
                      onChange={(event) => changeRetryNote(event.target.value)}
                      onBlur={() => { void saveRetryNote(); }}
                      className="input-base w-full text-sm" placeholder="Tell the agent how to handle this job's last problem" />
                    <p className="text-xs text-muted-foreground">Saves by itself when you leave the field or close it. Used only for this job on its next attempt; saving a note does not start an application.</p>
                    {noteError && (
                      <div className="flex flex-wrap items-center gap-2">
                        <p role="alert" className="text-sm text-destructive">{noteError}</p>
                        <button type="button" onClick={() => { void saveRetryNote(); }} className="btn-secondary !px-3 !py-1 text-[12px]">Try again</button>
                      </div>
                    )}
                    <div className="flex items-center gap-3">
                      <button onClick={() => { void closeRetryNote(); }} className="btn-secondary text-sm">Close</button>
                      {(noteSaving || noteSaved) && (
                        <span role="status" className="text-[12px] text-muted-foreground">{noteSaving ? "Saving…" : "Saved"}</span>
                      )}
                    </div>
                  </div>
                )}
                {/* Expanded Detail: Resume Preview + Refine */}
                {isExpanded && hasTailoredResume && (
                  <div className="px-5 pb-5 border-t border-border/50 bg-secondary/20">
                    <div className="pt-4">
                      {contentLoading[job.url] ? (
                        <div className="flex items-center gap-2 py-4">
                          <Loader2 className="w-4 h-4 animate-spin text-primary" />
                          <span className="text-sm text-muted-foreground">
                            Loading tailored resume...
                          </span>
                        </div>
                      ) : tailoredContent[job.url] ? (
                        <div className="mb-4">
                          <div className="flex items-center justify-between mb-2">
                            <h5 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                              Tailored Resume Content
                            </h5>
                            {job.tailored_resume_path && (
                              <button
                                onClick={() => openTailoredPdf(job.tailored_resume_path!)}
                                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold border border-border hover:bg-secondary transition-colors"
                              >
                                <FileText className="w-3 h-3" />
                                Open PDF
                              </button>
                            )}
                          </div>
                          <div className="bg-card rounded-lg border border-border p-4 text-sm text-foreground whitespace-pre-wrap max-h-64 overflow-y-auto leading-relaxed">
                            {tailoredContent[job.url]}
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center gap-3 py-2 mb-3">
                          <p className="text-sm text-muted-foreground">
                            Tailored resume generated.
                          </p>
                          {job.tailored_resume_path && (
                            <button
                              onClick={() => openTailoredPdf(job.tailored_resume_path!)}
                              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold border border-primary text-primary hover:bg-primary/10 transition-colors"
                            >
                              <FileText className="w-3 h-3" />
                              Open PDF
                            </button>
                          )}
                        </div>
                      )}
                      {/* Refine input */}
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={refineInput[job.url] || ""}
                          onChange={(e) =>
                            setRefineInput((prev) => ({
                              ...prev,
                              [job.url]: e.target.value,
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !refining[job.url]) {
                              handleRefine(job.url);
                            }
                          }}
                          placeholder="Refine: e.g. 'emphasize my AWS experience'"
                          className="input-base flex-1 text-sm"
                          disabled={refining[job.url]}
                        />
                        <button
                          onClick={() => handleRefine(job.url)}
                          disabled={
                            refining[job.url] || !refineInput[job.url]?.trim()
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold bg-primary text-white hover:bg-primary/90 disabled:opacity-40 transition-all"
                        >
                          {refining[job.url] ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          Refine
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {!loading && <ShowMoreButton hidden={hiddenJobs} onClick={showMoreJobs} />}

      {jobs.length > 0 && (
        <p className="text-[13px] text-muted-foreground mt-4 text-center">
          {jobs.length === 1
            ? t("showingJobs", { count: jobs.length })
            : t("showingJobs_plural", { count: jobs.length })}
        </p>
      )}

      {/* Floating Action Bar for Multi-Select */}
      {selectedJobs.size > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 bg-card/90 backdrop-blur border border-border rounded-xl shadow-lg px-5 py-3 flex items-center gap-4">
          <span className="text-sm font-medium text-foreground">
            {selectedJobs.size} selected
          </span>
          <ApplyModeToggle value={applyMode} onChange={changeApplyMode} compact />
          <button
            onClick={handleBatchApply}
            disabled={batchApplying}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-sm font-semibold bg-foreground text-background hover:bg-foreground/90 disabled:opacity-40 transition-all"
          >
            {batchApplying ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Play className="w-4 h-4" />
            )}
            Apply to {selectedJobs.size} job{selectedJobs.size > 1 ? "s" : ""}
          </button>
          <button
            onClick={handleBatchTailor}
            disabled={tailoring}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-sm font-semibold bg-primary text-white hover:bg-primary/90 disabled:opacity-40 transition-all"
          >
            {tailoring ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
            Tailor Resume{selectedJobs.size > 1 ? "s" : ""}
          </button>
          <button
            onClick={handleBatchDelete}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-sm font-semibold bg-destructive text-white hover:bg-destructive/90 transition-all"
          >
            <Trash2 className="w-4 h-4" />
            Delete {selectedJobs.size}
          </button>
          <button
            onClick={() => setSelectedJobs(new Set())}
            className="text-sm text-muted-foreground hover:text-foreground underline transition-colors"
          >
            Deselect All
          </button>
        </div>
      )}

      <AutomationDialog
        open={showConfirmDialog}
        title={t("dialog.startApplying")}
        onConfirm={confirmApplySingle}
        onCancel={() => {
          setShowConfirmDialog(false);
          setPendingApplyUrl(null);
        }}
      >
        <ApplyModeToggle value={applyMode} onChange={changeApplyMode} />
        {pendingApplyUrl && (
          <div>
            <label htmlFor="apply-note" className="block text-sm font-semibold text-foreground mb-1.5">
              Note for the agent <span className="font-normal text-muted-foreground">(optional)</span>
            </label>
            <textarea
              id="apply-note"
              maxLength={10000}
              value={applyNote}
              onChange={(e) => setApplyNote(e.target.value)}
              rows={3}
              className="input-base text-sm"
              placeholder="e.g. On the last page, tick the terms checkbox before Save and Continue"
            />
            <p className="text-xs text-muted-foreground mt-1">
              Told to the agent at the start of this job, and kept for later attempts.
            </p>
          </div>
        )}
      </AutomationDialog>

      {/* Cover Letter Modal */}
      {coverLetterJob && (
        <div
          className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
          onClick={() => setCoverLetterJob(null)}
        >
          <div
            ref={coverLetterPanel}
            role="dialog"
            aria-modal="true"
            aria-labelledby="cover-letter-title"
            tabIndex={-1}
            className="bg-card rounded-2xl shadow-xl max-w-2xl w-full max-h-[85vh] overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between p-5 border-b border-border">
              <div>
                <h3 id="cover-letter-title" className="text-base font-semibold text-foreground">
                  {t("coverLetterModal.title")}
                </h3>
                <p className="text-[13px] text-muted-foreground mt-0.5">
                  {t("coverLetterModal.jobAt", {
                    title: coverLetterJob.title,
                    company: coverLetterJob.company,
                  })}
                </p>
              </div>
              <button
                onClick={() => setCoverLetterJob(null)}
                aria-label="Close"
                className="p-1.5 text-muted-foreground hover:text-foreground"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {!coverLetterJob.description &&
                !generatedLetter &&
                !generating && (
                  <div className="mb-4">
                    <p className="text-sm text-muted-foreground mb-2">
                      {t("coverLetterModal.noDescription")}
                    </p>
                    <textarea
                      value={manualDescription}
                      onChange={(e) => setManualDescription(e.target.value)}
                      rows={6}
                      className="input-base mb-3"
                      placeholder={t("coverLetterModal.pastePlaceholder")}
                    />
                    <button
                      onClick={handleGenerateFromManual}
                      disabled={!manualDescription.trim() || generating}
                      className="btn-primary"
                    >
                      <FileText className="w-4 h-4" />
                      {t("coverLetterModal.generate")}
                    </button>
                  </div>
                )}

              {generating && (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="w-6 h-6 animate-spin text-primary mr-3" />
                  <span className="text-sm text-muted-foreground">
                    {t("coverLetterModal.generating")}
                  </span>
                </div>
              )}

              {generateError && !generating && (
                <div className="error-banner mb-4">
                  {generateError}
                  <button
                    onClick={() => setGenerateError(null)}
                    className="ml-2 underline text-sm"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {generatedLetter && (
                <div>
                  <label className="block text-sm font-semibold text-foreground mb-1.5">
                    {t("coverLetterModal.generatedLabel")}
                  </label>
                  <textarea
                    value={generatedLetter}
                    onChange={(e) => setGeneratedLetter(e.target.value)}
                    rows={12}
                    className="input-base font-[inherit] text-sm leading-relaxed"
                  />
                </div>
              )}
            </div>

            {generatedLetter && (
              <div className="flex items-center justify-between p-5 border-t border-border bg-secondary/30">
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(generatedLetter);
                  }}
                  className="btn-secondary"
                >
                  <Copy className="w-4 h-4" /> {t("coverLetterModal.copy")}
                </button>
                <button onClick={handleSaveCoverLetter} className="btn-primary">
                  <Save className="w-4 h-4" />{" "}
                  {letterSaved
                    ? t("coverLetterModal.saved")
                    : t("coverLetterModal.saveToProfile")}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      {logJob && (
        <JobLogDialog url={logJob.url} title={logJob.title || logJob.url} onClose={() => setLogJob(null)} />
      )}
      {pictureJob && (
        <LastPageDialog url={pictureJob.url} title={pictureJob.title || pictureJob.url} onClose={() => setPictureJob(null)} />
      )}
      {startCheck.dialog}
    </div>
  );
}


/** A job's failure (or skip) reason: a short first line becomes a bold title above the paragraph. */
/** What the collector read about a job: pay (with the yearly estimate), job type, arrangement, match. */
function JobFacts({ job }: { job: Job }) {
  const { t } = useTranslation("jobs");
  const pay = formatPay(job.pay);
  const collected = job.match !== undefined || (job.job_types?.length ?? 0) > 0 || !!job.work_mode;
  if (!pay && !collected) return null;
  const chip = "px-2 py-0.5 rounded-full text-[11px] font-medium bg-secondary text-foreground";
  return (
    <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
      {pay ? (
        <span className={`${chip} bg-green-50 text-green-800 dark:bg-green-500/15 dark:text-green-300`} title={job.pay?.text}>
          {pay.main}
          {pay.yearly && <span className="opacity-75"> · {pay.yearly}</span>}
        </span>
      ) : (
        <span className={`${chip} text-muted-foreground`}>{t("jobItem.payNotListed")}</span>
      )}
      {(job.job_types || []).slice(0, 2).map((type) => (
        <span key={type} className={chip}>{JOB_TYPE_LABELS[type] ?? type}</span>
      ))}
      {job.work_mode && <span className={chip}>{WORK_MODE_LABELS[job.work_mode] ?? job.work_mode}</span>}
      {job.match !== undefined && (
        <span className={`${chip} bg-primary/10 text-primary`} title={job.match_reason || undefined}>
          {t(job.match_source === "source_rules" ? "jobItem.sourceFit" : "jobItem.aiSuggestion", { score: job.match })}
        </span>
      )}
      {job.match_source === "source_rules" && job.model_match !== undefined && (
        <span className={`${chip} text-muted-foreground`} title={job.model_reason || undefined}>
          {t("jobItem.aiSuggestion", { score: job.model_match })}
        </span>
      )}
    </div>
  );
}

function JobReason({ text, neutral, prefix }: { text: string; neutral: boolean; prefix: string }) {
  const newline = text.indexOf("\n");
  const first = newline > 0 ? text.slice(0, newline).trim() : "";
  const hasTitle = first.length > 0 && first.length <= 90 && !/[.:]$/.test(first);
  const title = hasTitle ? first.replace(/^#+\s*|\*\*/g, "") : "";
  const body = hasTitle ? text.slice(newline + 1).trim() : text;
  const color = neutral ? "text-amber-700" : "text-destructive";
  return (
    <div className={`text-[13px] mt-1 whitespace-pre-wrap break-words select-text ${color}`}>
      {title && <p className="font-semibold">{neutral ? title : `${prefix}${title}`}</p>}
      <p>{!title && !neutral ? `${prefix}${body}` : body}</p>
    </div>
  );
}
