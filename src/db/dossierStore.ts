import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

export type SignOffRole = 'Author' | 'QA Reviewer' | 'Safety Approver';

export interface RevisionSignOff {
  role: SignOffRole;
  signerName: string;
  signerEmail: string;
  meaning: string;
  signedAt: string;
  signatureHash: string;
}

export interface DossierRevisionRecord {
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
  signOffs: RevisionSignOff[];
}

const DATA_DIR = process.env.VERCEL
  ? path.join('/tmp', 'aigenesis-data')
  : path.join(process.cwd(), 'data');
const REVISIONS_FILE = path.join(DATA_DIR, 'dossier_revisions.json');

let revisionsCache: DossierRevisionRecord[] = [];

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadRevisions() {
  try {
    if (fs.existsSync(REVISIONS_FILE)) {
      const raw = fs.readFileSync(REVISIONS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        revisionsCache = parsed;
      }
    }
  } catch (err) {
    console.warn('[DossierDB] Could not load dossier revisions:', err);
  }
}

function persistRevisions() {
  try {
    ensureDataDir();
    // Retain up to 100 most recent revisions
    const trimmed = revisionsCache.slice(0, 100);
    fs.writeFileSync(REVISIONS_FILE, JSON.stringify(trimmed, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[DossierDB] Could not persist dossier revisions:', err);
  }
}

function computeServerSha256(payload: string): string {
  return crypto.createHash('sha256').update(payload).digest('hex');
}

loadRevisions();

export const DossierRevisionDatabase = {
  list(limit = 30): DossierRevisionRecord[] {
    return revisionsCache.slice(0, limit);
  },

  create(input: Omit<DossierRevisionRecord, 'id' | 'parentHash' | 'revisionHash' | 'locked' | 'createdAt' | 'signOffs'>): DossierRevisionRecord {
    const parentHash = revisionsCache.length > 0 ? revisionsCache[0].revisionHash : 'GENESIS_0000000000000000';
    const createdAt = new Date().toISOString();
    const id = `REV-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const canonical = JSON.stringify({
      id,
      parentHash,
      createdAt,
      standardId: input.standardId,
      revisionLabel: input.revisionLabel,
      organization: input.organization,
      robotModel: input.robotModel,
      gitCommitSha: input.gitCommitSha,
      readinessScore: input.readinessScore,
      params: input.params,
      achievedPl: input.achievedPl,
      sbomSummary: input.sbomSummary,
    });

    const revisionHash = computeServerSha256(canonical);

    const record: DossierRevisionRecord = {
      ...input,
      id,
      parentHash,
      revisionHash,
      locked: false,
      createdAt,
      signOffs: [],
    };

    revisionsCache.unshift(record);
    persistRevisions();
    return record;
  },

  addSignOff(
    revisionId: string,
    role: SignOffRole,
    signerName: string,
    signerEmail: string,
    meaning: string
  ): { record?: DossierRevisionRecord; error?: string; statusCode?: number } {
    const idx = revisionsCache.findIndex((r) => r.id === revisionId);
    if (idx === -1) {
      return { error: 'Dossier revision not found.', statusCode: 404 };
    }

    const existing = revisionsCache[idx];
    if (existing.locked) {
      return {
        error: 'This revision is finalized and locked by Safety Approver sign-off.',
        statusCode: 409,
      };
    }

    if (existing.signOffs.some((s) => s.role === role)) {
      return {
        error: `${role} sign-off has already been recorded for ${existing.revisionLabel}.`,
        statusCode: 409,
      };
    }

    // Enforce QA Reviewer & Safety Approver progression if desired: Safety Approver cannot sign before Author
    if (role === 'Safety Approver' && !existing.signOffs.some((s) => s.role === 'Author')) {
      return {
        error: 'Author sign-off must be recorded before final Safety Approver release lock.',
        statusCode: 400,
      };
    }

    const signedAt = new Date().toISOString();
    const signatureHash = computeServerSha256(
      `${existing.revisionHash}|${role}|${signerName}|${signerEmail}|${meaning}|${signedAt}`
    );

    const updated: DossierRevisionRecord = {
      ...existing,
      signOffs: [
        ...existing.signOffs,
        {
          role,
          signerName,
          signerEmail,
          meaning,
          signedAt,
          signatureHash,
        },
      ],
      locked: role === 'Safety Approver' ? true : existing.locked,
    };

    revisionsCache[idx] = updated;
    persistRevisions();
    return { record: updated };
  },
};
