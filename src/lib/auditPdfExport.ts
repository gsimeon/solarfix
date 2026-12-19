import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  AnalyticsSnapshot,
  CallSessionRecord,
  ComplianceSettings,
  DATA_RESIDENCY_LABELS,
  EpcTenant,
  FAULT_CATALOG,
  JURISDICTION_COMPLIANCE_MATRIX,
} from '../shared/solarData';

interface AuditPdfOptions {
  tenant: EpcTenant;
  compliance: ComplianceSettings;
  callSessions: CallSessionRecord[];
  analytics?: AnalyticsSnapshot | null;
  windowLabel?: string;
}

const SLATE_900: [number, number, number] = [15, 23, 42];
const SLATE_600: [number, number, number] = [71, 85, 105];
const SLATE_400: [number, number, number] = [148, 163, 184];
const SLATE_100: [number, number, number] = [241, 245, 249];
const AMBER_600: [number, number, number] = [217, 119, 6];
const EMERALD_700: [number, number, number] = [4, 120, 87];
const RED_700: [number, number, number] = [185, 28, 28];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function maskPii(text: string, extraNames: string[] = []): string {
  let out = text
    .replace(/\+?\d[\d\s\-()]{7,}\d/g, '[REDACTED PHONE]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED EMAIL]')
    .replace(
      /\b\d{1,5}\s+[A-Za-zÀ-ÿ0-9.'-]+(?:\s+[A-Za-zÀ-ÿ0-9.'-]+){0,3}\s+(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Way|Vista|Ct|Court|Pl|Place|Strasse|Straße|Rue|Calle|Av\.?)\b\.?/gi,
      '[REDACTED ADDRESS]'
    );
  for (const name of extraNames) {
    const trimmed = name.trim();
    if (trimmed.length >= 2) {
      out = out.replace(new RegExp(`\\b${escapeRegex(trimmed)}\\b`, 'gi'), '[REDACTED NAME]');
    }
  }
  return out;
}

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getLastAutoTableY(doc: jsPDF, fallback: number): number {
  const maybe = doc as jsPDF & { lastAutoTable?: { finalY?: number } };
  return typeof maybe.lastAutoTable?.finalY === 'number' ? maybe.lastAutoTable.finalY : fallback;
}

function applyPageFooters(doc: jsPDF, reportRef: string): void {
  const pageCount = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= pageCount; i += 1) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(14, pageHeight - 12, pageWidth - 14, pageHeight - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...SLATE_400);
    doc.text(`SolarFix Voice · Audit Report ${reportRef} · Confidential`, 14, pageHeight - 7);
    doc.text(`Page ${i} of ${pageCount}`, pageWidth - 14, pageHeight - 7, { align: 'right' });
  }
}

