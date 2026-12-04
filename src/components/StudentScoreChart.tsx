import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
} from 'recharts';
import { TrendingUp, TrendingDown, BarChart3, LineChart as LineChartIcon, Minus, Lock } from 'lucide-react';
import { Exam, StudentSession } from '../types';

interface StudentScoreChartProps {
  sessions: StudentSession[];
  examsMap: Record<string, Exam>;
  subjectsMap: Record<string, string>;
  isScorePublishedForSession: (s: StudentSession) => boolean;
  loading: boolean;
}

interface ChartPoint {
  pointKey: string;
  shortLabel: string;
  examTitle: string;
  subjectName: string;
  subjectKey: string;
  score: number;
  dateLabel: string;
  durationLabel: string;
  timestamp: number;
}

const formatShortDateTime = (ts?: number): string => {
  if (!ts) return '-';
  try {
    return new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString();
  }
};

const formatDurationShort = (s: StudentSession): string => {
  if (!s.startTime) return '-';
  const end = s.endTime || (s.status === 'Selesai' ? s.lastActivity : 0);
  if (!end || end <= s.startTime) return '-';
  const totalSecs = Math.floor((end - s.startTime) / 1000);
  const h = Math.floor(totalSecs / 3600);
  const m = Math.floor((totalSecs % 3600) / 60);
  const sec = totalSecs % 60;
  if (h > 0) return `${h}j ${m}m`;
  if (m > 0) return `${m} menit ${sec} detik`;
  return `${sec} detik`;
};

const truncateLabel = (text: string, maxLen = 14): string => {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
};

