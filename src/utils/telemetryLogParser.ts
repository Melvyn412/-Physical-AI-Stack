import { computeDeterministicHash, RobotTelemetryParams } from '../data/regulatoryData';

export interface TelemetryTracePoint {
  t: number;
  forceN: number;
  velocityMs: number;
  stoppingMm: number;
  jitterMs: number;
  tempC: number;
}

export interface TelemetryEvidenceSummary {
  fileName: string;
  sampleCount: number;
  durationSec: number;
  p95ForceN: number;
  p99ForceN: number;
  maxVelocityMs: number;
  p99StoppingMm: number;
  p99JitterMs: number;
  maxTempC: number;
  evidenceSha256: string;
  tracePreview: TelemetryTracePoint[];
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function normalizeCol(name: string): string {
  return name.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/**
 * Parses CSV or JSON robot telemetry logs (from rosbag export, Foxglove CSV, or dyno benches)
 * and computes p95/p99 compliance metrics plus a deterministic SHA-256 evidence digest.
 */
export function parseTelemetryEvidenceLog(
  fileName: string,
  rawText: string,
  fallback: RobotTelemetryParams
): { summary: TelemetryEvidenceSummary | null; error?: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { summary: null, error: 'Telemetry file is empty.' };
  }
  if (trimmed.length > 5_000_000) {
    return { summary: null, error: 'Telemetry log exceeds 5 MB in-browser limit.' };
  }

  const points: TelemetryTracePoint[] = [];

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const rows: any[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.samples)
        ? parsed.samples
        : Array.isArray(parsed.telemetry)
        ? parsed.telemetry
        : [];

      if (rows.length === 0) {
        return { summary: null, error: 'JSON telemetry must be an array of samples or contain a samples/telemetry array.' };
      }

      for (let i = 0; i < Math.min(rows.length, 50000); i++) {
        const r = rows[i] || {};
        points.push({
          t: Number(r.t ?? r.time_s ?? r.timestamp ?? i * 0.01) || i * 0.01,
          forceN: Number(r.force_n ?? r.tcp_force_n ?? r.force ?? fallback.maxForceN),
          velocityMs: Number(r.velocity_ms ?? r.speed_ms ?? r.tcp_speed ?? fallback.maxVelocityMs),
          stoppingMm: Number(r.stopping_mm ?? r.stopping_distance_mm ?? r.estop_mm ?? fallback.stoppingDistanceMm),
          jitterMs: Number(r.jitter_ms ?? r.loop_jitter_ms ?? fallback.jitterMs),
          tempC: Number(r.temp_c ?? r.thermal_c ?? r.motor_temp_c ?? fallback.thermalCeilingC),
        });
      }
    } catch {
      return { summary: null, error: 'Invalid JSON telemetry syntax.' };
    }
  } else {
    // CSV parser
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0 && !l.trim().startsWith('#'));
    if (lines.length < 2) {
      return { summary: null, error: 'CSV log must contain a header row and at least one telemetry row.' };
    }

    const headers = lines[0].split(',').map(normalizeCol);
    const findIdx = (candidates: string[]): number =>
      headers.findIndex((h) => candidates.some((c) => h === c || h.includes(c)));

    const idxTime = findIdx(['time_s', 't', 'timestamp', 'sec']);
    const idxForce = findIdx(['force_n', 'tcp_force', 'contact_force', 'force']);
    const idxVel = findIdx(['velocity_ms', 'tcp_velocity', 'speed_ms', 'velocity', 'speed']);
    const idxStop = findIdx(['stopping_distance_mm', 'stopping_mm', 'estop_mm', 'braking_mm']);
    const idxJitter = findIdx(['jitter_ms', 'loop_jitter', 'latency_jitter']);
    const idxTemp = findIdx(['temp_c', 'thermal_c', 'motor_temp', 'temperature']);

    if (idxForce === -1 && idxVel === -1 && idxStop === -1 && idxJitter === -1) {
      return {
        summary: null,
        error: 'Could not find recognized columns (e.g., force_n, velocity_ms, stopping_distance_mm, jitter_ms, temp_c).',
      };
    }

    for (let i = 1; i < Math.min(lines.length, 50000); i++) {
      const cols = lines[i].split(',').map((c) => parseFloat(c.trim()));
      if (cols.every((n) => Number.isNaN(n))) continue;
      const getVal = (idx: number, fb: number) =>
        idx >= 0 && Number.isFinite(cols[idx]) ? cols[idx] : fb;

      points.push({
        t: idxTime >= 0 && Number.isFinite(cols[idxTime]) ? cols[idxTime] : (i - 1) * 0.02,
        forceN: getVal(idxForce, fallback.maxForceN),
        velocityMs: getVal(idxVel, fallback.maxVelocityMs),
        stoppingMm: getVal(idxStop, fallback.stoppingDistanceMm),
        jitterMs: getVal(idxJitter, fallback.jitterMs),
        tempC: getVal(idxTemp, fallback.thermalCeilingC),
      });
    }
  }

  if (points.length === 0) {
    return { summary: null, error: 'No numeric telemetry samples parsed from file.' };
  }

  const forces = points.map((p) => p.forceN);
  const vels = points.map((p) => p.velocityMs);
  const stops = points.map((p) => p.stoppingMm);
  const jitters = points.map((p) => p.jitterMs);
  const temps = points.map((p) => p.tempC);

  const firstT = points[0].t;
  const lastT = points[points.length - 1].t;
  const durationSec = Number(Math.max(0.1, lastT - firstT).toFixed(2));

  // Downsample up to 40 points for crisp SVG sparkline preview
  const step = Math.max(1, Math.floor(points.length / 40));
  const tracePreview = points.filter((_, idx) => idx % step === 0).slice(0, 40);

  return {
    summary: {
      fileName,
      sampleCount: points.length,
      durationSec,
      p95ForceN: Number(percentile(forces, 95).toFixed(1)),
      p99ForceN: Number(percentile(forces, 99).toFixed(1)),
      maxVelocityMs: Number(Math.max(...vels).toFixed(2)),
      p99StoppingMm: Number(percentile(stops, 99).toFixed(1)),
      p99JitterMs: Number(percentile(jitters, 99).toFixed(2)),
      maxTempC: Number(Math.max(...temps).toFixed(1)),
      evidenceSha256: computeDeterministicHash(`${fileName}|${points.length}|${trimmed.slice(0, 8192)}`),
      tracePreview,
    },
  };
}

export const SAMPLE_DYNO_CSV = `time_s,force_n,velocity_ms,stopping_distance_mm,jitter_ms,temp_c
0.00,42.5,0.28,34.0,0.41,54.2
0.05,68.1,0.34,41.2,0.48,55.0
0.10,94.6,0.39,46.8,0.55,56.1
0.15,112.4,0.41,51.0,0.62,57.4
0.20,126.8,0.43,54.5,0.74,58.8
0.25,118.2,0.38,49.2,0.59,59.3
0.30,131.5,0.44,57.8,0.82,60.1
0.35,105.0,0.35,44.0,0.52,60.4
0.40,89.3,0.31,39.5,0.46,60.8
0.45,121.9,0.40,52.1,0.68,61.2
0.50,129.4,0.42,56.4,0.79,61.5
0.55,97.2,0.33,42.7,0.51,61.6`;
