import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  GitBranch,
  Loader2,
  Play,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import {
  fetchWorkflowRuns,
  formatRelativeTime,
  openExternalUrl,
  triggerBuildWorkflow,
} from '../services/feed';
import type { PipelineConfig, SMediaManifest, WorkflowRun } from '../types';

interface UpdatesViewProps {
  manifest: SMediaManifest | null;
  config: PipelineConfig;
  onNotify: (msg: string, tone?: 'ok' | 'error') => void;
}

export function UpdatesView({ manifest, config, onNotify }: UpdatesViewProps) {
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [triggering, setTriggering] = useState(false);

  const loadRuns = () => {
    setLoadingRuns(true);
    fetchWorkflowRuns(config)
      .then(setRuns)
      .catch(() => setRuns([]))
      .finally(() => setLoadingRuns(false));
  };

  useEffect(() => {
    loadRuns();
  }, [config.repo]);

  const handleTrigger = async () => {
    setTriggering(true);
    try {
      await triggerBuildWorkflow(config, { force_rebuild: true });
      onNotify('Triggered build-apks.yml on GitHub Actions.');
      setTimeout(loadRuns, 2500);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Trigger failed', 'error');
    } finally {
      setTriggering(false);
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      {/* GitHub Actions Control Card */}
      <section className="smedia-surface rounded-2xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <GitBranch className="w-4 h-4" style={{ color: 'var(--accent-emerald-bright)' }} />
              <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                Automated GitHub Actions pipelines
              </h2>
            </div>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              <code>check-updates.yml</code> polls every 6 hours and automatically triggers <code>build-apks.yml</code> whenever a new patcher or companion release opens.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={loadRuns}
              disabled={loadingRuns}
              className="smedia-btn-secondary px-3 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingRuns ? 'animate-spin' : ''}`} /> Refresh
            </button>
            <button
              onClick={handleTrigger}
              disabled={triggering}
              className="smedia-btn-primary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              {triggering ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              Trigger APK build
            </button>
          </div>
        </div>

        {runs.length === 0 ? (
          <div className="smedia-raised rounded-xl p-4 text-xs" style={{ color: 'var(--text-muted)' }}>
            {config.repo
              ? 'No GitHub Actions runs returned yet (verify repository visibility or add a token in Pipeline & Settings).'
              : 'Connect your GitHub repository (owner/repo) in Pipeline & Settings to monitor live workflow runs and trigger builds from here.'}
          </div>
        ) : (
          <div className="space-y-2">
            {runs.map((run) => (
              <div
                key={run.id}
                className="smedia-raised rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-xs"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {run.status !== 'completed' ? (
                    <Clock className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-amber)' }} />
                  ) : run.conclusion === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-emerald-bright)' }} />
                  ) : (
                    <XCircle className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-danger)' }} />
                  )}
                  <div className="min-w-0">
                    <div className="font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                      {run.name}
                    </div>
                    <div className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {run.head_branch} · {run.conclusion || run.status} · {formatRelativeTime(run.created_at)}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => openExternalUrl(run.html_url)}
                  className="smedia-btn-secondary px-2.5 py-1.5 text-[11px] flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <ExternalLink className="w-3 h-3" /> Logs
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Updates & Release Feed */}
      <section className="space-y-3">
        <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
          Recent patcher &amp; APK updates
        </h2>
        <div className="space-y-2.5">
          {(manifest?.updates || []).map((u) => (
            <div key={u.id} className="smedia-surface rounded-2xl p-4 flex items-center justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {u.appName}
                  </span>
                  <span
                    className="text-[10.5px] font-mono px-2 py-0.5 rounded-md"
                    style={{
                      background:
                        u.type === 'patcher-release'
                          ? 'var(--accent-amber-soft)'
                          : 'var(--accent-emerald-soft)',
                      color:
                        u.type === 'patcher-release'
                          ? 'var(--accent-amber)'
                          : 'var(--accent-emerald-bright)',
                    }}
                  >
                    {u.variantLabel} · {u.version}
                  </span>
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {formatRelativeTime(u.date)}
                  </span>
                </div>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {u.summary}
                </p>
              </div>
              {u.downloadUrl && (
                <button
                  onClick={() => openExternalUrl(u.downloadUrl!)}
                  className="smedia-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> Open
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
