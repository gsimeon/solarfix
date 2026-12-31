import { apiFetch } from '../lib/apiAuth';
import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  PhoneForwarded,
  PhoneIncoming,
  Plus,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';
import { SwitchboardCaller } from '../shared/solarData';

interface MultiCallerSwitchboardProps {
  callers: SwitchboardCaller[];
  tenantId: string;
  onRefreshState: () => void;
  onEscalateToHandoff: (siteId: string, summary: string) => void;
}

export const MultiCallerSwitchboard: React.FC<MultiCallerSwitchboardProps> = ({
  callers,
  tenantId,
  onRefreshState,
  onEscalateToHandoff,
}) => {
  const [busy, setBusy] = useState(false);
  const [busyCallerId, setBusyCallerId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tickSec, setTickSec] = useState(0);

  const scopedCallers =
    tenantId === 'EPC-ALL' ? callers : callers.filter((c) => c.tenantId === tenantId);
  const queuedCount = scopedCallers.filter((c) => c.status === 'queued').length;
  const resolvedCount = scopedCallers.filter((c) => c.status === 'resolved_by_ai').length;
  const dispatchedCount = scopedCallers.filter((c) => c.status === 'dispatched').length;

  // Live wait timer increment while callers remain queued
  useEffect(() => {
    if (queuedCount === 0) return;
    const timer = window.setInterval(() => setTickSec((t) => t + 1), 1000);
    return () => window.clearInterval(timer);
  }, [queuedCount]);

  const handleSimulate = async (mode: 'wave' | 'single') => {
    setBusy(true);
    setNotice(null);
    setTickSec(0);
    try {
      const res = await apiFetch('/api/switchboard/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      if (res.ok) {
        setNotice(
          mode === 'wave'
            ? 'Concurrent 5-caller multilingual wave queued across PSTN & WhatsApp.'
            : 'Added 1 new inbound caller to the live switchboard.'
        );
        onRefreshState();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAutoTriageAll = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch('/api/switchboard/auto-triage-all', { method: 'POST' });
      if (res.ok) {
        const data = (await res.json()) as { resolved?: number; dispatched?: number };
        setNotice(
          `Processed wave: ${data.resolved ?? 0} resolved remotely by AI, ${data.dispatched ?? 0} routed to certified dispatch (NEC safety gate).`
        );
        onRefreshState();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCallerAction = async (
    caller: SwitchboardCaller,
    action: 'auto_triage' | 'escalate' | 'dispatch'
  ) => {
    setBusyCallerId(caller.id);
    setNotice(null);
    try {
      const res = await apiFetch(`/api/switchboard/${encodeURIComponent(caller.id)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        onRefreshState();
        if (action === 'escalate') {
          onEscalateToHandoff(caller.siteId, caller.summary);
        }
      }
    } finally {
      setBusyCallerId(null);
    }
  };

  const handleClear = async () => {
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch('/api/switchboard/clear', { method: 'POST' });
      setTickSec(0);
      onRefreshState();
    } finally {
      setBusy(false);
    }
  };

  const formatWait = (base: number, status: SwitchboardCaller['status']) => {
    const sec = status === 'queued' ? base + tickSec : base;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <PhoneIncoming className="w-4 h-4 text-amber-600 shrink-0" />
            <h2 className="text-sm font-bold text-slate-900">
              Live Multi-Caller Switchboard Queue
            </h2>
            {scopedCallers.length > 0 && (
              <span className="font-mono text-xs text-slate-500 tabular-nums">
                · {queuedCount} waiting · {resolvedCount} AI resolved · {dispatchedCount} dispatched
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            {notice ||
              'Simulate simultaneous multilingual callers across PSTN and WhatsApp to watch concurrent AI triage, NEC safety blocking, and warm escalations.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSimulate('wave')}
            className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <PhoneIncoming className="w-3.5 h-3.5 text-amber-600" />
            Simulate 5 Callers
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSimulate('single')}
            className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1 whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <Plus className="w-3.5 h-3.5" />
            Caller
          </button>

          {queuedCount > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAutoTriageAll()}
              className="h-8 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              {busy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              )}
              Auto-Triage Wave ({queuedCount})
            </button>
          )}

          {scopedCallers.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleClear()}
              className="h-8 w-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-500 hover:text-slate-800 inline-flex items-center justify-center shrink-0"
              aria-label="Clear switchboard queue"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {scopedCallers.length === 0 ? (
        <div className="py-8 px-6 text-center text-xs text-slate-500">
          Switchboard is clear. Click <span className="font-semibold text-slate-700">Simulate 5 Callers</span> to test concurrent multilingual call triage.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                <th className="py-2.5 px-6">Caller &amp; Site</th>
                <th className="py-2.5 px-4">Fault &amp; Urgency</th>
                <th className="py-2.5 px-4">Channel / Wait</th>
                <th className="py-2.5 px-4">Triage Detail</th>
                <th className="py-2.5 px-6 text-right">Status / Routing</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {scopedCallers.map((caller) => {
                const isBusy = busyCallerId === caller.id;
                const channelLabel =
                  caller.channel === 'twilio_whatsapp'
                    ? 'WhatsApp'
                    : caller.channel === 'browser_live'
                      ? 'Web Voice'
                      : 'PSTN';

                return (
                  <tr key={caller.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-6 whitespace-nowrap">
                      <div className="font-semibold text-slate-900">{caller.callerName}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {caller.siteId} · {caller.language}
                      </div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`font-mono font-semibold ${
                          caller.faultCode === 'B-114' ? 'text-red-700' : 'text-amber-700'
                        }`}
                      >
                        {caller.faultCode}
                      </span>
                      <span className="text-slate-300 mx-1.5">·</span>
                      <span
                        className={`capitalize font-medium ${
                          caller.urgency === 'critical'
                            ? 'text-red-700'
                            : caller.urgency === 'high'
                              ? 'text-amber-700'
                              : 'text-slate-600'
                        }`}
                      >
                        {caller.urgency}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap text-slate-600">
                      {channelLabel} · {formatWait(caller.waitSec, caller.status)}
                    </td>
                    <td className="py-3 px-4 text-slate-600 max-w-md">
                      {caller.aiNote ? (
                        <span className="text-slate-800">{caller.aiNote}</span>
                      ) : (
                        caller.summary
                      )}
                    </td>
                    <td className="py-3 px-6 text-right whitespace-nowrap">
                      {caller.status === 'queued' ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleCallerAction(caller, 'auto_triage')}
                            className="h-7 px-2.5 rounded-md bg-slate-900 hover:bg-slate-800 text-white font-medium inline-flex items-center gap-1 disabled:opacity-60"
                          >
                            {isBusy ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Sparkles className="w-3 h-3 text-amber-400" />
                            )}
                            AI Triage
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleCallerAction(caller, 'escalate')}
                            className="h-7 px-2 rounded-md border border-slate-200 hover:bg-slate-100 text-slate-700 font-medium inline-flex items-center gap-1 disabled:opacity-60"
                            title="Warm escalate with whisper brief"
                          >
                            <PhoneForwarded className="w-3 h-3" />
                            Handoff
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleCallerAction(caller, 'dispatch')}
                            className="h-7 px-2 rounded-md border border-slate-200 hover:bg-slate-100 text-slate-700 font-medium inline-flex items-center gap-1 disabled:opacity-60"
                            title="Dispatch certified technician"
                          >
                            <Wrench className="w-3 h-3" />
                            Tech
                          </button>
                        </div>
                      ) : caller.status === 'resolved_by_ai' ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Resolved by AI
                        </span>
                      ) : caller.status === 'dispatched' ? (
                        <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                          <Wrench className="w-3.5 h-3.5" />
                          Tech Dispatched
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-slate-700 font-semibold">
                          <PhoneForwarded className="w-3.5 h-3.5" />
                          Escalated to Lead
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
