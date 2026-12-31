import { apiFetch } from '../lib/apiAuth';
import React, { useState } from 'react';
import { Download, Send } from 'lucide-react';
import { STARTUP_BLUEPRINT_SECTIONS, StrategySection } from '../shared/startupBlueprint';

export const StartupBlueprintView: React.FC = () => {
  const [activeId, setActiveId] = useState<StrategySection['id']>('discovery');
  const [question, setQuestion] = useState('');
  const [advisorAnswer, setAdvisorAnswer] = useState<string | null>(null);
  const [loadingAdvisor, setLoadingAdvisor] = useState(false);

  const activeSection =
    STARTUP_BLUEPRINT_SECTIONS.find((s) => s.id === activeId) ?? STARTUP_BLUEPRINT_SECTIONS[0];

  const handleAskAdvisor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim()) return;
    setLoadingAdvisor(true);
    try {
      const res = await apiFetch('/api/ai/strategy-advisor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          focusArea: `${activeSection.title}: ${activeSection.subtitle}`,
          question: question.trim(),
        }),
      });
      const data = (await res.json()) as { answer?: string; error?: string };
      setAdvisorAnswer(data.error ? `Error: ${data.error}` : data.answer || '');
    } finally {
      setLoadingAdvisor(false);
    }
  };

  const handleExportMarkdown = () => {
    const md = STARTUP_BLUEPRINT_SECTIONS.map((sec) => {
      const itemsMd = sec.items
        .map(
          (item) =>
            `### ${item.heading}\n${item.detail}${
              item.metricOrSpec ? `\n- **Spec / Metric:** ${item.metricOrSpec}` : ''
            }`
        )
        .join('\n\n');
      return `## ${sec.number}. ${sec.title}\n*${sec.subtitle}*\n\n${sec.summary}\n\n${itemsMd}`;
    }).join('\n\n---\n\n');

    const fullDoc = `# SolarFix Voice — Startup Strategy, PRD & Architecture Specification\n\n${md}\n`;
    const blob = new Blob([fullDoc], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'SolarFix_Voice_PRD_and_Architecture.md';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header & Section Switcher */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span>Founder & Competition Workbench</span>
              <span aria-hidden="true">·</span>
              <span>Discovery through Figma Specs</span>
            </div>
            <h2 className="text-xl font-bold text-slate-900 mt-1">
              SolarFix Voice Startup Blueprint
            </h2>
          </div>

          <button
            type="button"
            onClick={handleExportMarkdown}
            className="h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export Full PRD (.md)
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-lg">
          {STARTUP_BLUEPRINT_SECTIONS.map((sec) => (
            <button
              key={sec.id}
              type="button"
              onClick={() => setActiveId(sec.id)}
              className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeId === sec.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {sec.number}. {sec.title}
            </button>
          ))}
        </div>
      </div>

      {/* Active Blueprint Deliverable */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div className="pb-5 border-b border-slate-200">
            <p className="text-xs font-mono text-amber-700 font-semibold">
              Section {activeSection.number}
            </p>
            <h3 className="text-xl font-bold text-slate-900 mt-1">
              {activeSection.title}
            </h3>
            <p className="text-sm text-slate-500 mt-0.5">{activeSection.subtitle}</p>
            <p className="text-sm text-slate-700 leading-relaxed mt-3">
              {activeSection.summary}
            </p>
          </div>

          <div className="divide-y divide-slate-200">
            {activeSection.items.map((item) => (
              <div key={item.heading} className="py-5 first:pt-0 last:pb-0 space-y-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h4 className="text-sm font-bold text-slate-900">{item.heading}</h4>
                  {item.metricOrSpec && (
                    <span className="text-xs font-mono text-slate-500">
                      {item.metricOrSpec}
                    </span>
                  )}
                </div>
                <p className="text-sm text-slate-600 leading-relaxed">{item.detail}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Right 4 Columns: Gemini Strategy & Architecture Advisor */}
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div>
            <p className="text-xs text-slate-500">Gemini Flash Strategy Advisor</p>
            <h3 className="text-base font-bold text-slate-900 mt-0.5">
              Refine {activeSection.title}
            </h3>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Ask for sharper judge positioning, unit economics, Twilio webhook edge cases, or
              Figma component tokens.
            </p>
          </div>

          <form onSubmit={(e) => void handleAskAdvisor(e)} className="space-y-3">
            <textarea
              rows={3}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={`Ask about ${activeSection.title.toLowerCase()}…`}
              className="w-full p-3 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            />
            <button
              type="submit"
              disabled={loadingAdvisor || !question.trim()}
              className="w-full h-10 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
            >
              <Send className="w-3.5 h-3.5" />
              {loadingAdvisor ? 'Analyzing…' : 'Generate Strategy Brief'}
            </button>
          </form>

          {advisorAnswer && (
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">
              {advisorAnswer}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
