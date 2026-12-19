import React, { useMemo, useState } from 'react';
import { geoNaturalEarth1, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import worldAtlas from 'world-atlas/countries-110m.json';
import {
  AlertTriangle,
  Battery,
  CheckCircle2,
  ClipboardCheck,
  CloudLightning,
  FileText,
  Globe2,
  MapPin,
  Zap,
} from 'lucide-react';
import {
  DispatchTicket,
  isRtlLanguage,
  LANGUAGE_LABELS,
  PredictiveRiskSite,
  SolarSite,
  StormOutageState,
  StormPrioritySite,
} from '../shared/solarData';

interface GlobalFleetMapProps {
  sites: SolarSite[];
  stormSurge: StormOutageState;
  stormPriorityQueue: StormPrioritySite[];
  predictiveRisks: PredictiveRiskSite[];
  tickets: DispatchTicket[];
  onOpenWarranty: (siteId: string) => void;
  onSignOffTicket: (ticket: DispatchTicket) => void;
}

type MapLayer = 'all' | 'faults' | 'storm' | 'risk';

const MAP_WIDTH = 860;
const MAP_HEIGHT = 390;

export const GlobalFleetMap: React.FC<GlobalFleetMapProps> = ({
  sites,
  stormSurge,
  stormPriorityQueue,
  predictiveRisks,
  tickets,
  onOpenWarranty,
  onSignOffTicket,
}) => {
  const [activeLayer, setActiveLayer] = useState<MapLayer>('all');
  const [selectedSiteId, setSelectedSiteId] = useState<string>(sites[0]?.siteId ?? 'SF-2088');

  const countries = useMemo(() => {
    const topo = worldAtlas as unknown as Topology<{ countries: GeometryCollection }>;
    const geo = feature(topo, topo.objects.countries);
    return geo.features.filter((f) => String(f.id) !== '010'); // Hide Antarctica for tighter solar belt focus
  }, []);

  const { pathGenerator, projection } = useMemo(() => {
    const proj = geoNaturalEarth1()
      .scale(168)
      .translate([MAP_WIDTH / 2, MAP_HEIGHT / 2 + 22]);
    return { pathGenerator: geoPath(proj), projection: proj };
  }, []);

  const riskBySiteId = useMemo(() => {
    const map = new Map<string, PredictiveRiskSite>();
    for (const r of predictiveRisks) {
      map.set(r.site.siteId, r);
    }
    return map;
  }, [predictiveRisks]);

  const stormBySiteId = useMemo(() => {
    const map = new Map<string, StormPrioritySite>();
    for (const s of stormPriorityQueue) {
      map.set(s.site.siteId, s);
    }
    return map;
  }, [stormPriorityQueue]);

  const plottedSites = useMemo(() => {
    return sites
      .filter((s) => typeof s.lat === 'number' && typeof s.lng === 'number')
      .map((s) => {
        const pt = projection([s.lng!, s.lat!]);
        const risk = riskBySiteId.get(s.siteId);
        const storm = stormBySiteId.get(s.siteId);
        return {
          site: s,
          x: pt ? pt[0] : MAP_WIDTH / 2,
          y: pt ? pt[1] : MAP_HEIGHT / 2,
          risk,
          storm,
        };
      })
      .filter((item) => {
        if (activeLayer === 'faults') return item.site.activeFaultCode !== null;
        if (activeLayer === 'storm') return Boolean(item.storm);
        if (activeLayer === 'risk') {
          return item.risk ? item.risk.riskScore >= 40 : item.site.activeFaultCode !== null;
        }
        return true;
      });
  }, [sites, projection, riskBySiteId, stormBySiteId, activeLayer]);

  const selectedEntry = useMemo(() => {
    const match = sites.find((s) => s.siteId === selectedSiteId);
    const site = match ?? plottedSites[0]?.site ?? sites[0] ?? null;
    if (!site) return null;
    const openTicket = tickets.find(
      (t) =>
        t.siteId === site.siteId &&
        (t.status === 'scheduled' || t.status === 'in_triage')
    );
    return {
      site,
      risk: riskBySiteId.get(site.siteId) ?? null,
      storm: stormBySiteId.get(site.siteId) ?? null,
      openTicket: openTicket ?? null,
    };
  }, [sites, plottedSites, selectedSiteId, tickets, riskBySiteId, stormBySiteId]);

  const faultCount = sites.filter((s) => s.activeFaultCode !== null).length;
  const criticalRiskCount = predictiveRisks.filter((r) => r.riskTier === 'critical').length;

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Globe2 className="w-4 h-4 text-amber-600 shrink-0" />
            <h2 className="text-sm font-bold text-slate-900">
              Global Fleet Map &amp; Outage Heatmap
            </h2>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              · {sites.length} sites · {faultCount} fault{faultCount === 1 ? '' : 's'}
              {criticalRiskCount > 0 ? ` · ${criticalRiskCount} high risk` : ''}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Offline-capable vector map plotting live inverter status, storm-surge intensity, and predicted failure risk across NA, EU, LATAM, MENA, and APAC.
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-lg shrink-0">
          {(
            [
              { id: 'all', label: 'All Sites' },
              { id: 'faults', label: 'Active Faults' },
              { id: 'storm', label: 'Storm Surge' },
              { id: 'risk', label: 'Risk Heatmap' },
            ] as const
          ).map((layer) => (
            <button
              key={layer.id}
              type="button"
              onClick={() => setActiveLayer(layer.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeLayer === layer.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {layer.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
        {/* Map Canvas */}
        <div className="lg:col-span-8 bg-slate-50 border-b lg:border-b-0 lg:border-r border-slate-200 relative p-4">
          <svg
            viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
            className="w-full h-auto block select-none"
            role="img"
            aria-label="Global solar fleet telemetry map showing active outages and risk heatmap"
          >
            <defs>
              <radialGradient id="heat-critical" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#DC2626" stopOpacity="0.45" />
                <stop offset="55%" stopColor="#DC2626" stopOpacity="0.16" />
                <stop offset="100%" stopColor="#DC2626" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="heat-warning" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#D97706" stopOpacity="0.38" />
                <stop offset="55%" stopColor="#D97706" stopOpacity="0.12" />
                <stop offset="100%" stopColor="#D97706" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="heat-online" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#16A34A" stopOpacity="0.22" />
                <stop offset="100%" stopColor="#16A34A" stopOpacity="0" />
              </radialGradient>
            </defs>

            {/* Subtle latitude reference lines */}
            {[95, 195, 295].map((y) => (
              <line
                key={y}
                x1={0}
                y1={y}
                x2={MAP_WIDTH}
                y2={y}
                stroke="#E2E8F0"
                strokeWidth="0.75"
                strokeDasharray="3 5"
              />
            ))}

            {/* World landmass paths */}
            <g>
              {countries.map((country, idx) => {
                const d = pathGenerator(country);
                if (!d) return null;
                return (
                  <path
                    key={String(country.id ?? idx)}
                    d={d}
                    fill="#E2E8F0"
                    stroke="#F8FAFC"
                    strokeWidth="0.6"
                  />
                );
              })}
            </g>

            {/* Heatmap halos */}
            <g pointerEvents="none">
              {plottedSites.map(({ site, x, y, risk, storm }) => {
                const isCritical =
                  site.activeFaultCode === 'B-114' ||
                  risk?.riskTier === 'critical' ||
                  storm?.tier === 'critical';
                const isWarning =
                  site.activeFaultCode !== null ||
                  risk?.riskTier === 'elevated' ||
                  Boolean(storm);
                const radius =
                  activeLayer === 'risk'
                    ? 24 + ((risk?.riskScore ?? 30) / 100) * 34
                    : activeLayer === 'storm' && stormSurge.active
                      ? 44
                      : isCritical
                        ? 42
                        : isWarning
                          ? 32
                          : 20;
                const fill = isCritical
                  ? 'url(#heat-critical)'
                  : isWarning
                    ? 'url(#heat-warning)'
                    : 'url(#heat-online)';
                return <circle key={`heat-${site.siteId}`} cx={x} cy={y} r={radius} fill={fill} />;
              })}
            </g>

            {/* Interactive site pins */}
            <g>
              {plottedSites.map(({ site, x, y, risk, storm }) => {
                const isSelected = selectedEntry?.site.siteId === site.siteId;
                const isCritical =
                  site.activeFaultCode === 'B-114' ||
                  risk?.riskTier === 'critical' ||
                  storm?.tier === 'critical';
                const isFault = site.activeFaultCode !== null;
                const fill = isCritical ? '#DC2626' : isFault ? '#D97706' : '#16A34A';
                const showLabel = isSelected || isCritical || activeLayer !== 'all';

                return (
                  <g
                    key={site.siteId}
                    transform={`translate(${x}, ${y})`}
                    className="cursor-pointer"
                    onClick={() => setSelectedSiteId(site.siteId)}
                    role="button"
                    tabIndex={0}
                    aria-label={`${site.siteId} ${site.city ?? site.region}, ${
                      isFault ? `fault ${site.activeFaultCode}` : 'online'
                    }`}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedSiteId(site.siteId);
                      }
                    }}
                  >
                    {isSelected && (
                      <circle
                        r={12}
                        fill="none"
                        stroke="#0F172A"
                        strokeWidth={2}
                      />
                    )}
                    {isCritical && (
                      <circle
                        r={8}
                        fill="none"
                        stroke="#DC2626"
                        strokeWidth={1.5}
                        opacity={0.75}
                      />
                    )}
                    <circle
                      r={isSelected ? 6.5 : 5}
                      fill={fill}
                      stroke="#FFFFFF"
                      strokeWidth={1.75}
                    />
                    {showLabel && (
                      <g transform="translate(0, -14)">
                        <rect
                          x={-28}
                          y={-12}
                          width={56}
                          height={15}
                          rx={4}
                          fill={isSelected ? '#0F172A' : '#FFFFFF'}
                          stroke={isSelected ? '#0F172A' : '#CBD5E1'}
                          strokeWidth={0.8}
                        />
                        <text
                          textAnchor="middle"
                          y={-1.5}
                          fontSize={8.5}
                          fontFamily="JetBrains Mono, monospace"
                          fontWeight={600}
                          fill={isSelected ? '#FBBF24' : '#0F172A'}
                        >
                          {site.siteId}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}
            </g>
          </svg>

          {/* Compact Legend */}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-red-600 inline-block" />
                Critical / Arc-Fault
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-600 inline-block" />
                Warning / Trip
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 inline-block" />
                Online Nominal
              </span>
            </div>
            {stormSurge.active && (
              <span className="inline-flex items-center gap-1 font-semibold text-red-700">
                <CloudLightning className="w-3.5 h-3.5" />
                Surge: {stormSurge.stormName}
              </span>
            )}
          </div>
        </div>

        {/* Selected Site Inspector */}
        <div className="lg:col-span-4 p-5 flex flex-col justify-between gap-4 bg-white">
          {selectedEntry ? (
            <>
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono font-semibold text-slate-900">
                        {selectedEntry.site.siteId}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{selectedEntry.site.region}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {LANGUAGE_LABELS[selectedEntry.site.preferredLanguage]}
                        {isRtlLanguage(selectedEntry.site.preferredLanguage) ? ' (RTL)' : ''}
                      </span>
                    </div>
                    <h3 className="text-base font-bold text-slate-900 mt-0.5">
                      {selectedEntry.site.customerName}
                    </h3>
                    <p className="text-xs text-slate-500 inline-flex items-center gap-1 mt-0.5">
                      <MapPin className="w-3 h-3 text-slate-400" />
                      {selectedEntry.site.city ?? selectedEntry.site.address}
                    </p>
                  </div>
                  {selectedEntry.site.activeFaultCode ? (
                    <span className="inline-flex items-center gap-1 text-xs font-mono font-semibold text-red-700 shrink-0">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {selectedEntry.site.activeFaultCode}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 shrink-0">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Online
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3 pt-3 border-t border-slate-100 text-xs">
                  <div>
                    <p className="text-slate-500">Inverter</p>
                    <p className="font-semibold text-slate-900 mt-0.5">
                      {selectedEntry.site.inverterBrand}
                    </p>
                    <p className="text-slate-500 truncate">{selectedEntry.site.inverterModel}</p>
                  </div>
                  <div>
                    <p className="text-slate-500">Grid Standard</p>
                    <p className="font-mono text-slate-900 mt-0.5">
                      {selectedEntry.site.gridVoltageV.toFixed(1)}V ·{' '}
                      {selectedEntry.site.gridFrequencyHz}Hz
                    </p>
                    <p className="text-slate-500 truncate">{selectedEntry.site.gridStandard}</p>
                  </div>
                  <div>
                    <p className="text-slate-500 inline-flex items-center gap-1">
                      <Battery className="w-3 h-3 text-slate-400" />
                      Battery SoC
                    </p>
                    <p className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                      {selectedEntry.site.batterySocPct}%
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500 inline-flex items-center gap-1">
                      <Zap className="w-3 h-3 text-slate-400" />
                      Risk Score
                    </p>
                    <p
                      className={`font-mono font-semibold tabular-nums mt-0.5 ${
                        selectedEntry.risk?.riskTier === 'critical'
                          ? 'text-red-700'
                          : selectedEntry.risk?.riskTier === 'elevated'
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                      }`}
                    >
                      {selectedEntry.risk ? `${selectedEntry.risk.riskScore} / 100` : 'Nominal'}
                    </p>
                  </div>
                </div>

                {selectedEntry.risk && (
                  <div className="pt-3 border-t border-slate-100 text-xs">
                    <p className="font-semibold text-slate-800">Predicted Window</p>
                    <p className="text-slate-600 mt-0.5">
                      {selectedEntry.risk.estimatedDaysToFailure} ·{' '}
                      {selectedEntry.risk.recommendedAction}
                    </p>
                  </div>
                )}

                {selectedEntry.storm && (
                  <div className="pt-3 border-t border-slate-100 text-xs">
                    <p className="font-semibold text-red-700">
                      Storm Queue Priority: {selectedEntry.storm.priorityScore}/100 (
                      {selectedEntry.storm.tier})
                    </p>
                    <p className="text-slate-600 mt-0.5">
                      {selectedEntry.storm.reasons.join(' · ')}
                    </p>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => onOpenWarranty(selectedEntry.site.siteId)}
                  className="flex-1 h-9 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5 text-amber-600" />
                  Warranty Packet
                </button>
                {selectedEntry.openTicket && (
                  <button
                    type="button"
                    onClick={() => onSignOffTicket(selectedEntry.openTicket!)}
                    className="flex-1 h-9 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <ClipboardCheck className="w-3.5 h-3.5 text-amber-400" />
                    Sign Off
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="text-xs text-slate-500 py-8 text-center">
              Select a site marker on the map to inspect live telemetry.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
