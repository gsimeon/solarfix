import { apiFetch } from '../lib/apiAuth';
import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ImagePlus,
  Loader2,
  Mic,
  MicOff,
  ShieldCheck,
  WifiOff,
  X,
} from 'lucide-react';
import { DispatchTicket } from '../shared/solarData';
import { enqueueSignOff } from '../lib/offlineFieldStore';

interface FieldTechSignOffModalProps {
  ticket: DispatchTicket;
  isOnline?: boolean;
  onClose: () => void;
  onCompleted: () => void;
  onQueuedOffline?: (ticketId: string) => void;
}

interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export const FieldTechSignOffModal: React.FC<FieldTechSignOffModalProps> = ({
  ticket,
  isOnline = true,
  onClose,
  onCompleted,
  onQueuedOffline,
}) => {
  const [resolutionNotes, setResolutionNotes] = useState(
    ticket.resolutionNotes ?? ''
  );
  const [partsUsed, setPartsUsed] = useState(ticket.partsUsed ?? '');
  const [safetyVerified, setSafetyVerified] = useState(
    ticket.safetyVerified ?? true
  );
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(
    ticket.completionPhotoDataUrl ?? null
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleToggleVoiceNote = () => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) {
      setError('Browser voice dictation is unavailable here; type your field notes below.');
      return;
    }
    setError(null);
    const rec = new Ctor();
    rec.lang = 'en-US';
    rec.continuous = false;
    rec.interimResults = false;
    rec.onresult = (event) => {
      const lastIdx = event.results.length - 1;
      const transcript = event.results[lastIdx]?.[0]?.transcript?.trim();
      if (transcript) {
        setResolutionNotes((prev) => (prev ? `${prev} ${transcript}` : transcript));
      }
    };
    rec.onerror = () => {
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
    };
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const handlePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      setError('Upload a PNG, JPEG, or WebP photo.');
      return;
    }
    if (file.size > 1.4 * 1024 * 1024) {
      setError('Photo must be under 1.4 MB.');
      return;
    }
    setError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPhotoDataUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    const payload = {
      resolutionNotes:
        resolutionNotes.trim() || 'Completed on-site inspection and verified normal operation.',
      partsUsed: partsUsed.trim() || 'None required',
      safetyVerified,
      completionPhotoDataUrl: photoDataUrl || undefined,
    };

    const queueLocally = async () => {
      await enqueueSignOff({
        ticketId: ticket.id,
        siteId: ticket.siteId,
        customerName: ticket.customerName,
        ...payload,
      });
      onQueuedOffline?.(ticket.id);
      onClose();
    };

    if (!isOnline) {
      try {
        await queueLocally();
      } finally {
        setSubmitting(false);
      }
      return;
    }

    try {
      const res = await apiFetch(`/api/tickets/${encodeURIComponent(ticket.id)}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Could not complete work order.');
      }
      onCompleted();
      onClose();
    } catch (err) {
      if (err instanceof TypeError) {
        await queueLocally();
        return;
      }
      setError(err instanceof Error ? err.message : 'Could not save sign-off.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={`Field technician sign-off for ${ticket.id}`}
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Field Technician Repair Sign-Off · {ticket.id}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {ticket.siteId} · {ticket.customerName} · Fault {ticket.faultCode}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-slate-200/70 text-slate-500 hover:text-slate-900 inline-flex items-center justify-center"
            aria-label="Close sign-off modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-6 space-y-4 text-xs">
          {!isOnline && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-900 flex items-center gap-2">
              <WifiOff className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                Offline mode active. Your sign-off, voice note, and photo will be queued locally and synced automatically once online.
              </span>
            </div>
          )}

          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-slate-700">
            <span className="font-semibold text-slate-900">Reported issue: </span>
            {ticket.issueSummary}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor="tech-notes" className="font-semibold text-slate-800">
                Repair &amp; Verification Notes
              </label>
              <button
                type="button"
                onClick={handleToggleVoiceNote}
                className={`h-7 px-2.5 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                  listening
                    ? 'bg-red-600 border-red-600 text-white'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                {listening ? (
                  <>
                    <MicOff className="w-3 h-3" />
                    Stop Dictation
                  </>
                ) : (
                  <>
                    <Mic className="w-3 h-3 text-amber-600" />
                    Voice Note
                  </>
                )}
              </button>
            </div>
            <textarea
              id="tech-notes"
              rows={3}
              required
              value={resolutionNotes}
              onChange={(e) => setResolutionNotes(e.target.value)}
              placeholder="Document connector replacement, torque check, insulation resistance test, and grid resync…"
              className="w-full p-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="tech-parts" className="block font-semibold text-slate-800">
              Parts Replaced (Optional)
            </label>
            <input
              id="tech-parts"
              type="text"
              value={partsUsed}
              onChange={(e) => setPartsUsed(e.target.value)}
              placeholder="e.g., MC4 connector pair, DC string fuse 20A"
              className="w-full h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-800"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-800">After-Repair Photo (Optional)</span>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="h-7 px-2.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-700 inline-flex items-center gap-1"
              >
                <ImagePlus className="w-3 h-3 text-amber-600" />
                {photoDataUrl ? 'Replace Photo' : 'Attach Photo'}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={handlePhotoChange}
              />
            </div>
            {photoDataUrl && (
              <div className="relative rounded-lg overflow-hidden border border-slate-200 bg-slate-50">
                <img
                  src={photoDataUrl}
                  alt="Field technician repair verification"
                  className="w-full h-36 object-cover"
                />
                <button
                  type="button"
                  onClick={() => setPhotoDataUrl(null)}
                  className="absolute top-2 right-2 w-7 h-7 rounded-md bg-slate-900/80 text-white inline-flex items-center justify-center"
                  aria-label="Remove photo"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          <label className="flex items-start gap-2.5 p-3 bg-emerald-50/70 border border-emerald-200 rounded-lg cursor-pointer">
            <input
              type="checkbox"
              checked={safetyVerified}
              onChange={(e) => setSafetyVerified(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-emerald-600"
            />
            <div>
              <p className="font-semibold text-slate-900 inline-flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                NEC 690 / IEC 62109 Safety Sign-Off
              </p>
              <p className="text-slate-600 mt-0.5">
                Confirm enclosure sealed, DC/AC disconnect tested, and restore {ticket.siteId} online.
              </p>
            </div>
          </label>

          {error && (
            <p className="text-xs text-red-600 inline-flex items-center gap-1">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="h-9 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              )}
              {isOnline ? 'Complete & Close Ticket' : 'Queue Sign-Off Offline'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
