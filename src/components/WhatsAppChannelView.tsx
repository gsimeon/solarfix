import { apiFetch } from '../lib/apiAuth';
import React, { useRef, useState } from 'react';
import {
  Camera,
  Check,
  Copy,
  MessageSquare,
  Mic,
  PhoneOutgoing,
  Send,
} from 'lucide-react';
import {
  EpcTenant,
  SAMPLE_FAULT_IMAGE_PATH,
  SolarSite,
  WhatsAppMessage,
} from '../shared/solarData';

interface WhatsAppChannelViewProps {
  sites: SolarSite[];
  activeTenant: EpcTenant;
  messages: WhatsAppMessage[];
  onRefreshState: () => void;
}

export const WhatsAppChannelView: React.FC<WhatsAppChannelViewProps> = ({
  sites,
  activeTenant,
  messages,
  onRefreshState,
}) => {
  const [selectedSiteId, setSelectedSiteId] = useState(
    sites.find((s) => s.region === 'LATAM')?.siteId ?? sites[0]?.siteId ?? 'ES-6104'
  );
  const [messageType, setMessageType] = useState<'text' | 'voice_note' | 'photo'>('text');
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [triggeringSiteId, setTriggeringSiteId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-app.run.app';
  const whatsappWebhookUrl = `${origin}/api/twilio/whatsapp`;
  const activeSite = sites.find((s) => s.siteId === selectedSiteId) ?? sites[0];

  const handleCopyWebhook = async () => {
    await navigator.clipboard.writeText(whatsappWebhookUrl);
    setCopiedWebhook(true);
    window.setTimeout(() => setCopiedWebhook(false), 1800);
  };

  const sendWhatsAppSimulation = async (opts?: {
    overrideText?: string;
    overrideType?: 'text' | 'voice_note' | 'photo';
    imageBase64?: string;
    useSamplePhoto?: boolean;
  }) => {
    setSending(true);
    try {
      await apiFetch('/api/whatsapp/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteId: activeSite.siteId,
          messageType: opts?.overrideType || messageType,
          text: opts?.overrideText ?? inputText,
          imageBase64: opts?.imageBase64,
          useSamplePhoto: opts?.useSamplePhoto,
          language: activeSite.preferredLanguage,
        }),
      });
      setInputText('');
      onRefreshState();
    } finally {
      setSending(false);
    }
  };

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.split(',')[1];
      if (base64) {
        void sendWhatsAppSimulation({
          overrideType: 'photo',
          overrideText: inputText || 'Here is a photo of my inverter screen.',
          imageBase64: base64,
        });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleOutboundTrigger = async (siteId: string) => {
    setTriggeringSiteId(siteId);
    try {
      await apiFetch('/api/outbound/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId }),
      });
      onRefreshState();
    } finally {
      setTriggeringSiteId(null);
    }
  };

  const faultedSites = sites.filter((s) => s.activeFaultCode !== null);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 7 Columns: WhatsApp Business Multimodal Thread */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="p-6 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span>Twilio WhatsApp Business</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{activeTenant.whatsappNumber}</span>
              </div>
              <h2 className="text-xl font-bold text-slate-900 mt-1">
                WhatsApp Voice Notes, Chat & Photo Triage
              </h2>
            </div>

            <select
              aria-label="Select WhatsApp Customer"
              value={activeSite.siteId}
              onChange={(e) => setSelectedSiteId(e.target.value)}
              className="h-9 px-3 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-800"
            >
              {sites.map((s) => (
                <option key={s.siteId} value={s.siteId}>
                  {s.customerName} · {s.siteId} ({s.preferredLanguage.toUpperCase()})
                </option>
              ))}
            </select>
          </div>

          {/* Channel Webhook Strip */}
          <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-mono text-slate-600 truncate">
              Webhook POST: {whatsappWebhookUrl}
            </span>
            <button
              type="button"
              onClick={() => void handleCopyWebhook()}
              className="font-medium text-slate-700 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              {copiedWebhook ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedWebhook ? 'Copied' : 'Copy Webhook'}
            </button>
          </div>

          {/* Thread History */}
          <div className="p-6 space-y-4 min-h-[320px] max-h-[420px] overflow-y-auto bg-white">
            {messages.map((m) => {
              const isCustomer = m.sender === 'customer';
              return (
                <div
                  key={m.id}
                  className={`flex flex-col ${isCustomer ? 'items-end' : 'items-start'}`}
                >
                  <div className="flex items-center gap-2 text-xs text-slate-400 mb-1">
                    <span className="font-medium text-slate-600">
                      {isCustomer ? `${m.customerName} (${m.siteId})` : 'SolarFix WhatsApp AI'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{m.language}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{m.timestamp}</span>
                  </div>
                  <div
                    className={`max-w-[85%] px-4 py-3 rounded-xl text-sm leading-relaxed space-y-2 ${
                      isCustomer
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-900 border border-slate-200'
                    }`}
                  >
                    {m.imageUrl && (
                      <img
                        src={m.imageUrl}
                        alt="Customer WhatsApp inverter photo"
                        referrerPolicy="no-referrer"
                        className="w-52 h-36 object-cover rounded-lg border border-slate-700"
                      />
                    )}
                    {m.messageType === 'voice_note' && (
                      <p className="text-xs font-mono text-amber-300">
                        [Voice Note Transcript · 0:11]
                      </p>
                    )}
                    <p>{m.body}</p>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Message Type & Quick Actions */}
          <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
              {(
                [
                  { id: 'text', label: 'Text', icon: MessageSquare },
                  { id: 'voice_note', label: 'Voice Note', icon: Mic },
                  { id: 'photo', label: 'Inverter Photo', icon: Camera },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setMessageType(t.id)}
                    className={`px-3 py-1 text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                      messageType === t.id
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handlePhotoUpload}
                className="hidden"
              />
              <button
                type="button"
                disabled={sending}
                onClick={() => fileInputRef.current?.click()}
                className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 hover:border-amber-500 whitespace-nowrap shrink-0"
              >
                Upload Photo
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={() =>
                  void sendWhatsAppSimulation({
                    overrideType: 'photo',
                    overrideText: 'Here is a photo of my inverter display showing an alert.',
                    useSamplePhoto: true,
                  })
                }
                className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 hover:border-amber-500 whitespace-nowrap shrink-0"
              >
                Send Sample E-031 Photo
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!inputText.trim() && messageType !== 'photo') return;
              void sendWhatsAppSimulation();
            }}
            className="p-4 border-t border-slate-200 bg-white flex items-center gap-3"
          >
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder={`Message as ${activeSite.customerName} (${activeSite.preferredLanguage.toUpperCase()})…`}
              className="flex-1 h-10 px-3.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            />
            <button
              type="submit"
              disabled={sending || !inputText.trim()}
              className="h-10 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              {sending ? 'Sending…' : 'Send WhatsApp'}
            </button>
          </form>
        </div>

        {/* Right 5 Columns: Proactive Outbound Monitoring Engine */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div>
            <p className="text-xs text-slate-500">Zero-Wait Telemetry Protection</p>
            <h3 className="text-lg font-bold text-slate-900 mt-0.5">
              Proactive Outbound Fault Calling
            </h3>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Instead of waiting for homeowners to notice lost generation weeks later, SolarFix
              monitors inverter offline duration and triggers an outbound multilingual check-in call.
            </p>
          </div>

          {faultedSites.length === 0 ? (
            <div className="p-5 bg-slate-50 border border-slate-200 rounded-lg text-center">
              <p className="text-sm font-semibold text-slate-900">All monitored sites nominal</p>
              <p className="text-xs text-slate-500 mt-1">
                Zero active fault alerts requiring proactive outbound intervention.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {faultedSites.map((site) => {
                const offlineHrs = site.offlineHours || 2.0;
                const estLoss = (
                  offlineHrs *
                  site.systemSizeKw *
                  0.65 *
                  activeTenant.tariffPerKwh
                ).toFixed(2);
                return (
                  <div
                    key={site.siteId}
                    className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xs font-mono text-slate-500">
                          {site.siteId} · {site.region} · {site.preferredLanguage.toUpperCase()}
                        </p>
                        <p className="text-sm font-bold text-slate-900 mt-0.5">
                          {site.customerName}
                        </p>
                      </div>
                      <span className="text-xs font-mono font-semibold text-red-700">
                        Fault {site.activeFaultCode}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs text-slate-600">
                      <div>
                        <span className="text-slate-400">Offline:</span>{' '}
                        <span className="font-mono font-medium text-slate-800 tabular-nums">
                          {offlineHrs} hrs
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-slate-400">Est. Loss:</span>{' '}
                        <span className="font-mono font-medium text-amber-700 tabular-nums">
                          {activeTenant.currencySymbol}
                          {estLoss}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={triggeringSiteId === site.siteId}
                      onClick={() => void handleOutboundTrigger(site.siteId)}
                      className="w-full h-9 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <PhoneOutgoing className="w-3.5 h-3.5 text-amber-400" />
                      {triggeringSiteId === site.siteId
                        ? 'Calling Homeowner…'
                        : 'Trigger Proactive Outbound Call'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Visual Sample Reference Preview */}
          <div className="pt-4 border-t border-slate-200 space-y-2">
            <p className="text-xs font-semibold text-slate-700">
              Sample Customer Fault Photo Reference
            </p>
            <div className="flex items-center gap-3">
              <img
                src={SAMPLE_FAULT_IMAGE_PATH}
                alt="Sample residential inverter display showing fault code E-031"
                referrerPolicy="no-referrer"
                className="w-24 h-18 object-cover rounded-lg border border-slate-200 shrink-0"
              />
              <p className="text-xs text-slate-600 leading-relaxed">
                Real inverter LCD photo used for multimodal vision testing—Gemini reads{' '}
                <span className="font-mono text-slate-900">E-031 · 256.8V</span> directly off the
                display.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
