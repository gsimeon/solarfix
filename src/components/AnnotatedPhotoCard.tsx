import React, { useState } from 'react';
import { AlertTriangle, Eye, EyeOff, Info, ShieldAlert, X } from 'lucide-react';
import { AnnotatedPhotoDiagnostic } from '../shared/solarData';

interface AnnotatedPhotoCardProps {
  diagnostic: AnnotatedPhotoDiagnostic;
  onDismiss: () => void;
}

export const AnnotatedPhotoCard: React.FC<AnnotatedPhotoCardProps> = ({
  diagnostic,
  onDismiss,
}) => {
  const [showOverlays, setShowOverlays] = useState(true);
  const [selectedId, setSelectedId] = useState<string>(diagnostic.hotspots[0]?.id ?? '');

  const activeHotspot =
    diagnostic.hotspots.find((h) => h.id === selectedId) ?? diagnostic.hotspots[0] ?? null;

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-slate-900">
              Annotated Inverter Photo Diagnostics · {diagnostic.siteId}
            </h3>
            {diagnostic.faultCode && (
              <span className="font-mono text-xs font-semibold text-red-700">
                · {diagnostic.faultCode}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            {diagnostic.hotspots.length} hotspot{diagnostic.hotspots.length === 1 ? '' : 's'} detected ·{' '}
            {diagnostic.source === 'gemini_vision'
              ? 'Multimodal vision coordinates'
              : 'Safety panel overlay'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowOverlays((prev) => !prev)}
            className="h-8 px-2.5 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5"
          >
            {showOverlays ? (
              <>
                <EyeOff className="w-3.5 h-3.5 text-slate-500" />
                Hide Boxes
              </>
            ) : (
              <>
                <Eye className="w-3.5 h-3.5 text-amber-600" />
                Show Boxes
              </>
            )}
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="h-8 w-8 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-500 hover:text-slate-900 inline-flex items-center justify-center"
            aria-label="Close photo diagnostics"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 items-stretch">
        <div className="md:col-span-7 bg-slate-950 p-3 flex items-center justify-center">
          <div className="relative w-full max-w-[520px] rounded-lg overflow-hidden">
            <img
              src={diagnostic.imageUrl}
              alt={`Annotated solar inverter photo for ${diagnostic.siteId}`}
              className="w-full h-auto block max-h-[340px] object-cover"
            />
            {showOverlays &&
              diagnostic.hotspots.map((hs, idx) => {
                const isSelected = activeHotspot?.id === hs.id;
                const borderColor =
                  hs.severity === 'critical'
                    ? 'border-red-500 bg-red-500/15'
                    : hs.severity === 'warning'
                      ? 'border-amber-400 bg-amber-400/15'
                      : 'border-sky-400 bg-sky-400/15';
                const badgeBg =
                  hs.severity === 'critical'
                    ? 'bg-red-600 text-white'
                    : hs.severity === 'warning'
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-slate-900 text-white';
                return (
                  <button
                    key={hs.id}
                    type="button"
                    onClick={() => setSelectedId(hs.id)}
                    style={{
                      left: `${hs.xPct}%`,
                      top: `${hs.yPct}%`,
                      width: `${hs.wPct}%`,
                      height: `${hs.hPct}%`,
                    }}
                    className={`absolute border-2 rounded-md transition-all text-left cursor-pointer ${borderColor} ${
                      isSelected ? 'ring-2 ring-white/90' : 'opacity-85 hover:opacity-100'
                    }`}
                    aria-label={`${idx + 1}. ${hs.label}`}
                  >
                    <span
                      className={`absolute -top-3 -left-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold shadow ${badgeBg} whitespace-nowrap`}
                    >
                      {idx + 1}. {hs.label}
                    </span>
                  </button>
                );
              })}
          </div>
        </div>

        <div className="md:col-span-5 p-4 bg-white border-t md:border-t-0 md:border-l border-slate-200 space-y-3 text-xs">
          <p className="text-slate-600 leading-relaxed line-clamp-3">{diagnostic.summary}</p>
          <div className="divide-y divide-slate-100 border-t border-slate-100">
            {diagnostic.hotspots.map((hs, idx) => {
              const isSelected = activeHotspot?.id === hs.id;
              return (
                <button
                  key={hs.id}
                  type="button"
                  onClick={() => setSelectedId(hs.id)}
                  className={`w-full text-left py-2.5 px-2 -mx-2 rounded-md transition-colors ${
                    isSelected ? 'bg-slate-50' : 'hover:bg-slate-50/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 inline-flex items-center gap-1.5">
                      {hs.severity === 'critical' ? (
                        <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
                      ) : hs.severity === 'warning' ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      ) : (
                        <Info className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      )}
                      {idx + 1}. {hs.label}
                    </span>
                    <span
                      className={`capitalize text-[11px] font-medium ${
                        hs.severity === 'critical'
                          ? 'text-red-700'
                          : hs.severity === 'warning'
                            ? 'text-amber-700'
                            : 'text-slate-500'
                      }`}
                    >
                      {hs.severity}
                    </span>
                  </div>
                  <p className="text-slate-600 mt-1">{hs.finding}</p>
                  <p className="text-slate-900 font-medium mt-1">Action: {hs.safetyAction}</p>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
