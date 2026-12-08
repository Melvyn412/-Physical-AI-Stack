import React, { useState, useMemo, useEffect } from 'react';
import { Hand, CheckCircle2, AlertOctagon, ArrowRight } from 'lucide-react';
import { Iso15066Assessment } from '../../data/regulatoryData';

interface Iso15066BiomechanicsPanelProps {
  currentForceN: number;
  currentVelocityMs: number;
  onApplySafeEnvelope?: (safeForceN: number, safeVelocityMs: number) => void;
  onAssessmentChange?: (assessment: Iso15066Assessment) => void;
}

interface BodyRegionLimit {
  id: string;
  label: string;
  bodyEffectiveMassKg: number;
  skinStiffnessNPerMm: number;
  quasiStaticForceN: number;
  transientForceN: number | null; // Skull/forehead disallows transient unsafe impacts above quasi-static in many zones
  maxPressureNCm2: number;
}

// Representative ISO/TS 15066 Annex A Table A.2 Biomechanical Thresholds
const BODY_REGIONS: BodyRegionLimit[] = [
  {
    id: 'skull',
    label: 'Skull / Forehead',
    bodyEffectiveMassKg: 4.4,
    skinStiffnessNPerMm: 150,
    quasiStaticForceN: 130,
    transientForceN: 130,
    maxPressureNCm2: 130,
  },
  {
    id: 'chest',
    label: 'Chest / Sternum',
    bodyEffectiveMassKg: 40.0,
    skinStiffnessNPerMm: 25,
    quasiStaticForceN: 140,
    transientForceN: 280,
    maxPressureNCm2: 120,
  },
  {
    id: 'upper_arm',
    label: 'Upper Arm / Deltoid',
    bodyEffectiveMassKg: 3.0,
    skinStiffnessNPerMm: 30,
    quasiStaticForceN: 150,
    transientForceN: 300,
    maxPressureNCm2: 190,
  },
  {
    id: 'forearm',
    label: 'Forearm / Wrist',
    bodyEffectiveMassKg: 2.0,
    skinStiffnessNPerMm: 40,
    quasiStaticForceN: 160,
    transientForceN: 320,
    maxPressureNCm2: 180,
  },
  {
    id: 'hand',
    label: 'Hand / Fingers',
    bodyEffectiveMassKg: 0.6,
    skinStiffnessNPerMm: 75,
    quasiStaticForceN: 140,
    transientForceN: 280,
    maxPressureNCm2: 190,
  },
  {
    id: 'thigh',
    label: 'Thigh / Knee',
    bodyEffectiveMassKg: 75.0,
    skinStiffnessNPerMm: 50,
    quasiStaticForceN: 220,
    transientForceN: 440,
    maxPressureNCm2: 250,
  },
];

