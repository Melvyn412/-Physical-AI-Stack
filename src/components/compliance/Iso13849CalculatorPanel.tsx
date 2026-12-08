import React, { useState, useMemo, useEffect } from 'react';
import { ShieldCheck, AlertTriangle, CheckCircle2, Cpu } from 'lucide-react';
import { Iso13849Assessment } from '../../data/regulatoryData';

interface Iso13849CalculatorPanelProps {
  onAssessmentChange?: (assessment: Iso13849Assessment) => void;
}

type CategoryType = 'B' | '1' | '2' | '3' | '4';
type PlGrade = 'a' | 'b' | 'c' | 'd' | 'e';

const PL_ORDER: Record<PlGrade | 'Below PLa', number> = {
  'Below PLa': 0,
  a: 1,
  b: 2,
  c: 3,
  d: 4,
  e: 5,
};

const CCF_ITEMS = [
  { id: 'sep', label: 'Physical channel separation & wiring segregation', pts: 15 },
  { id: 'div', label: 'Diverse hardware/MCU architecture (e.g. Lockstep + Safety PLC)', pts: 20 },
  { id: 'emi', label: 'Overvoltage, EMI & thermal derating protection', pts: 15 },
  { id: 'env', label: 'Environmental stress screening (MIL/IEC vibration & moisture)', pts: 20 },
  { id: 'qa', label: 'Competence, FMEA & automated fault-injection coverage', pts: 20 },
];