function drawHeaderBanner(
  doc: jsPDF,
  title: string,
  subtitle: string,
  reportRef: string,
  generatedAt: string
): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  doc.setFillColor(...SLATE_900);
  doc.rect(0, 0, pageWidth, 28, 'F');
  doc.setFillColor(...AMBER_600);
  doc.rect(0, 28, pageWidth, 1.5, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(255, 255, 255);
  doc.text(title, 14, 13);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(203, 213, 225);
  doc.text(subtitle, 14, 20.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(251, 191, 36);
  doc.text(reportRef, pageWidth - 14, 12.5, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(203, 213, 225);
  doc.text(generatedAt, pageWidth - 14, 20, { align: 'right' });

  return 38;
}

function buildComplianceRows(compliance: ComplianceSettings): string[][] {
  return [
    [
      'PSTN Call Consent Notice',
      'Announce recording & AI triage disclosure at call pickup',
      'FCC / GDPR Art. 13 / LGPD / DPDP',
      compliance.announceRecordingConsent ? 'ENABLED' : 'DISABLED',
    ],
    [
      'PII Transcript Redaction',
      'Mask phone numbers, emails, caller names, and street addresses in exports',
      'GDPR / CCPA / APPI / PDPL',
      compliance.redactPiiInTranscripts ? 'ENABLED' : 'DISABLED',
    ],
    [
      'NEC 690 / IEC 62109 Safety Gate',
      'Block remote inverter resets on DC arc-fault codes (e.g. B-114)',
      'NEC 690.11 / IEC 62109',
      compliance.enforceNecIecSafetyGate ? 'ENABLED' : 'DISABLED',
    ],
    [
      'Data Residency Region',
      'Primary storage region for call records & audit artifacts',
      DATA_RESIDENCY_LABELS[compliance.gdprDataResidency] ?? compliance.gdprDataResidency,
      'CONFIGURED',
    ],
  ];
}

export function exportComplianceAndQaAuditPdf({
  tenant,
  compliance,
  callSessions,
  analytics,
  windowLabel = '14-Day Rolling Window',
}: AuditPdfOptions): string {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const now = new Date();
  const dateStamp = now.toISOString().slice(0, 10);
  const reportRef = `AUD-${tenant.tenantId}-${dateStamp.replace(/-/g, '')}`;
  const knownCallerNames = callSessions.map((s) => s.callerName).filter(Boolean);
  const safeText = (val: string) =>
    compliance.redactPiiInTranscripts ? maskPii(val, knownCallerNames) : val;
  const safeCaller = (name: string) =>
    compliance.redactPiiInTranscripts ? '[REDACTED NAME]' : name;

  let cursorY = drawHeaderBanner(
    doc,
    'SolarFix Voice · Compliance & Call QA Audit Report',
    `${tenant.name} · ${tenant.gridStandard} · ${windowLabel}`,
    reportRef,
    now.toLocaleString()
  );

  // Executive KPI Summary (when analytics snapshot is available)
  if (analytics) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...SLATE_900);
    doc.text('1. Operational & Energy Performance Summary', 14, cursorY);
    cursorY += 4;

    const kpiRows = [
      ['Total Triaged Calls', String(analytics.totalCalls), 'Voice Deflection Rate', `${analytics.deflectionRatePct}%`],
      [
        'Avoided Truck-Roll Savings',
        `${tenant.currencySymbol}${analytics.totalSavingsUsd.toLocaleString()}`,
        'Avg Voice Resolution Time',
        `${analytics.avgResolutionSec}s`,
      ],
      [
        'Total Inverter Yield',
        `${analytics.totalInverterYieldKwh.toLocaleString()} kWh`,
        'Grid Export Savings',
        `${tenant.currencySymbol}${analytics.totalGridExportSavingsUsd.toLocaleString(undefined, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`,
      ],
      [
        'Average Fault Rate',
        `${analytics.avgFaultRatePct}%`,
        'Calls w/ Completed QA Audit',
        `${callSessions.filter((s) => Boolean(s.qaAudit)).length} / ${callSessions.length}`,
      ],
    ];

    autoTable(doc, {
      startY: cursorY,
      body: kpiRows,
      theme: 'grid',
      styles: { fontSize: 8.5, cellPadding: 2.8, textColor: SLATE_900 },
      columnStyles: {
        0: { fontStyle: 'bold', fillColor: SLATE_100, textColor: SLATE_600, cellWidth: 48 },
        1: { cellWidth: 43, halign: 'right' },
        2: { fontStyle: 'bold', fillColor: SLATE_100, textColor: SLATE_600, cellWidth: 48 },
        3: { cellWidth: 43, halign: 'right' },
      },
      margin: { left: 14, right: 14 },
    });
    cursorY = getLastAutoTableY(doc, cursorY) + 9;
  }

  // Section: Compliance Checklist
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...SLATE_900);
  doc.text(
    `${analytics ? '2' : '1'}. Global Safety & Privacy Compliance Checklist`,
    14,
    cursorY
  );
  cursorY += 4;

  autoTable(doc, {
    startY: cursorY,
    head: [['Control', 'Requirement', 'Standard / Scope', 'Status']],
    body: buildComplianceRows(compliance),
    theme: 'striped',
    headStyles: { fillColor: SLATE_900, textColor: 255, fontSize: 8.5 },
    styles: { fontSize: 8.2, cellPadding: 2.8, textColor: SLATE_900, valign: 'top' },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 44 },
      1: { cellWidth: 72 },
      2: { cellWidth: 42 },
      3: { halign: 'center', fontStyle: 'bold', cellWidth: 24 },
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 3) {
        const val = String(data.cell.raw ?? '');
        if (val === 'ENABLED' || val === 'CONFIGURED') {
          data.cell.styles.textColor = EMERALD_700;
        } else if (val === 'DISABLED') {
          data.cell.styles.textColor = RED_700;
        }
      }
    },
    margin: { left: 14, right: 14 },
  });
  cursorY = getLastAutoTableY(doc, cursorY) + 9;

  // Section: Jurisdiction-Aware Privacy & Consent Matrix
  if (cursorY > 225) {
    doc.addPage();
    cursorY = 20;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...SLATE_900);
  doc.text(`${analytics ? '3' : '2'}. Jurisdiction-Aware Consent & Grid Code Matrix`, 14, cursorY);
  cursorY += 4;

  autoTable(doc, {
    startY: cursorY,
    head: [['Region', 'Framework', 'Consent Standard', 'Grid Code', 'Languages', 'Active']],
    body: JURISDICTION_COMPLIANCE_MATRIX.map((row) => [
      row.region,
      row.framework,
      row.consentType,
      row.gridCode,
      row.languages,
      row.residencyKey === compliance.gdprDataResidency ? 'PRIMARY' : 'ENFORCED',
    ]),
    theme: 'striped',
    headStyles: { fillColor: SLATE_900, textColor: 255, fontSize: 7.8 },
    styles: { fontSize: 7.5, cellPadding: 2.2, textColor: SLATE_900 },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 5) {
        const val = String(data.cell.raw ?? '');
        if (val === 'PRIMARY') data.cell.styles.textColor = AMBER_600;
        else if (val === 'ENFORCED') data.cell.styles.textColor = EMERALD_700;
      }
    },
    margin: { left: 14, right: 14 },
  });
  cursorY = getLastAutoTableY(doc, cursorY) + 9;

  // Section: Fault Policy Rules
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...SLATE_900);
  doc.text(`${analytics ? '4' : '3'}. Active NEC / IEC Fault Policy Matrix`, 14, cursorY);
  cursorY += 4;

  const faultRows = Object.values(FAULT_CATALOG).map((f) => [
    f.code,
    f.title,
    f.severity.toUpperCase(),
    f.recoverableByHomeowner ? 'Yes (Guided)' : 'No (Blocked)',
    f.requiresCertifiedTech ? 'Required' : 'Optional',
    f.iecOrNecRule,
  ]);

  autoTable(doc, {
    startY: cursorY,
    head: [['Code', 'Fault Title', 'Severity', 'Remote Reset', 'Certified Tech', 'Standard Rule']],
    body: faultRows,
    theme: 'striped',
    headStyles: { fillColor: SLATE_900, textColor: 255, fontSize: 8.2 },
    styles: { fontSize: 8, cellPadding: 2.5, textColor: SLATE_900 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 16 },
      1: { cellWidth: 42 },
      2: { cellWidth: 18, halign: 'center' },
      3: { cellWidth: 24, halign: 'center' },
      4: { cellWidth: 24, halign: 'center' },
      5: { cellWidth: 58 },
    },
    margin: { left: 14, right: 14 },
  });
  cursorY = getLastAutoTableY(doc, cursorY) + 9;

  // Section: Call QA Review Summaries
  if (cursorY > 235) {
    doc.addPage();
    cursorY = 20;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...SLATE_900);
  doc.text(`${analytics ? '5' : '4'}. Call QA Review Summaries`, 14, cursorY);
  cursorY += 4;

  const summaryRows =
    callSessions.length > 0
      ? callSessions.map((s) => [
          s.id,
          s.siteId,
          safeCaller(s.callerName),
          s.language,
          s.outcome.replace(/_/g, ' '),
          s.qaAudit ? `${s.qaAudit.overallScore}/100` : 'Pending',
          s.qaAudit ? (s.qaAudit.necIecCompliant ? 'COMPLIANT' : 'REVIEW') : '—',
          s.qaAudit ? s.qaAudit.sentiment : '—',
        ])
      : [['—', '—', 'No call sessions in selected tenant scope', '—', '—', '—', '—', '—']];

  autoTable(doc, {
    startY: cursorY,
    head: [['Call ID', 'Site', 'Caller', 'Lang', 'Outcome', 'Score', 'NEC/IEC', 'Sentiment']],
    body: summaryRows,
    theme: 'striped',
    headStyles: { fillColor: SLATE_900, textColor: 255, fontSize: 8 },
    styles: { fontSize: 7.8, cellPadding: 2.4, textColor: SLATE_900 },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 6) {
        const val = String(data.cell.raw ?? '');
        if (val === 'COMPLIANT') data.cell.styles.textColor = EMERALD_700;
        if (val === 'REVIEW') data.cell.styles.textColor = RED_700;
      }
    },
    margin: { left: 14, right: 14 },
  });
  cursorY = getLastAutoTableY(doc, cursorY) + 9;

  // Detailed QA Findings for audited sessions
  const auditedSessions = callSessions.filter((s) => Boolean(s.qaAudit));
  if (auditedSessions.length > 0) {
    if (cursorY > 235) {
      doc.addPage();
      cursorY = 20;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...SLATE_900);
    doc.text(`${analytics ? '6' : '5'}. Detailed Call QA Safety Findings`, 14, cursorY);
    cursorY += 6;

    for (const s of auditedSessions) {
      const qa = s.qaAudit!;
      if (cursorY > 235) {
        doc.addPage();
        cursorY = 20;
      }

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(...SLATE_900);
      doc.text(
        `${s.id} · ${s.siteId} · ${safeCaller(s.callerName)} (${s.language}) — Score ${qa.overallScore}/100 (${qa.necIecCompliant ? 'Compliant' : 'Needs Review'})`,
        14,
        cursorY
      );
      cursorY += 4.5;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(...SLATE_600);
      const wrapped = doc.splitTextToSize(safeText(qa.summary), 182);
      doc.text(wrapped, 14, cursorY);
      cursorY += wrapped.length * 3.8 + 2;

      const checkRows = qa.checks.map((ch) => [
        ch.rule,
        ch.status.toUpperCase(),
        safeText(ch.note),
      ]);

      autoTable(doc, {
        startY: cursorY,
        head: [['Rule Check', 'Result', 'Auditor Note']],
        body: checkRows.length > 0 ? checkRows : [['No checks recorded', '—', '—']],
        theme: 'grid',
        headStyles: { fillColor: SLATE_600, textColor: 255, fontSize: 7.8 },
        styles: { fontSize: 7.8, cellPadding: 2.2, textColor: SLATE_900 },
        columnStyles: {
          0: { fontStyle: 'bold', cellWidth: 48 },
          1: { halign: 'center', fontStyle: 'bold', cellWidth: 20 },
          2: { cellWidth: 114 },
        },
        didParseCell: (data) => {
          if (data.section === 'body' && data.column.index === 1) {
            const v = String(data.cell.raw ?? '');
            if (v === 'PASS') data.cell.styles.textColor = EMERALD_700;
            else if (v === 'WARN') data.cell.styles.textColor = AMBER_600;
            else if (v === 'FAIL') data.cell.styles.textColor = RED_700;
          }
        },
        margin: { left: 14, right: 14 },
      });
      cursorY = getLastAutoTableY(doc, cursorY) + 7;
    }
  } else {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(...SLATE_600);
    doc.text(
      'Tip: Run NEC/IEC Safety Audits on completed calls in Live Call Desk to populate detailed per-rule QA findings.',
      14,
      cursorY
    );
  }

  applyPageFooters(doc, reportRef);
  const filename = `SolarFix_Compliance_QA_Audit_${tenant.tenantId}_${dateStamp}.pdf`;
  doc.save(filename);
  return filename;
}

