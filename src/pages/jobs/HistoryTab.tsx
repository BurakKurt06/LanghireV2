import { useState, useEffect, useRef } from "react";
import {
  Square,
  Pause,
  Play,
  Terminal,
  Loader2,
  Briefcase,
  CheckCircle,
  XCircle,
  Clock,
  ExternalLink,
  Brain,
  ChevronDown,
  ChevronRight,
  FileText,
  Zap,
  Download,
} from "lucide-react";
import {
  stopApplying,
  pauseApplying,
  resumeApplying,
  getApplyStatus,
  getJobs,
  getMetricRuns,
  getSettings,
  exportJobsCsv,
  saveJobsCsv,
} from "../../lib/api";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { ListSkeleton, ShowMoreButton } from "../../components/ui";
import { useShowMore } from "../../hooks/useShowMore";
import { JOBS_PAGE_MAX } from "../../lib/jobLimits";
import LogLine from "../../components/LogLine";
import InboxBadge from "../../components/InboxBadge";
import { useTranslation } from "react-i18next";
import JobLogDialog from "../../components/JobLogDialog";
import type { Job, RunMetric, AppSettings, HelpRequest } from "../../lib/types";
import { CircleAlert, ScrollText } from "lucide-react";

interface AppliedJobRow {
  job: Job;
  metric?: RunMetric;
}

interface HistoryTabProps {
  onJobsChanged: () => void;
}

