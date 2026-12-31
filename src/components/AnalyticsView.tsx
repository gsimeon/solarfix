import { apiFetch } from '../lib/apiAuth';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Database, Download, FileDown } from 'lucide-react';
import {
  AnalyticsSnapshot,
  CallSessionRecord,
  ComplianceSettings,
  EpcTenant,
  HistoricalFaultRatePoint,
} from '../shared/solarData';
import { exportComplianceAndQaAuditPdf } from '../lib/auditPdfExport';
import { ExecutiveBriefingCard } from './ExecutiveBriefingCard';

interface AnalyticsViewProps {
  activeTenant: EpcTenant;
  initialAnalytics: AnalyticsSnapshot | null;
  compliance: ComplianceSettings;
  callSessions: CallSessionRecord[];
}

const OUTCOME_COLORS = ['#059669', '#D97706', '#0F172A'];
const LANG_BAR_COLOR = '#0F172A';
const FAULT_BAR_COLOR = '#D97706';

type FaultSeriesKey = 'totalFaultRatePct' | 'e031RatePct' | 'g202RatePct' | 'b114RatePct';

const FAULT_SERIES_META: Array<{
  key: FaultSeriesKey;
  label: string;
  color: string;
  strokeDasharray?: string;
}> = [
  { key: 'totalFaultRatePct', label: 'Total Rate', color: '#0F172A' },
  { key: 'e031RatePct', label: 'E-031 Overvoltage', color: '#D97706' },
  { key: 'g202RatePct', label: 'G-202 CT Drift', color: '#475569', strokeDasharray: '4 3' },
  { key: 'b114RatePct', label: 'B-114 DC Arc-Fault', color: '#DC2626' },
];

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  activeTenant,
  initialAnalytics,
  compliance,
  callSessions,
}) => {
  const [analytics, setAnalytics] = useState<AnalyticsSnapshot | null>(initialAnalytics);
  const [downloadingSql, setDownloadingSql] = useState(false);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);
  const [rangeDays, setRangeDays] = useState<7 | 14>(7);
  const [visibleFaultSeries, setVisibleFaultSeries] = useState<Record<FaultSeriesKey, boolean>>({
    totalFaultRatePct: true,
    e031RatePct: true,
    g202RatePct: true,
    b114RatePct: true,
  });

  useEffect(() => {
    let cancelled = false;
    apiFetch(`/api/analytics?tenantId=${encodeURIComponent(activeTenant.tenantId)}`)
      .then((res) => res.json())
      .then((data: AnalyticsSnapshot) => {
        if (!cancelled) setAnalytics(data);
      })
      .catch(() => {
        // Retain prior snapshot
      });
    return () => {
      cancelled = true;
    };
  }, [activeTenant.tenantId, initialAnalytics]);

  const scopedSessions = useMemo(() => {
    if (activeTenant.tenantId === 'EPC-ALL') return callSessions;
    return callSessions.filter((s) => s.tenantId === activeTenant.tenantId);
  }, [callSessions, activeTenant.tenantId]);

  const slicedTrend = useMemo(() => {
    if (!analytics?.dailyTrend) return [];
    const list = analytics.dailyTrend;
    return list.length > rangeDays ? list.slice(list.length - rangeDays) : list;
  }, [analytics, rangeDays]);

  const yieldAndExportData = useMemo(() => {
    let cumulative = 0;
    return slicedTrend.map((d) => {
      const exportVal = Number(d.gridExportSavingsUsd ?? 0);
      cumulative = Number((cumulative + exportVal).toFixed(2));
      const actual = Number(d.inverterYieldKwh ?? 0);
      const baseline = Number(d.baselineYieldKwh ?? actual);
      const recoveryPct = baseline > 0 ? Math.round((actual / baseline) * 1000) / 10 : 100;
      return {
        ...d,
        inverterYieldKwh: actual,
        baselineYieldKwh: baseline,
        gridExportSavingsUsd: exportVal,
        cumulativeExportSavings: cumulative,
        recoveryPct,
      };
    });
  }, [slicedTrend]);

  const faultRateSeries = useMemo<HistoricalFaultRatePoint[]>(() => {
    const raw = analytics?.historicalFaultRates ?? [];
    if (raw.length === 0) {
      return slicedTrend.map((d) => ({
        day: d.day,
        e031RatePct: Number(((d.faultRatePct ?? 2.4) * 0.5).toFixed(1)),
        g202RatePct: Number(((d.faultRatePct ?? 2.4) * 0.35).toFixed(1)),
        b114RatePct: Number(((d.faultRatePct ?? 2.4) * 0.15).toFixed(1)),
        totalFaultRatePct: Number((d.faultRatePct ?? 2.4).toFixed(1)),
      }));
    }
    return raw.length > rangeDays ? raw.slice(raw.length - rangeDays) : raw;
  }, [analytics, slicedTrend, rangeDays]);

  const rangeMetrics = useMemo(() => {
    const resolvedRemotely = slicedTrend.reduce((s, d) => s + d.resolvedRemotely, 0);
    const dispatchedCount = slicedTrend.reduce((s, d) => s + d.dispatched, 0);
    const escalatedCount = slicedTrend.reduce((s, d) => s + d.escalated, 0);
    const totalCalls = resolvedRemotely + dispatchedCount + escalatedCount;
    const totalSavingsUsd = slicedTrend.reduce((s, d) => s + d.savingsUsd, 0);
    const totalYieldKwh = yieldAndExportData.reduce((s, d) => s + d.inverterYieldKwh, 0);
    const totalBaselineKwh = yieldAndExportData.reduce((s, d) => s + d.baselineYieldKwh, 0);
    const performanceRatioPct =
      totalBaselineKwh > 0 ? Number(((totalYieldKwh / totalBaselineKwh) * 100).toFixed(1)) : 100;
    const totalExportSavings = Number(
      yieldAndExportData.reduce((s, d) => s + d.gridExportSavingsUsd, 0).toFixed(2)
    );
    const avgFaultRatePct =
      faultRateSeries.length > 0
        ? Number(
            (
              faultRateSeries.reduce((s, d) => s + d.totalFaultRatePct, 0) /
              faultRateSeries.length
            ).toFixed(2)
          )
        : 0;
    const deflectionRatePct =
      totalCalls > 0 ? Math.round((resolvedRemotely / totalCalls) * 100) : 0;

    return {
      resolvedRemotely,
      dispatchedCount,
      escalatedCount,
      totalCalls,
      deflectionRatePct,
      totalSavingsUsd,
      totalYieldKwh,
      performanceRatioPct,
      totalExportSavings,
      avgFaultRatePct,
    };
  }, [slicedTrend, yieldAndExportData, faultRateSeries]);

  const handleToggleFaultSeries = (key: FaultSeriesKey) => {
    setVisibleFaultSeries((prev) => {
      const activeCount = Object.values(prev).filter(Boolean).length;
      if (prev[key] && activeCount === 1) return prev;
      return { ...prev, [key]: !prev[key] };
    });
  };

  const handleDownloadAuditPdf = () => {
    if (!analytics) return;
    const filename = exportComplianceAndQaAuditPdf({
      tenant: activeTenant,
      compliance,
      callSessions: scopedSessions,
      analytics: {
        ...analytics,
        totalCalls: rangeMetrics.totalCalls,
        resolvedRemotely: rangeMetrics.resolvedRemotely,
        dispatchedCount: rangeMetrics.dispatchedCount,
        escalatedCount: rangeMetrics.escalatedCount,
        deflectionRatePct: rangeMetrics.deflectionRatePct,
        totalSavingsUsd: rangeMetrics.totalSavingsUsd,
        totalInverterYieldKwh: rangeMetrics.totalYieldKwh,
        totalGridExportSavingsUsd: rangeMetrics.totalExportSavings,
        avgFaultRatePct: rangeMetrics.avgFaultRatePct,
      },
      windowLabel: `${rangeDays}-Day Rolling Window`,
    });
    setPdfNotice(`Downloaded ${filename}`);
    window.setTimeout(() => setPdfNotice(null), 4000);
  };

  const handleDownloadSqlite = async () => {
    setDownloadingSql(true);
    try {
      const res = await apiFetch('/api/export/sqlite-schema');
      if (!res.ok) throw new Error('Could not export SQLite schema.');
      const sqlText = await res.text();
      const blob = new Blob([sqlText], { type: 'application/sql;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'solarfix_sqlite_schema.sql';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setPdfNotice('Could not export SQLite schema.');
      window.setTimeout(() => setPdfNotice(null), 4000);
    } finally {
      setDownloadingSql(false);
    }
  };

  if (!analytics) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center text-sm text-slate-500">
        Loading inverter yield, grid export savings, and fault analytics…
      </div>
    );
  }

  const outcomePieData = [
    { name: 'Resolved by Voice AI', value: rangeMetrics.resolvedRemotely },
    { name: 'Certified Dispatch', value: rangeMetrics.dispatchedCount },
    { name: 'Warm Human Handoff', value: rangeMetrics.escalatedCount },
  ];

  const curr = activeTenant.currencySymbol;

  return (
    <div className="space-y-6">
      {/* Toolbar: Window Selector + Audit PDF Export */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">
            Energy Yield, Export Savings & Resolution Analytics
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {activeTenant.name} · {activeTenant.gridStandard} · Tariff {curr}
            {activeTenant.tariffPerKwh.toFixed(2)}/kWh
            {activeTenant.tenantId === 'EPC-ALL' ? ' · Indicative FX normalized to USD' : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {pdfNotice && (
            <span className="text-xs text-emerald-700 font-medium">{pdfNotice}</span>
          )}
          <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200">
            {([7, 14] as const).map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => setRangeDays(days)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  rangeDays === days
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {days} Days
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleDownloadAuditPdf}
            className="h-9 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <FileDown className="w-3.5 h-3.5 text-amber-400" />
            Export Audit PDF
          </button>
        </div>
      </div>

      {/* Explicit data-basis notice distinguishing demo baselines from verified measurements */}
      <div className="px-4 py-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
        <span>
          <strong>Data Basis:</strong> Historical trends, energy yield, and truck-roll savings below
          combine a seeded <strong>demo baseline</strong> with <strong>illustrative estimates</strong>.
          Simulated recovery commands are excluded from verified resolution counts.
        </span>
        <span className="font-mono text-[11px] text-amber-800 whitespace-nowrap">
          Basis: {analytics.savingsBasis === 'verified' ? 'Verified' : 'Demo baseline'}
        </span>
      </div>

      {/* 30-Second Spoken Executive Morning Briefing */}
      <ExecutiveBriefingCard activeTenant={activeTenant} />

      {/* Top KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">{rangeDays}-Day Inverter Yield (Demo baseline)</p>
          <p className="text-2xl font-bold text-slate-900 mt-1 font-mono tabular-nums">
            {rangeMetrics.totalYieldKwh.toLocaleString()} kWh
          </p>
          <p className="text-xs text-amber-700 font-medium mt-1 font-mono tabular-nums">
            {rangeMetrics.performanceRatioPct}% of baseline target
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">{rangeDays}-Day Grid Export Savings (Estimate)</p>
          <p className="text-2xl font-bold text-emerald-700 mt-1 font-mono tabular-nums">
            {curr}
            {rangeMetrics.totalExportSavings.toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </p>
          <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            Illustrative @ {curr}
            {activeTenant.tariffPerKwh.toFixed(2)}/kWh
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">{rangeDays}-Day Truck-Roll Savings (Estimate)</p>
          <p className="text-2xl font-bold text-slate-900 mt-1 font-mono tabular-nums">
            {curr}
            {rangeMetrics.totalSavingsUsd.toLocaleString()}
          </p>
          <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            {rangeMetrics.deflectionRatePct}% demo deflection ({rangeMetrics.resolvedRemotely} calls)
            {(analytics.simulatedRecoveries ?? 0) > 0
              ? ` · ${analytics.simulatedRecoveries} simulated demo (excluded)`
              : ''}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Avg Historical Fault Rate (Demo baseline)</p>
          <p
            className={`text-2xl font-bold mt-1 font-mono tabular-nums ${
              rangeMetrics.avgFaultRatePct > 4 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {rangeMetrics.avgFaultRatePct}%
          </p>
          <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            SLA ceiling: 4.0% · {analytics.avgResolutionSec}s avg fix
          </p>
        </div>
      </div>

      {/* Primary Energy Charts: Daily Inverter Yield & Grid Export Savings */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 flex flex-col">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Daily Inverter Yield (kWh) · Demo baseline
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Modeled AC generation vs. expected irradiance baseline
              </p>
            </div>
            <span className="text-xs font-mono text-amber-700 tabular-nums">
              {rangeMetrics.performanceRatioPct}% PR
            </span>
          </div>

          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={yieldAndExportData}
                margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="yieldActualFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#D97706" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#D97706" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="day"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tickFormatter={(v: number) => `${v}`}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                  width={44}
                />
                <Tooltip
                  formatter={(value, name) => {
                    const num = Number(value ?? 0);
                    return [`${num.toLocaleString()} kWh`, String(name)];
                  }}
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#E2E8F0',
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 12, paddingTop: 10 }} />
                <Area
                  type="monotone"
                  dataKey="baselineYieldKwh"
                  name="Baseline Target"
                  stroke="#94A3B8"
                  strokeWidth={1.75}
                  strokeDasharray="5 4"
                  fill="none"
                />
                <Area
                  type="monotone"
                  dataKey="inverterYieldKwh"
                  name="Actual Inverter Yield"
                  stroke="#D97706"
                  strokeWidth={2.5}
                  fill="url(#yieldActualFill)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 flex flex-col">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Grid Export Savings ({curr}) · Illustrative estimate
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Modeled net-metering export credit &amp; cumulative total
              </p>
            </div>
            <span className="text-xs font-mono text-emerald-700 tabular-nums">
              {curr}
              {rangeMetrics.totalExportSavings.toFixed(2)} total
            </span>
          </div>

          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={yieldAndExportData}
                margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="day"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="daily"
                  tickFormatter={(v: number) => `${curr}${v}`}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                  width={46}
                />
                <YAxis
                  yAxisId="cum"
                  orientation="right"
                  tickFormatter={(v: number) => `${curr}${Math.round(v)}`}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                  width={52}
                />
                <Tooltip
                  formatter={(value, name) => {
                    const num = Number(value ?? 0);
                    return [
                      `${curr}${num.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}`,
                      String(name),
                    ];
                  }}
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#E2E8F0',
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 12, paddingTop: 10 }} />
                <Bar
                  yAxisId="daily"
                  dataKey="gridExportSavingsUsd"
                  name="Daily Export Credit"
                  fill="#059669"
                  radius={[4, 4, 0, 0]}
                  barSize={rangeDays === 7 ? 28 : 16}
                />
                <Line
                  yAxisId="cum"
                  type="monotone"
                  dataKey="cumulativeExportSavings"
                  name="Cumulative Savings"
                  stroke="#0F172A"
                  strokeWidth={2.25}
                  dot={{ r: 3, fill: '#0F172A' }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Historical Fault Rates Multi-Series Chart with Interactive Toggle Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Historical Fault Rates by Fault Code (%) · Demo baseline
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Seeded baseline frequency + live active faults · Click a series to isolate
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {FAULT_SERIES_META.map((s) => {
              const active = visibleFaultSeries[s.key];
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => handleToggleFaultSeries(s.key)}
                  className={`px-2.5 py-1 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-slate-900 border-slate-900 text-white'
                      : 'bg-white border-slate-200 text-slate-500 hover:text-slate-800'
                  }`}
                >
                  <span
                    className="w-2 h-2 rounded-xs shrink-0"
                    style={{ backgroundColor: s.color }}
                  />
                  {s.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="h-[260px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={faultRateSeries}
              margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
              <XAxis
                dataKey="day"
                tick={{ fontSize: 11, fill: '#64748B' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tickFormatter={(v: number) => `${v}%`}
                tick={{ fontSize: 11, fill: '#64748B' }}
                axisLine={false}
                tickLine={false}
                width={42}
                domain={[0, 'auto']}
              />
              <Tooltip
                formatter={(value, name) => [`${Number(value ?? 0).toFixed(1)}%`, String(name)]}
                contentStyle={{
                  backgroundColor: '#FFFFFF',
                  borderColor: '#E2E8F0',
                  borderRadius: 8,
                  fontSize: 12,
                }}
              />
              <ReferenceLine
                y={4.0}
                stroke="#DC2626"
                strokeDasharray="4 4"
                label={{
                  value: 'SLA Limit 4.0%',
                  position: 'insideTopRight',
                  fill: '#B91C1C',
                  fontSize: 11,
                }}
              />
              {FAULT_SERIES_META.map(
                (s) =>
                  visibleFaultSeries[s.key] && (
                    <Line
                      key={s.key}
                      type="monotone"
                      dataKey={s.key}
                      name={s.label}
                      stroke={s.color}
                      strokeWidth={s.key === 'totalFaultRatePct' ? 2.5 : 1.9}
                      strokeDasharray={s.strokeDasharray}
                      dot={{ r: 3, fill: s.color }}
                      activeDot={{ r: 5 }}
                    />
                  )
              )}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Truck-Roll Deflection & Outcome Mix Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-6 flex flex-col">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-5">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Daily Truck-Roll Deflection &amp; Savings (Illustrative)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {activeTenant.name} · Demo baseline + verified fixes vs. dispatches
              </p>
            </div>
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              {curr}240 avg dispatch cost
            </span>
          </div>

          <div className="h-[270px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={slicedTrend}
                margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="day"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="calls"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="usd"
                  orientation="right"
                  tickFormatter={(v: number) => `${curr}${(v / 1000).toFixed(1)}k`}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#E2E8F0',
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 12, paddingTop: 12 }} />
                <Bar
                  yAxisId="calls"
                  dataKey="resolvedRemotely"
                  name="Resolved by Voice"
                  fill="#059669"
                  radius={[4, 4, 0, 0]}
                  barSize={rangeDays === 7 ? 24 : 14}
                />
                <Bar
                  yAxisId="calls"
                  dataKey="dispatched"
                  name="Tech Dispatched"
                  fill="#D97706"
                  radius={[4, 4, 0, 0]}
                  barSize={rangeDays === 7 ? 24 : 14}
                />
                <Line
                  yAxisId="usd"
                  type="monotone"
                  dataKey="savingsUsd"
                  name={`Savings (${curr})`}
                  stroke="#0F172A"
                  strokeWidth={2.5}
                  dot={{ r: 3.5, fill: '#0F172A' }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-6 flex flex-col">
          <div className="mb-4">
            <h2 className="text-base font-bold text-slate-900">Resolution Outcome Mix</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Live session &amp; {rangeDays}-day rolling split
            </p>
          </div>

          <div className="h-[210px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={outcomePieData}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={54}
                  outerRadius={84}
                  paddingAngle={2}
                >
                  {outcomePieData.map((entry, idx) => (
                    <Cell key={entry.name} fill={OUTCOME_COLORS[idx % OUTCOME_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#E2E8F0',
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-auto space-y-2 pt-3 border-t border-slate-100 text-xs">
            {outcomePieData.map((item, idx) => (
              <div key={item.name} className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 text-slate-700">
                  <span
                    className="w-2.5 h-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: OUTCOME_COLORS[idx] }}
                  />
                  {item.name}
                </span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {item.value}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom Row: Language Volume & Fault Savings */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6">
          <h3 className="text-sm font-bold text-slate-900 mb-1">
            Global Call Volume by Language
          </h3>
          <p className="text-xs text-slate-500 mb-4">
            Auto-detected speech + live translate bridge demand
          </p>
          <div className="h-[220px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={analytics.languageBreakdown}
                layout="vertical"
                margin={{ top: 0, right: 16, left: 0, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                <XAxis
                  type="number"
                  tick={{ fontSize: 12, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  type="category"
                  dataKey="language"
                  width={38}
                  tick={{ fontSize: 12, fill: '#0F172A', fontWeight: 600 }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#E2E8F0',
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
                <Bar
                  dataKey="calls"
                  name="Calls"
                  fill={LANG_BAR_COLOR}
                  radius={[0, 4, 4, 0]}
                  barSize={20}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6">
          <h3 className="text-sm font-bold text-slate-900 mb-1">
            Avoided Dispatch Cost by Fault Code
          </h3>
          <p className="text-xs text-slate-500 mb-4">
            Remote fixes &amp; pre-diagnosed arc-fault dispatches ({curr})
          </p>
          <div className="h-[220px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={analytics.faultSavingsBreakdown}
                margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="faultCode"
                  tick={{ fontSize: 12, fill: '#0F172A', fontWeight: 600 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tickFormatter={(v: number) => `${curr}${(v / 1000).toFixed(1)}k`}
                  tick={{ fontSize: 12, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#E2E8F0',
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
                <Bar
                  dataKey="savingsUsd"
                  name={`Saved (${curr})`}
                  fill={FAULT_BAR_COLOR}
                  radius={[4, 4, 0, 0]}
                  barSize={42}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Exportable SQLite Schema Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 max-w-2xl">
          <div className="w-10 h-10 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
            <Database className="w-5 h-5 text-slate-800" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Exportable SQLite Relational Schema + Live Demo Snapshot
            </h3>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Fast demo runtime persists immediately without external setup. Export the normalized
              10-table SQLite DDL (<span className="font-mono text-slate-800">backend/schema.sql</span>)
              pre-filled with your current session&apos;s sites, dispatches, and whisper briefs for
              FastAPI production handoff.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={downloadingSql}
          onClick={() => void handleDownloadSqlite()}
          className="h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-4 h-4 text-amber-400" />
          {downloadingSql ? 'Exporting…' : 'Export SQLite Schema (.sql)'}
        </button>
      </div>
    </div>
  );
};
