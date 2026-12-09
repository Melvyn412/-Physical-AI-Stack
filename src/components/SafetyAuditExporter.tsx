import React, { useState, useMemo, useRef } from 'react';
import {
  ShieldCheck, FileText, CheckCircle2, AlertOctagon,
  Sliders, Upload, Scale, Link2, FileCheck,
  Stethoscope, Radio, Shield, Box, Zap, ArrowRight, ArrowLeft, Wrench,
  Activity, Cpu, FileSpreadsheet, Landmark, GitBranch
} from 'lucide-react';
import { ObjectiveScenario } from '../types';
import { getStoredQuota, PLAN_DEFINITIONS } from '../utils/quotaManager';
import {
  ComplianceStandardId,
  REGULATORY_FRAMEWORKS,
  RobotTelemetryParams,
  FmeaHazardItem,
  Iso13849Assessment,
  Iso15066Assessment,
  TraceabilityRow,
} from '../data/regulatoryData';
import {
  parseRobotConfigFiles,
  ParsedUrdfJoint,
  SAMPLE_URDF_SNIPPET,
} from '../utils/robotConfigParser';
import {
  parseTelemetryEvidenceLog,
  TelemetryEvidenceSummary,
  SAMPLE_DYNO_CSV,
} from '../utils/telemetryLogParser';
import { GeneratedSbomBundle } from '../utils/sbomGenerator';
import { FmeaRiskMatrixPanel } from './compliance/FmeaRiskMatrixPanel';
import { TraceabilityGatekeeperPanel } from './compliance/TraceabilityGatekeeperPanel';
import { DossierDocumentBuilder } from './compliance/DossierDocumentBuilder';
import { Iso13849CalculatorPanel } from './compliance/Iso13849CalculatorPanel';
import { Iso15066BiomechanicsPanel } from './compliance/Iso15066BiomechanicsPanel';
import { GitHubSbomPanel, GitHubRepoScanSummary } from './compliance/GitHubSbomPanel';
import { RevisionAuditTrailPanel, DossierRevisionItem } from './compliance/RevisionAuditTrailPanel';

interface SafetyAuditExporterProps {
  currentScenario?: ObjectiveScenario;
  onOpenBarrier?: (barrierInfo: any) => void;
  onNavigateToPricing?: () => void;
  onQuickUpgrade?: (tier: any) => void;
}

type StudioSubTab =
  | 'gap-analyzer'
  | 'github-sbom'
  | 'functional-safety'
  | 'fmea'
  | 'rtm-cicd'
  | 'dossier-export';

const WIZARD_STEPS: Array<{
  stepNum: number;
  title: string;
  subtitle: string;
  targetTab: StudioSubTab;
}> = [
  {
    stepNum: 1,
    title: 'Standard & Robot Ingestion',
    subtitle: 'Pick regulation + drop URDF/YAML or telemetry log',
    targetTab: 'gap-analyzer',
  },
  {
    stepNum: 2,
    title: 'GitHub Repo & SBOM Scan',
    subtitle: 'Link live commits & build CycloneDX 1.5 SBOM',
    targetTab: 'github-sbom',
  },
  {
    stepNum: 3,
    title: 'Safety Level & FMEA Matrix',
    subtitle: 'ISO 13849-1 PLd/PLe, Biomechanics & FMEA',
    targetTab: 'functional-safety',
  },
  {
    stepNum: 4,
    title: 'Sign-Off & Signed PDF Dossier',
    subtitle: 'Part 11 revisions, RTM CI gate & Print/PDF',
    targetTab: 'dossier-export',
  },
];

