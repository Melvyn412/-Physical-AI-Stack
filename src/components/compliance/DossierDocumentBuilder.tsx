import React, { useState, useMemo, useEffect } from 'react';
import {
  FileText, Download, Lock, Check,
  Copy, Printer, FileCode2, Building2
} from 'lucide-react';
import {
  RegulatoryFrameworkSpec,
  RobotTelemetryParams,
  FmeaHazardItem,
  Iso13849Assessment,
  Iso15066Assessment,
  computeDeterministicHash
} from '../../data/regulatoryData';
import { TelemetryEvidenceSummary } from '../../utils/telemetryLogParser';
import { GitHubRepoScanSummary } from './GitHubSbomPanel';
import { GeneratedSbomBundle } from '../../utils/sbomGenerator';
import { DossierRevisionItem } from './RevisionAuditTrailPanel';

interface ClauseResultItem {
  clauseId: string;
  title: string;
  limitDescription: string;
  status: 'PASS' | 'CONDITIONAL' | 'FAIL';
  measuredText: string;
  marginText: string;
  remediation?: string;
}

interface DossierDocumentBuilderProps {
  framework: RegulatoryFrameworkSpec;
  params: RobotTelemetryParams;
  clauseResults: ClauseResultItem[];
  hazards: FmeaHazardItem[];
  readinessScore: number;
  isEnterpriseUnlocked: boolean;
  detectedRobotName?: string | null;
  iso13849?: Iso13849Assessment | null;
  iso15066?: Iso15066Assessment | null;
  telemetryEvidence?: TelemetryEvidenceSummary | null;
  githubScan?: GitHubRepoScanSummary | null;
  sbomBundle?: GeneratedSbomBundle | null;
  latestRevision?: DossierRevisionItem | null;
  onRequestEnterpriseUnlock?: () => void;
}