export const Iso13849CalculatorPanel: React.FC<Iso13849CalculatorPanelProps> = ({
  onAssessmentChange,
}) => {
  const [category, setCategory] = useState<CategoryType>('3');
  const [requiredPl, setRequiredPl] = useState<PlGrade>('d');
  const [mttfdCh1, setMttfdCh1] = useState<number>(42);
  const [mttfdCh2, setMttfdCh2] = useState<number>(38);
  const [dcAvgPct, setDcAvgPct] = useState<number>(94);
  const [selectedCcf, setSelectedCcf] = useState<Record<string, boolean>>({
    sep: true,
    div: true,
    emi: true,
    env: false,
    qa: true,
  });

  const assessment = useMemo<Iso13849Assessment>(() => {
    const ccfScore = CCF_ITEMS.reduce((acc, item) => (selectedCcf[item.id] ? acc + item.pts : acc), 0);

    // Symmetrized channel MTTFd (ISO 13849-1 §4.5.2, capped at 100 yrs for Cat B-3, 2500 yrs for Cat 4)
    const cap = category === '4' ? 2500 : 100;
    const c1 = Math.min(cap, Math.max(3, mttfdCh1));
    const c2 = Math.min(cap, Math.max(3, mttfdCh2));
    const isDualChannel = category === '3' || category === '4';
    const rawSym = isDualChannel
      ? (2 / 3) * (c1 + c2 - 1 / (1 / c1 + 1 / c2))
      : c1;
    const mttfdSym = Number(Math.min(cap, rawSym).toFixed(1));

    const mttfdBand: 'Low' | 'Medium' | 'High' =
      mttfdSym < 10 ? 'Low' : mttfdSym < 30 ? 'Medium' : 'High';

    const dcBand: 'None' | 'Low' | 'Medium' | 'High' =
      dcAvgPct < 60 ? 'None' : dcAvgPct < 90 ? 'Low' : dcAvgPct < 99 ? 'Medium' : 'High';

    // Annex K / Figure 5 Performance Level lookup
    let achievedPl: Iso13849Assessment['achievedPl'] = 'Below PLa';

    if (category === 'B') {
      achievedPl = mttfdBand === 'Low' ? 'a' : mttfdBand === 'Medium' ? 'b' : 'b';
    } else if (category === '1') {
      achievedPl = mttfdBand === 'High' ? 'c' : mttfdBand === 'Medium' ? 'b' : 'a';
    } else if (category === '2') {
      if (ccfScore < 65 || dcBand === 'None') achievedPl = 'a';
      else if (dcBand === 'Low') achievedPl = mttfdBand === 'High' ? 'c' : mttfdBand === 'Medium' ? 'b' : 'a';
      else achievedPl = mttfdBand === 'High' ? 'd' : mttfdBand === 'Medium' ? 'c' : 'b';
    } else if (category === '3') {
      if (ccfScore < 65 || dcBand === 'None') achievedPl = 'b';
      else if (dcBand === 'Low') achievedPl = mttfdBand === 'High' ? 'd' : mttfdBand === 'Medium' ? 'c' : 'b';
      else achievedPl = mttfdBand === 'High' ? 'd' : mttfdBand === 'Medium' ? 'd' : 'c';
    } else if (category === '4') {
      if (ccfScore < 65 || dcBand !== 'High') {
        achievedPl = dcBand === 'Medium' && mttfdBand === 'High' && ccfScore >= 65 ? 'd' : 'c';
      } else {
        achievedPl = mttfdSym >= 30 ? 'e' : 'd';
      }
    }

    const pfhdMap: Record<Iso13849Assessment['achievedPl'], string> = {
      'Below PLa': '> 1.0 × 10⁻⁴ /h',
      a: '3.2 × 10⁻⁵ /h',
      b: '4.8 × 10⁻⁶ /h',
      c: '1.7 × 10⁻⁶ /h',
      d: '4.3 × 10⁻⁷ /h',
      e: '3.4 × 10⁻⁸ /h',
    };

    const compliant = PL_ORDER[achievedPl] >= PL_ORDER[requiredPl];

    return {
      category,
      requiredPl,
      achievedPl,
      mttfdSymmetrizedYears: mttfdSym,
      dcAvgPct,
      ccfScore,
      pfhdPerHour: pfhdMap[achievedPl],
      compliant,
    };
  }, [category, requiredPl, mttfdCh1, mttfdCh2, dcAvgPct, selectedCcf]);

  useEffect(() => {
    onAssessmentChange?.(assessment);
  }, [assessment, onAssessmentChange]);

  const toggleCcf = (id: string) => {
    setSelectedCcf((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Cpu className="w-4 h-4 text-cyan-400" />
            <span>ISO 13849-1 Functional Safety & Performance Level (PLa–PLe)</span>
          </h3>
          <p className="text-xs text-slate-400 font-sans mt-0.5">
            Calculate SRP/CS safety channel MTTFd, Diagnostic Coverage (DCavg), CCF Annex F score, and PFHd for Notified Body submission.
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
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>
            Achieved PL{assessment.achievedPl} vs Target PL{requiredPl}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Controls */}
        <div className="lg:col-span-7 space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-[11px] text-slate-400 block mb-1.5 font-sans">
                Safety Architecture Category
              </label>
              <div className="grid grid-cols-5 gap-1 p-1 bg-slate-950 rounded-xl border border-slate-800">
                {(['B', '1', '2', '3', '4'] as const).map((cat) => (
                  <button
                    key={cat}
                    onClick={() => setCategory(cat)}
                    className={`py-2 rounded-lg font-bold transition cursor-pointer ${
                      category === cat
                        ? 'bg-cyan-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Cat {cat}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="text-[11px] text-slate-400 block mb-1.5 font-sans">
                Required Performance Level (PLr)
              </label>
              <div className="grid grid-cols-5 gap-1 p-1 bg-slate-950 rounded-xl border border-slate-800">
                {(['a', 'b', 'c', 'd', 'e'] as const).map((pl) => (
                  <button
                    key={pl}
                    onClick={() => setRequiredPl(pl)}
                    className={`py-2 rounded-lg font-bold transition cursor-pointer ${
                      requiredPl === pl
                        ? 'bg-emerald-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    PL{pl}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-400">Channel 1 MTTFd</span>
                <span className="text-white font-bold tabular-nums">{mttfdCh1} yrs</span>
              </div>
              <input
                type="range"
                min={5}
                max={120}
                value={mttfdCh1}
                onChange={(e) => setMttfdCh1(Number(e.target.value))}
                className="w-full accent-cyan-400"
              />
            </div>

            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-400">Channel 2 MTTFd</span>
                <span className="text-white font-bold tabular-nums">
                  {category === '3' || category === '4' ? `${mttfdCh2} yrs` : 'N/A (1-ch)'}
                </span>
              </div>
              <input
                type="range"
                min={5}
                max={120}
                disabled={category !== '3' && category !== '4'}
                value={mttfdCh2}
                onChange={(e) => setMttfdCh2(Number(e.target.value))}
                className="w-full accent-cyan-400 disabled:opacity-40"
              />
            </div>

            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-400">Diagnostic Coverage (DCavg)</span>
                <span className="text-white font-bold tabular-nums">{dcAvgPct}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={99}
                value={dcAvgPct}
                onChange={(e) => setDcAvgPct(Number(e.target.value))}
                className="w-full accent-emerald-400"
              />
            </div>
          </div>

          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-200">
                ISO 13849-1 Annex F Common Cause Failure (CCF) Measures
              </span>
              <span
                className={`text-[11px] font-bold tabular-nums ${
                  assessment.ccfScore >= 65 ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                {assessment.ccfScore} / 90 pts (Min 65 required)
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {CCF_ITEMS.map((item) => (
                <label
                  key={item.id}
                  className="flex items-start gap-2.5 p-2 rounded-lg bg-slate-900/70 border border-slate-800/80 cursor-pointer hover:border-slate-700"
                >
                  <input
                    type="checkbox"
                    checked={!!selectedCcf[item.id]}
                    onChange={() => toggleCcf(item.id)}
                    className="mt-0.5 accent-cyan-400"
                  />
                  <span className="text-[11px] text-slate-300 font-sans leading-snug">
                    {item.label}{' '}
                    <span className="text-cyan-400 font-mono font-bold tabular-nums">
                      (+{item.pts})
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        </div>

        {/* Computed Output Readout */}
        <div className="lg:col-span-5 p-5 rounded-2xl bg-slate-950 border border-slate-800 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="text-[11px] text-slate-400 uppercase font-bold">
              Verified Functional Safety Output
            </div>

            <div className="grid grid-cols-2 gap-3 tabular-nums">
              <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800">
                <span className="text-[10px] text-slate-400 block">Achieved PL</span>
                <span
                  className={`text-2xl font-black ${
                    assessment.compliant ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {assessment.achievedPl === 'Below PLa' ? '< PLa' : `PL${assessment.achievedPl}`}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800">
                <span className="text-[10px] text-slate-400 block">Est. PFHd</span>
                <span className="text-sm font-bold text-cyan-300 block mt-1">
                  {assessment.pfhdPerHour}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800">
                <span className="text-[10px] text-slate-400 block">Symmetrized MTTFd</span>
                <span className="text-sm font-bold text-white">
                  {assessment.mttfdSymmetrizedYears} years
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800">
                <span className="text-[10px] text-slate-400 block">Diagnostic Coverage</span>
                <span className="text-sm font-bold text-white">
                  {dcAvgPct}% ({dcAvgPct >= 99 ? 'High' : dcAvgPct >= 90 ? 'Medium' : dcAvgPct >= 60 ? 'Low' : 'None'})
                </span>
              </div>
            </div>
          </div>

          <div
            className={`p-3.5 rounded-xl border text-xs font-sans flex items-start gap-2.5 ${
              assessment.compliant
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
            }`}
          >
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              {assessment.compliant
                ? `Category ${category} dual/monitored safety circuit meets target PL${requiredPl} (${assessment.pfhdPerHour}) and is bound into your exported Dossier.`
                : `Achieved PL${assessment.achievedPl} is below required PL${requiredPl}. Increase DCavg ≥ 90%, raise CCF ≥ 65 pts, or move to Category 3/4.`}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
