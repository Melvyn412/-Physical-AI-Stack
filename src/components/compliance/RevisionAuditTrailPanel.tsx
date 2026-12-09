import React, { useState, useEffect, useCallback } from 'react';
import {
  History, Lock, CheckCircle2, FileSignature, GitCommit, Save, ArrowRight
} from 'lucide-react';
import { ComplianceStandardId, RobotTelemetryParams } from '../../data/regulatoryData';

export interface RevisionSignOffItem {
  role: 'Author' | 'QA Reviewer' | 'Safety Approver';
  signerName: string;
  signerEmail: string;
  meaning: string;
  signedAt: string;
  signatureHash: string;
}

export interface DossierRevisionItem {
  id: string;
  revisionLabel: string;
  standardId: string;
  standardName: string;
  organization: string;
  robotModel: string;
  gitCommitSha: string;
  changeSummary: string;
  readinessScore: number;
  failingClausesCount: number;
  unmitigatedHazardsCount: number;
  params: {
    maxForceN: number;
    maxVelocityMs: number;
    stoppingDistanceMm: number;
    controlFreqHz: number;
    jitterMs: number;
    simToRealDeltaPct: number;
  };
  achievedPl?: string | null;
  sbomSummary?: {
    componentCount: number;
    vulnerabilityCount: number;
    sbomSha256: string;
  } | null;
  githubRepo?: string | null;
  parentHash: string;
  revisionHash: string;
  locked: boolean;
  createdAt: string;
  signOffs: RevisionSignOffItem[];
}

interface RevisionAuditTrailPanelProps {
  standardId: ComplianceStandardId;
  standardName: string;
  organization: string;
  robotModel: string;
  gitCommitSha: string;
  readinessScore: number;
  failingClausesCount: number;
  unmitigatedHazardsCount: number;
  params: RobotTelemetryParams;
  achievedPl?: string | null;
  sbomSummary?: {
    componentCount: number;
    vulnerabilityCount: number;
    sbomSha256: string;
  } | null;
  githubRepo?: string | null;
  onLatestRevisionChange?: (latest: DossierRevisionItem | null) => void;
}