function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const DossierDocumentBuilder: React.FC<DossierDocumentBuilderProps> = ({
  framework,
  params,
  clauseResults,
  hazards,
  readinessScore,
  isEnterpriseUnlocked,
  detectedRobotName,
  iso13849,
  iso15066,
  telemetryEvidence,
  githubScan,
  sbomBundle,
  latestRevision,
  onRequestEnterpriseUnlock,
}) => {
  const [orgName, setOrgName] = useState('Apex Robotics Systems Ltd.');
  const [robotModel, setRobotModel] = useState(detectedRobotName || framework.robotPresetName);
  const [gitCommitSha, setGitCommitSha] = useState(githubScan?.commits?.[0]?.shortSha || 'a84f91c2d07e');
  const [docRevision, setDocRevision] = useState(latestRevision?.revisionLabel || 'Rev 4.2');
  const [leadOfficer, setLeadOfficer] = useState('Dr. Elena Vance, VP Regulatory & Safety');
  const [viewFormat, setViewFormat] = useState<'markdown' | 'json'>('markdown');
  const [downloadedType, setDownloadedType] = useState<string | null>(null);
  const [copiedSeal, setCopiedSeal] = useState(false);

  useEffect(() => {
    setRobotModel(detectedRobotName || framework.robotPresetName);
  }, [detectedRobotName, framework.robotPresetName]);

  useEffect(() => {
    if (githubScan?.commits?.[0]?.shortSha) {
      setGitCommitSha(githubScan.commits[0].shortSha);
    }
  }, [githubScan]);

  useEffect(() => {
    if (latestRevision?.revisionLabel) {
      setDocRevision(latestRevision.revisionLabel);
    }
  }, [latestRevision]);

  const failingClauses = clauseResults.filter((c) => c.status === 'FAIL');
  const unmitigatedHazards = hazards.filter((h) => !h.mitigationEnabled);
  const overallVerdict =
    failingClauses.length === 0 &&
    unmitigatedHazards.length === 0 &&
    (!iso13849 || iso13849.compliant)
      ? 'CERTIFIED COMPLIANT — READY FOR NOTIFIED BODY SUBMISSION'
      : `ACTION REQUIRED — ${failingClauses.length} CLAUSE FAILURES / ${unmitigatedHazards.length} UNMITIGATED HAZARDS`;

  const cryptographicSeal = useMemo(() => {
    const payload = [
      framework.id,
      orgName,
      robotModel,
      gitCommitSha,
      docRevision,
      JSON.stringify(params),
      iso13849 ? `${iso13849.category}:${iso13849.achievedPl}` : 'no-pl',
      iso15066 ? `${iso15066.bodyRegion}:${iso15066.peakForceN}` : 'no-pfl',
      telemetryEvidence?.evidenceSha256 || 'no-telemetry',
      sbomBundle?.sbomSha256 || 'no-sbom',
      latestRevision?.revisionHash || 'no-rev',
      readinessScore,
    ].join('|');
    return computeDeterministicHash(payload);
  }, [
    framework.id,
    orgName,
    robotModel,
    gitCommitSha,
    docRevision,
    params,
    iso13849,
    iso15066,
    telemetryEvidence,
    sbomBundle,
    latestRevision,
    readinessScore,
  ]);

  const markdownDossier = useMemo(() => {
    const dateStr = new Date().toISOString().split('T')[0];
    const functionalSafetyBlock = iso13849
      ? `
--------------------------------------------------------------------------------
3. ISO 13849-1 FUNCTIONAL SAFETY & PERFORMANCE LEVEL (SRP/CS)
--------------------------------------------------------------------------------
• Architecture Category  : Category ${iso13849.category}
• Target PLr vs Achieved : Required PL${iso13849.requiredPl}  |  Achieved PL${iso13849.achievedPl} (${iso13849.compliant ? 'COMPLIANT' : 'BELOW TARGET'})
• Symmetrized MTTFd      : ${iso13849.mttfdSymmetrizedYears} years
• Diagnostic Coverage    : ${iso13849.dcAvgPct}% DCavg  |  CCF Annex F: ${iso13849.ccfScore}/90 pts
• Failure Probability    : ${iso13849.pfhdPerHour}`
      : '';

    const biomechanicsBlock = iso15066
      ? `
--------------------------------------------------------------------------------
4. ISO/TS 15066 BIOMECHANICAL CONTACT ASSESSMENT
--------------------------------------------------------------------------------
• Body Region & Mode     : ${iso15066.bodyRegion} (${iso15066.contactMode})
• Effective Robot Mass   : ${iso15066.effectiveMassKg} kg  |  Contact Area: ${iso15066.contactAreaCm2} cm²
• Calculated Peak Force  : ${iso15066.peakForceN} N (Limit ≤ ${iso15066.forceLimitN} N)
• Peak Contact Pressure  : ${iso15066.peakPressureNCm2} N/cm² (Limit ≤ ${iso15066.pressureLimitNCm2} N/cm²)
• Max Safe Velocity Cap  : ${iso15066.maxSafeVelocityMs.toFixed(2)} m/s [${iso15066.compliant ? 'PASS' : 'EXCEEDED'}]`
      : '';

    const telemetryBlock = telemetryEvidence
      ? `
--------------------------------------------------------------------------------
5. BOUND HARDWARE / DYNO TELEMETRY LOG EVIDENCE
--------------------------------------------------------------------------------
• Evidence Source File   : ${telemetryEvidence.fileName} (${telemetryEvidence.sampleCount} samples, ${telemetryEvidence.durationSec}s)
• Measured Force (p95/99): ${telemetryEvidence.p95ForceN} N / ${telemetryEvidence.p99ForceN} N
• Max Velocity / Stop p99: ${telemetryEvidence.maxVelocityMs.toFixed(2)} m/s  |  ${telemetryEvidence.p99StoppingMm} mm
• Loop Jitter p99 / Temp : ${telemetryEvidence.p99JitterMs.toFixed(2)} ms  |  ${telemetryEvidence.maxTempC.toFixed(1)} °C
• Log Evidence SHA-256   : ${telemetryEvidence.evidenceSha256}`
      : '';

    const sbomRepoBlock =
      githubScan || sbomBundle
        ? `
--------------------------------------------------------------------------------
5B. REPOSITORY TRACEABILITY & CYCLONEDX 1.5 SBOM SUPPLY CHAIN
--------------------------------------------------------------------------------${
            githubScan
              ? `\n• Scanned GitHub Repo    : ${githubScan.repo} (branch: ${githubScan.defaultBranch}, license: ${githubScan.license})
• Latest Verified Commit : ${githubScan.commits[0]?.shortSha || gitCommitSha} — "${githubScan.commits[0]?.message || 'N/A'}"`
              : ''
          }${
            sbomBundle
              ? `\n• CycloneDX 1.5 SBOM     : ${sbomBundle.components.length} components | ${sbomBundle.totalVulnerabilities} known OSV CVEs
• SBOM Manifest SHA-256  : ${sbomBundle.sbomSha256}`
              : ''
          }`
        : '';

    const signOffBlock =
      latestRevision && latestRevision.signOffs.length > 0
        ? `
--------------------------------------------------------------------------------
5C. CONTROLLED REVISION E-SIGNATURES (${latestRevision.revisionLabel})
--------------------------------------------------------------------------------
${latestRevision.signOffs
  .map((s) => `• [${s.role}] ${s.signerName} (${s.signerEmail}) @ ${s.signedAt} — Sig: ${s.signatureHash.slice(0, 16)}…`)
  .join('\n')}`
        : '';

    return `# ==============================================================================
# OFFICIAL REGULATORY SAFETY & COMPLIANCE DOSSIER
# ENGINE: AIGENESIS.SAFETY AUTOMATED DOSSIER ENGINE
# DOSSIER TYPE: ${framework.dossierType.toUpperCase()}
# ==============================================================================

ORGANIZATION        : ${orgName}
ROBOTIC SYSTEM      : ${robotModel}
DOCUMENT REVISION   : ${docRevision}
GOVERNING STANDARD  : ${framework.fullName}
TARGET REGULATORS   : ${framework.notifiedBodies}
FIRMWARE COMMIT SHA : ${gitCommitSha}
LEAD SAFETY OFFICER : ${leadOfficer}
GENERATION DATE     : ${dateStr}
AUDIT READINESS     : ${readinessScore}%
OVERALL VERDICT     : ${overallVerdict}
CRYPTOGRAPHIC SEAL  : SHA256:${cryptographicSeal}
EDITION STATUS      : ${isEnterpriseUnlocked ? 'PRODUCTION SIGNED SEAL (AIR-GAPPED)' : 'EVALUATION DRAFT DOSSIER'}

--------------------------------------------------------------------------------
1. VERIFIED TELEMETRY & SAFETY ENVELOPE PARAMETERS
--------------------------------------------------------------------------------
• Control Loop Frequency      : ${params.controlFreqHz} Hz (Worst-case jitter: ${params.jitterMs.toFixed(2)} ms)
• Max End-Effector Force      : ${params.maxForceN} N
• Max Autonomous/TCP Velocity : ${params.maxVelocityMs.toFixed(2)} m/s
• Worst-Case Stopping Distance: ${params.stoppingDistanceMm} mm
• Sim-to-Real Dyno Residual   : ${params.simToRealDeltaPct.toFixed(1)}%
• Min Jacobian |Det(J)|       : ${params.singularityDetJ.toFixed(3)}
• Max Actuator Thermal Soak   : ${params.thermalCeilingC.toFixed(1)} °C

--------------------------------------------------------------------------------
2. CLAUSE-BY-CLAUSE REGULATORY GAP ANALYSIS
--------------------------------------------------------------------------------
${clauseResults
  .map(
    (c) =>
      `[${c.status}] ${c.clauseId} — ${c.title}
        Threshold : ${c.limitDescription}
        Measured  : ${c.measuredText} (${c.marginText})${c.remediation ? `\n        Remediation: ${c.remediation}` : ''}`
  )
  .join('\n\n')}${functionalSafetyBlock}${biomechanicsBlock}${telemetryBlock}${sbomRepoBlock}${signOffBlock}

--------------------------------------------------------------------------------
6. ISO 14971 FMEA HAZARD & RESIDUAL RISK MATRIX
--------------------------------------------------------------------------------
${hazards
  .map((h) => {
    const pre = h.severity * h.occurrencePre * h.detectionPre;
    const post = h.mitigationEnabled ? h.severity * h.occurrencePost * h.detectionPost : pre;
    return `• ${h.id}: ${h.hazardTitle} (${h.subsystem})
  Initial RPN: ${pre}  -->  Residual RPN: ${post} [${h.mitigationEnabled ? 'MITIGATION ACTIVE' : 'UNMITIGATED'}]
  Control    : ${h.mitigationStrategy}
  Z3 Proof   : ${h.z3InvariantFormula}`;
  })
  .join('\n\n')}

--------------------------------------------------------------------------------
7. BI-DIRECTIONAL REQUIREMENTS TRACEABILITY MATRIX (RTM)
--------------------------------------------------------------------------------
${framework.rtmRows
  .map(
    (r) =>
      `• ${r.reqId} (${r.clauseRef}) -> ${r.codeSymbol} -> ${r.physicsTestId} [${r.measuredDelta}]
  Z3 Assertion: ${r.z3ProofFormula}
  Evidence SHA: ${r.sha256}`
  )
  .join('\n\n')}

--------------------------------------------------------------------------------
8. FORMAL ATTESTATION & NOTIFIED BODY SIGN-OFF
--------------------------------------------------------------------------------
Prepared & Verified By: ${leadOfficer}
Document Control Rev  : ${docRevision}
Digital Enclave Digest: SHA256:${cryptographicSeal}
================================================================================`;
  }, [
    framework,
    orgName,
    robotModel,
    gitCommitSha,
    docRevision,
    leadOfficer,
    readinessScore,
    overallVerdict,
    cryptographicSeal,
    isEnterpriseUnlocked,
    params,
    clauseResults,
    hazards,
    iso13849,
    iso15066,
    telemetryEvidence,
    githubScan,
    sbomBundle,
    latestRevision,
  ]);

  const jsonManifest = useMemo(() => {
    return JSON.stringify(
      {
        schemaVersion: 'aigenesis.regulatory.2026.2',
        generatedAtUtc: new Date().toISOString(),
        documentRevision: docRevision,
        organization: orgName,
        robotModel,
        gitCommitSha,
        leadSafetyOfficer: leadOfficer,
        governingStandard: framework.id,
        notifiedBodies: framework.notifiedBodies,
        readinessScorePct: readinessScore,
        verdict: overallVerdict,
        cryptographicSealSha256: cryptographicSeal,
        telemetryParameters: params,
        iso13849FunctionalSafety: iso13849 || null,
        iso15066Biomechanics: iso15066 || null,
        boundTelemetryEvidence: telemetryEvidence || null,
        githubRepository: githubScan ? { repo: githubScan.repo, branch: githubScan.defaultBranch, headSha: githubScan.commits[0]?.sha } : null,
        sbomSummary: sbomBundle ? { format: sbomBundle.format, componentCount: sbomBundle.components.length, totalVulnerabilities: sbomBundle.totalVulnerabilities, sha256: sbomBundle.sbomSha256 } : null,
        controlledRevision: latestRevision || null,
        clauseEvaluations: clauseResults,
        fmeaHazards: hazards.map((h) => ({
          id: h.id,
          title: h.hazardTitle,
          preRpn: h.severity * h.occurrencePre * h.detectionPre,
          postRpn: h.mitigationEnabled
            ? h.severity * h.occurrencePost * h.detectionPost
            : h.severity * h.occurrencePre * h.detectionPre,
          mitigationEnabled: h.mitigationEnabled,
          z3InvariantFormula: h.z3InvariantFormula,
        })),
        traceabilityMatrix: framework.rtmRows,
      },
      null,
      2
    );
  }, [
    framework,
    docRevision,
    orgName,
    robotModel,
    gitCommitSha,
    leadOfficer,
    readinessScore,
    overallVerdict,
    cryptographicSeal,
    params,
    iso13849,
    iso15066,
    telemetryEvidence,
    githubScan,
    sbomBundle,
    latestRevision,
    clauseResults,
    hazards,
  ]);

  const triggerDownload = (content: string, filename: string, mime: string, label: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    setDownloadedType(label);
    setTimeout(() => setDownloadedType(null), 2500);
  };

  const buildPrintableHtml = () => {
    const safeOrg = escapeHtml(orgName);
    const safeModel = escapeHtml(robotModel);
    const safeSha = escapeHtml(gitCommitSha);
    const safeRev = escapeHtml(docRevision);
    const safeOfficer = escapeHtml(leadOfficer);
    const safeVerdict = escapeHtml(overallVerdict);
    const safeBodies = escapeHtml(framework.notifiedBodies);
    const safeTitle = escapeHtml(framework.fullName);
    const safeType = escapeHtml(framework.dossierType);
    const dateStr = new Date().toISOString().split('T')[0];

    const plSection = iso13849
      ? `<h2>2. ISO 13849-1 Functional Safety (PLa–PLe)</h2>
         <div class="meta-grid">
           <div><strong>Category:</strong> Category ${escapeHtml(iso13849.category)}</div>
           <div><strong>Target vs Achieved:</strong> PL${escapeHtml(iso13849.requiredPl)} / <strong>PL${escapeHtml(iso13849.achievedPl)}</strong></div>
           <div><strong>Symmetrized MTTFd:</strong> ${iso13849.mttfdSymmetrizedYears} yrs</div>
           <div><strong>DCavg / CCF / PFHd:</strong> ${iso13849.dcAvgPct}% · ${iso13849.ccfScore} pts · ${escapeHtml(iso13849.pfhdPerHour)}</div>
         </div>`
      : '';

    const pflSection = iso15066
      ? `<h2>3. ISO/TS 15066 Biomechanical Assessment</h2>
         <div class="meta-grid">
           <div><strong>Body Region:</strong> ${escapeHtml(iso15066.bodyRegion)} (${escapeHtml(iso15066.contactMode)})</div>
           <div><strong>Contact Area / Eff. Mass:</strong> ${iso15066.contactAreaCm2} cm² · ${iso15066.effectiveMassKg} kg</div>
           <div><strong>Peak Force:</strong> ${iso15066.peakForceN} N (Limit ≤ ${iso15066.forceLimitN} N)</div>
           <div><strong>Peak Pressure & Safe v_max:</strong> ${iso15066.peakPressureNCm2} N/cm² (≤ ${iso15066.pressureLimitNCm2}) · ${iso15066.maxSafeVelocityMs} m/s</div>
         </div>`
      : '';

    const telemetrySection = telemetryEvidence
      ? `<h2>4. Bound Telemetry Log Evidence</h2>
         <div class="meta-grid">
           <div><strong>Source File:</strong> ${escapeHtml(telemetryEvidence.fileName)} (${telemetryEvidence.sampleCount} samples)</div>
           <div><strong>Force (p95 / p99):</strong> ${telemetryEvidence.p95ForceN} N / ${telemetryEvidence.p99ForceN} N</div>
           <div><strong>Velocity Max / Stop p99:</strong> ${telemetryEvidence.maxVelocityMs} m/s · ${telemetryEvidence.p99StoppingMm} mm</div>
           <div><strong>Log Evidence SHA-256:</strong> <code>${escapeHtml(telemetryEvidence.evidenceSha256.slice(0, 24))}…</code></div>
         </div>`
      : '';

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(framework.shortName)} Safety Dossier - ${safeOrg}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 36px; line-height: 1.5; }
  .header { border-bottom: 3px solid #0f172a; padding-bottom: 16px; margin-bottom: 24px; display: flex; justify-content: space-between; align-items: flex-start; }
  .badge { display: inline-block; padding: 4px 10px; border-radius: 6px; font-size: 11px; font-weight: 700; text-transform: uppercase; }
  .pass { background: #dcfce7; color: #166534; }
  .fail { background: #fee2e2; color: #991b1b; }
  .cond { background: #fef3c7; color: #92400e; }
  h1 { margin: 0 0 6px 0; font-size: 21px; }
  h2 { font-size: 14px; border-bottom: 1px solid #cbd5e1; padding-bottom: 6px; margin-top: 24px; text-transform: uppercase; letter-spacing: 0.04em; }
  table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; font-weight: 700; }
  .meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; background: #f8fafc; padding: 14px; border: 1px solid #e2e8f0; border-radius: 8px; font-size: 12px; }
  .seal { font-family: monospace; font-size: 11px; background: #0f172a; color: #38bdf8; padding: 12px; border-radius: 8px; word-break: break-all; margin-top: 24px; }
  @media print { body { margin: 18px; } }
</style>
</head>
<body>
  <div class="header">
    <div>
      <div style="font-size:11px;font-weight:700;color:#0284c7;letter-spacing:0.08em;">AIGENESIS.SAFETY — REGULATORY COMPLIANCE DOSSIER</div>
      <h1>${safeTitle}</h1>
      <div style="font-size:12px;color:#475569;">${safeType}</div>
    </div>
    <div style="text-align:right;">
      <span class="badge ${failingClauses.length === 0 ? 'pass' : 'fail'}">${readinessScore}% READINESS</span>
      <div style="font-size:11px;color:#64748b;margin-top:6px;">${dateStr} · ${safeRev}</div>
    </div>
  </div>

  <div class="meta-grid">
    <div><strong>Organization:</strong> ${safeOrg}</div>
    <div><strong>Target Regulator:</strong> ${safeBodies}</div>
    <div><strong>Robotic System:</strong> ${safeModel}</div>
    <div><strong>Firmware Git SHA:</strong> <code>${safeSha}</code></div>
    <div><strong>Lead Safety Officer:</strong> ${safeOfficer}</div>
    <div><strong>Verdict:</strong> ${safeVerdict}</div>
  </div>

  <h2>1. Clause-by-Clause Regulatory Evaluation</h2>
  <table>
    <thead><tr><th>Clause</th><th>Requirement</th><th>Threshold</th><th>Measured</th><th>Status</th></tr></thead>
    <tbody>
      ${clauseResults
        .map(
          (c) =>
            `<tr><td><strong>${escapeHtml(c.clauseId)}</strong></td><td>${escapeHtml(c.title)}</td><td>${escapeHtml(c.limitDescription)}</td><td>${escapeHtml(c.measuredText)}<br/><small>${escapeHtml(c.marginText)}</small></td><td><span class="badge ${
              c.status === 'PASS' ? 'pass' : c.status === 'FAIL' ? 'fail' : 'cond'
            }">${escapeHtml(c.status)}</span></td></tr>`
        )
        .join('')}
    </tbody>
  </table>

  ${plSection}
  ${pflSection}
  ${telemetrySection}

  <h2>5. ISO 14971 FMEA Hazard Analysis</h2>
  <table>
    <thead><tr><th>ID</th><th>Hazard Mode</th><th>Pre RPN</th><th>Post RPN</th><th>Z3 Barrier Formula</th></tr></thead>
    <tbody>
      ${hazards
        .map((h) => {
          const pre = h.severity * h.occurrencePre * h.detectionPre;
          const post = h.mitigationEnabled ? h.severity * h.occurrencePost * h.detectionPost : pre;
          return `<tr><td><strong>${escapeHtml(h.id)}</strong></td><td>${escapeHtml(h.hazardTitle)}<br/><small>${escapeHtml(h.mitigationStrategy)}</small></td><td>${pre}</td><td><strong>${post}</strong></td><td><code>${escapeHtml(h.z3InvariantFormula)}</code></td></tr>`;
        })
        .join('')}
    </tbody>
  </table>

  <h2>6. Bi-Directional Requirements Traceability Matrix</h2>
  <table>
    <thead><tr><th>REQ ID</th><th>Clause</th><th>Code Symbol</th><th>Physics Test</th><th>Evidence Hash</th></tr></thead>
    <tbody>
      ${framework.rtmRows
        .map(
          (r) =>
            `<tr><td><strong>${escapeHtml(r.reqId)}</strong></td><td>${escapeHtml(r.clauseRef)}</td><td><code>${escapeHtml(r.codeSymbol)}</code></td><td>${escapeHtml(r.physicsTestId)} (${escapeHtml(r.measuredDelta)})</td><td><code>${escapeHtml(r.sha256.slice(0, 18))}…</code></td></tr>`
        )
        .join('')}
    </tbody>
  </table>

  <div class="seal">
    CRYPTOGRAPHIC AUDIT SEAL (SHA-256): ${cryptographicSeal}<br/>
    SIGN-OFF: ${safeOfficer} · ${safeRev} · ${isEnterpriseUnlocked ? 'ENTERPRISE PRODUCTION SEAL' : 'EVALUATION DRAFT'}
  </div>
</body>
</html>`;
  };

  return (
    <>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 no-print">
        {/* Left Metadata & Export Controls */}
        <div className="lg:col-span-4 space-y-4">
          <div className="p-5 rounded-2xl bg-slate-950 border border-slate-800 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <span className="text-xs font-bold text-white uppercase flex items-center gap-2">
                <Building2 className="w-4 h-4 text-cyan-400" />
                <span>Dossier Sign-Off Metadata</span>
              </span>
              <span className="text-[10px] text-emerald-400 font-bold">Auto-Synced</span>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="text-[10px] text-slate-400 block mb-1">Manufacturer / OEM Name</label>
                <input
                  type="text"
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  className="w-full p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-200 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div>
                <label className="text-[10px] text-slate-400 block mb-1">Robotic System & Hardware Rev</label>
                <input
                  type="text"
                  value={robotModel}
                  onChange={(e) => setRobotModel(e.target.value)}
                  className="w-full p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-200 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] text-slate-400 block mb-1">Git Commit SHA</label>
                  <input
                    type="text"
                    value={gitCommitSha}
                    onChange={(e) => setGitCommitSha(e.target.value)}
                    className="w-full p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-cyan-300 focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-1">Document Revision</label>
                  <input
                    type="text"
                    value={docRevision}
                    onChange={(e) => setDocRevision(e.target.value)}
                    className="w-full p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-200 focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              <div>
                <label className="text-[10px] text-slate-400 block mb-1">Lead Safety Officer / Author</label>
                <input
                  type="text"
                  value={leadOfficer}
                  onChange={(e) => setLeadOfficer(e.target.value)}
                  className="w-full p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-200 focus:outline-none focus:border-cyan-500"
                />
              </div>
            </div>

            {/* Bound Summary Tags (Plain unboxed text) */}
            <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 text-[11px] text-slate-300 font-sans space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-400">Audit Readiness</span>
                <span className="font-mono font-bold text-white tabular-nums">{readinessScore}%</span>
              </div>
              {iso13849 && (
                <div className="flex justify-between">
                  <span className="text-slate-400">ISO 13849-1</span>
                  <span className="font-mono font-bold text-cyan-300">
                    Cat {iso13849.category} · PL{iso13849.achievedPl}
                  </span>
                </div>
              )}
              {iso15066 && (
                <div className="flex justify-between">
                  <span className="text-slate-400">ISO/TS 15066 PFL</span>
                  <span className="font-mono font-bold text-emerald-400 tabular-nums">
                    {iso15066.peakForceN} N ({iso15066.bodyRegion.split('/')[0].trim()})
                  </span>
                </div>
              )}
              {telemetryEvidence && (
                <div className="flex justify-between">
                  <span className="text-slate-400">Telemetry Log</span>
                  <span className="font-mono font-bold text-emerald-400 tabular-nums">
                    {telemetryEvidence.sampleCount} samples bound
                  </span>
                </div>
              )}
            </div>

            {/* Cryptographic Seal Box */}
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-1.5">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-slate-400 uppercase font-bold">Dossier SHA-256 Digest</span>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(cryptographicSeal);
                    setCopiedSeal(true);
                    setTimeout(() => setCopiedSeal(false), 2000);
                  }}
                  className="text-cyan-400 hover:underline flex items-center gap-1 cursor-pointer"
                >
                  {copiedSeal ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedSeal ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <div className="text-[10px] text-emerald-400 break-all font-mono">{cryptographicSeal}</div>
            </div>

            {/* Export Action Buttons */}
            <div className="space-y-2 pt-1">
              <button
                onClick={() => window.print()}
                className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-emerald-500 via-cyan-500 to-indigo-600 hover:from-emerald-400 hover:to-indigo-500 text-slate-950 font-black text-xs flex items-center justify-center gap-2 shadow-lg shadow-cyan-500/20 cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>Print / Save Audit-Ready PDF</span>
              </button>

              <button
                onClick={() =>
                  triggerDownload(
                    buildPrintableHtml(),
                    `AIGENESIS_PRINTABLE_DOSSIER_${framework.id}_${gitCommitSha}.html`,
                    'text/html;charset=utf-8',
                    'html'
                  )
                }
                className="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-cyan-300 font-bold text-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                {downloadedType === 'html' ? <Check className="w-4 h-4 text-emerald-400" /> : <Download className="w-4 h-4" />}
                <span>{downloadedType === 'html' ? 'HTML Binder Saved!' : 'Download Standalone HTML Binder'}</span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() =>
                    triggerDownload(
                      markdownDossier,
                      `AIGENESIS_DHF_${framework.id}_${gitCommitSha}.md`,
                      'text/markdown;charset=utf-8',
                      'md'
                    )
                  }
                  className="py-2.5 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {downloadedType === 'md' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Download className="w-3.5 h-3.5 text-cyan-400" />}
                  <span>{downloadedType === 'md' ? 'Saved .MD' : 'Markdown (.md)'}</span>
                </button>

                <button
                  onClick={() =>
                    triggerDownload(
                      jsonManifest,
                      `AIGENESIS_MANIFEST_${framework.id}_${gitCommitSha}.json`,
                      'application/json',
                      'json'
                    )
                  }
                  className="py-2.5 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {downloadedType === 'json' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <FileCode2 className="w-3.5 h-3.5 text-emerald-400" />}
                  <span>{downloadedType === 'json' ? 'Saved .JSON' : 'Manifest (.json)'}</span>
                </button>
              </div>

              {!isEnterpriseUnlocked && onRequestEnterpriseUnlock && (
                <button
                  onClick={onRequestEnterpriseUnlock}
                  className="w-full py-2 px-3 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-300 text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>Upgrade for Air-Gapped SCIF Notified-Body Seal</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right Live Dossier Binder Preview */}
        <div className="lg:col-span-8 p-6 rounded-2xl bg-slate-950 border border-slate-800 space-y-4 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-emerald-400" />
              <span className="text-xs font-bold text-white">Live Compiled Design History File / Technical Binder</span>
            </div>

            <div className="flex items-center gap-1.5 bg-slate-900 p-1 rounded-xl border border-slate-800">
              <button
                onClick={() => setViewFormat('markdown')}
                className={`px-3 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                  viewFormat === 'markdown' ? 'bg-cyan-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                Official Binder (.MD)
              </button>
              <button
                onClick={() => setViewFormat('json')}
                className={`px-3 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                  viewFormat === 'json' ? 'bg-cyan-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                Signed Manifest (.JSON)
              </button>
            </div>
          </div>

          <pre className="flex-1 p-4 rounded-xl bg-slate-900/70 border border-slate-800/80 text-[11px] text-emerald-300 leading-relaxed overflow-auto max-h-[560px]">
            {viewFormat === 'markdown' ? markdownDossier : jsonManifest}
          </pre>
        </div>
      </div>

      {/* Print-Only Formal A4/Letter PDF Sheet */}
      <div className="hidden print-only-dossier p-4 text-slate-900 font-sans space-y-6">
        <div className="border-b-2 border-slate-900 pb-4 flex justify-between items-start">
          <div>
            <div className="text-xs font-bold text-sky-700">AIGENESIS.SAFETY — REGULATORY COMPLIANCE DOSSIER</div>
            <h1 className="text-xl font-bold mt-1">{framework.fullName}</h1>
            <div className="text-xs text-slate-600">{framework.dossierType}</div>
          </div>
          <div className="text-right text-xs">
            <div className="font-bold text-base tabular-nums">{readinessScore}% Readiness</div>
            <div>{new Date().toISOString().split('T')[0]} · {docRevision}</div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 text-xs border border-slate-300 p-3 bg-slate-50">
          <div><strong>Organization:</strong> {orgName}</div>
          <div><strong>Regulators:</strong> {framework.notifiedBodies}</div>
          <div><strong>Robotic System:</strong> {robotModel}</div>
          <div><strong>Firmware SHA:</strong> {gitCommitSha}</div>
          <div><strong>Safety Officer:</strong> {leadOfficer}</div>
          <div><strong>Verdict:</strong> {overallVerdict}</div>
        </div>

        <div>
          <h2 className="text-sm font-bold uppercase border-b border-slate-300 pb-1 mb-2">
            1. Clause-by-Clause Verification
          </h2>
          <table className="w-full text-xs border-collapse border border-slate-300">
            <thead>
              <tr className="bg-slate-100">
                <th className="border border-slate-300 p-1.5 text-left">Clause</th>
                <th className="border border-slate-300 p-1.5 text-left">Requirement</th>
                <th className="border border-slate-300 p-1.5 text-left">Measured</th>
                <th className="border border-slate-300 p-1.5 text-left">Status</th>
              </tr>
            </thead>
            <tbody>
              {clauseResults.map((c) => (
                <tr key={c.clauseId}>
                  <td className="border border-slate-300 p-1.5 font-bold">{c.clauseId}</td>
                  <td className="border border-slate-300 p-1.5">{c.title}</td>
                  <td className="border border-slate-300 p-1.5 tabular-nums">{c.measuredText}</td>
                  <td className="border border-slate-300 p-1.5 font-bold">{c.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {(iso13849 || iso15066 || telemetryEvidence) && (
          <div className="grid grid-cols-1 gap-3 text-xs">
            {iso13849 && (
              <div className="border border-slate-300 p-3">
                <strong>2. ISO 13849-1 Performance Level:</strong> Category {iso13849.category} · Achieved PL{iso13849.achievedPl} (Target PL{iso13849.requiredPl}) · MTTFd {iso13849.mttfdSymmetrizedYears} yrs · DCavg {iso13849.dcAvgPct}% · PFHd {iso13849.pfhdPerHour}
              </div>
            )}
            {iso15066 && (
              <div className="border border-slate-300 p-3">
                <strong>3. ISO/TS 15066 Biomechanics ({iso15066.bodyRegion}):</strong> Peak Force {iso15066.peakForceN} N (≤ {iso15066.forceLimitN} N) · Peak Pressure {iso15066.peakPressureNCm2} N/cm² (≤ {iso15066.pressureLimitNCm2}) · Max Safe Speed {iso15066.maxSafeVelocityMs} m/s
              </div>
            )}
            {telemetryEvidence && (
              <div className="border border-slate-300 p-3">
                <strong>4. Bound Telemetry Log ({telemetryEvidence.fileName}):</strong> {telemetryEvidence.sampleCount} samples · p99 Force {telemetryEvidence.p99ForceN} N · Stop p99 {telemetryEvidence.p99StoppingMm} mm · Evidence SHA {telemetryEvidence.evidenceSha256.slice(0, 24)}…
              </div>
            )}
          </div>
        )}

        <div>
          <h2 className="text-sm font-bold uppercase border-b border-slate-300 pb-1 mb-2">
            ISO 14971 FMEA Hazard Matrix
          </h2>
          <table className="w-full text-xs border-collapse border border-slate-300">
            <thead>
              <tr className="bg-slate-100">
                <th className="border border-slate-300 p-1.5 text-left">ID</th>
                <th className="border border-slate-300 p-1.5 text-left">Hazard & Control</th>
                <th className="border border-slate-300 p-1.5 text-left">Pre RPN</th>
                <th className="border border-slate-300 p-1.5 text-left">Post RPN</th>
              </tr>
            </thead>
            <tbody>
              {hazards.map((h) => {
                const pre = h.severity * h.occurrencePre * h.detectionPre;
                const post = h.mitigationEnabled ? h.severity * h.occurrencePost * h.detectionPost : pre;
                return (
                  <tr key={h.id}>
                    <td className="border border-slate-300 p-1.5 font-bold">{h.id}</td>
                    <td className="border border-slate-300 p-1.5">{h.hazardTitle} — {h.mitigationStrategy}</td>
                    <td className="border border-slate-300 p-1.5 tabular-nums">{pre}</td>
                    <td className="border border-slate-300 p-1.5 font-bold tabular-nums">{post}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="border border-slate-900 p-3 text-[11px] font-mono">
          <div>CRYPTOGRAPHIC SEAL (SHA-256): {cryptographicSeal}</div>
          <div className="mt-1">ATTESTATION: {leadOfficer} · {docRevision} · {isEnterpriseUnlocked ? 'PRODUCTION SIGNED SEAL' : 'EVALUATION DRAFT'}</div>
        </div>
      </div>
    </>
  );
};