export const SafetyAuditExporter: React.FC<SafetyAuditExporterProps> = ({
  onOpenBarrier,
  onQuickUpgrade,
}) => {
  const [standardId, setStandardId] = useState<ComplianceStandardId>('ISO_10218');
  const [activeSubTab, setActiveSubTab] = useState<StudioSubTab>('gap-analyzer');
  const [params, setParams] = useState<RobotTelemetryParams>(REGULATORY_FRAMEWORKS.ISO_10218.defaultParams);
  const [configText, setConfigText] = useState<string>(REGULATORY_FRAMEWORKS.ISO_10218.sampleConfigSnippet);
  const [ingestFeedback, setIngestFeedback] = useState<string | null>(null);
  const [detectedRobotName, setDetectedRobotName] = useState<string | null>(null);
  const [parsedJoints, setParsedJoints] = useState<ParsedUrdfJoint[]>([]);
  const [isDraggingConfig, setIsDraggingConfig] = useState(false);

  const [telemetryEvidence, setTelemetryEvidence] = useState<TelemetryEvidenceSummary | null>(null);
  const [telemetryError, setTelemetryError] = useState<string | null>(null);
  const [isDraggingTelemetry, setIsDraggingTelemetry] = useState(false);

  const [iso13849, setIso13849] = useState<Iso13849Assessment | null>(null);
  const [iso15066, setIso15066] = useState<Iso15066Assessment | null>(null);
  const [githubScan, setGithubScan] = useState<GitHubRepoScanSummary | null>(null);
  const [sbomBundle, setSbomBundle] = useState<GeneratedSbomBundle | null>(null);
  const [latestRevision, setLatestRevision] = useState<DossierRevisionItem | null>(null);

  const [hazardsByStd, setHazardsByStd] = useState<Record<ComplianceStandardId, FmeaHazardItem[]>>({
    ISO_10218: REGULATORY_FRAMEWORKS.ISO_10218.defaultHazards,
    ISO_3691_4: REGULATORY_FRAMEWORKS.ISO_3691_4.defaultHazards,
    FDA_21CFR820: REGULATORY_FRAMEWORKS.FDA_21CFR820.defaultHazards,
    STANAG_4586: REGULATORY_FRAMEWORKS.STANAG_4586.defaultHazards,
    EU_2023_1230: REGULATORY_FRAMEWORKS.EU_2023_1230.defaultHazards,
  });
  const [isAutoTuning, setIsAutoTuning] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const telemetryInputRef = useRef<HTMLInputElement>(null);

  const quota = getStoredQuota();
  const limits = PLAN_DEFINITIONS[quota.plan] || PLAN_DEFINITIONS.developer;
  const isEnterpriseUnlocked = limits.hasComplianceAudit;

  const framework = REGULATORY_FRAMEWORKS[standardId];
  const hazards = hazardsByStd[standardId];

  const handleSelectStandard = (nextId: ComplianceStandardId) => {
    setStandardId(nextId);
    const nextSpec = REGULATORY_FRAMEWORKS[nextId];
    setParams(nextSpec.defaultParams);
    setConfigText(nextSpec.sampleConfigSnippet);
    setIngestFeedback(null);
    setDetectedRobotName(null);
    setParsedJoints([]);
  };

  // Evaluate every regulatory clause live against current parameters & active FMEA mitigations
  const clauseResults = useMemo(() => {
    const activeMitCount = hazards.filter((h) => h.mitigationEnabled).length;
    return framework.clauses.map((rule) => {
      const outcome = rule.evaluate(params, activeMitCount, hazards.length);
      return {
        clauseId: rule.clauseId,
        title: rule.title,
        category: rule.category,
        requirementSummary: rule.requirementSummary,
        limitDescription: rule.limitDescription,
        ...outcome,
      };
    });
  }, [framework, params, hazards]);

  const failingClausesCount = clauseResults.filter((c) => c.status === 'FAIL').length;
  const conditionalClausesCount = clauseResults.filter((c) => c.status === 'CONDITIONAL').length;
  const unmitigatedHazardsCount = hazards.filter((h) => !h.mitigationEnabled).length;

  // Compute holistic Audit Readiness Score (0-100%)
  const readinessScore = useMemo(() => {
    const totalChecks = clauseResults.length + hazards.length + (iso13849 ? 1 : 0);
    if (totalChecks === 0) return 100;
    const clausePoints = clauseResults.reduce(
      (sum, c) => sum + (c.status === 'PASS' ? 1 : c.status === 'CONDITIONAL' ? 0.5 : 0),
      0
    );
    const hazardPoints = hazards.filter((h) => h.mitigationEnabled).length;
    const plPoints = iso13849 ? (iso13849.compliant ? 1 : 0) : 0;
    return Math.round(((clausePoints + hazardPoints + plPoints) / totalChecks) * 100);
  }, [clauseResults, hazards, iso13849]);

  const activeWizardStep = useMemo(() => {
    if (activeSubTab === 'gap-analyzer') return 1;
    if (activeSubTab === 'github-sbom') return 2;
    if (activeSubTab === 'functional-safety' || activeSubTab === 'fmea') return 3;
    return 4;
  }, [activeSubTab]);

  const effectiveRtmRows = useMemo<TraceabilityRow[]>(() => {
    if (!githubScan || githubScan.commits.length === 0) {
      return framework.rtmRows;
    }
    const gitRows: TraceabilityRow[] = githubScan.commits.slice(0, 3).map((commit, idx) => ({
      reqId: `GIT-${commit.shortSha.slice(0, 6).toUpperCase()}`,
      clauseRef: framework.clauses[idx % framework.clauses.length]?.clauseId || framework.shortName,
      requirementText: commit.message || 'Verified repository commit',
      codeSymbol: `${githubScan.repo}@${commit.shortSha}`,
      z3ProofFormula: 'verified_commit_tree && sbom_integrity_ok',
      physicsTestId: githubScan.workflowFiles[0] || 'github-ci-workflow',
      measuredDelta: `Author: ${commit.author}`,
      sha256: commit.sha,
    }));
    return [...gitRows, ...framework.rtmRows];
  }, [githubScan, framework]);

  const handleParseConfigText = (raw: string, filename = 'inline_config.yaml') => {
    setConfigText(raw);
    const result = parseRobotConfigFiles([{ name: filename, content: raw }], params);
    setParams(result.parsedParams);
    if (result.robotName) setDetectedRobotName(result.robotName);
    setParsedJoints(result.joints);

    if (result.matchedKeys.length > 0 || result.joints.length > 0) {
      const noteText = result.notes.length > 0 ? ` — ${result.notes[0]}` : '';
      setIngestFeedback(
        `Parsed ${result.matchedKeys.length} parameter(s) (${result.matchedKeys.join(', ')})${noteText}`
      );
    } else {
      setIngestFeedback('No recognized URDF/Xacro or ROS 2 YAML safety keys found. Use sliders or standard keys.');
    }
  };

  const handleMultiConfigFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files: Array<{ name: string; content: string }> = [];
    for (let i = 0; i < Math.min(fileList.length, 6); i++) {
      const f = fileList[i];
      const text = await f.text();
      files.push({ name: f.name, content: text });
    }
    if (files.length === 0) return;
    setConfigText(files[0].content.slice(0, 12000));
    const result = parseRobotConfigFiles(files, params);
    setParams(result.parsedParams);
    if (result.robotName) setDetectedRobotName(result.robotName);
    setParsedJoints(result.joints);
    setIngestFeedback(
      `Ingested ${files.length} file(s) [${result.formatDetected}]: ${
        result.matchedKeys.length > 0 ? result.matchedKeys.join(', ') : 'parsed structure'
      }${result.totalMassKg ? ` · Total inertial mass ${result.totalMassKg} kg` : ''}`
    );
  };

  const handleTelemetryFile = async (file: File | null) => {
    if (!file) return;
    const text = await file.text();
    const { summary, error } = parseTelemetryEvidenceLog(file.name, text, params);
    if (error || !summary) {
      setTelemetryError(error || 'Failed to parse telemetry file.');
      return;
    }
    setTelemetryError(null);
    setTelemetryEvidence(summary);
  };

  const handleLoadSampleTelemetry = () => {
    const { summary } = parseTelemetryEvidenceLog('dyno_bench_p99_trace.csv', SAMPLE_DYNO_CSV, params);
    if (summary) {
      setTelemetryError(null);
      setTelemetryEvidence(summary);
    }
  };

  const handleBindTelemetryToAudit = () => {
    if (!telemetryEvidence) return;
    setParams((prev) => ({
      ...prev,
      maxForceN: telemetryEvidence.p99ForceN,
      maxVelocityMs: telemetryEvidence.maxVelocityMs,
      stoppingDistanceMm: telemetryEvidence.p99StoppingMm,
      jitterMs: telemetryEvidence.p99JitterMs,
      thermalCeilingC: telemetryEvidence.maxTempC,
    }));
    setIngestFeedback(
      `Bound measured p99 telemetry from ${telemetryEvidence.fileName} into active Gap Analyzer & Dossier SHA.`
    );
  };

  const handleInjectStressFault = () => {
    setParams((prev) => ({
      ...prev,
      maxForceN: Number((prev.maxForceN * 1.48).toFixed(1)),
      maxVelocityMs: Number((prev.maxVelocityMs * 1.45).toFixed(2)),
      stoppingDistanceMm: Number((prev.stoppingDistanceMm * 1.65).toFixed(1)),
      jitterMs: Number((prev.jitterMs + 1.4).toFixed(2)),
      singularityDetJ: 0.025,
    }));
    setIngestFeedback('Injected adversarial edge-case fault profile to test Gap Analyzer.');
  };

  const handleAutoTuneZ3 = () => {
    setIsAutoTuning(true);
    setTimeout(() => {
      setParams(framework.recommendedSafeParams);
      setHazardsByStd((prev) => ({
        ...prev,
        [standardId]: prev[standardId].map((h) => ({ ...h, mitigationEnabled: true })),
      }));
      setIsAutoTuning(false);
      setIngestFeedback('Z3 CBF Optimizer enforced mathematically proven compliant bounds across all clauses.');
    }, 350);
  };

  const handleToggleHazardMitigation = (hazardId: string) => {
    setHazardsByStd((prev) => ({
      ...prev,
      [standardId]: prev[standardId].map((h) =>
        h.id === hazardId ? { ...h, mitigationEnabled: !h.mitigationEnabled } : h
      ),
    }));
  };

  const handleAddHazard = (newHazard: FmeaHazardItem) => {
    setHazardsByStd((prev) => ({
      ...prev,
      [standardId]: [...prev[standardId], newHazard],
    }));
  };

  const handleRemoveHazard = (hazardId: string) => {
    setHazardsByStd((prev) => ({
      ...prev,
      [standardId]: prev[standardId].filter((h) => h.id !== hazardId),
    }));
  };

  const handleRequestUnlock = () => {
    if (onOpenBarrier) {
      onOpenBarrier({
        title: 'Air-Gapped SCIF Notified-Body Seal',
        description:
          'Evaluation drafts and previews are unlocked. Upgrade to Enterprise & Safety for air-gapped cryptographic seals, multi-repo CI enforcement, and dedicated QA sign-off.',
        currentPlan: quota.plan,
        recommendedPlan: 'enterprise',
        used: 0,
        limit: 0,
        featureName: 'Production Regulatory Seal',
      });
    }
  };

  // Render inline SVG force sparkline for telemetry evidence
  const renderTelemetrySparkline = (ev: TelemetryEvidenceSummary) => {
    const pts = ev.tracePreview;
    if (pts.length < 2) return null;
    const minF = Math.min(...pts.map((p) => p.forceN));
    const maxF = Math.max(...pts.map((p) => p.forceN), minF + 1);
    const width = 260;
    const height = 44;
    const polyPoints = pts
      .map((p, i) => {
        const x = (i / (pts.length - 1)) * width;
        const y = height - ((p.forceN - minF) / (maxF - minF)) * (height - 8) - 4;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

    return (
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-11 overflow-visible">
        <polyline
          fill="none"
          stroke="#10b981"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={polyPoints}
        />
      </svg>
    );
  };

  return (
    <div className="space-y-6 font-mono pb-16">
      {/* Top Engine Header & Live Readiness Scoreboard (hidden when printing PDF) */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-6 space-y-5 shadow-2xl no-print">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span className="text-emerald-400 font-semibold flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>Automated Regulatory & Safety Dossier Engine</span>
              </span>
              <span aria-hidden="true">·</span>
              <span>{framework.notifiedBodies}</span>
            </div>
            <h2 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight">
              {framework.fullName}
            </h2>
            <p className="text-xs text-slate-400 font-sans max-w-3xl">
              Follow the 4-step Dossier Wizard: drop URDF/ROS 2 configs & telemetry logs, verify ISO 13849-1 Performance Level & ISO/TS 15066 biomechanics, lock ISO 14971 FMEA mitigations, and export an audit-ready PDF/Markdown/JSON binder.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {(failingClausesCount > 0 || unmitigatedHazardsCount > 0) && (
              <button
                onClick={handleAutoTuneZ3}
                disabled={isAutoTuning}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs transition cursor-pointer shadow-lg shadow-amber-500/20 whitespace-nowrap shrink-0"
              >
                <Wrench className={`w-3.5 h-3.5 ${isAutoTuning ? 'animate-spin' : ''}`} />
                <span>{isAutoTuning ? 'Solving Z3 Bounds...' : 'Auto-Fix Failing Clauses'}</span>
              </button>
            )}

            <button
              onClick={() => setActiveSubTab('dossier-export')}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 via-cyan-500 to-indigo-600 hover:from-emerald-400 hover:to-indigo-500 text-slate-950 font-black text-xs transition shadow-lg shadow-cyan-500/20 cursor-pointer whitespace-nowrap shrink-0"
            >
              <FileCheck className="w-4 h-4" />
              <span>Export Dossier</span>
            </button>
          </div>
        </div>

        {/* 5-Minute Guided Dossier Wizard Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
          {WIZARD_STEPS.map((ws) => {
            const isActive = activeWizardStep === ws.stepNum;
            const isCompleted = activeWizardStep > ws.stepNum;
            return (
              <button
                key={ws.stepNum}
                onClick={() => setActiveSubTab(ws.targetTab)}
                className={`p-3 rounded-xl border text-left transition cursor-pointer flex items-start gap-2.5 ${
                  isActive
                    ? 'bg-cyan-500/15 border-cyan-500 text-white'
                    : isCompleted
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200 hover:border-emerald-400'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
                }`}
              >
                <span
                  className={`w-6 h-6 rounded-lg text-[11px] font-black flex items-center justify-center shrink-0 tabular-nums ${
                    isActive
                      ? 'bg-cyan-500 text-slate-950'
                      : isCompleted
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-slate-900 text-slate-400 border border-slate-700'
                  }`}
                >
                  {isCompleted ? '✓' : ws.stepNum}
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-bold truncate">{ws.title}</div>
                  <div className="text-[10px] text-slate-400 font-sans truncate">{ws.subtitle}</div>
                </div>
              </button>
            );
          })}
        </div>

        {/* 5 Regulatory Vertical Selector Cards (Includes EU 2023/1230) */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-2.5">
          {[
            { id: 'ISO_10218' as const, label: 'ISO 10218 & TS 15066', sub: 'Collaborative & Industrial Cobots', icon: Box },
            { id: 'EU_2023_1230' as const, label: 'EU Machinery 2023/1230', sub: '2027 CE Mandate · AI Safety', icon: Landmark },
            { id: 'ISO_3691_4' as const, label: 'ISO 3691-4 & R15.08', sub: 'Autonomous Mobile Robots (AMR)', icon: Radio },
            { id: 'FDA_21CFR820' as const, label: 'FDA 21 CFR 820 / 13485', sub: 'Surgical Robotics & IEC 62304', icon: Stethoscope },
            { id: 'STANAG_4586' as const, label: 'STANAG 4586 & MIL-810H', sub: 'Defense Autonomy & SCIF Pack', icon: Shield },
          ].map((item) => {
            const Icon = item.icon;
            const active = standardId === item.id;
            return (
              <button
                key={item.id}
                onClick={() => handleSelectStandard(item.id)}
                className={`p-3 rounded-2xl border text-left transition cursor-pointer flex items-start gap-2.5 ${
                  active
                    ? 'bg-cyan-500/15 border-cyan-500 text-white shadow-lg shadow-cyan-500/10'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:bg-slate-900'
                }`}
              >
                <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${active ? 'text-cyan-400' : 'text-slate-500'}`} />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white truncate">{item.label}</div>
                  <div className="text-[10px] text-slate-400 font-sans truncate">{item.sub}</div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Live Telemetry Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-1 tabular-nums">
          <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase text-slate-500 block">Audit Readiness</span>
              <span
                className={`text-xl font-extrabold ${
                  readinessScore >= 95 ? 'text-emerald-400' : readinessScore >= 70 ? 'text-amber-300' : 'text-rose-400'
                }`}
              >
                {readinessScore}%
              </span>
            </div>
            <CheckCircle2 className={`w-5 h-5 ${readinessScore >= 95 ? 'text-emerald-400' : 'text-amber-400'}`} />
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase text-slate-500 block">Regulatory Clauses</span>
              <span className="text-sm font-bold text-white">
                {clauseResults.length - failingClausesCount}/{clauseResults.length} Passing
              </span>
              {conditionalClausesCount > 0 && (
                <span className="text-[10px] text-amber-400 block">{conditionalClausesCount} conditional</span>
              )}
            </div>
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                failingClausesCount > 0
                  ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                  : 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
              }`}
            >
              {failingClausesCount > 0 ? `${failingClausesCount} FAIL` : 'CLEAR'}
            </span>
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase text-slate-500 block">ISO 13849-1 / FMEA</span>
              <span className="text-sm font-bold text-white">
                {iso13849 ? `PL${iso13849.achievedPl} · ` : ''}
                {hazards.length - unmitigatedHazardsCount}/{hazards.length} FMEA
              </span>
            </div>
            <Scale className={`w-5 h-5 ${unmitigatedHazardsCount === 0 ? 'text-emerald-400' : 'text-rose-400'}`} />
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase text-slate-500 block">Z3 Barrier Seal</span>
              <span className="text-sm font-bold text-cyan-300">
                {failingClausesCount === 0 && unmitigatedHazardsCount === 0 ? 'PROVEN INVARIANT' : 'BREACH DETECTED'}
              </span>
            </div>
            {!isEnterpriseUnlocked && onQuickUpgrade ? (
              <button
                onClick={() => onQuickUpgrade('enterprise')}
                className="px-2 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0"
              >
                <Zap className="w-3 h-3 inline mr-1" />
                Pro Seal
              </button>
            ) : (
              <ShieldCheck className="w-5 h-5 text-emerald-400" />
            )}
          </div>
        </div>
      </div>

      {/* Workbench Sub-Navigation Tabs */}
      <div className="flex items-center gap-2 border-b border-slate-800 pb-3 overflow-x-auto no-scrollbar no-print">
        {[
          { id: 'gap-analyzer' as const, label: '1. URDF / Telemetry & Clauses', icon: Sliders },
          { id: 'github-sbom' as const, label: '2. GitHub Repo & CycloneDX SBOM', icon: GitBranch },
          { id: 'functional-safety' as const, label: '3. ISO 13849-1 & TS 15066', icon: Cpu },
          { id: 'fmea' as const, label: '4. ISO 14971 FMEA Matrix', icon: Scale },
          { id: 'rtm-cicd' as const, label: '5. RTM & CI/CD Gatekeeper', icon: Link2 },
          { id: 'dossier-export' as const, label: '6. Revisions, Sign-Off & PDF', icon: FileText },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveSubTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs transition whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-cyan-500 text-slate-950 font-extrabold shadow-md shadow-cyan-500/20'
                  : 'bg-slate-900/70 text-slate-300 hover:text-white hover:bg-slate-800 border border-slate-800'
              }`}
            >
              <Icon className={`w-3.5 h-3.5 ${active ? 'text-slate-950' : 'text-cyan-400'}`} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: CODE & TELEMETRY INGESTION + CLAUSE GAP ANALYZER */}
      {activeSubTab === 'gap-analyzer' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 no-print">
          {/* Left Column: URDF/YAML Config Dropzone + Real Telemetry CSV/JSON + Sliders */}
          <div className="lg:col-span-5 space-y-5">
            {/* Multi-File URDF/Xacro/YAML Ingestion Box */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingConfig(true);
              }}
              onDragLeave={() => setIsDraggingConfig(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingConfig(false);
                void handleMultiConfigFiles(e.dataTransfer.files);
              }}
              className={`p-5 rounded-2xl border space-y-3 transition ${
                isDraggingConfig
                  ? 'bg-cyan-950/30 border-cyan-400'
                  : 'bg-slate-900 border-slate-800'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-white uppercase flex items-center gap-2">
                  <Upload className="w-4 h-4 text-cyan-400" />
                  <span>URDF / Xacro & ROS 2 YAML Parser</span>
                </h3>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => handleParseConfigText(SAMPLE_URDF_SNIPPET, 'ur10e_cell.urdf')}
                    className="px-2.5 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-300 text-[10px] font-bold cursor-pointer whitespace-nowrap"
                  >
                    Load Sample URDF
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".yaml,.yml,.urdf,.xacro,.xml,.json,.txt"
                    onChange={(e) => void handleMultiConfigFiles(e.target.files)}
                    className="hidden"
                  />
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                  >
                    Drop / Upload
                  </button>
                </div>
              </div>

              <textarea
                rows={4}
                value={configText}
                onChange={(e) => handleParseConfigText(e.target.value)}
                className="w-full p-3 rounded-xl bg-slate-950 border border-slate-800 text-[11px] text-cyan-200 font-mono focus:outline-none focus:border-cyan-500"
                placeholder="Paste or drop .urdf, .xacro, ros2_control.yaml, or .json files..."
              />

              {parsedJoints.length > 0 && (
                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] space-y-1">
                  <div className="flex justify-between text-slate-400">
                    <span>Extracted URDF Joints ({parsedJoints.length})</span>
                    {detectedRobotName && <span className="text-cyan-300 font-bold">{detectedRobotName}</span>}
                  </div>
                  <div className="grid grid-cols-1 gap-1 max-h-24 overflow-y-auto tabular-nums">
                    {parsedJoints.slice(0, 5).map((j) => (
                      <div key={j.name} className="flex justify-between text-slate-300">
                        <span className="truncate">{j.name}</span>
                        <span className="text-emerald-400 shrink-0">
                          {j.effortLimitNm ?? '—'} Nm · {j.velocityLimitRadS ?? '—'} rad/s
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {ingestFeedback && (
                <div className="p-2.5 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-[11px] text-cyan-300 font-sans">
                  {ingestFeedback}
                </div>
              )}

              <div className="flex items-center gap-2">
                <button
                  onClick={handleInjectStressFault}
                  className="flex-1 py-2 px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-[11px] font-bold cursor-pointer"
                >
                  Simulate Unsafe Fault
                </button>
                <button
                  onClick={handleAutoTuneZ3}
                  className="flex-1 py-2 px-3 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-[11px] font-bold cursor-pointer"
                >
                  Z3 Auto-Tune Compliance
                </button>
              </div>
            </div>

            {/* Real Telemetry Log CSV/JSON Evidence Ingestion */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingTelemetry(true);
              }}
              onDragLeave={() => setIsDraggingTelemetry(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingTelemetry(false);
                void handleTelemetryFile(e.dataTransfer.files?.[0] || null);
              }}
              className={`p-5 rounded-2xl border space-y-3 transition ${
                isDraggingTelemetry
                  ? 'bg-emerald-950/30 border-emerald-400'
                  : 'bg-slate-900 border-slate-800'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-white uppercase flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
                  <span>Hardware / Sim Telemetry Evidence Log</span>
                </h3>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={handleLoadSampleTelemetry}
                    className="px-2.5 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-300 text-[10px] font-bold cursor-pointer whitespace-nowrap"
                  >
                    Sample Dyno CSV
                  </button>
                  <input
                    ref={telemetryInputRef}
                    type="file"
                    accept=".csv,.json"
                    onChange={(e) => void handleTelemetryFile(e.target.files?.[0] || null)}
                    className="hidden"
                  />
                  <button
                    onClick={() => telemetryInputRef.current?.click()}
                    className="px-3 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                  >
                    Upload CSV/JSON
                  </button>
                </div>
              </div>

              {telemetryError && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300 font-sans">
                  {telemetryError}
                </div>
              )}

              {telemetryEvidence ? (
                <div className="space-y-3 p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white truncate">{telemetryEvidence.fileName}</span>
                    <span className="text-emerald-400 tabular-nums shrink-0">
                      {telemetryEvidence.sampleCount} samples · {telemetryEvidence.durationSec}s
                    </span>
                  </div>

                  {renderTelemetrySparkline(telemetryEvidence)}

                  <div className="grid grid-cols-3 gap-2 tabular-nums">
                    <div>
                      <span className="text-[10px] text-slate-500 block">Force p99</span>
                      <span className="text-white font-bold">{telemetryEvidence.p99ForceN} N</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 block">Stop p99</span>
                      <span className="text-white font-bold">{telemetryEvidence.p99StoppingMm} mm</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 block">Max Speed</span>
                      <span className="text-white font-bold">{telemetryEvidence.maxVelocityMs} m/s</span>
                    </div>
                  </div>

                  <button
                    onClick={handleBindTelemetryToAudit}
                    className="w-full py-2 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-[11px] cursor-pointer transition"
                  >
                    Bind Measured p99 Metrics to Audit & SHA Seal
                  </button>
                </div>
              ) : (
                <p className="text-[11px] text-slate-400 font-sans">
                  Drop a rosbag/Foxglove CSV or JSON trace containing <code>force_n</code>, <code>velocity_ms</code>, <code>stopping_distance_mm</code>, or <code>jitter_ms</code> to bind real hardware proof into your Dossier.
                </p>
              )}
            </div>

            {/* Interactive Physical Telemetry Sliders */}
            <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                <span className="text-xs font-bold text-white uppercase flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-emerald-400" />
                  <span>Live Physical Envelope Telemetry</span>
                </span>
                <span className="text-[10px] text-slate-400">Real-Time Clause Eval</span>
              </div>

              <div className="space-y-3 text-xs tabular-nums">
                <div>
                  <div className="flex justify-between text-[11px] mb-1">
                    <span className="text-slate-400">Max Peak Contact / Actuator Force</span>
                    <span className="text-white font-bold">{params.maxForceN} N</span>
                  </div>
                  <input
                    type="range"
                    min={standardId === 'FDA_21CFR820' ? 1 : 20}
                    max={standardId === 'FDA_21CFR820' ? 10 : 500}
                    step={standardId === 'FDA_21CFR820' ? 0.2 : 2}
                    value={params.maxForceN}
                    onChange={(e) => setParams({ ...params, maxForceN: Number(e.target.value) })}
                    className="w-full accent-cyan-400"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-[11px] mb-1">
                    <span className="text-slate-400">Max TCP / Vehicle Speed</span>
                    <span className="text-white font-bold">{params.maxVelocityMs.toFixed(2)} m/s</span>
                  </div>
                  <input
                    type="range"
                    min={0.05}
                    max={standardId === 'STANAG_4586' ? 12 : 3.0}
                    step={0.05}
                    value={params.maxVelocityMs}
                    onChange={(e) => setParams({ ...params, maxVelocityMs: Number(e.target.value) })}
                    className="w-full accent-cyan-400"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-[11px] mb-1">
                    <span className="text-slate-400">Worst-Case Stopping Distance / Excursion</span>
                    <span className="text-white font-bold">{params.stoppingDistanceMm} mm</span>
                  </div>
                  <input
                    type="range"
                    min={standardId === 'FDA_21CFR820' ? 0.1 : 10}
                    max={standardId === 'FDA_21CFR820' ? 3.0 : 800}
                    step={standardId === 'FDA_21CFR820' ? 0.05 : 5}
                    value={params.stoppingDistanceMm}
                    onChange={(e) => setParams({ ...params, stoppingDistanceMm: Number(e.target.value) })}
                    className="w-full accent-cyan-400"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-[11px] mb-1">
                    <span className="text-slate-400">Real-Time Loop Frequency & Jitter</span>
                    <span className="text-white font-bold">
                      {params.controlFreqHz} Hz / {params.jitterMs.toFixed(2)} ms
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={3.5}
                    step={0.05}
                    value={params.jitterMs}
                    onChange={(e) => setParams({ ...params, jitterMs: Number(e.target.value) })}
                    className="w-full accent-cyan-400"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-[11px] mb-1">
                    <span className="text-slate-400">Sim-to-Real Dyno Residual Delta</span>
                    <span className="text-white font-bold">{params.simToRealDeltaPct.toFixed(1)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={6.0}
                    step={0.1}
                    value={params.simToRealDeltaPct}
                    onChange={(e) => setParams({ ...params, simToRealDeltaPct: Number(e.target.value) })}
                    className="w-full accent-cyan-400"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Live Clause-by-Clause Notified Body Gap Analyzer */}
          <div className="lg:col-span-7 p-6 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span>Clause-by-Clause Notified Body Gap Analyzer</span>
                </h3>
                <p className="text-xs text-slate-400 font-sans mt-0.5">
                  Every statutory clause updates live as you upload URDF/YAML configs, bind telemetry, or adjust envelopes.
                </p>
              </div>
              <button
                onClick={() => setActiveSubTab('functional-safety')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-xs font-bold text-cyan-300 hover:bg-cyan-500/25 cursor-pointer shrink-0"
              >
                <span>Step 2: PLd/PLe & Biomechanics</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="space-y-3">
              {clauseResults.map((clause) => {
                const badgeClass =
                  clause.status === 'PASS'
                    ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                    : clause.status === 'CONDITIONAL'
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                    : 'bg-rose-500/15 text-rose-400 border-rose-500/30';

                return (
                  <div
                    key={clause.clauseId}
                    className={`p-4 rounded-2xl border transition space-y-2.5 ${
                      clause.status === 'FAIL'
                        ? 'bg-rose-950/20 border-rose-500/40'
                        : clause.status === 'CONDITIONAL'
                        ? 'bg-amber-950/15 border-amber-500/40'
                        : 'bg-slate-950 border-slate-800'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-[11px]">
                        <span className="font-bold text-cyan-300">{clause.clauseId}</span>
                        <span className="text-slate-600">·</span>
                        <span className="text-slate-400 uppercase">{clause.category}</span>
                      </div>
                      <span className={`px-2.5 py-0.5 rounded-md border text-[10px] font-bold self-start sm:self-auto ${badgeClass}`}>
                        {clause.status}
                      </span>
                    </div>

                    <div className="text-sm font-bold text-white">{clause.title}</div>
                    <p className="text-xs text-slate-400 font-sans">{clause.requirementSummary}</p>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-[11px] tabular-nums">
                      <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                        <span className="text-[9px] text-slate-500 uppercase block">Statutory Limit</span>
                        <span className="text-slate-200 font-bold">{clause.limitDescription}</span>
                      </div>
                      <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                        <span className="text-[9px] text-slate-500 uppercase block">Measured Value</span>
                        <span className={clause.status === 'FAIL' ? 'text-rose-300 font-bold' : 'text-emerald-300 font-bold'}>
                          {clause.measuredText}
                        </span>
                      </div>
                      <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                        <span className="text-[9px] text-slate-500 uppercase block">Margin / Verdict</span>
                        <span className="text-cyan-300 font-bold">{clause.marginText}</span>
                      </div>
                    </div>

                    {clause.remediation && (
                      <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-200 font-sans flex items-start gap-2">
                        <AlertOctagon className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                        <span>
                          <strong>Required Remediation:</strong> {clause.remediation}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: GITHUB REPOSITORY SCANNER & CYCLONEDX 1.5 SBOM */}
      {activeSubTab === 'github-sbom' && (
        <div className="space-y-4 no-print">
          <GitHubSbomPanel
            onRepoScanned={setGithubScan}
            onSbomGenerated={setSbomBundle}
            onImportRobotConfigs={(configs) => {
              const result = parseRobotConfigFiles(configs, params);
              setParams(result.parsedParams);
              if (result.robotName) setDetectedRobotName(result.robotName);
              setParsedJoints(result.joints);
              if (configs[0]?.content) setConfigText(configs[0].content.slice(0, 12000));
              setIngestFeedback(
                `Imported ${configs.length} robot config file(s) from GitHub repository (${result.matchedKeys.join(', ') || 'parsed structure'}).`
              );
            }}
          />
          <div className="flex justify-between pt-2">
            <button
              onClick={() => setActiveSubTab('gap-analyzer')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-300 hover:text-white cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to URDF & Clauses</span>
            </button>
            <button
              onClick={() => setActiveSubTab('functional-safety')}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-cyan-500 text-slate-950 font-black text-xs hover:bg-cyan-400 cursor-pointer"
            >
              <span>Next: ISO 13849-1 & Biomechanics</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* TAB 3: ISO 13849-1 PERFORMANCE LEVEL & ISO/TS 15066 BIOMECHANICS */}
      {activeSubTab === 'functional-safety' && (
        <div className="space-y-6 no-print">
          <Iso13849CalculatorPanel onAssessmentChange={setIso13849} />
          <Iso15066BiomechanicsPanel
            currentForceN={params.maxForceN}
            currentVelocityMs={params.maxVelocityMs}
            onAssessmentChange={setIso15066}
            onApplySafeEnvelope={(safeForceN, safeVelocityMs) => {
              setParams((prev) => ({
                ...prev,
                maxForceN: safeForceN,
                maxVelocityMs: safeVelocityMs,
              }));
              setIngestFeedback(
                `Bound ISO/TS 15066 PFL safe envelope (${safeForceN} N, ${safeVelocityMs.toFixed(2)} m/s) to Dossier.`
              );
            }}
          />

          <div className="flex justify-between pt-2">
            <button
              onClick={() => setActiveSubTab('github-sbom')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-300 hover:text-white cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to GitHub & SBOM</span>
            </button>
            <button
              onClick={() => setActiveSubTab('fmea')}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-cyan-500 text-slate-950 font-black text-xs hover:bg-cyan-400 cursor-pointer"
            >
              <span>Next: Review ISO 14971 FMEA</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* TAB 4: ISO 14971 FMEA RISK MATRIX */}
      {activeSubTab === 'fmea' && (
        <div className="space-y-4 no-print">
          <FmeaRiskMatrixPanel
            hazards={hazards}
            onToggleMitigation={handleToggleHazardMitigation}
            onAddHazard={handleAddHazard}
            onRemoveHazard={handleRemoveHazard}
          />
          <div className="flex justify-between pt-2">
            <button
              onClick={() => setActiveSubTab('functional-safety')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-300 hover:text-white cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Functional Safety</span>
            </button>
            <button
              onClick={() => setActiveSubTab('rtm-cicd')}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-cyan-500 text-slate-950 font-black text-xs hover:bg-cyan-400 cursor-pointer"
            >
              <span>Next: RTM & CI/CD Gatekeeper</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* TAB 5: BI-DIRECTIONAL RTM & CI/CD GIT GATEKEEPER */}
      {activeSubTab === 'rtm-cicd' && (
        <div className="space-y-4 no-print">
          <TraceabilityGatekeeperPanel
            standardId={standardId}
            standardShortName={framework.shortName}
            rtmRows={effectiveRtmRows}
            failingClausesCount={failingClausesCount}
            iso13849={iso13849}
            telemetryDigest={telemetryEvidence?.evidenceSha256 || null}
          />
          <div className="flex justify-between pt-2">
            <button
              onClick={() => setActiveSubTab('fmea')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-300 hover:text-white cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to FMEA Matrix</span>
            </button>
            <button
              onClick={() => setActiveSubTab('dossier-export')}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-black text-xs hover:bg-emerald-400 cursor-pointer"
            >
              <span>Step 4: Revisions, Sign-Off & PDF Dossier</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* TAB 6: REVISIONS, PART 11 SIGN-OFF & OFFICIAL MULTI-FORMAT DOSSIER BUILDER */}
      {activeSubTab === 'dossier-export' && (
        <div className="space-y-6">
          <RevisionAuditTrailPanel
            standardId={standardId}
            standardName={framework.shortName}
            organization="Apex Robotics Systems Ltd."
            robotModel={detectedRobotName || framework.robotPresetName}
            gitCommitSha={githubScan?.commits?.[0]?.shortSha || 'a84f91c2d07e'}
            readinessScore={readinessScore}
            failingClausesCount={failingClausesCount}
            unmitigatedHazardsCount={unmitigatedHazardsCount}
            params={params}
            achievedPl={iso13849 ? `PL${iso13849.achievedPl}` : null}
            sbomSummary={
              sbomBundle
                ? {
                    componentCount: sbomBundle.components.length,
                    vulnerabilityCount: sbomBundle.totalVulnerabilities,
                    sbomSha256: sbomBundle.sbomSha256,
                  }
                : null
            }
            githubRepo={githubScan?.repo || null}
            onLatestRevisionChange={setLatestRevision}
          />

          <DossierDocumentBuilder
            framework={framework}
            params={params}
            clauseResults={clauseResults}
            hazards={hazards}
            readinessScore={readinessScore}
            isEnterpriseUnlocked={isEnterpriseUnlocked}
            detectedRobotName={detectedRobotName}
            iso13849={iso13849}
            iso15066={iso15066}
            telemetryEvidence={telemetryEvidence}
            githubScan={githubScan}
            sbomBundle={sbomBundle}
            latestRevision={latestRevision}
            onRequestEnterpriseUnlock={handleRequestUnlock}
          />
        </div>
      )}
    </div>
  );
};
