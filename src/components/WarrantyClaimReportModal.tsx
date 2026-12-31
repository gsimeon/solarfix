import { apiFetch } from '../lib/apiAuth';
import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileText,
  Loader2,
  Printer,
  ShieldCheck,
  X,
} from 'lucide-react';
import { CallSessionRecord, ComplianceSettings, DispatchTicket, FaultDefinition, SolarSite } from '../shared/solarData';

interface WarrantyPacketData {
  generatedAt: string;
  epcTenant: string;
  regionLabel?: string;
  gridStandard: string;
  site: SolarSite;
  faultDefinition: FaultDefinition | null;
  dispatchTickets: DispatchTicket[];
  latestCallSession: CallSessionRecord | null;
  compliance: ComplianceSettings;
}

interface WarrantyClaimReportModalProps {
  siteId: string;
  sessionOverride?: CallSessionRecord | null;
  onClose: () => void;
}

export const WarrantyClaimReportModal: React.FC<WarrantyClaimReportModalProps> = ({
  siteId,
  sessionOverride,
  onClose,
}) => {
  const [packet, setPacket] = useState<WarrantyPacketData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    apiFetch(`/api/warranty-packet/${encodeURIComponent(siteId)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error('Unable to load warranty claim packet.');
        return (await res.json()) as WarrantyPacketData;
      })
      .then((data) => {
        if (!active) return;
        setPacket({
          ...data,
          latestCallSession: sessionOverride ?? data.latestCallSession,
        });
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load report.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [siteId, sessionOverride]);

  const handleDownloadJson = () => {
    if (!packet) return;
    const blob = new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Warranty_Claim_${packet.site.siteId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    window.print();
  };

  const linkedCall = packet?.latestCallSession ?? sessionOverride ?? null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4 overflow-y-auto print:bg-white print:p-0 print:static"
      role="dialog"
      aria-modal="true"
      aria-label={`Warranty claim report for ${siteId}`}
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden print:border-0 print:max-h-none print:rounded-none">
        {/* Header Bar */}
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50 print:bg-white">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileText className="w-4 h-4 text-amber-600 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 truncate">
                OEM Warranty Claim & Post-Call Report · {siteId}
              </h3>
              <p className="text-xs text-slate-500">
                Ready for manufacturer RMA submission or homeowner archive
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 print:hidden">
            <button
              type="button"
              disabled={!packet}
              onClick={handleDownloadJson}
              className="h-8 px-3 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              JSON Packet
            </button>
            <button
              type="button"
              disabled={!packet}
              onClick={handlePrint}
              className="h-8 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Printer className="w-3.5 h-3.5 text-amber-400" />
              Print / PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-lg hover:bg-slate-200/70 text-slate-500 hover:text-slate-900 inline-flex items-center justify-center shrink-0"
              aria-label="Close warranty report"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-6 text-xs text-slate-700">
          {loading && (
            <div className="py-12 flex items-center justify-center gap-2 text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              Building warranty claim packet…
            </div>
          )}

          {error && (
            <div className="py-8 text-center text-red-600 font-medium">{error}</div>
          )}

          {packet && (
            <>
              {/* Report Metadata Header */}
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
                <div className="space-y-1">
                  <p className="text-lg font-bold text-slate-900">SolarFix Voice · Claim Summary</p>
                  <p className="text-slate-600">
                    {packet.epcTenant} · {packet.gridStandard}
                  </p>
                  <p className="font-mono text-slate-500">
                    Generated {new Date(packet.generatedAt).toLocaleString()}
                  </p>
                </div>
                <div className="text-right space-y-1">
                  <p className="font-mono font-bold text-slate-900 text-sm">{packet.site.siteId}</p>
                  <p className="text-emerald-700 font-semibold inline-flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Warranty Valid Through {packet.site.warrantyActiveUntil}
                  </p>
                </div>
              </div>

              {/* Asset & Customer Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                <div className="space-y-1.5">
                  <p className="font-bold text-slate-900 uppercase tracking-wider text-[11px]">
                    Homeowner & Site
                  </p>
                  <p className="text-sm font-semibold text-slate-900">{packet.site.customerName}</p>
                  <p>{packet.site.address}</p>
                  <p className="font-mono text-slate-600">{packet.site.phone}</p>
                  <p className="text-slate-500">
                    Region: {packet.site.region} · Language: {packet.site.preferredLanguage.toUpperCase()}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <p className="font-bold text-slate-900 uppercase tracking-wider text-[11px]">
                    Hardware & Telemetry Snapshot
                  </p>
                  <p className="text-sm font-semibold text-slate-900">
                    {packet.site.inverterBrand} {packet.site.inverterModel}
                  </p>
                  <p className="font-mono text-slate-600">SN: {packet.site.serialNumber}</p>
                  <p className="font-mono text-slate-600 tabular-nums">
                    Grid {packet.site.gridVoltageV.toFixed(1)}V / {packet.site.gridFrequencyHz}Hz · DC1{' '}
                    {packet.site.dcString1V}V · DC2 {packet.site.dcString2V}V
                  </p>
                  <p className="text-slate-600">
                    Battery: {packet.site.batteryModel} ({packet.site.batterySocPct}% SoC)
                  </p>
                </div>
              </div>

              {/* Fault & Safety Gate */}
              <div className="pt-4 border-t border-slate-200 space-y-2">
                <p className="font-bold text-slate-900 uppercase tracking-wider text-[11px]">
                  Diagnostic Fault Classification
                </p>
                {packet.faultDefinition ? (
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-slate-900">
                      {packet.faultDefinition.code} — {packet.faultDefinition.title}
                    </p>
                    <p className="text-slate-600">{packet.faultDefinition.diagnosticSummary}</p>
                    <p className="font-mono text-amber-800">
                      Compliance Rule: {packet.faultDefinition.iecOrNecRule}
                    </p>
                  </div>
                ) : (
                  <p className="inline-flex items-center gap-1.5 text-emerald-700 font-semibold">
                    <CheckCircle2 className="w-4 h-4" />
                    System currently online with no active catalog fault code.
                  </p>
                )}
              </div>

              {/* Linked Voice Session + QA Audit + SMS Recap */}
              {linkedCall && (
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-bold text-slate-900 uppercase tracking-wider text-[11px]">
                      Voice Support Record & Deliverables
                    </p>
                    <span className="font-mono text-slate-500 tabular-nums">
                      {linkedCall.id} · {linkedCall.startedAt} · {linkedCall.durationSec}s
                    </span>
                  </div>
                  <p className="text-slate-700">{linkedCall.summary}</p>

                  {linkedCall.qaAudit && (
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-900">
                          NEC / IEC Safety QA Audit
                        </span>
                        <span className="font-mono font-bold text-emerald-700 tabular-nums">
                          {linkedCall.qaAudit.overallScore}/100 ·{' '}
                          {linkedCall.qaAudit.necIecCompliant ? 'Compliant' : 'Needs Review'}
                        </span>
                      </div>
                      <p className="text-slate-600">{linkedCall.qaAudit.summary}</p>
                    </div>
                  )}

                  {linkedCall.smsRecap && (
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-900">
                          Homeowner SMS Recap ({linkedCall.smsRecap.id})
                        </span>
                        <span className="font-mono text-slate-500">
                          Sent {linkedCall.smsRecap.sentAt} · {linkedCall.smsRecap.recipientPhone}
                        </span>
                      </div>
                      <p className="text-slate-800">{linkedCall.smsRecap.message}</p>
                    </div>
                  )}

                  {linkedCall.transcript && linkedCall.transcript.length > 0 && (
                    <div className="divide-y divide-slate-100 border-t border-slate-100">
                      {linkedCall.transcript.slice(0, 6).map((t, idx) => (
                        <div key={idx} className="py-1.5 flex gap-3">
                          <span className="font-mono text-slate-400 tabular-nums w-12 shrink-0">
                            {t.timestamp}
                          </span>
                          <span className="font-semibold w-14 shrink-0 text-slate-800">
                            {t.role === 'caller' ? 'Caller' : t.role === 'agent' ? 'SolarFix' : 'Tool'}
                          </span>
                          <span className="text-slate-700">{t.text}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Dispatch Tickets */}
              {packet.dispatchTickets.length > 0 && (
                <div className="pt-4 border-t border-slate-200 space-y-2">
                  <p className="font-bold text-slate-900 uppercase tracking-wider text-[11px]">
                    Related Work Orders
                  </p>
                  <div className="divide-y divide-slate-100">
                    {packet.dispatchTickets.map((t) => (
                      <div key={t.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-mono font-semibold text-slate-900">{t.id}</span>
                          <span className="text-slate-400 mx-1.5">·</span>
                          <span>{t.issueSummary}</span>
                        </div>
                        <span className="font-mono text-slate-600">{t.assignedTechnician}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
