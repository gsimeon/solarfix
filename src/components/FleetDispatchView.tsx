import { apiFetch } from '../lib/apiAuth';
import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  CloudLightning,
  FileDown,
  FileText,
  PhoneOutgoing,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Wifi,
  WifiOff,
  Wrench,
  X,
} from 'lucide-react';
import {
  AnalyticsSnapshot,
  CallSessionRecord,
  ComplianceSettings,
  DATA_RESIDENCY_LABELS,
  DataResidencyRegion,
  DispatchTicket,
  EpcTenant,
  FAULT_CATALOG,
  JURISDICTION_COMPLIANCE_MATRIX,
  OemConnector,
  PredictiveRiskSite,
  SolarSite,
  StormOutageState,
  StormPrioritySite,
  VanInventoryItem,
  WorkspaceRole,
} from '../shared/solarData';
import { exportComplianceAndQaAuditPdf } from '../lib/auditPdfExport';
import { QueuedSignOff } from '../lib/offlineFieldStore';
import { FieldTechSignOffModal } from './FieldTechSignOffModal';
import { GlobalFleetMap } from './GlobalFleetMap';
import { VanInventoryAndImportPanel } from './VanInventoryAndImportPanel';
import { WarrantyClaimReportModal } from './WarrantyClaimReportModal';

interface FleetDispatchViewProps {
  sites: SolarSite[];
  tickets: DispatchTicket[];
  oemConnectors: OemConnector[];
  compliance: ComplianceSettings;
  callSessions: CallSessionRecord[];
  analytics: AnalyticsSnapshot | null;
  stormSurge: StormOutageState;
  stormPriorityQueue: StormPrioritySite[];
  predictiveRisks: PredictiveRiskSite[];
  vanInventory: VanInventoryItem[];
  activeTenant: EpcTenant;
  activeRole: WorkspaceRole;
  isOnline: boolean;
  simulatedOffline: boolean;
  onToggleSimulatedOffline: () => void;
  queuedSignOffs: QueuedSignOff[];
  syncingQueue: boolean;
  onRefreshOfflineQueue: () => void;
  onSyncOfflineQueue: () => void;
  onRefreshState: () => void;
}

