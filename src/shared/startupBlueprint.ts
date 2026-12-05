export interface StrategySection {
  id: 'discovery' | 'competitors' | 'positioning' | 'prd' | 'architecture' | 'figma';
  number: string;
  title: string;
  subtitle: string;
  summary: string;
  items: {
    heading: string;
    detail: string;
    metricOrSpec?: string;
  }[];
}

export const STARTUP_BLUEPRINT_SECTIONS: StrategySection[] = [
  {
    id: 'discovery',
    number: '01',
    title: 'Customer Discovery',
    subtitle: 'Residential solar O&M bottlenecks & installer support pain points',
    summary:
      'Post-installation O&M is the silent margin killer for regional solar EPCs and fleet operators. Homeowners panic when an inverter flashes red, triggering costly $220–$380 truck rolls for issues that are 62% remotely recoverable or breaker-resettable.',
    items: [
      {
        heading: 'Segment A: Regional Solar EPCs (500–8,000 active systems)',
        detail:
          'Support queues spike 4x during summer heatwaves and post-storm grid events. Tier-1 phone reps lack live DC string telemetry and automatically book truck rolls just to clear a phone queue.',
        metricOrSpec: '38 min avg hold time · $265 avg truck roll cost',
      },
      {
        heading: 'Segment B: Solar Fleet O&M & Lease Providers',
        detail:
          'Fleet operators manage mixed inverter hardware (SolarEdge, Enphase, Fronius, Tesla) and struggle to enforce consistent safety triage before rolling high-voltage vans.',
        metricOrSpec: '62% of calls are soft-reset or comms-drift issues',
      },
      {
        heading: 'Homeowner Caller Reality',
        detail:
          'Homeowners call while standing in garages or side yards holding flashlights—they cannot read dense PDF manuals or wait 48 hours for an email ticket response.',
        metricOrSpec: 'Hands-free voice guidance is mandatory',
      },
    ],
  },
  {
    id: 'competitors',
    number: '02',
    title: 'Competitor Analysis',
    subtitle: 'Why legacy solar portals and generic IVR chatbots fail callers',
    summary:
      'Existing solutions are split between silent telemetry portals (built for engineers, unusable during a panic) and generic phone trees that cannot inspect live inverter state or execute remote resets mid-call.',
    items: [
      {
        heading: 'OEM Portals (SolarEdge SetApp / Enphase Enlighten)',
        detail:
          'Great passive dashboards, zero conversational voice interface. Homeowners still call the installer when an alert badge appears.',
        metricOrSpec: 'Passive monitoring only · No PSTN voice loop',
      },
      {
        heading: 'Generic Contact Center IVRs (Five9 / Zendesk Talk)',
        detail:
          'DTMF menus force callers through "Press 1 for warranty..." and require manual copy-paste between CRM and inverter APIs.',
        metricOrSpec: 'Zero real-time hardware tool calling',
      },
      {
        heading: 'SolarFix Voice Differentiation',
        detail:
          'Sub-500ms Gemini Live bidirectional audio over Twilio Media Streams with deterministic safety guardrails, live telemetry lookup, remote reboot execution, and verified technician dispatch.',
        metricOrSpec: 'Voice-first · Tool-grounded · Hardware-safe',
      },
    ],
  },
  {
    id: 'positioning',
    number: '03',
    title: 'Product Positioning',
    subtitle: 'Voice-first autonomous solar triage & truck-roll deflection',
    summary:
      'For residential solar EPCs and O&M operators losing margin to avoidable service dispatches, SolarFix Voice is an AI voice support engineer that answers every call instantly, diagnoses live inverter faults, guides safe recovery, and dispatches certified crews only when hardware requires hands.',
    items: [
      {
        heading: 'Core Value Proposition',
        detail:
          'Turn a 38-minute hold + $280 blind truck roll into a 90-second voice-guided resolution or a fully pre-diagnosed, parts-ready dispatch.',
        metricOrSpec: 'Target: 55% truck-roll deflection in 90 days',
      },
      {
        heading: 'Competition Alignment (New Voice-First Build)',
        detail:
          'Built from the ground up around Twilio Media Streams (8kHz μ-law PSTN audio) bridged to Gemini Live API native audio + FastAPI asynchronous tool orchestration—no legacy web-form wrapper.',
        metricOrSpec: '100% voice-native architecture',
      },
      {
        heading: 'Safety-First Guardrail Positioning',
        detail:
          'Deterministic fault-classification policy prevents the AI from ever instructing a caller to open live DC combiner boxes or touch roof wiring on arc-fault codes.',
        metricOrSpec: 'Hard-coded NEC safety boundaries',
      },
    ],
  },
  {
    id: 'prd',
    number: '04',
    title: 'Product Requirements (PRD)',
    subtitle: 'MVP scope for judges, live PSTN callers, and EPC operators',
    summary:
      'Scope engineered so judges can both dial a live Twilio number and test real-time microphone voice triage in the browser while watching tickets and telemetry mutate live.',
    items: [
      {
        heading: 'FR-1: Sub-Second Bidirectional Voice Session',
        detail:
          'Support natural barge-in (caller interrupts while AI explains steps), 16kHz/24kHz PCM browser WebSocket audio, and 8kHz μ-law Twilio Media Streams.',
        metricOrSpec: 'P95 voice turn latency < 650 ms',
      },
      {
        heading: 'FR-2: Autonomous 5-Tool Solar Diagnostic Loop',
        detail:
          'Gemini Live invokes lookup_site_telemetry, verify_inverter_fault_code, run_remote_inverter_command, schedule_technician_dispatch, and send_caller_sms_summary mid-conversation.',
        metricOrSpec: 'Zero manual operator entry',
      },
      {
        heading: 'FR-3: Operator Live Call Desk & Dispatch Queue',
        detail:
          'Single-screen operational cockpit showing real-time transcript, active tool calls, inverter telemetry deltas, and instant dispatch ticket creation.',
        metricOrSpec: 'Real-time state sync via WebSocket',
      },
      {
        heading: 'FR-4: Post-Call SMS & Escalation Handoff',
        detail:
          'Every call ends with a concise SMS recap containing fault code, resolution status, or technician arrival window and warranty verification.',
        metricOrSpec: 'Twilio Programmable SMS ready',
      },
    ],
  },
  {
    id: 'architecture',
    number: '05',
    title: 'System Architecture',
    subtitle: 'FastAPI + Twilio Media Streams + Gemini Live API',
    summary:
      'Production backend blueprint uses Python FastAPI with async WebSockets (no Supabase dependency), PostgreSQL/in-memory operational store, Twilio TwiML + Media Streams, and Gemini Live native audio.',
    items: [
      {
        heading: 'Ingestion Layer: Twilio Voice Webhook & Media Streams',
        detail:
          'Incoming PSTN calls hit POST /api/twilio/voice returning TwiML <Connect><Stream>. Twilio opens a full-duplex WebSocket streaming base64 G.711 μ-law 8kHz frames.',
        metricOrSpec: '20 ms audio frame cadence',
      },
      {
        heading: 'FastAPI Audio Transcoder & Session Orchestrator',
        detail:
          'FastAPI async worker decodes μ-law 8kHz to PCM16 16kHz (audioop/numpy) into Gemini Live, and resamples 24kHz Gemini output PCM back to 8kHz μ-law for Twilio playback, handling clear events on barge-in.',
        metricOrSpec: 'Python 3.11 + FastAPI + Uvicorn',
      },
      {
        heading: 'AI Intelligence Layer: Gemini Live + Flash Triage',
        detail:
          'gemini-4-live handles low-latency spoken dialogue and tool calls; gemini-4-hydrogen powers post-call structured summarization and strategy diagnostics.',
        metricOrSpec: 'Server-side GEMINI_API_KEY only',
      },
    ],
  },
  {
    id: 'figma',
    number: '06',
    title: 'Figma UI/UX Specifications',
    subtitle: 'Design tokens, spatial grid, and component inventory',
    summary:
      'Industrial daylight operational aesthetic: crisp cool-slate surfaces, high-contrast tabular telemetry, restrained solar amber reserved for primary call actions, and single-elevation hairlines.',
    items: [
      {
        heading: 'Color & Surface Tokens (60-30-10 Rule)',
        detail:
          'Canvas #F8FAFC (60%), Elevated Surface #FFFFFF with 1px #E2E8F0 borders (30%), Solar Amber #D97706 / Slate Ink #0F172A for primary call CTAs and active states (10%). Semantic: Emerald #16A34A online, Amber #D97706 warning, Crimson #DC2626 fault.',
        metricOrSpec: 'WCAG AA >= 4.5:1 contrast',
      },
      {
        heading: 'Typography Scale (2+1 System)',
        detail:
          'Display/Headings: Plus Jakarta Sans (600/700). Body UI: DM Sans (400/500). Telemetry/Serials/Faults: JetBrains Mono with tabular-nums.',
        metricOrSpec: 'H1 28px · Body 14–15px · Mono 12–13px',
      },
      {
        heading: 'Figma Frame & Component Inventory',
        detail:
          '1440x900 Desktop Shell (248px Sidebar + 56px Top Breadcrumb Bar + 12-col Grid): Live Voice Console Card, Real-Time Waveform Visualizer, Tool Execution Timeline, Inverter Telemetry Matrix, and Dispatch Ticket Drawer.',
        metricOrSpec: '8px spacing grid · 8px/12px radius scale',
      },
    ],
  },
];