export const RevisionAuditTrailPanel: React.FC<RevisionAuditTrailPanelProps> = ({
  standardId,
  standardName,
  organization,
  robotModel,
  gitCommitSha,
  readinessScore,
  failingClausesCount,
  unmitigatedHazardsCount,
  params,
  achievedPl,
  sbomSummary,
  githubRepo,
  onLatestRevisionChange,
}) => {
  const [revisions, setRevisions] = useState<DossierRevisionItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [revisionLabel, setRevisionLabel] = useState('Rev 1.0');
  const [changeSummary, setChangeSummary] = useState('Initial regulatory baseline verification');
  const [isSaving, setIsSaving] = useState(false);

  const [signRole, setSignRole] = useState<'Author' | 'QA Reviewer' | 'Safety Approver'>('Author');
  const [signerName, setSignerName] = useState('Dr. Elena Vance');
  const [signerEmail, setSignerEmail] = useState('qa-safety@apexrobotics.example');
  const [signMeaning, setSignMeaning] = useState('I verify this safety dossier snapshot accurately reflects tested code & bounds.');
  const [isSigning, setIsSigning] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const fetchRevisions = useCallback(async () => {
    try {
      const resp = await fetch('/api/dossier/revisions');
      const data = await resp.json();
      if (resp.ok && Array.isArray(data?.revisions)) {
        setRevisions(data.revisions);
        if (data.revisions.length > 0) {
          setSelectedId((prev) => prev || data.revisions[0].id);
          setRevisionLabel(`Rev 1.${data.revisions.length}`);
          onLatestRevisionChange?.(data.revisions[0]);
        }
      }
    } catch {
      // Quietly ignore if offline
    }
  }, [onLatestRevisionChange]);

  useEffect(() => {
    void fetchRevisions();
  }, [fetchRevisions]);

  const handleSaveSnapshot = async () => {
    setIsSaving(true);
    setFeedback(null);
    try {
      const resp = await fetch('/api/dossier/revisions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          revisionLabel,
          standardId,
          standardName,
          organization,
          robotModel,
          gitCommitSha,
          changeSummary,
          readinessScore,
          failingClausesCount,
          unmitigatedHazardsCount,
          params,
          achievedPl,
          sbomSummary,
          githubRepo,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data?.error || 'Could not save revision.');
      }
      const nextList = [data.revision as DossierRevisionItem, ...revisions];
      setRevisions(nextList);
      setSelectedId(data.revision.id);
      setRevisionLabel(`Rev 1.${nextList.length}`);
      onLatestRevisionChange?.(data.revision);
      setFeedback({ type: 'ok', text: `Saved ${data.revision.revisionLabel} with SHA-256 chain seal.` });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Failed to save revision.' });
    } finally {
      setIsSaving(false);
    }
  };

  const selectedRevision = revisions.find((r) => r.id === selectedId) || revisions[0] || null;
  const selectedIdx = selectedRevision ? revisions.findIndex((r) => r.id === selectedRevision.id) : -1;
  const previousRevision = selectedIdx >= 0 && selectedIdx + 1 < revisions.length ? revisions[selectedIdx + 1] : null;

  const handleRecordSignOff = async () => {
    if (!selectedRevision) return;
    setIsSigning(true);
    setFeedback(null);
    try {
      const resp = await fetch(`/api/dossier/revisions/${encodeURIComponent(selectedRevision.id)}/sign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          role: signRole,
          signerName,
          signerEmail,
          meaning: signMeaning,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data?.error || 'Failed to record electronic sign-off.');
      }
      const updated = data.revision as DossierRevisionItem;
      const nextList = revisions.map((r) => (r.id === updated.id ? updated : r));
      setRevisions(nextList);
      onLatestRevisionChange?.(nextList[0] || null);
      setFeedback({
        type: 'ok',
        text: `${signRole} e-signature recorded on ${updated.revisionLabel}${updated.locked ? ' (Revision Finalized & Locked)' : ''}.`,
      });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Could not record sign-off.' });
    } finally {
      setIsSigning(false);
    }
  };

  return (
    <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 space-y-5 no-print">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <History className="w-4 h-4 text-cyan-400" />
            <span>Controlled Revision History & Part 11 Role Sign-Off Ledger</span>
          </h3>
          <p className="text-xs text-slate-400 font-sans mt-0.5">
            Save immutable hash-chained dossier snapshots, inspect diffs against prior revisions, and collect Author → QA Reviewer → Safety Approver sign-offs.
          </p>
        </div>
        <span className="text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
          {revisions.length} Saved Revision(s)
        </span>
      </div>

      {/* Create New Snapshot Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 p-4 rounded-xl bg-slate-950 border border-slate-800 text-xs">
        <div className="lg:col-span-2">
          <label className="text-[10px] text-slate-400 block mb-1">Revision Label</label>
          <input
            type="text"
            value={revisionLabel}
            onChange={(e) => setRevisionLabel(e.target.value)}
            className="w-full p-2 rounded-lg bg-slate-900 border border-slate-800 text-white focus:outline-none focus:border-cyan-500"
          />
        </div>
        <div className="lg:col-span-7">
          <label className="text-[10px] text-slate-400 block mb-1">Change Summary / Engineering Rationale</label>
          <input
            type="text"
            value={changeSummary}
            onChange={(e) => setChangeSummary(e.target.value)}
            className="w-full p-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-200 focus:outline-none focus:border-cyan-500"
          />
        </div>
        <div className="lg:col-span-3 flex items-end">
          <button
            onClick={() => void handleSaveSnapshot()}
            disabled={isSaving}
            className="w-full py-2.5 px-4 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{isSaving ? 'Sealing…' : 'Save Immutable Snapshot'}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-xl border text-xs font-sans ${
            feedback.type === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {revisions.length > 0 ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left Revision List */}
          <div className="lg:col-span-5 space-y-2 max-h-96 overflow-y-auto pr-1">
            {revisions.map((rev) => {
              const active = selectedRevision?.id === rev.id;
              return (
                <button
                  key={rev.id}
                  onClick={() => setSelectedId(rev.id)}
                  className={`w-full p-3.5 rounded-xl border text-left transition cursor-pointer space-y-1.5 ${
                    active
                      ? 'bg-cyan-500/15 border-cyan-500 text-white'
                      : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                    <span className="font-bold text-white flex items-center gap-1.5">
                      {rev.locked && <Lock className="w-3 h-3 text-emerald-400" />}
                      {rev.revisionLabel}
                    </span>
                    <span className={rev.readinessScore >= 95 ? 'text-emerald-400 font-bold' : 'text-amber-300 font-bold'}>
                      {rev.readinessScore}% Ready
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 font-sans truncate">{rev.changeSummary}</div>
                  <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <GitCommit className="w-3 h-3" />
                      {rev.gitCommitSha}
                    </span>
                    <span>{rev.signOffs.length}/3 Sign-Offs</span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Selected Revision Detail, Diff & Electronic Sign-Off */}
          {selectedRevision && (
            <div className="lg:col-span-7 p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div>
                  <div className="text-sm font-bold text-white flex items-center gap-2">
                    <span>{selectedRevision.revisionLabel} — {selectedRevision.standardName}</span>
                    {selectedRevision.locked && (
                      <span className="text-[10px] text-emerald-400 font-mono uppercase">Locked Release</span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-400 font-mono mt-0.5 tabular-nums">
                    Hash: {selectedRevision.revisionHash.slice(0, 20)}… · Parent: {selectedRevision.parentHash.slice(0, 12)}…
                  </div>
                </div>
                <span className="text-[10px] text-slate-400 tabular-nums">
                  {selectedRevision.createdAt.split('T')[0]}
                </span>
              </div>

              {/* Parameter Diff vs Previous Revision */}
              {previousRevision && (
                <div className="p-3 rounded-lg bg-slate-900 border border-slate-800 space-y-1.5">
                  <div className="text-[10px] font-bold uppercase text-cyan-300">
                    Delta vs {previousRevision.revisionLabel}
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-[11px] tabular-nums">
                    <div>
                      <span className="text-slate-500 block">Readiness</span>
                      <span className="text-white font-bold">
                        {previousRevision.readinessScore}% <ArrowRight className="w-3 h-3 inline text-slate-500" /> {selectedRevision.readinessScore}%
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Max Force</span>
                      <span className="text-white font-bold">
                        {previousRevision.params.maxForceN}N <ArrowRight className="w-3 h-3 inline text-slate-500" /> {selectedRevision.params.maxForceN}N
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Max Speed</span>
                      <span className="text-white font-bold">
                        {previousRevision.params.maxVelocityMs}m/s <ArrowRight className="w-3 h-3 inline text-slate-500" /> {selectedRevision.params.maxVelocityMs}m/s
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Existing Sign-Off Chain */}
              <div className="space-y-1.5">
                <div className="text-[10px] font-bold uppercase text-slate-400">
                  Electronic Signatures Recorded
                </div>
                {selectedRevision.signOffs.length > 0 ? (
                  <div className="space-y-1.5">
                    {selectedRevision.signOffs.map((s) => (
                      <div
                        key={s.signatureHash}
                        className="p-2.5 rounded-lg bg-slate-900 border border-emerald-500/30 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-emerald-300 flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>{s.role}: {s.signerName} ({s.signerEmail})</span>
                          </div>
                          <div className="text-[10px] text-slate-400 font-sans truncate">{s.meaning}</div>
                        </div>
                        <span className="text-[10px] text-slate-500 font-mono shrink-0 tabular-nums">
                          {s.signatureHash.slice(0, 12)}…
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-500 font-sans">
                    No electronic signatures recorded yet on this revision.
                  </div>
                )}
              </div>

              {/* Add Sign-Off Control */}
              {!selectedRevision.locked && (
                <div className="p-3.5 rounded-lg bg-slate-900 border border-slate-800 space-y-2.5">
                  <div className="text-[10px] font-bold uppercase text-slate-300 flex items-center gap-1.5">
                    <FileSignature className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Apply Role-Based E-Signature</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <select
                      value={signRole}
                      onChange={(e) => setSignRole(e.target.value as any)}
                      className="p-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white"
                    >
                      <option value="Author">Author</option>
                      <option value="QA Reviewer">QA Reviewer</option>
                      <option value="Safety Approver">Safety Approver (Locks Rev)</option>
                    </select>
                    <input
                      type="text"
                      value={signerName}
                      onChange={(e) => setSignerName(e.target.value)}
                      placeholder="Full legal name"
                      className="p-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white"
                    />
                    <input
                      type="email"
                      value={signerEmail}
                      onChange={(e) => setSignerEmail(e.target.value)}
                      placeholder="name@company.com"
                      className="p-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white"
                    />
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={signMeaning}
                      onChange={(e) => setSignMeaning(e.target.value)}
                      placeholder="Signature meaning statement"
                      className="flex-1 p-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200"
                    />
                    <button
                      onClick={() => void handleRecordSignOff()}
                      disabled={isSigning}
                      className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {isSigning ? 'Signing…' : `Sign as ${signRole}`}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-400 font-sans">
          No snapshots saved yet. Click <strong>Save Immutable Snapshot</strong> above to create your first hash-chained revision and test Author → QA Reviewer → Safety Approver sign-offs.
        </div>
      )}
    </div>
  );
};