export const FleetDispatchView: React.FC<FleetDispatchViewProps> = ({
  sites,
  tickets,
  oemConnectors,
  compliance,
  callSessions,
  analytics,
  stormSurge,
  stormPriorityQueue,
  predictiveRisks,
  vanInventory,
  activeTenant,
  activeRole,
  isOnline,
  simulatedOffline,
  onToggleSimulatedOffline,
  queuedSignOffs,
  syncingQueue,
  onRefreshOfflineQueue,
  onSyncOfflineQueue,
  onRefreshState,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [ticketFilter, setTicketFilter] = useState<
    'all' | 'scheduled' | 'in_triage' | 'resolved_by_voice' | 'completed'
  >('all');
  const [riskFilter, setRiskFilter] = useState<'all' | 'critical' | 'elevated'>('all');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [signOffTicket, setSignOffTicket] = useState<DispatchTicket | null>(null);
  const [schedulingRiskSiteId, setSchedulingRiskSiteId] = useState<string | null>(null);
  const [riskNotice, setRiskNotice] = useState<string | null>(null);
  const [syncingOemId, setSyncingOemId] = useState<string | null>(null);
  const [stormPreset, setStormPreset] = useState<'global' | 'na' | 'eu'>('global');
  const [stormBusy, setStormBusy] = useState(false);
  const [stormNotice, setStormNotice] = useState<string | null>(null);
  const [warrantySiteId, setWarrantySiteId] = useState<string | null>(null);

  const [newSiteId, setNewSiteId] = useState(sites[0]?.siteId ?? 'SF-1042');
  const [newPriority, setNewPriority] = useState<'urgent' | 'standard'>('standard');
  const [newWindow, setNewWindow] = useState('Tomorrow 9:00 AM - 11:00 AM');
  const [newSummary, setNewSummary] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const tenantSites = useMemo(() => {
    if (activeTenant.tenantId === 'EPC-ALL') return sites;
    return sites.filter((s) => s.tenantId === activeTenant.tenantId);
  }, [sites, activeTenant.tenantId]);

  const tenantTickets = useMemo(() => {
    if (activeTenant.tenantId === 'EPC-ALL') return tickets;
    return tickets.filter((t) => t.tenantId === activeTenant.tenantId);
  }, [tickets, activeTenant.tenantId]);

  const filteredTickets = useMemo(() => {
    return tenantTickets.filter((t) => {
      if (ticketFilter !== 'all' && t.status !== ticketFilter) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        t.id.toLowerCase().includes(q) ||
        t.customerName.toLowerCase().includes(q) ||
        t.siteId.toLowerCase().includes(q) ||
        t.faultCode.toLowerCase().includes(q)
      );
    });
  }, [tenantTickets, ticketFilter, searchQuery]);

  const handleStatusChange = async (ticketId: string, status: DispatchTicket['status']) => {
    await apiFetch(`/api/tickets/${encodeURIComponent(ticketId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    onRefreshState();
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    const site = sites.find((s) => s.siteId === newSiteId);
    setSubmitting(true);
    try {
      await apiFetch('/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenantId: site?.tenantId ?? activeTenant.tenantId,
          siteId: newSiteId,
          customerName: site?.customerName ?? 'Homeowner',
          phone: site?.phone ?? 'On file',
          faultCode: site?.activeFaultCode ?? 'INSPECT',
          issueSummary: newSummary.trim() || 'Manual dispatch requested by support operator.',
          priority: newPriority,
          scheduledWindow: newWindow,
        }),
      });
      setIsModalOpen(false);
      setNewSummary('');
      onRefreshState();
    } finally {
      setSubmitting(false);
    }
  };

  const handleSyncOem = async (connectorId: string) => {
    setSyncingOemId(connectorId);
    try {
      await apiFetch('/api/oem/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectorId }),
      });
      onRefreshState();
    } finally {
      setSyncingOemId(null);
    }
  };

  const handleCompliancePatch = async (patch: Partial<ComplianceSettings>) => {
    await apiFetch('/api/compliance', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    onRefreshState();
  };

  const handleTriggerStorm = async () => {
    setStormBusy(true);
    setStormNotice(null);
    try {
      const res = await apiFetch('/api/storm-surge/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preset: stormPreset }),
      });
      if (res.ok) {
        const data = (await res.json()) as { stormSurge?: StormOutageState };
        setStormNotice(
          `${data.stormSurge?.stormName ?? 'Storm surge'} active — ${data.stormSurge?.affectedCount ?? 0} sites prioritized.`
        );
        onRefreshState();
      }
    } finally {
      setStormBusy(false);
    }
  };

  const handleDispatchStormWave = async () => {
    setStormBusy(true);
    setStormNotice(null);
    try {
      const res = await apiFetch('/api/storm-surge/dispatch-wave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: 3 }),
      });
      if (res.ok) {
        const data = (await res.json()) as { dispatched?: number };
        setStormNotice(
          `Placed ${data.dispatched ?? 0} prioritized outbound triage calls (recoverable faults cleared remotely).`
        );
        onRefreshState();
      }
    } finally {
      setStormBusy(false);
    }
  };

  const handleClearStorm = async () => {
    setStormBusy(true);
    setStormNotice(null);
    try {
      await apiFetch('/api/storm-surge/clear', { method: 'POST' });
      onRefreshState();
    } finally {
      setStormBusy(false);
    }
  };

  const scopedStormQueue = useMemo(() => {
    if (activeTenant.tenantId === 'EPC-ALL') return stormPriorityQueue;
    return stormPriorityQueue.filter((item) => item.site.tenantId === activeTenant.tenantId);
  }, [stormPriorityQueue, activeTenant.tenantId]);

  const scopedRisks = useMemo(() => {
    const base =
      activeTenant.tenantId === 'EPC-ALL'
        ? predictiveRisks
        : predictiveRisks.filter((item) => item.site.tenantId === activeTenant.tenantId);
    if (riskFilter === 'all') return base;
    return base.filter((item) => item.riskTier === riskFilter);
  }, [predictiveRisks, activeTenant.tenantId, riskFilter]);

  const handleSchedulePreventiveVisit = async (risk: PredictiveRiskSite) => {
    setSchedulingRiskSiteId(risk.site.siteId);
    setRiskNotice(null);
    try {
      const res = await apiFetch('/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenantId: risk.site.tenantId,
          siteId: risk.site.siteId,
          customerName: risk.site.customerName,
          phone: risk.site.phone,
          faultCode: risk.predictedFaultCode || 'PREVENT',
          issueSummary: `Preventive visit (risk score ${risk.riskScore}/100): ${risk.recommendedAction}`,
          priority: risk.riskTier === 'critical' ? 'urgent' : 'standard',
          scheduledWindow:
            risk.riskTier === 'critical' ? 'Today 2:00 PM - 4:00 PM' : 'Next Available Slot',
        }),
      });
      if (res.ok) {
        setRiskNotice(`Scheduled preventive inspection ticket for ${risk.site.siteId}.`);
        onRefreshState();
      }
    } finally {
      setSchedulingRiskSiteId(null);
    }
  };

  const resolvedCount = tenantTickets.filter(
    (t) => t.status === 'resolved_by_voice' || t.status === 'completed'
  ).length;
  const openFieldTickets = tenantTickets.filter(
    (t) => t.status === 'scheduled' || t.status === 'in_triage'
  );
  const activeFaultSites = tenantSites.filter((s) => s.activeFaultCode !== null).length;

  return (
    <div className="space-y-6">
      {(activeRole === 'field_tech' || !isOnline || queuedSignOffs.length > 0) && (
        <div className="bg-slate-900 text-white rounded-xl px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-bold flex flex-wrap items-center gap-2">
              <span>
                Field Technician Workspace · {openFieldTickets.length} open work order
                {openFieldTickets.length === 1 ? '' : 's'}
              </span>
              {!isOnline && (
                <span className="font-mono text-xs text-amber-400">
                  · Offline Cache Active
                </span>
              )}
              {queuedSignOffs.length > 0 && (
                <span className="font-mono text-xs text-amber-300">
                  · {queuedSignOffs.length} sign-off{queuedSignOffs.length === 1 ? '' : 's'} queued
                </span>
              )}
            </p>
            <p className="text-xs text-slate-300 mt-0.5">
              Sign-offs, voice notes, and repair photos save offline in IndexedDB and sync automatically once back in signal range.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleSimulatedOffline}
              className={`h-9 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                simulatedOffline
                  ? 'bg-amber-600 border-amber-500 text-white hover:bg-amber-700'
                  : 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
              }`}
            >
              {simulatedOffline ? (
                <>
                  <Wifi className="w-3.5 h-3.5" />
                  Reconnect Online
                </>
              ) : (
                <>
                  <WifiOff className="w-3.5 h-3.5" />
                  Simulate Offline
                </>
              )}
            </button>
            {queuedSignOffs.length > 0 && isOnline && (
              <button
                type="button"
                disabled={syncingQueue}
                onClick={onSyncOfflineQueue}
                className="h-9 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingQueue ? 'animate-spin' : ''}`} />
                {syncingQueue ? 'Syncing…' : `Sync ${queuedSignOffs.length} Now`}
              </button>
            )}
            {openFieldTickets[0] && (
              <button
                type="button"
                onClick={() => setSignOffTicket(openFieldTickets[0])}
                className="h-9 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <ClipboardCheck className="w-3.5 h-3.5" />
                Sign Off {openFieldTickets[0].id}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Operational KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Monitored Fleet ({activeTenant.regionLabel})</p>
          <p className="text-2xl font-bold text-slate-900 mt-1 font-mono tabular-nums">
            {tenantSites.length}
          </p>
          <p className="text-xs text-slate-500 mt-1">{activeTenant.gridStandard}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Active Inverter Faults</p>
          <p className="text-2xl font-bold text-amber-700 mt-1 font-mono tabular-nums">
            {activeFaultSites}
          </p>
          <p className="text-xs text-slate-500 mt-1">Eligible for voice or outbound triage</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Resolved by Voice / WhatsApp</p>
          <p className="text-2xl font-bold text-emerald-700 mt-1 font-mono tabular-nums">
            {resolvedCount}
          </p>
          <p className="text-xs text-slate-500 mt-1">Truck rolls deflected</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Estimated Dispatch Savings</p>
          <p className="text-2xl font-bold text-slate-900 mt-1 font-mono tabular-nums">
            {activeTenant.currencySymbol}
            {(resolvedCount * 240).toLocaleString()}
          </p>
          <p className="text-xs text-slate-500 mt-1">SLA target: {activeTenant.slaTargetMinutes} min</p>
        </div>
      </div>

      {/* Interactive Global Fleet Map & Outage Heatmap */}
      <GlobalFleetMap
        sites={tenantSites}
        stormSurge={stormSurge}
        stormPriorityQueue={scopedStormQueue}
        predictiveRisks={scopedRisks}
        tickets={tenantTickets}
        onOpenWarranty={(siteId) => setWarrantySiteId(siteId)}
        onSignOffTicket={(ticket) => setSignOffTicket(ticket)}
      />

      {/* Live Storm-Surge Outage Queue & Triage Prioritization */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <CloudLightning
              className={`w-4 h-4 mt-0.5 shrink-0 ${
                stormSurge.active ? 'text-red-600' : 'text-amber-600'
              }`}
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-slate-900">
                  Live Storm-Surge Outage Queue & Triage Prioritization
                </h2>
                {stormSurge.active && (
                  <span className="font-mono text-xs font-semibold text-red-700">
                    · Active: {stormSurge.stormName} ({stormSurge.triggeredAt})
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {stormNotice ||
                  'Sites ranked automatically by NEC/IEC fault severity, battery SoC depletion, offline hours, and grid voltage excursion.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!stormSurge.active ? (
              <>
                <select
                  aria-label="Storm surge scenario"
                  value={stormPreset}
                  onChange={(e) => setStormPreset(e.target.value as 'global' | 'na' | 'eu')}
                  className="h-9 px-2.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700"
                >
                  <option value="global">Global Grid Disturbance</option>
                  <option value="na">NA Heatwave Grid Surge</option>
                  <option value="eu">EU Alpine Windstorm</option>
                </select>
                <button
                  type="button"
                  disabled={stormBusy}
                  onClick={() => void handleTriggerStorm()}
                  className="h-9 px-3.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <CloudLightning className="w-3.5 h-3.5" />
                  Simulate Storm Surge
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={stormBusy || scopedStormQueue.length === 0}
                  onClick={() => void handleDispatchStormWave()}
                  className="h-9 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <PhoneOutgoing className="w-3.5 h-3.5 text-amber-400" />
                  Call Top 3 Priority Sites
                </button>
                <button
                  type="button"
                  disabled={stormBusy}
                  onClick={() => void handleClearStorm()}
                  className="h-9 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0"
                >
                  Clear Surge
                </button>
              </>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          {scopedStormQueue.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              All monitored sites in this region are currently online. Trigger a storm surge above to test triage scoring.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                  <th className="py-2.5 px-6">Priority Score</th>
                  <th className="py-2.5 px-4">Site & Homeowner</th>
                  <th className="py-2.5 px-4">Fault & Battery</th>
                  <th className="py-2.5 px-4">Triage Factors</th>
                  <th className="py-2.5 px-6 text-right">Deliverable</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {scopedStormQueue.map((item) => (
                  <tr key={item.site.siteId} className="hover:bg-slate-50/70">
                    <td className="py-3 px-6 whitespace-nowrap">
                      <span
                        className={`font-mono font-bold tabular-nums text-sm ${
                          item.tier === 'critical'
                            ? 'text-red-700'
                            : item.tier === 'high'
                              ? 'text-amber-700'
                              : 'text-slate-700'
                        }`}
                      >
                        {item.priorityScore}
                      </span>
                      <span className="text-slate-400 font-mono"> / 100</span>
                      <span className="ml-2 uppercase tracking-wide text-[10px] font-semibold text-slate-500">
                        {item.tier}
                      </span>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className="font-mono font-semibold text-slate-900">
                        {item.site.siteId}
                      </span>
                      <span className="text-slate-700 ml-2">{item.site.customerName}</span>
                      <span className="text-slate-400 ml-1.5 font-mono">
                        {item.site.preferredLanguage.toUpperCase()}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap text-slate-700">
                      <span className={item.site.activeFaultCode === 'B-114' ? 'text-red-700 font-semibold' : 'text-amber-700 font-semibold'}>
                        {item.site.activeFaultCode}
                      </span>
                      <span className="text-slate-300 mx-1.5">·</span>
                      {item.site.batterySocPct}% SoC
                      {item.estimatedMinutesToDeplete && (
                        <span className="text-slate-500 ml-1.5">
                          (~{item.estimatedMinutesToDeplete}m left)
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-slate-600 max-w-md truncate">
                      {item.reasons.join(' · ')}
                    </td>
                    <td className="py-3 px-6 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setWarrantySiteId(item.site.siteId)}
                        className="px-2.5 py-1.5 rounded-md border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5"
                      >
                        <FileText className="w-3.5 h-3.5 text-slate-500" />
                        Warranty Report
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Dispatch Queue */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-base font-bold text-slate-900">Technician Dispatch Queue</h2>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'scheduled', label: 'Scheduled' },
                  { id: 'in_triage', label: 'In Triage' },
                  { id: 'resolved_by_voice', label: 'Voice Resolved' },
                  { id: 'completed', label: 'Completed' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setTicketFilter(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    ticketFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search site, fault, or caller…"
                className="h-9 pl-9 pr-3 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
              />
            </div>
            <button
              type="button"
              onClick={() => setIsModalOpen(true)}
              className="h-9 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              New Work Order
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          {filteredTickets.length === 0 ? (
            <div className="py-12 text-center px-6">
              <p className="text-sm font-semibold text-slate-900">No matching dispatch tickets</p>
              <p className="text-xs text-slate-500 mt-1">
                Adjust your status filter or switch EPC tenant scope.
              </p>
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                  <th className="py-2.5 px-6">Ticket</th>
                  <th className="py-2.5 px-4">Site & Customer</th>
                  <th className="py-2.5 px-4">Fault</th>
                  <th className="py-2.5 px-4">Summary</th>
                  <th className="py-2.5 px-4">Technician & Window</th>
                  <th className="py-2.5 px-6 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredTickets.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-6 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {t.id} · {t.createdAt}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <div className="font-medium text-slate-900">{t.customerName}</div>
                      <div className="text-xs font-mono text-slate-500">{t.siteId}</div>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs font-semibold text-slate-800 whitespace-nowrap">
                      {t.faultCode}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600 max-w-sm">
                      <div>{t.issueSummary}</div>
                      {t.status === 'completed' && t.resolutionNotes && (
                        <div className="mt-1 text-[11px] text-emerald-700 font-medium">
                          Signed off{t.completedAt ? ` (${t.completedAt})` : ''}: {t.resolutionNotes}
                          {t.partsUsed ? ` · Parts: ${t.partsUsed}` : ''}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-700 whitespace-nowrap">
                      <div className="font-medium">{t.assignedTechnician}</div>
                      <div className="text-slate-500">{t.scheduledWindow}</div>
                    </td>
                    <td className="py-3.5 px-6 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <select
                          aria-label={`Status for ${t.id}`}
                          value={t.status}
                          onChange={(e) =>
                            void handleStatusChange(
                              t.id,
                              e.target.value as DispatchTicket['status']
                            )
                          }
                          className="h-8 px-2.5 text-xs font-medium bg-white border border-slate-200 rounded-md text-slate-800"
                        >
                          <option value="scheduled">Scheduled</option>
                          <option value="in_triage">In Triage</option>
                          <option value="resolved_by_voice">Resolved by Voice</option>
                          <option value="completed">Completed</option>
                        </select>
                        {t.status !== 'completed' && t.status !== 'resolved_by_voice' && (
                          <button
                            type="button"
                            onClick={() => setSignOffTicket(t)}
                            className="h-8 px-2.5 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                          >
                            <ClipboardCheck className="w-3.5 h-3.5 text-amber-400" />
                            Sign Off
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Predictive Failure Risk Radar */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-amber-600 shrink-0" />
              <h3 className="text-sm font-bold text-slate-900">
                Predictive Failure Risk Scoring
              </h3>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {riskNotice ||
                'Sites scored 0–99 from DC string imbalance, grid voltage drift, battery SoC reserve, and repeat dispatch history.'}
            </p>
          </div>

          <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200 shrink-0">
            {(
              [
                { id: 'all', label: 'All Sites' },
                { id: 'critical', label: 'Critical' },
                { id: 'elevated', label: 'Elevated' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRiskFilter(opt.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                  riskFilter === opt.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          {scopedRisks.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              No sites currently match this risk tier filter.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                  <th className="py-2.5 px-6">Risk Score</th>
                  <th className="py-2.5 px-4">Site &amp; Inverter</th>
                  <th className="py-2.5 px-4">Failure Window</th>
                  <th className="py-2.5 px-4">Leading Risk Signals</th>
                  <th className="py-2.5 px-6 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {scopedRisks.map((r) => (
                  <tr key={r.site.siteId} className="hover:bg-slate-50/70">
                    <td className="py-3 px-6 whitespace-nowrap">
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`font-mono font-bold tabular-nums text-sm w-7 ${
                            r.riskTier === 'critical'
                              ? 'text-red-700'
                              : r.riskTier === 'elevated'
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          {r.riskScore}
                        </span>
                        <div className="w-20 h-1.5 rounded-full bg-slate-200 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              r.riskTier === 'critical'
                                ? 'bg-red-600'
                                : r.riskTier === 'elevated'
                                  ? 'bg-amber-600'
                                  : 'bg-emerald-600'
                            }`}
                            style={{ width: `${r.riskScore}%` }}
                          />
                        </div>
                        <span className="capitalize text-slate-500">{r.riskTier}</span>
                      </div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className="font-mono font-semibold text-slate-900">
                        {r.site.siteId}
                      </span>
                      <span className="text-slate-600 ml-2">{r.site.customerName}</span>
                      {r.predictedFaultCode && (
                        <span className="ml-2 font-mono text-amber-700">
                          {r.predictedFaultCode}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap">
                      {r.estimatedDaysToFailure}
                    </td>
                    <td className="py-3 px-4 text-slate-600 max-w-md truncate">
                      {r.factors.join(' · ')}
                    </td>
                    <td className="py-3 px-6 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={schedulingRiskSiteId === r.site.siteId}
                        onClick={() => void handleSchedulePreventiveVisit(r)}
                        className="h-7 px-2.5 rounded-md border border-slate-200 hover:bg-slate-100 text-xs font-medium text-slate-700 inline-flex items-center gap-1 disabled:opacity-60"
                      >
                        <Plus className="w-3 h-3 text-amber-600" />
                        {schedulingRiskSiteId === r.site.siteId ? 'Scheduling…' : 'Preventive Visit'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Global Inverter Fleet & Warranty Export */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">
            Global Fleet Telemetry & OEM Warranty Packets
          </h3>
          <span className="text-xs font-mono text-slate-500 tabular-nums">
            {tenantSites.length} sites
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                <th className="py-2.5 px-6">Site & Region</th>
                <th className="py-2.5 px-4">Hardware & Grid Standard</th>
                <th className="py-2.5 px-4 text-right">Voltage / Freq</th>
                <th className="py-2.5 px-4 text-right">SoC</th>
                <th className="py-2.5 px-4">State</th>
                <th className="py-2.5 px-6 text-right">Warranty Packet</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {tenantSites.map((s) => (
                <tr key={s.siteId} className="hover:bg-slate-50/70">
                  <td className="py-3 px-6 whitespace-nowrap">
                    <span className="font-mono font-semibold text-slate-900">{s.siteId}</span>
                    <span className="text-slate-600 ml-2">{s.customerName}</span>
                    <span className="text-slate-400 ml-2 font-mono">
                      {s.region} · {s.preferredLanguage.toUpperCase()}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                    <div>
                      {s.inverterBrand} {s.inverterModel}
                    </div>
                    <div className="text-slate-400 font-mono">{s.gridStandard}</div>
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                    {s.gridVoltageV.toFixed(1)}V · {s.gridFrequencyHz}Hz
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800">
                    {s.batterySocPct}%
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    {s.activeFaultCode ? (
                      <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-red-700">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Fault {s.activeFaultCode}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Online
                      </span>
                    )}
                    {s.lastSimulatedAction && (
                      <div className="text-[11px] text-amber-700 font-medium mt-0.5">
                        Simulated: {s.lastSimulatedAction.command} ({s.lastSimulatedAction.at}) — unchanged
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-6 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => setWarrantySiteId(s.siteId)}
                      className="px-2.5 py-1.5 rounded-md border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5"
                    >
                      <FileText className="w-3.5 h-3.5 text-amber-600" />
                      Warranty Report
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Dispatch Van Parts Inventory & Bulk OEM CSV Import */}
      <VanInventoryAndImportPanel
        vanInventory={vanInventory}
        onRefreshState={onRefreshState}
      />

      {/* OEM Connectors & Global Compliance Governance */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900">
              OEM Inverter Telemetry Connectors
            </h3>
            <span className="text-xs text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded font-mono">
              {oemConnectors.length} {oemConnectors.every((c) => c.integrationMode !== 'live_oem') ? 'Simulated Demo Adapters' : 'Adapters'}
            </span>
          </div>

          <div className="divide-y divide-slate-100">
            {oemConnectors.map((c) => (
              <div
                key={c.id}
                className="py-3 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-3"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-slate-900">{c.vendor}</p>
                    {c.integrationMode !== 'live_oem' && (
                      <span className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                        Simulated Demo
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 font-mono">
                    {c.apiProtocol} · {c.managedSites.toLocaleString()} sample sites · {c.lastSyncAt}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={syncingOemId === c.id}
                  onClick={() => void handleSyncOem(c.id)}
                  className="h-8 px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${syncingOemId === c.id ? 'animate-spin' : ''}`}
                  />
                  {syncingOemId === c.id ? 'Syncing…' : 'Sync Now'}
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-amber-600" />
              <h3 className="text-sm font-bold text-slate-900">
                Global Safety &amp; Privacy Governance
              </h3>
            </div>
            <button
              type="button"
              onClick={() => {
                const scoped =
                  activeTenant.tenantId === 'EPC-ALL'
                    ? callSessions
                    : callSessions.filter((s) => s.tenantId === activeTenant.tenantId);
                exportComplianceAndQaAuditPdf({
                  tenant: activeTenant,
                  compliance,
                  callSessions: scoped,
                  analytics,
                  windowLabel: '14-Day Rolling Window',
                });
              }}
              className="h-8 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <FileDown className="w-3.5 h-3.5 text-amber-400" />
              Export Audit PDF
            </button>
          </div>

          <div className="space-y-3 text-xs">
            <label className="flex items-start justify-between gap-3 p-3 bg-slate-50 border border-slate-200 rounded-lg cursor-pointer">
              <div>
                <p className="font-semibold text-slate-900">PSTN Call Consent Notice</p>
                <p className="text-slate-500 mt-0.5">
                  Announce recording & AI triage disclosure at call pickup.
                </p>
              </div>
              <input
                type="checkbox"
                checked={compliance.announceRecordingConsent}
                onChange={(e) =>
                  void handleCompliancePatch({ announceRecordingConsent: e.target.checked })
                }
                className="mt-0.5 h-4 w-4 accent-amber-600"
              />
            </label>

            <label className="flex items-start justify-between gap-3 p-3 bg-slate-50 border border-slate-200 rounded-lg cursor-pointer">
              <div>
                <p className="font-semibold text-slate-900">PII Transcript Redaction</p>
                <p className="text-slate-500 mt-0.5">
                  Mask phone numbers and email addresses in live call logs.
                </p>
              </div>
              <input
                type="checkbox"
                checked={compliance.redactPiiInTranscripts}
                onChange={(e) =>
                  void handleCompliancePatch({ redactPiiInTranscripts: e.target.checked })
                }
                className="mt-0.5 h-4 w-4 accent-amber-600"
              />
            </label>

            <label className="flex items-start justify-between gap-3 p-3 bg-slate-50 border border-slate-200 rounded-lg cursor-pointer">
              <div>
                <p className="font-semibold text-slate-900">NEC 690 / IEC 62109 Safety Gate</p>
                <p className="text-slate-500 mt-0.5">
                  Block remote inverter resets on DC arc-fault codes (e.g. B-114).
                </p>
              </div>
              <input
                type="checkbox"
                checked={compliance.enforceNecIecSafetyGate}
                onChange={(e) =>
                  void handleCompliancePatch({ enforceNecIecSafetyGate: e.target.checked })
                }
                className="mt-0.5 h-4 w-4 accent-amber-600"
              />
            </label>

            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex items-center justify-between gap-3">
              <span className="font-semibold text-slate-900">Data Residency Region</span>
              <select
                aria-label="Data Residency Region"
                value={compliance.gdprDataResidency}
                onChange={(e) =>
                  void handleCompliancePatch({
                    gdprDataResidency: e.target.value as ComplianceSettings['gdprDataResidency'],
                  })
                }
                className="h-8 px-2.5 text-xs font-mono bg-white border border-slate-200 rounded-md"
              >
                {(Object.keys(DATA_RESIDENCY_LABELS) as DataResidencyRegion[]).map((key) => (
                  <option key={key} value={key}>
                    {DATA_RESIDENCY_LABELS[key]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-200 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <Wrench className="w-3.5 h-3.5 text-amber-600" />
              Active Fault Policy Rules
            </div>
            {Object.values(FAULT_CATALOG).map((f) => (
              <div key={f.code} className="text-xs text-slate-600 flex justify-between gap-2">
                <span className="font-mono text-slate-800">{f.code}</span>
                <span className="truncate">{f.iecOrNecRule}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Jurisdiction-Aware Consent & Grid Code Matrix */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Jurisdiction-Aware Privacy &amp; Consent Matrix
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Synced automatically into downloadable Compliance &amp; Call QA Audit PDFs. Click any region to set primary data residency.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">
            6 global frameworks
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                <th className="py-2.5 px-6">Region</th>
                <th className="py-2.5 px-4">Privacy Framework</th>
                <th className="py-2.5 px-4">Consent Mode</th>
                <th className="py-2.5 px-4">Grid Code &amp; Languages</th>
                <th className="py-2.5 px-6 text-right">Residency</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {JURISDICTION_COMPLIANCE_MATRIX.map((rule) => {
                const isPrimary = compliance.gdprDataResidency === rule.residencyKey;
                return (
                  <tr
                    key={rule.id}
                    className={`hover:bg-slate-50/70 ${isPrimary ? 'bg-amber-50/40' : ''}`}
                  >
                    <td className="py-3 px-6 font-semibold text-slate-900 whitespace-nowrap">
                      {rule.region}
                    </td>
                    <td className="py-3 px-4 text-slate-700">
                      <div className="font-medium text-slate-900">{rule.framework}</div>
                      <div className="text-slate-500 mt-0.5">{rule.recordingRule}</div>
                    </td>
                    <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                      {rule.consentType}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-mono text-slate-800">{rule.gridCode}</div>
                      <div className="text-slate-500 font-mono mt-0.5">{rule.languages}</div>
                    </td>
                    <td className="py-3 px-6 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          void handleCompliancePatch({ gdprDataResidency: rule.residencyKey })
                        }
                        className={`h-7 px-2.5 rounded-md text-xs font-medium transition-colors ${
                          isPrimary
                            ? 'bg-slate-900 text-amber-400'
                            : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {isPrimary ? 'Primary' : 'Set Primary'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Work Order Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Schedule Technician Dispatch</h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleCreateTicket(e)} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Solar Site</label>
                <select
                  value={newSiteId}
                  onChange={(e) => setNewSiteId(e.target.value)}
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg"
                >
                  {sites.map((s) => (
                    <option key={s.siteId} value={s.siteId}>
                      {s.siteId} · {s.customerName} ({s.region})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Priority</label>
                  <select
                    value={newPriority}
                    onChange={(e) => setNewPriority(e.target.value as 'urgent' | 'standard')}
                    className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg"
                  >
                    <option value="standard">Standard</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Arrival Window
                  </label>
                  <input
                    type="text"
                    value={newWindow}
                    onChange={(e) => setNewWindow(e.target.value)}
                    className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Issue Summary
                </label>
                <textarea
                  rows={3}
                  required
                  value={newSummary}
                  onChange={(e) => setNewSummary(e.target.value)}
                  placeholder="Describe the fault telemetry or homeowner observation…"
                  className="w-full p-3 text-sm bg-white border border-slate-200 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="h-10 px-4 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="h-10 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold"
                >
                  {submitting ? 'Creating…' : 'Create Work Order'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {warrantySiteId && (
        <WarrantyClaimReportModal
          siteId={warrantySiteId}
          onClose={() => setWarrantySiteId(null)}
        />
      )}

      {signOffTicket && (
        <FieldTechSignOffModal
          ticket={signOffTicket}
          isOnline={isOnline}
          onClose={() => setSignOffTicket(null)}
          onCompleted={onRefreshState}
          onQueuedOffline={() => {
            void onRefreshOfflineQueue();
          }}
        />
      )}
    </div>
  );
};