export default function HistoryTab({ onJobsChanged }: HistoryTabProps) {
  const { t } = useTranslation("apply");

  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  // What running jobs wait for is answered in the sidebar's run panel (one place, every page).
  const [helpRequests, setHelpRequests] = useState<HelpRequest[]>([]);
  const [logJob, setLogJob] = useState<Job | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const logRef = useRef<HTMLDivElement>(null);

  // Applied jobs state
  const [appliedJobs, setAppliedJobs] = useState<AppliedJobRow[]>([]);
  const { visible: shownRows, hidden: hiddenRows, showMore: showMoreRows } = useShowMore(appliedJobs);
  const [expandedUrl, setExpandedUrl] = useState<string | null>(null);
  const [resumePath, setResumePath] = useState<string>("");

  useEffect(() => {
    Promise.all([
      getApplyStatus().then((s) => {
        setRunning(s.running);
        setPaused(!!s.paused);
        setHelpRequests(s.help || []);
        setLog(s.log || []);
      }),
      loadAppliedJobs(),
    ]).finally(() => setLoading(false));
  }, []);

  async function loadAppliedJobs() {
    try {
      const [applied, failed, metrics, settings] = await Promise.all([
        // Every applied/failed job (the default of 500 hid older ones), without posting texts.
        getJobs({ status: "applied", limit: JOBS_PAGE_MAX, summary: true }),
        getJobs({ status: "failed", limit: JOBS_PAGE_MAX, summary: true }),
        getMetricRuns(200),
        getSettings(),
      ]);

      setResumePath((settings as AppSettings).resume_path || "");

      const allJobs = [...applied, ...failed];
      // Build a map of metrics by job_url for quick lookup
      const metricsByUrl = new Map<string, RunMetric>();
      for (const m of metrics) {
        // Keep the most recent metric per job_url
        const existing = metricsByUrl.get(m.job_url);
        if (
          !existing ||
          new Date(m.started_at) > new Date(existing.started_at)
        ) {
          metricsByUrl.set(m.job_url, m);
        }
      }

      const rows: AppliedJobRow[] = allJobs.map((job) => ({
        job,
        metric: metricsByUrl.get(job.url),
      }));

      // Sort by applied_at desc (newest first)
      rows.sort((a, b) => {
        const dateA = a.job.applied_at || a.metric?.started_at || "";
        const dateB = b.job.applied_at || b.metric?.started_at || "";
        return dateB.localeCompare(dateA);
      });

      setAppliedJobs(rows);
    } catch {
      // Silently fail
    }
  }

  useEffect(() => {
    if (!running) return;
    let active = true;
    const poll = setInterval(() => {
      getApplyStatus()
        .then((s) => {
          if (active) {
            if (!s.running) {
              loadAppliedJobs();
              onJobsChanged();
            }
            setRunning(s.running);
            setPaused(!!s.paused);
            setHelpRequests(s.help || []);
            setLog(s.log || []);
          }
        })
        .catch(() => {});
    }, 2000);
    return () => {
      active = false;
      clearInterval(poll);
    };
  }, [running, onJobsChanged]);

  useEffect(() => {
    const el = logRef.current;
    if (el) {
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      if (nearBottom) el.scrollTop = el.scrollHeight;
    }
  }, [log]);

  const handleStop = async () => {
    await stopApplying();
    setRunning(false);
    setPaused(false);
  };

  const handlePauseToggle = async () => {
    const result = paused ? await resumeApplying() : await pauseApplying();
    setPaused(result.paused);
  };

  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<{ text: string; error: boolean } | null>(null);

  // Allow the global Cmd/Ctrl+E shortcut to trigger an export from this tab.
  // The listener calls the latest handleExport through a ref.
  const exportRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    const onExport = () => { void exportRef.current(); };
    window.addEventListener("langhire:export", onExport);
    return () => window.removeEventListener("langhire:export", onExport);
  }, []);

  const handleExport = async () => {
    setExporting(true);
    setExportMessage(null);
    try {
      // In the app: ask where to save, so the file doesn't land silently in Downloads.
      let path: string | null | undefined;
      let hasDialog = true;
      try {
        path = await saveDialog({
          defaultPath: "langhirev2-jobs.csv",
          filters: [{ name: "CSV", extensions: ["csv"] }],
        });
      } catch {
        hasDialog = false; // not running inside the app (browser preview)
      }
      if (hasDialog) {
        if (!path) return; // cancelled
        const res = await saveJobsCsv(path.toLowerCase().endsWith(".csv") ? path : `${path}.csv`);
        setExportMessage({ text: t("controls.exportSaved", { path: res.path }), error: false });
      } else {
        const csv = await exportJobsCsv();
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "langhirev2-jobs.csv";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setExportMessage({ text: t("controls.exportDownloaded"), error: false });
      }
    } catch (e) {
      setExportMessage({
        text: t("controls.exportFailed", { error: e instanceof Error ? e.message : String(e) }),
        error: true,
      });
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => {
    exportRef.current = handleExport;
  });

  const toggleExpand = (url: string) => {
    setExpandedUrl(expandedUrl === url ? null : url);
  };

  const formatDuration = (seconds: number): string => {
    if (seconds < 60) return `${Math.round(seconds)}s`;
    const mins = Math.floor(seconds / 60);
    const secs = Math.round(seconds % 60);
    return `${mins}m ${secs}s`;
  };

  const formatDate = (dateStr: string | undefined): string => {
    if (!dateStr) return "—";
    const d = new Date(dateStr);
    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  if (loading) {
    return <ListSkeleton />;
  }

  return (
    <div>
      {/* Live Log (only shown when automation is running) */}
      {(log.length > 0 || running) && (
        <div className="card mb-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="section-title">
              {running ? t("log.liveOutput") : t("log.outputLog")}
            </h3>
            {running && (
              <div className="flex items-center gap-2">
                <button onClick={handlePauseToggle} className="btn-secondary text-xs px-3 py-1.5">
                  {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                  {paused ? t("controls.resume") : t("controls.pause")}
                </button>
                <button onClick={handleStop} className="btn-destructive text-xs px-3 py-1.5">
                  <Square className="w-3 h-3" /> {t("controls.stop")}
                </button>
              </div>
            )}
          </div>
          {running && (
            <p className="text-xs text-muted-foreground mb-3">
              {paused ? t("controls.pausedHint") : t("controls.pauseHint")}
            </p>
          )}
          {running && helpRequests.length > 0 && (
            <p role="status" className="rounded-xl border border-amber-400 bg-amber-50 dark:bg-amber-500/10 p-3 mb-3 text-xs text-foreground inline-flex items-center gap-1.5">
              <CircleAlert className="w-4 h-4 text-amber-600 flex-shrink-0" />
              {helpRequests.length === 1
                ? "A job is waiting for you. Answer it in the run panel on the left."
                : `${helpRequests.length} jobs are waiting for you. Answer them in the run panel on the left.`}
            </p>
          )}
          <div ref={logRef} className="log-viewer">
            <div className="flex items-center gap-2 mb-2 text-muted-foreground">
              <Terminal className="w-3.5 h-3.5" /> {t("log.applicationLog")}
              {running && (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-green-400" />
              )}
            </div>
            {log.map((line, i) => (
              <LogLine key={i} line={line} />
            ))}
          </div>
        </div>
      )}

      {/* Applied Jobs Section */}
      {appliedJobs.length > 0 && (
        <div className="card">
          <div className="flex items-center justify-between mb-4">
            <h3 className="section-title">
              Applied Jobs
              <span className="ml-2 text-sm font-normal text-muted-foreground">
                ({appliedJobs.length})
              </span>
            </h3>
            <button
              onClick={handleExport}
              disabled={exporting}
              className="btn-secondary text-xs px-3 py-1.5 disabled:opacity-50"
              title="Export all jobs as CSV"
            >
              {exporting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
              {t("controls.exportCsv", "Export CSV")}
            </button>
          </div>
          {exportMessage && (
            <p
              role="status"
              className={`-mt-2 mb-3 text-[13px] break-all ${exportMessage.error ? "text-destructive" : "text-muted-foreground"}`}
            >
              {exportMessage.text}
            </p>
          )}

          <div className="divide-y divide-border rounded-xl border border-border overflow-hidden">
            {shownRows.map((row) => {
              const isExpanded = expandedUrl === row.job.url;
              const isSuccess = row.job.status === "applied";

              return (
                <div key={row.job.url}>
                  {/* Row: a click expands it; View log sits beside it */}
                  <div className="flex items-center hover:bg-secondary transition-colors">
                  <button
                    onClick={() => toggleExpand(row.job.url)}
                    aria-expanded={isExpanded}
                    className="flex-1 min-w-0 text-left pl-4 pr-2 py-3 flex items-center gap-3"
                  >
                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                    )}

                    {/* Status icon */}
                    {isSuccess ? (
                      <CheckCircle className="w-4 h-4 text-green-500 flex-shrink-0" />
                    ) : (
                      <XCircle className="w-4 h-4 text-red-500 flex-shrink-0" />
                    )}

                    {/* Title & Company */}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-foreground truncate">
                        {row.job.title || "Untitled"}
                      </p>
                      <InboxBadge status={row.job.inbox_status} subject={row.job.inbox_subject} />
                      {isSuccess && <p className="text-[11px] text-muted-foreground">{row.job.submission_evidence?.kind === "user_confirmed"
                        ? "Receipt confirmed by you" : "Marked applied; no verified receipt recorded"}</p>}
                      <p className="text-[12px] text-muted-foreground truncate">
                        {row.job.company || "Unknown company"}
                      </p>
                    </div>

                    {/* Status badge */}
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium flex-shrink-0 ${
                        isSuccess
                          ? "bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-400"
                          : "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-400"
                      }`}
                    >
                      {isSuccess ? "Applied" : "Failed"}
                    </span>

                    {/* Date */}
                    <span className="text-[12px] text-muted-foreground flex-shrink-0 w-36 text-right">
                      {formatDate(row.job.applied_at || row.metric?.started_at)}
                    </span>

                    {/* Duration */}
                    <span className="text-[12px] text-muted-foreground flex-shrink-0 w-16 text-right">
                      {row.metric
                        ? formatDuration(row.metric.duration_seconds)
                        : "—"}
                    </span>
                  </button>
                  <button
                    onClick={() => setLogJob(row.job)}
                    aria-label={`View log for ${row.job.title || "this job"}`}
                    title="What the app did on this job, attempt after attempt"
                    className="flex-shrink-0 mr-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold border border-border hover:bg-background"
                  >
                    <ScrollText className="w-3 h-3" /> View log
                  </button>
                  </div>

                  {/* Expanded detail panel */}
                  {isExpanded && (
                    <div className="px-4 py-4 bg-secondary border-t border-border">
                      <div className="grid grid-cols-2 gap-4">
                        {/* Left column */}
                        <div className="space-y-3">
                          {/* Job URL */}
                          <div className="flex items-start gap-2">
                            <ExternalLink className="w-3.5 h-3.5 text-muted-foreground mt-0.5 flex-shrink-0" />
                            <div className="min-w-0">
                              <p className="text-[11px] text-muted-foreground uppercase font-medium">
                                Job URL
                              </p>
                              <a
                                href={row.job.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-sm text-primary hover:underline truncate block"
                              >
                                {row.job.url}
                              </a>
                            </div>
                          </div>

                          {/* Status + Error */}
                          <div className="flex items-start gap-2">
                            {isSuccess ? (
                              <CheckCircle className="w-3.5 h-3.5 text-green-500 mt-0.5 flex-shrink-0" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5 text-red-500 mt-0.5 flex-shrink-0" />
                            )}
                            <div>
                              <p className="text-[11px] text-muted-foreground uppercase font-medium">
                                Status
                              </p>
                              <p className="text-sm text-foreground">
                                {isSuccess ? "Successfully applied" : "Failed"}
                              </p>
                              {(row.job.error ||
                                row.metric?.error_message) && (
                                <p className="text-xs text-red-600 mt-0.5 whitespace-pre-wrap break-words select-text">
                                  {row.job.error || row.metric?.error_message}
                                </p>
                              )}
                            </div>
                          </div>

                          {/* Date & Duration */}
                          <div className="flex items-start gap-2">
                            <Clock className="w-3.5 h-3.5 text-muted-foreground mt-0.5 flex-shrink-0" />
                            <div>
                              <p className="text-[11px] text-muted-foreground uppercase font-medium">
                                Date & Duration
                              </p>
                              <p className="text-sm text-foreground">
                                {formatDate(
                                  row.job.applied_at || row.metric?.started_at
                                )}
                                {row.metric && (
                                  <span className="text-muted-foreground ml-2">
                                    (
                                    {formatDuration(
                                      row.metric.duration_seconds
                                    )}
                                    )
                                  </span>
                                )}
                              </p>
                            </div>
                          </div>

                          {/* Resume path */}
                          {resumePath && (
                            <div className="flex items-start gap-2">
                              <FileText className="w-3.5 h-3.5 text-muted-foreground mt-0.5 flex-shrink-0" />
                              <div className="min-w-0">
                                <p className="text-[11px] text-muted-foreground uppercase font-medium">
                                  Resume
                                </p>
                                <p className="text-sm text-foreground truncate">
                                  {resumePath}
                                </p>
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Right column — metrics */}
                        {row.metric && (
                          <div className="space-y-3">
                            <div className="flex items-start gap-2">
                              <Brain className="w-3.5 h-3.5 text-muted-foreground mt-0.5 flex-shrink-0" />
                              <div>
                                <p className="text-[11px] text-muted-foreground uppercase font-medium">
                                  Memories Injected
                                </p>
                                <p className="text-sm text-foreground">
                                  {row.metric.memories_injected}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-start gap-2">
                              <Brain className="w-3.5 h-3.5 text-muted-foreground mt-0.5 flex-shrink-0" />
                              <div>
                                <p className="text-[11px] text-muted-foreground uppercase font-medium">
                                  Memories Extracted
                                </p>
                                <p className="text-sm text-foreground">
                                  {row.metric.memories_extracted}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-start gap-2">
                              <Zap className="w-3.5 h-3.5 text-muted-foreground mt-0.5 flex-shrink-0" />
                              <div>
                                <p className="text-[11px] text-muted-foreground uppercase font-medium">
                                  Steps (LLM Calls)
                                </p>
                                <p className="text-sm text-foreground">
                                  {row.metric.step_count}
                                </p>
                              </div>
                            </div>

                            {row.metric.cost_usd != null &&
                              row.metric.cost_usd > 0 && (
                                <div className="flex items-start gap-2">
                                  <Zap className="w-3.5 h-3.5 text-muted-foreground mt-0.5 flex-shrink-0" />
                                  <div>
                                    <p className="text-[11px] text-muted-foreground uppercase font-medium">
                                      Cost
                                    </p>
                                    <p className="text-sm text-foreground">
                                      ${row.metric.cost_usd.toFixed(4)}
                                    </p>
                                  </div>
                                </div>
                              )}
                          </div>
                        )}

                        {/* No metrics available */}
                        {!row.metric && (
                          <div className="flex items-center justify-center text-sm text-muted-foreground">
                            No detailed metrics available for this run.
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <ShowMoreButton hidden={hiddenRows} onClick={showMoreRows} />
        </div>
      )}

      {logJob && (
        <JobLogDialog url={logJob.url} title={logJob.title || logJob.url} onClose={() => setLogJob(null)} />
      )}

      {/* Empty state for applied jobs */}
      {appliedJobs.length === 0 && (
        <div className="card">
          <h3 className="section-title mb-4">Applied Jobs</h3>
          <div className="py-8 text-center">
            <Briefcase className="w-10 h-10 text-muted-foreground mx-auto mb-2" />
            <p className="text-sm text-muted-foreground">
              No applications yet. Start applying to see results here.
            </p>
          </div>
        </div>
      )}

    </div>
  );
}