export const Iso15066BiomechanicsPanel: React.FC<Iso15066BiomechanicsPanelProps> = ({
  currentForceN,
  currentVelocityMs,
  onApplySafeEnvelope,
  onAssessmentChange,
}) => {
  const [regionId, setRegionId] = useState<string>('chest');
  const [contactMode, setContactMode] = useState<'transient' | 'quasi_static'>('transient');
  const [robotArmMassKg, setRobotArmMassKg] = useState<number>(18);
  const [payloadKg, setPayloadKg] = useState<number>(4.2);
  const [velocityMs, setVelocityMs] = useState<number>(Math.min(1.5, Math.max(0.1, currentVelocityMs)));
  const [contactAreaCm2, setContactAreaCm2] = useState<number>(3.2);
  const [paddingCompliant, setPaddingCompliant] = useState<boolean>(true);

  const region = BODY_REGIONS.find((r) => r.id === regionId) || BODY_REGIONS[1];

  const assessment = useMemo<Iso15066Assessment>(() => {
    // ISO/TS 15066 Eq. (A.1) Effective Robot Mass: m_R = M / 2 + m_L
    const mRobotEff = robotArmMassKg * 0.5 + payloadKg;
    const mu = 1 / (1 / mRobotEff + 1 / region.bodyEffectiveMassKg);

    // Combined effective spring constant k (N/mm -> N/m), reduced when elastomer padding is fitted
    const effectiveK_Nmm = paddingCompliant
      ? Math.min(region.skinStiffnessNPerMm, 22)
      : region.skinStiffnessNPerMm;
    const kNm = effectiveK_Nmm * 1000;

    // Peak impact force F_max = v_rel * sqrt(mu * k)
    const calculatedImpactN = velocityMs * Math.sqrt(mu * kNm);
    // In quasi-static clamping mode, steady actuator force limit also contributes
    const peakForceN = Number(
      (contactMode === 'quasi_static'
        ? Math.max(calculatedImpactN, currentForceN * 0.95)
        : calculatedImpactN
      ).toFixed(1)
    );

    const forceLimitN =
      contactMode === 'transient' && region.transientForceN !== null
        ? region.transientForceN
        : region.quasiStaticForceN;

    const peakPressureNCm2 = Number((peakForceN / Math.max(0.5, contactAreaCm2)).toFixed(1));
    const pressureLimitNCm2 = region.maxPressureNCm2;

    // Max safe speed bounded by both Force limit and Pressure limit (F_cap = min(F_lim, P_lim * A))
    const governingForceCapN = Math.min(forceLimitN, pressureLimitNCm2 * contactAreaCm2);
    const maxSafeVelocityMs = Number(
      Math.max(0.05, governingForceCapN / Math.sqrt(mu * kNm)).toFixed(2)
    );

    const compliant = peakForceN <= forceLimitN && peakPressureNCm2 <= pressureLimitNCm2;

    return {
      bodyRegion: region.label,
      contactMode,
      effectiveMassKg: Number(mRobotEff.toFixed(1)),
      contactAreaCm2,
      peakForceN,
      forceLimitN,
      peakPressureNCm2,
      pressureLimitNCm2,
      maxSafeVelocityMs,
      compliant,
    };
  }, [
    region,
    contactMode,
    robotArmMassKg,
    payloadKg,
    velocityMs,
    contactAreaCm2,
    paddingCompliant,
    currentForceN,
  ]);

  useEffect(() => {
    onAssessmentChange?.(assessment);
  }, [assessment, onAssessmentChange]);

  return (
    <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Hand className="w-4 h-4 text-emerald-400" />
            <span>ISO/TS 15066 Biomechanical Force & Pressure Limiter</span>
          </h3>
          <p className="text-xs text-slate-400 font-sans mt-0.5">
            Verify Power & Force Limiting (PFL) impact thresholds across ISO/TS 15066 Annex A body regions using reduced mass and tool contact area.
          </p>
        </div>

        <div
          className={`px-3.5 py-2 rounded-xl border text-xs font-bold flex items-center gap-2 tabular-nums shrink-0 ${
            assessment.compliant
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-400'
          }`}
        >
          {assessment.compliant ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertOctagon className="w-4 h-4 shrink-0" />
          )}
          <span>{assessment.compliant ? 'PFL Biomechanics PASS' : 'Injury Limit Exceeded'}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-[11px] text-slate-400 block mb-1.5 font-sans">
                Target Human Body Contact Region
              </label>
              <select
                value={regionId}
                onChange={(e) => setRegionId(e.target.value)}
                className="w-full p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-200 focus:outline-none focus:border-cyan-500"
              >
                {BODY_REGIONS.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label} (Limit: {r.quasiStaticForceN}N QS / {r.maxPressureNCm2} N/cm²)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] text-slate-400 block mb-1.5 font-sans">
                Contact Scenario Mode
              </label>
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-950 rounded-xl border border-slate-800">
                <button
                  onClick={() => setContactMode('transient')}
                  className={`py-2 rounded-lg font-bold transition cursor-pointer ${
                    contactMode === 'transient'
                      ? 'bg-cyan-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Transient (&lt;0.5s)
                </button>
                <button
                  onClick={() => setContactMode('quasi_static')}
                  className={`py-2 rounded-lg font-bold transition cursor-pointer ${
                    contactMode === 'quasi_static'
                      ? 'bg-cyan-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Quasi-Static Clamp
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-400">Robot Moving Arm Mass + Payload</span>
                <span className="text-white font-bold tabular-nums">
                  {robotArmMassKg} kg + {payloadKg} kg
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="range"
                  min={4}
                  max={60}
                  step={1}
                  value={robotArmMassKg}
                  onChange={(e) => setRobotArmMassKg(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
                <input
                  type="range"
                  min={0.5}
                  max={20}
                  step={0.5}
                  value={payloadKg}
                  onChange={(e) => setPayloadKg(Number(e.target.value))}
                  className="w-full accent-emerald-400"
                />
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-400">Relative Contact Speed (v_rel)</span>
                <span className="text-white font-bold tabular-nums">{velocityMs.toFixed(2)} m/s</span>
              </div>
              <input
                type="range"
                min={0.05}
                max={1.5}
                step={0.05}
                value={velocityMs}
                onChange={(e) => setVelocityMs(Number(e.target.value))}
                className="w-full accent-cyan-400"
              />
            </div>

            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-400">End-Effector Contact Area (A)</span>
                <span className="text-white font-bold tabular-nums">{contactAreaCm2.toFixed(1)} cm²</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={12.0}
                step={0.1}
                value={contactAreaCm2}
                onChange={(e) => setContactAreaCm2(Number(e.target.value))}
                className="w-full accent-cyan-400"
              />
            </div>

            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between">
              <div>
                <div className="text-[11px] font-bold text-slate-200">Rounded Elastomer Tool Cover</div>
                <div className="text-[10px] text-slate-400 font-sans">
                  Reduces stiffness k ≤ 22 N/mm
                </div>
              </div>
              <input
                type="checkbox"
                checked={paddingCompliant}
                onChange={(e) => setPaddingCompliant(e.target.checked)}
                className="w-4 h-4 accent-emerald-400 cursor-pointer"
              />
            </div>
          </div>
        </div>

        {/* Biomechanical Output Metrics */}
        <div className="lg:col-span-5 p-5 rounded-2xl bg-slate-950 border border-slate-800 flex flex-col justify-between space-y-4">
          <div className="grid grid-cols-2 gap-3 tabular-nums">
            <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-400 block">Calculated Peak Force</span>
              <span
                className={`text-xl font-black ${
                  assessment.peakForceN <= assessment.forceLimitN ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {assessment.peakForceN} N
              </span>
              <span className="text-[10px] text-slate-500 block">
                Limit ≤ {assessment.forceLimitN} N
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-400 block">Peak Contact Pressure</span>
              <span
                className={`text-xl font-black ${
                  assessment.peakPressureNCm2 <= assessment.pressureLimitNCm2
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                }`}
              >
                {assessment.peakPressureNCm2}
              </span>
              <span className="text-[10px] text-slate-500 block">
                N/cm² (Limit ≤ {assessment.pressureLimitNCm2})
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-400 block">Max Safe Speed (v_safe)</span>
              <span className="text-base font-bold text-cyan-300">
                {assessment.maxSafeVelocityMs.toFixed(2)} m/s
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-400 block">Effective Robot Mass</span>
              <span className="text-base font-bold text-white">
                {assessment.effectiveMassKg} kg
              </span>
            </div>
          </div>

          {onApplySafeEnvelope && (
            <button
              onClick={() =>
                onApplySafeEnvelope(
                  Math.min(assessment.forceLimitN, Math.round(assessment.peakForceN)),
                  Math.min(velocityMs, assessment.maxSafeVelocityMs)
                )
              }
              className="w-full py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs flex items-center justify-center gap-2 transition cursor-pointer"
            >
              <span>Bind Safe v_max ({Math.min(velocityMs, assessment.maxSafeVelocityMs).toFixed(2)} m/s) to Dossier</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