export function exportSingleCallQaPdf(
  session: CallSessionRecord,
  compliance: ComplianceSettings
): string {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const now = new Date();
  const reportRef = `QA-${session.id}-${now.toISOString().slice(0, 10).replace(/-/g, '')}`;
  const safeText = (val: string) =>
    compliance.redactPiiInTranscripts ? maskPii(val, [session.callerName]) : val;
  const safeCaller = compliance.redactPiiInTranscripts ? '[REDACTED NAME]' : session.callerName;

  let cursorY = drawHeaderBanner(
    doc,
    `Call QA & Safety Compliance Review · ${session.id}`,
    `${session.siteId} · ${safeCaller} · ${session.language} · ${session.durationSec}s`,
    reportRef,
    now.toLocaleString()
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...SLATE_900);
  doc.text('Session Summary', 14, cursorY);
  cursorY += 5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(...SLATE_600);
  const summaryLines = doc.splitTextToSize(safeText(session.summary), 182);
  doc.text(summaryLines, 14, cursorY);
  cursorY += summaryLines.length * 4.2 + 5;

  if (session.qaAudit) {
    const qa = session.qaAudit;
    autoTable(doc, {
      startY: cursorY,
      body: [
        ['Overall Safety Score', `${qa.overallScore} / 100`, 'NEC / IEC Status', qa.necIecCompliant ? 'COMPLIANT' : 'NEEDS REVIEW'],
        ['Caller Sentiment', qa.sentiment.toUpperCase(), 'Audited At', qa.auditedAt],
      ],
      theme: 'grid',
      styles: { fontSize: 8.5, cellPadding: 2.8, textColor: SLATE_900 },
      columnStyles: {
        0: { fontStyle: 'bold', fillColor: SLATE_100, textColor: SLATE_600, cellWidth: 42 },
        1: { cellWidth: 49, fontStyle: 'bold' },
        2: { fontStyle: 'bold', fillColor: SLATE_100, textColor: SLATE_600, cellWidth: 42 },
        3: { cellWidth: 49, fontStyle: 'bold' },
      },
      margin: { left: 14, right: 14 },
    });
    cursorY = getLastAutoTableY(doc, cursorY) + 8;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...SLATE_900);
    doc.text('NEC 690 / IEC 62109 Rule Checks', 14, cursorY);
    cursorY += 4;

    autoTable(doc, {
      startY: cursorY,
      head: [['Rule', 'Status', 'Auditor Note']],
      body: qa.checks.map((ch) => [ch.rule, ch.status.toUpperCase(), safeText(ch.note)]),
      theme: 'striped',
      headStyles: { fillColor: SLATE_900, textColor: 255, fontSize: 8.2 },
      styles: { fontSize: 8.2, cellPadding: 2.6, textColor: SLATE_900 },
      columnStyles: {
        0: { fontStyle: 'bold', cellWidth: 50 },
        1: { halign: 'center', fontStyle: 'bold', cellWidth: 22 },
        2: { cellWidth: 110 },
      },
      margin: { left: 14, right: 14 },
    });
    cursorY = getLastAutoTableY(doc, cursorY) + 8;

    if (qa.markers.length > 0) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.setTextColor(...SLATE_900);
      doc.text('Timestamped Sentiment & Escalation Markers', 14, cursorY);
      cursorY += 4;

      autoTable(doc, {
        startY: cursorY,
        head: [['Time', 'Label', 'Type', 'Detail']],
        body: qa.markers.map((m) => [
          formatClock(m.timeSec),
          m.label,
          m.kind.toUpperCase(),
          safeText(m.detail),
        ]),
        theme: 'striped',
        headStyles: { fillColor: SLATE_600, textColor: 255, fontSize: 8 },
        styles: { fontSize: 8, cellPadding: 2.4, textColor: SLATE_900 },
        margin: { left: 14, right: 14 },
      });
      cursorY = getLastAutoTableY(doc, cursorY) + 8;
    }
  }

  // Active governance snapshot
  if (cursorY > 225) {
    doc.addPage();
    cursorY = 20;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(...SLATE_900);
  doc.text('Compliance Checklist Snapshot', 14, cursorY);
  cursorY += 4;

  autoTable(doc, {
    startY: cursorY,
    head: [['Control', 'Requirement', 'Standard / Scope', 'Status']],
    body: buildComplianceRows(compliance),
    theme: 'grid',
    headStyles: { fillColor: SLATE_900, textColor: 255, fontSize: 8 },
    styles: { fontSize: 7.8, cellPadding: 2.4, textColor: SLATE_900 },
    margin: { left: 14, right: 14 },
  });

  applyPageFooters(doc, reportRef);
  const filename = `SolarFix_QA_Audit_${session.id}.pdf`;
  doc.save(filename);
  return filename;
}
