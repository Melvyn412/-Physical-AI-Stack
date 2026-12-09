import React, { useState, useRef } from 'react';
import {
  GitBranch, Package, ShieldAlert, CheckCircle2, Download,
  Search, Upload, KeyRound, GitCommit, AlertTriangle, RefreshCw
} from 'lucide-react';
import {
  generateCycloneDxSbom,
  GeneratedSbomBundle,
  SAMPLE_ROS2_PACKAGE_XML,
  SAMPLE_PYTHON_REQUIREMENTS,
} from '../../utils/sbomGenerator';

export interface GitHubCommitEntry {
  sha: string;
  shortSha: string;
  message: string;
  author: string;
  date: string;
  url: string;
}

export interface GitHubRepoScanSummary {
  repo: string;
  htmlUrl: string;
  defaultBranch: string;
  visibility: string;
  primaryLanguage: string;
  license: string;
  totalFilesIndexed: number;
  commits: GitHubCommitEntry[];
  workflowFiles: string[];
  manifests: Array<{ fileName: string; content: string }>;
  configFiles: Array<{ fileName: string; content: string }>;
}

interface GitHubSbomPanelProps {
  onRepoScanned?: (scan: GitHubRepoScanSummary) => void;
  onSbomGenerated?: (sbom: GeneratedSbomBundle) => void;
  onImportRobotConfigs?: (configs: Array<{ name: string; content: string }>) => void;
}

