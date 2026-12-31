import { apiFetch } from '../lib/apiAuth';
import React, { useState } from 'react';
import { Check, Copy, Database, Download, Play, Server, PhoneCall } from 'lucide-react';

const FASTAPI_MAIN_SNIPPET = `from fastapi import FastAPI, WebSocket, Request, HTTPException
from fastapi.responses import Response
from xml.sax.saxutils import escape
from twilio_security import is_twilio_verification_enforced, reconstruct_request_url, sanitize_host_header, verify_twilio_signature

app = FastAPI(title="SolarFix Voice API")

@app.post("/api/twilio/voice")
async def twilio_voice_webhook(request: Request) -> Response:
    if is_twilio_verification_enforced():
        url = reconstruct_request_url(dict(request.headers), request.url.path, request.url.query)
        if not verify_twilio_signature(url, None, request.headers.get("x-twilio-signature", "")):
            raise HTTPException(status_code=403, detail="Invalid Twilio signature")
    raw_host = request.headers.get("x-forwarded-host") or request.headers.get("host", "localhost:8000")
    safe_host = escape(sanitize_host_header(raw_host), {'"': "&quot;"})
    twiml = f"""<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect><Stream url="wss://{safe_host}/twilio/media-stream" /></Connect>
</Response>"""
    return Response(content=twiml, media_type="application/xml")

@app.websocket("/twilio/media-stream")
async def twilio_media_stream(websocket: WebSocket) -> None:
    await websocket.accept()
    # 8kHz G.711 u-law <-> 16kHz/24kHz PCM bridge into gemini-4-live
    # Full implementation in /backend/main.py & /backend/twilio_security.py`;

export const TwilioFastApiView: React.FC = () => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [twimlResponse, setTwimlResponse] = useState<string | null>(null);
  const [testingTwiml, setTestingTwiml] = useState(false);
  const [downloadingSql, setDownloadingSql] = useState(false);

  const handleDownloadSqlite = async () => {
    setDownloadingSql(true);
    try {
      const res = await apiFetch('/api/export/sqlite-schema');
      if (!res.ok) throw new Error('Failed to export SQLite schema.');
      const sql = await res.text();
      const blob = new Blob([sql], { type: 'application/sql;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'solarfix_sqlite_schema.sql';
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setDownloadingSql(false);
    }
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-app.run.app';
  const wsOrigin = origin.replace(/^http/, 'ws');
  const voiceWebhookUrl = `${origin}/api/twilio/voice`;
  const mediaStreamUrl = `${wsOrigin}/twilio/media-stream`;

  const copyText = async (id: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1800);
  };

  const testTwimlWebhook = async () => {
    setTestingTwiml(true);
    try {
      const res = await apiFetch('/api/twilio/voice', { method: 'POST' });
      const xml = await res.text();
      setTwimlResponse(xml);
    } finally {
      setTestingTwiml(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Twilio PSTN Integration Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span>Live PSTN Bridge</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">G.711 μ-law 8kHz ↔ PCM 16kHz/24kHz</span>
            </div>
            <h2 className="text-xl font-bold text-slate-900 mt-1">
              Twilio Programmable Voice + Media Streams
            </h2>
            <p className="text-sm text-slate-600 mt-1 max-w-2xl">
              Point any Twilio phone number to this live deployment so judges can dial from a real
              cell phone and speak directly with SolarFix Voice via Gemini Live.
            </p>
          </div>
          <button
            type="button"
            disabled={testingTwiml}
            onClick={() => void testTwimlWebhook()}
            className="h-10 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            {testingTwiml ? 'Testing…' : 'Test TwiML Webhook'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5">
                <PhoneCall className="w-3.5 h-3.5 text-amber-600" />
                Twilio Voice Webhook (HTTP POST)
              </span>
              <button
                type="button"
                onClick={() => void copyText('webhook', voiceWebhookUrl)}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
              >
                {copiedId === 'webhook' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedId === 'webhook' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="font-mono text-xs text-slate-800 break-all">{voiceWebhookUrl}</p>
          </div>

          <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5">
                <Server className="w-3.5 h-3.5 text-amber-600" />
                Media Streams WebSocket URL
              </span>
              <button
                type="button"
                onClick={() => void copyText('stream', mediaStreamUrl)}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
              >
                {copiedId === 'stream' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedId === 'stream' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="font-mono text-xs text-slate-800 break-all">{mediaStreamUrl}</p>
          </div>
        </div>

        {twimlResponse && (
          <div className="space-y-2">
            <p className="text-xs font-semibold text-slate-700">Live TwiML Response Output</p>
            <pre className="p-4 bg-slate-900 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto">
              {twimlResponse}
            </pre>
          </div>
        )}
      </div>

      {/* FastAPI Backend Architecture Blueprint */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span>Python 3.11 + FastAPI + Uvicorn</span>
              <span aria-hidden="true">·</span>
              <span>Zero Supabase Dependency</span>
            </div>
            <h3 className="text-lg font-bold text-slate-900 mt-1">
              Production FastAPI Backend (/backend)
            </h3>
          </div>
          <button
            type="button"
            onClick={() => void copyText('fastapi', FASTAPI_MAIN_SNIPPET)}
            className="h-9 px-3.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            {copiedId === 'fastapi' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedId === 'fastapi' ? 'Copied Snippet' : 'Copy FastAPI Entry'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
            <p className="font-mono font-semibold text-slate-900">backend/main.py</p>
            <p className="text-slate-600 leading-relaxed">
              Async FastAPI server bridging Twilio Media Streams 8kHz μ-law audio, Twilio WhatsApp
              (/api/twilio/whatsapp), and proactive outbound calls into Gemini Live.
            </p>
          </div>
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
            <p className="font-mono font-semibold text-slate-900">backend/solar_tools.py</p>
            <p className="text-slate-600 leading-relaxed">
              Deterministic solar fault safety engine, NEC/IEC arc-fault lock, remote inverter
              reboot actions, and regional dispatch generator.
            </p>
          </div>
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
            <p className="font-mono font-semibold text-slate-900">backend/oem_adapters.py</p>
            <p className="text-slate-600 leading-relaxed">
              Multi-vendor telemetry sync adapters for SolarEdge, Enphase, Fronius, SMA ennexOS,
              and Huawei FusionSolar.
            </p>
          </div>
        </div>

        <pre className="p-4 bg-slate-900 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto leading-relaxed">
          {FASTAPI_MAIN_SNIPPET}
        </pre>
      </div>

      {/* Exportable SQLite Schema & FastAPI DB Layer */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 max-w-2xl">
          <div className="w-10 h-10 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
            <Database className="w-5 h-5 text-slate-800" />
          </div>
          <div>
            <p className="text-xs text-slate-500">
              backend/schema.sql · backend/database.py · Zero External DB Required
            </p>
            <h3 className="text-base font-bold text-slate-900 mt-0.5">
              FastAPI SQLite Schema + Live Session Snapshot
            </h3>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Export the complete 9-table relational SQLite schema populated with your live demo
              tenants, sites, dispatches, OEM connectors, and whisper briefs.
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={downloadingSql}
          onClick={() => void handleDownloadSqlite()}
          className="h-10 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-4 h-4" />
          {downloadingSql ? 'Exporting…' : 'Download SQLite Schema (.sql)'}
        </button>
      </div>
    </div>
  );
};