export const StudentScoreChart: React.FC<StudentScoreChartProps> = ({
  sessions,
  examsMap,
  subjectsMap,
  isScorePublishedForSession,
  loading,
}) => {
  const [selectedSubject, setSelectedSubject] = useState<string>('ALL');
  const [chartType, setChartType] = useState<'area' | 'bar'>('area');

  const publishedPoints = useMemo<ChartPoint[]>(() => {
    const valid = sessions.filter(
      s => s.status === 'Selesai' && isScorePublishedForSession(s) && typeof s.score === 'number'
    );

    const sorted = [...valid].sort((a, b) => {
      const ta = a.endTime || a.lastActivity || a.startTime || 0;
      const tb = b.endTime || b.lastActivity || b.startTime || 0;
      return ta - tb;
    });

    return sorted.map((s, idx) => {
      const ex = examsMap[s.examId];
      const subId = ex?.subjectId || s.subjectId || '';
      const subjectName = (subId && subjectsMap[subId]) || s.subjectName || 'Mata Pelajaran';
      const subjectKey = subjectName.trim().toLowerCase();
      const examTitle = ex?.title || s.examTitle || 'Ujian';
      const timestamp = s.endTime || s.lastActivity || s.startTime || 0;

      return {
        pointKey: `${idx}_${s.id || s.examId}`,
        shortLabel: truncateLabel(examTitle, 14),
        examTitle,
        subjectName,
        subjectKey,
        score: Number(Number(s.score).toFixed(1)),
        dateLabel: formatShortDateTime(timestamp),
        durationLabel: formatDurationShort(s),
        timestamp,
      };
    });
  }, [sessions, examsMap, subjectsMap, isScorePublishedForSession]);

  const subjectOptions = useMemo(() => {
    const map = new Map<string, { key: string; name: string; count: number; total: number }>();
    publishedPoints.forEach(pt => {
      const existing = map.get(pt.subjectKey);
      if (existing) {
        existing.count += 1;
        existing.total += pt.score;
      } else {
        map.set(pt.subjectKey, {
          key: pt.subjectKey,
          name: pt.subjectName,
          count: 1,
          total: pt.score,
        });
      }
    });

    return Array.from(map.values())
      .map(item => ({
        ...item,
        avg: Number((item.total / item.count).toFixed(1)),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'id'));
  }, [publishedPoints]);

  const effectiveSubject = useMemo(() => {
    if (selectedSubject === 'ALL') return 'ALL';
    return subjectOptions.some(opt => opt.key === selectedSubject) ? selectedSubject : 'ALL';
  }, [selectedSubject, subjectOptions]);

  const filteredPoints = useMemo(() => {
    if (effectiveSubject === 'ALL') return publishedPoints;
    return publishedPoints.filter(pt => pt.subjectKey === effectiveSubject);
  }, [publishedPoints, effectiveSubject]);

  const pointLabelLookup = useMemo(() => {
    const lookup: Record<string, string> = {};
    filteredPoints.forEach(pt => {
      lookup[pt.pointKey] = pt.shortLabel;
    });
    return lookup;
  }, [filteredPoints]);

  const stats = useMemo(() => {
    if (filteredPoints.length === 0) {
      return { avg: 0, max: 0, min: 0, count: 0, delta: null as number | null };
    }
    const scores = filteredPoints.map(p => p.score);
    const sum = scores.reduce((acc, v) => acc + v, 0);
    const avg = Number((sum / scores.length).toFixed(1));
    const max = Math.max(...scores);
    const min = Math.min(...scores);
    const delta =
      scores.length >= 2
        ? Number((scores[scores.length - 1] - scores[scores.length - 2]).toFixed(1))
        : null;
    return { avg, max, min, count: scores.length, delta };
  }, [filteredPoints]);

  const hasHiddenCompletedOnly = useMemo(() => {
    if (publishedPoints.length > 0) return false;
    return sessions.some(s => s.status === 'Selesai' && !isScorePublishedForSession(s));
  }, [sessions, publishedPoints.length, isScorePublishedForSession]);

  const renderTooltip = ({ active, payload }: any) => {
    if (!active || !payload || !payload.length) return null;
    const pt = payload[0]?.payload as ChartPoint | undefined;
    if (!pt) return null;

    return (
      <div className="bg-white border border-slate-200 rounded-lg shadow-lg px-3.5 py-2.5 text-left max-w-[260px]">
        <div className="text-[11px] font-semibold text-slate-500 truncate">{pt.subjectName}</div>
        <div className="text-xs font-bold text-slate-900 mt-0.5 leading-snug">{pt.examTitle}</div>
        <div className="mt-2 pt-2 border-t border-slate-100 flex items-baseline justify-between gap-4">
          <span className="text-[11px] text-slate-500">Nilai Akhir</span>
          <span className="font-mono text-base font-bold text-blue-600 tabular-nums">
            {pt.score.toFixed(1)}
            <span className="text-[11px] font-normal text-slate-400"> / 100</span>
          </span>
        </div>
        <div className="mt-1.5 text-[11px] text-slate-500 space-y-0.5">
          <div>{pt.dateLabel}</div>
          {pt.durationLabel !== '-' && <div>Durasi: {pt.durationLabel}</div>}
        </div>
      </div>
    );
  };

  return (
    <section
      aria-labelledby="student-score-chart-title"
      className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6"
    >
      {/* Header & Controls */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h4 id="student-score-chart-title" className="text-base font-bold text-slate-900">
            Grafik Perkembangan Nilai
          </h4>
          <p className="text-xs text-slate-500 mt-0.5">
            Pantau pencapaian nilai ujian Anda dari waktu ke waktu atau per mata pelajaran
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Chart Type Toggle */}
          <div
            role="group"
            aria-label="Tipe Grafik"
            className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0"
          >
            <button
              type="button"
              onClick={() => setChartType('area')}
              className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                chartType === 'area'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LineChartIcon className="w-3.5 h-3.5" />
              <span>Garis</span>
            </button>
            <button
              type="button"
              onClick={() => setChartType('bar')}
              className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                chartType === 'bar'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>Batang</span>
            </button>
          </div>

          {/* Subject Filter */}
          <select
            aria-label="Filter Mata Pelajaran"
            value={effectiveSubject}
            onChange={e => setSelectedSubject(e.target.value)}
            disabled={loading || subjectOptions.length === 0}
            className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed max-w-[240px] truncate"
          >
            <option value="ALL">Semua Mata Pelajaran</option>
            {subjectOptions.map(opt => (
              <option key={opt.key} value={opt.key}>
                {opt.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Loading State */}
      {loading ? (
        <div className="mt-6 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-3 border-y border-slate-100">
            {[1, 2, 3, 4].map(i => (
              <div key={i} className="space-y-2 animate-pulse">
                <div className="h-3 w-20 bg-slate-100 rounded" />
                <div className="h-6 w-14 bg-slate-200 rounded" />
              </div>
            ))}
          </div>
          <div className="h-64 sm:h-72 w-full bg-slate-50 border border-slate-100 rounded-lg animate-pulse" />
        </div>
      ) : publishedPoints.length === 0 ? (
        <div className="mt-5 py-10 px-4 border border-dashed border-slate-200 rounded-lg text-center bg-slate-50/50">
          {hasHiddenCompletedOnly ? (
            <>
              <Lock className="w-7 h-7 text-slate-400 mx-auto mb-2.5" />
              <p className="text-sm font-semibold text-slate-800">
                Nilai Ujian Belum Dipublikasikan
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto leading-relaxed">
                Anda sudah menyelesaikan ujian, namun pengajar belum mengaktifkan tampilan skor akhir. Grafik akan tampil otomatis saat nilai dibuka.
              </p>
            </>
          ) : (
            <>
              <BarChart3 className="w-7 h-7 text-slate-400 mx-auto mb-2.5" />
              <p className="text-sm font-semibold text-slate-800">
                Belum Ada Data Nilai untuk Ditampilkan
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto leading-relaxed">
                Selesaikan ujian pertama Anda melalui menu Ujian untuk mulai melihat grafik perkembangan nilai di sini.
              </p>
              <Link
                to="/student/ujian"
                className="mt-4 inline-flex items-center px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap"
              >
                Buka Menu Ujian
              </Link>
            </>
          )}
        </div>
      ) : (
        <>
          {/* Summary Metric Strip (Unboxed typographic dividers, tabular numerals) */}
          <div className="mt-5 py-3.5 border-y border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-4 sm:gap-0 sm:divide-x sm:divide-slate-200">
            <div className="sm:pr-5">
              <div className="text-xs text-slate-500">Rata-Rata Nilai</div>
              <div className="mt-1 text-xl font-bold text-blue-600 font-mono tabular-nums">
                {stats.avg.toFixed(1)}
              </div>
            </div>
            <div className="sm:px-5">
              <div className="text-xs text-slate-500">Nilai Tertinggi</div>
              <div className="mt-1 text-xl font-bold text-emerald-700 font-mono tabular-nums">
                {stats.max.toFixed(1)}
              </div>
            </div>
            <div className="sm:px-5">
              <div className="text-xs text-slate-500">Nilai Terendah</div>
              <div className="mt-1 text-xl font-bold text-slate-800 font-mono tabular-nums">
                {stats.min.toFixed(1)}
              </div>
            </div>
            <div className="sm:pl-5">
              <div className="text-xs text-slate-500">
                {stats.delta !== null ? 'Perubahan Terakhir' : 'Jumlah Ujian'}
              </div>
              {stats.delta !== null ? (
                <div className="mt-1 flex items-center gap-1.5">
                  {stats.delta > 0 ? (
                    <>
                      <TrendingUp className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span className="text-xl font-bold text-emerald-700 font-mono tabular-nums">
                        +{stats.delta.toFixed(1)}
                      </span>
                      <span className="text-xs text-slate-500">poin</span>
                    </>
                  ) : stats.delta < 0 ? (
                    <>
                      <TrendingDown className="w-4 h-4 text-amber-600 shrink-0" />
                      <span className="text-xl font-bold text-amber-700 font-mono tabular-nums">
                        {stats.delta.toFixed(1)}
                      </span>
                      <span className="text-xs text-slate-500">poin</span>
                    </>
                  ) : (
                    <>
                      <Minus className="w-4 h-4 text-slate-500 shrink-0" />
                      <span className="text-xl font-bold text-slate-700 font-mono tabular-nums">
                        0.0
                      </span>
                      <span className="text-xs text-slate-500">stabil</span>
                    </>
                  )}
                </div>
              ) : (
                <div className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
                  {stats.count} <span className="text-xs font-sans font-normal text-slate-500">ujian</span>
                </div>
              )}
            </div>
          </div>

          {/* Chart Viewport */}
          <div className="mt-5 h-64 sm:h-72 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              {chartType === 'area' ? (
                <AreaChart
                  data={filteredPoints}
                  margin={{ top: 12, right: 16, left: -12, bottom: 4 }}
                >
                  <defs>
                    <linearGradient id="studentScoreGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#2563eb" stopOpacity={0.2} />
                      <stop offset="95%" stopColor="#2563eb" stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                  <XAxis
                    dataKey="pointKey"
                    tickFormatter={val => pointLabelLookup[val] || ''}
                    tick={{ fill: '#64748b', fontSize: 11 }}
                    axisLine={{ stroke: '#cbd5e1' }}
                    tickLine={false}
                    interval="preserveStartEnd"
                    padding={{ left: 20, right: 20 }}
                  />
                  <YAxis
                    domain={[0, 100]}
                    ticks={[0, 25, 50, 75, 100]}
                    tick={{ fill: '#64748b', fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip content={renderTooltip} />
                  {filteredPoints.length >= 2 && (
                    <ReferenceLine
                      y={stats.avg}
                      stroke="#94a3b8"
                      strokeDasharray="4 4"
                      label={{
                        value: `Rata-rata ${stats.avg.toFixed(1)}`,
                        position: 'insideTopRight',
                        fill: '#64748b',
                        fontSize: 11,
                      }}
                    />
                  )}
                  <Area
                    type="monotone"
                    dataKey="score"
                    stroke="#2563eb"
                    strokeWidth={2.5}
                    fill="url(#studentScoreGradient)"
                    dot={{ r: 4.5, fill: '#ffffff', stroke: '#2563eb', strokeWidth: 2.5 }}
                    activeDot={{ r: 6.5, fill: '#2563eb', stroke: '#ffffff', strokeWidth: 2 }}
                  />
                </AreaChart>
              ) : (
                <BarChart
                  data={filteredPoints}
                  margin={{ top: 12, right: 16, left: -12, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                  <XAxis
                    dataKey="pointKey"
                    tickFormatter={val => pointLabelLookup[val] || ''}
                    tick={{ fill: '#64748b', fontSize: 11 }}
                    axisLine={{ stroke: '#cbd5e1' }}
                    tickLine={false}
                    interval="preserveStartEnd"
                  />
                  <YAxis
                    domain={[0, 100]}
                    ticks={[0, 25, 50, 75, 100]}
                    tick={{ fill: '#64748b', fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip content={renderTooltip} cursor={{ fill: '#f1f5f9' }} />
                  {filteredPoints.length >= 2 && (
                    <ReferenceLine
                      y={stats.avg}
                      stroke="#94a3b8"
                      strokeDasharray="4 4"
                      label={{
                        value: `Rata-rata ${stats.avg.toFixed(1)}`,
                        position: 'insideTopRight',
                        fill: '#64748b',
                        fontSize: 11,
                      }}
                    />
                  )}
                  <Bar
                    dataKey="score"
                    fill="#2563eb"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={44}
                  />
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>

          {/* Subject Breakdown Summary when viewing All Subjects & >= 2 subjects */}
          {effectiveSubject === 'ALL' && subjectOptions.length >= 2 && (
            <div className="mt-5 pt-5 border-t border-slate-100">
              <div className="flex items-center justify-between mb-3">
                <h5 className="text-xs font-bold text-slate-700">
                  Rata-Rata per Mata Pelajaran
                </h5>
                <span className="text-[11px] text-slate-500">
                  Klik mata pelajaran untuk memfilter grafik
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3">
                {subjectOptions.map(sub => {
                  const pct = Math.max(0, Math.min(100, sub.avg));
                  return (
                    <button
                      key={sub.key}
                      type="button"
                      onClick={() => setSelectedSubject(sub.key)}
                      className="text-left group py-1.5 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-slate-700 group-hover:text-blue-600 transition-colors truncate">
                          {sub.name}
                        </span>
                        <span className="font-mono font-bold text-slate-900 tabular-nums shrink-0">
                          {sub.avg.toFixed(1)}
                          <span className="font-sans font-normal text-slate-400 ml-1">
                            ({sub.count})
                          </span>
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-blue-600 group-hover:bg-blue-700 rounded-full transition-all duration-200"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
};