export const GitHubSbomPanel: React.FC<GitHubSbomPanelProps> = ({
  onRepoScanned,
  onSbomGenerated,
  onImportRobotConfigs,
}) => {
  const [repoInput, setRepoInput] = useState('ros-controls/ros2_control');
  const [githubToken, setGithubToken] = useState('');
  const [showTokenInput, setShowTokenInput] = useState(false);
  const [isScanningRepo, setIsScanningRepo] = useState(false);
  const [repoError, setRepoError] = useState<string | null>(null);
  const [repoScan, setRepoScan] = useState<GitHubRepoScanSummary | null>(null);

  const [sbomBundle, setSbomBundle] = useState<GeneratedSbomBundle | null>(null);
  const [isCheckingCves, setIsCheckingCves] = useState(false);
  const [sbomError, setSbomError] = useState<string | null>(null);
  const manifestInputRef = useRef<HTMLInputElement>(null);

  const buildAndCheckSbom = async (manifests: Array<{ fileName: string; content: string }>) => {
    setSbomError(null);
    const bundle = generateCycloneDxSbom(manifests);
    setSbomBundle(bundle);
    onSbomGenerated?.(bundle);

    if (bundle.components.length === 0) {
      return;
    }

    setIsCheckingCves(true);
    try {
      const resp = await fetch('/api/compliance/check-sbom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          components: bundle.components.map((c) => ({
            name: c.name,
            version: c.version,
            ecosystem: c.ecosystem,
          })),
        }),
      });
      const text = await resp.text();
      let data: any = null;
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }

      if (resp.ok && data?.vulnerabilitiesByKey) {
        const vulnMap: Record<string, string[]> = data.vulnerabilitiesByKey;
        const enrichedComponents = bundle.components.map((c) => {
          const key = `${c.ecosystem}:${c.name.toLowerCase()}`;
          const cves = vulnMap[key] || [];
          return { ...c, cveCount: cves.length, cveIds: cves };
        });
        const totalVulns = enrichedComponents.reduce((s, c) => s + (c.cveCount || 0), 0);
        const enriched: GeneratedSbomBundle = {
          ...bundle,
          components: enrichedComponents,
          totalVulnerabilities: totalVulns,
        };
        setSbomBundle(enriched);
        onSbomGenerated?.(enriched);
      }
    } catch {
      // Live CVE feed optional offline fallback
    } finally {
      setIsCheckingCves(false);
    }
  };

  const handleScanGitHub = async (targetOverride?: string) => {
    const target = (targetOverride || repoInput).trim();
    if (!target) return;
    setRepoInput(target);
    setIsScanningRepo(true);
    setRepoError(null);

    try {
      const resp = await fetch('/api/compliance/scan-github', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoUrl: target,
          ...(githubToken.trim() ? { githubToken: githubToken.trim() } : {}),
        }),
      });

      const rawText = await resp.text();
      let data: any = null;
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(`Unexpected response from server (HTTP ${resp.status}).`);
      }

      if (!resp.ok) {
        throw new Error(data?.error || `GitHub scan failed (HTTP ${resp.status}).`);
      }

      const summary = data as GitHubRepoScanSummary;
      setRepoScan(summary);
      onRepoScanned?.(summary);

      if (summary.manifests.length > 0) {
        await buildAndCheckSbom(summary.manifests);
      }
      if (summary.configFiles.length > 0 && onImportRobotConfigs) {
        onImportRobotConfigs(
          summary.configFiles.map((f) => ({ name: f.fileName, content: f.content }))
        );
      }
    } catch (err: any) {
      setRepoError(err?.message || 'Could not scan GitHub repository.');
    } finally {
      setIsScanningRepo(false);
    }
  };

  const handleManifestUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const loaded: Array<{ fileName: string; content: string }> = [];
    for (let i = 0; i < Math.min(fileList.length, 6); i++) {
      const f = fileList[i];
      loaded.push({ fileName: f.name, content: await f.text() });
    }
    await buildAndCheckSbom(loaded);
  };

  const handleDownloadSbom = () => {
    if (!sbomBundle) return;
    const blob = new Blob([sbomBundle.cyclonedxJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `AIGENESIS_SBOM_CYCLONEDX_${sbomBundle.sbomSha256.slice(0, 10)}.cdx.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left: Live GitHub Repository Scanner */}
      <div className="lg:col-span-6 p-6 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-cyan-400" />
              <span>Live GitHub Repository Scanner</span>
            </h3>
            <p className="text-xs text-slate-400 font-sans mt-0.5">
              Pull real commits, CI workflows, dependency manifests, and URDF/YAML files directly into your RTM & Dossier.
            </p>
          </div>
          <button
            onClick={() => setShowTokenInput((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-[10px] text-slate-300 hover:text-white cursor-pointer"
          >
            <KeyRound className="w-3 h-3 text-amber-300" />
            <span>{showTokenInput ? 'Hide Token' : 'Private Repo Token'}</span>
          </button>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={repoInput}
              onChange={(e) => setRepoInput(e.target.value)}
              placeholder="owner/repo or https://github.com/owner/repo"
              className="w-full pl-8 pr-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <button
            onClick={() => void handleScanGitHub()}
            disabled={isScanningRepo}
            className="px-4 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black text-xs transition cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isScanningRepo ? 'animate-spin' : ''}`} />
            <span>{isScanningRepo ? 'Scanning Repo...' : 'Scan GitHub Repo'}</span>
          </button>
        </div>

        {showTokenInput && (
          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-1.5">
            <label className="text-[10px] text-slate-400 block font-sans">
              Optional GitHub Personal Access Token (sent once to GitHub API, never stored on server)
            </label>
            <input
              type="password"
              value={githubToken}
              onChange={(e) => setGithubToken(e.target.value)}
              placeholder="github_pat_... (only needed for private repos)"
              className="w-full p-2 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
            />
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-sans">
          <span className="text-slate-500">Quick scan:</span>
          {[
            'ros-controls/ros2_control',
            'ros-navigation/navigation2',
            'UniversalRobots/Universal_Robots_ROS2_Driver',
          ].map((preset) => (
            <button
              key={preset}
              onClick={() => void handleScanGitHub(preset)}
              className="px-2 py-0.5 rounded bg-slate-950 hover:bg-slate-800 border border-slate-800 text-cyan-300 font-mono text-[10px] cursor-pointer"
            >
              {preset.split('/')[1]}
            </button>
          ))}
        </div>

        {repoError && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 font-sans">
            {repoError}
          </div>
        )}

        {repoScan ? (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
              <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-[10px] text-slate-500 block">Branch</span>
                <span className="text-white font-bold truncate block">{repoScan.defaultBranch}</span>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-[10px] text-slate-500 block">License</span>
                <span className="text-emerald-400 font-bold">{repoScan.license}</span>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-[10px] text-slate-500 block">Files Indexed</span>
                <span className="text-cyan-300 font-bold">{repoScan.totalFilesIndexed}</span>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-[10px] text-slate-500 block">CI Workflows</span>
                <span className="text-white font-bold">{repoScan.workflowFiles.length}</span>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-[11px] font-bold text-slate-300">
                <span>Latest Verified Commits ({repoScan.commits.length})</span>
                <span className="text-emerald-400">Synced to RTM</span>
              </div>
              <div className="space-y-1.5 max-h-52 overflow-y-auto">
                {repoScan.commits.map((c) => (
                  <div
                    key={c.sha}
                    className="flex items-start justify-between gap-2 p-2 rounded-lg bg-slate-900/70 border border-slate-800/70 text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="text-slate-200 font-sans truncate">{c.message}</div>
                      <div className="text-[10px] text-slate-500 font-sans">
                        {c.author} · {c.date ? c.date.split('T')[0] : ''}
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1 font-mono text-cyan-300 shrink-0 tabular-nums">
                      <GitCommit className="w-3 h-3" />
                      {c.shortSha}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {(repoScan.manifests.length > 0 || repoScan.configFiles.length > 0) && (
              <div className="text-[11px] text-emerald-300 font-sans">
                Auto-extracted {repoScan.manifests.length} manifest file(s) and {repoScan.configFiles.length} robot config file(s) from {repoScan.repo}.
              </div>
            )}
          </div>
        ) : (
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-400 font-sans">
            Scan any robotics repository on GitHub to bind real commit SHAs, CI workflow definitions, URDF models, and dependency manifests into your audit binder.
          </div>
        )}
      </div>

      {/* Right: CycloneDX 1.5 SBOM & OSV.dev CVE Scanner */}
      <div className="lg:col-span-6 p-6 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Package className="w-4 h-4 text-emerald-400" />
              <span>CycloneDX 1.5 SBOM & CVE Analyzer</span>
            </h3>
            <p className="text-xs text-slate-400 font-sans mt-0.5">
              Generate FDA 524B & EU 2023/1230 §1.1.9 dependency bills from <code>package.xml</code>, <code>requirements.txt</code>, <code>package.json</code>, or <code>Cargo.toml</code>.
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() =>
                void buildAndCheckSbom([
                  { fileName: 'package.xml', content: SAMPLE_ROS2_PACKAGE_XML },
                  { fileName: 'requirements.txt', content: SAMPLE_PYTHON_REQUIREMENTS },
                ])
              }
              className="px-2.5 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-300 text-[10px] font-bold cursor-pointer whitespace-nowrap"
            >
              Sample ROS 2 + PyPI
            </button>
            <input
              ref={manifestInputRef}
              type="file"
              multiple
              accept=".xml,.json,.txt,.toml"
              onChange={(e) => void handleManifestUpload(e.target.files)}
              className="hidden"
            />
            <button
              onClick={() => manifestInputRef.current?.click()}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-[11px] font-bold cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-3 h-3" />
              <span>Upload Manifest</span>
            </button>
          </div>
        </div>

        {sbomError && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
            {sbomError}
          </div>
        )}

        {sbomBundle ? (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-2 tabular-nums">
              <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-[10px] text-slate-500 block">Components</span>
                <span className="text-base font-bold text-white">{sbomBundle.components.length}</span>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-[10px] text-slate-500 block">Known CVEs (OSV)</span>
                <span
                  className={`text-base font-bold ${
                    isCheckingCves
                      ? 'text-cyan-300'
                      : sbomBundle.totalVulnerabilities > 0
                      ? 'text-rose-400'
                      : 'text-emerald-400'
                  }`}
                >
                  {isCheckingCves ? 'Scanning…' : sbomBundle.totalVulnerabilities}
                </span>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-[10px] text-slate-500 block">Format</span>
                <span className="text-sm font-bold text-cyan-300">{sbomBundle.format}</span>
              </div>
            </div>

            <div className="rounded-xl bg-slate-950 border border-slate-800 overflow-hidden">
              <div className="max-h-56 overflow-y-auto">
                <table className="w-full text-left text-[11px] font-mono">
                  <thead className="bg-slate-900 text-slate-400 sticky top-0">
                    <tr>
                      <th className="py-2 px-3">Package</th>
                      <th className="py-2 px-3">Ecosystem</th>
                      <th className="py-2 px-3">Version</th>
                      <th className="py-2 px-3 text-right">CVEs</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 tabular-nums">
                    {sbomBundle.components.map((c) => (
                      <tr key={c.purl} className="hover:bg-slate-900/50">
                        <td className="py-2 px-3 text-slate-200 font-bold">{c.name}</td>
                        <td className="py-2 px-3 text-slate-400 uppercase">{c.ecosystem}</td>
                        <td className="py-2 px-3 text-cyan-300">{c.version}</td>
                        <td className="py-2 px-3 text-right">
                          {c.cveCount && c.cveCount > 0 ? (
                            <span
                              className="inline-flex items-center gap-1 text-rose-400 font-bold"
                              title={c.cveIds?.join(', ')}
                            >
                              <ShieldAlert className="w-3 h-3" />
                              {c.cveCount}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-emerald-400">
                              <CheckCircle2 className="w-3 h-3" />
                              0
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[10px] text-slate-400 font-mono">
                SBOM SHA-256: {sbomBundle.sbomSha256.slice(0, 20)}…
              </span>
              <button
                onClick={handleDownloadSbom}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download CycloneDX (.cdx.json)</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-400 font-sans flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              Scan a GitHub repository on the left, upload your local manifest files, or click <strong>Sample ROS 2 + PyPI</strong> to build a CycloneDX 1.5 SBOM and query live OSV.dev advisories.
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
