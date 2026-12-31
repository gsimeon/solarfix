import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Cpu,
  Globe2,
  Languages,
  LogOut,
  Menu,
  MessageSquare,
  PhoneCall,
  RefreshCw,
  RotateCcw,
  Sun,
  WifiOff,
  X,
} from 'lucide-react';
import {
  AnalyticsSnapshot,
  CallSessionRecord,
  ComplianceSettings,
  DispatchTicket,
  EPC_TENANTS,
  HandoffBrief,
  INITIAL_CALL_SESSIONS,
  INITIAL_COMPLIANCE_SETTINGS,
  INITIAL_DISPATCH_TICKETS,
  INITIAL_HANDOFF_BRIEFS,
  INITIAL_OEM_CONNECTORS,
  INITIAL_SOLAR_SITES,
  INITIAL_VAN_INVENTORY,
  INITIAL_WHATSAPP_MESSAGES,
  OemConnector,
  PredictiveRiskSite,
  SolarSite,
  StormOutageState,
  StormPrioritySite,
  SwitchboardCaller,
  ToolExecutionLog,
  VanInventoryItem,
  WhatsAppMessage,
  WorkspaceRole,
} from './shared/solarData';
import { useGeminiLiveVoice } from './hooks/useGeminiLiveVoice';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import {
  cacheFieldSnapshot,
  clearOfflineFieldCaches,
  flushQueuedSignOffs,
  getQueuedSignOffs,
  loadCachedFieldSnapshot,
  QueuedSignOff,
} from './lib/offlineFieldStore';
import { PWAInstallButton } from './components/PWAInstallButton';
import { LiveCallDesk } from './components/LiveCallDesk';
import { AuthGate } from './components/AuthGate';
import {
  apiFetch,
  createWsUrlWithTicket,
  setAuthToken,
  setUnauthorizedHandler,
} from './lib/apiAuth';

const HumanHandoffView = lazy(() =>
  import('./components/HumanHandoffView').then((m) => ({ default: m.HumanHandoffView }))
);
const AnalyticsView = lazy(() =>
  import('./components/AnalyticsView').then((m) => ({ default: m.AnalyticsView }))
);
const WhatsAppChannelView = lazy(() =>
  import('./components/WhatsAppChannelView').then((m) => ({ default: m.WhatsAppChannelView }))
);
const FleetDispatchView = lazy(() =>
  import('./components/FleetDispatchView').then((m) => ({ default: m.FleetDispatchView }))
);
const TwilioFastApiView = lazy(() =>
  import('./components/TwilioFastApiView').then((m) => ({ default: m.TwilioFastApiView }))
);
const StartupBlueprintView = lazy(() =>
  import('./components/StartupBlueprintView').then((m) => ({ default: m.StartupBlueprintView }))
);
import {
  AuthenticatedUser,
  AuthStatusResponse,
  ROLE_LABELS,
} from './shared/authTypes';

type NavTab =
  | 'live-desk'
  | 'handoff'
  | 'analytics'
  | 'whatsapp'
  | 'fleet'
  | 'twilio-fastapi'
  | 'blueprint';

type NavItem = {
  id: NavTab;
  label: string;
  icon: typeof PhoneCall;
};

const NAV_GROUPS: Array<{ label: string; items: NavItem[] }> = [
  {
    label: 'Live Operations',
    items: [{ id: 'live-desk', label: 'Live Call Desk', icon: PhoneCall }],
  },
  {
    label: 'Sites & Dispatch',
    items: [
      { id: 'fleet', label: 'Sites, Fleet & Rules', icon: Sun },
      { id: 'handoff', label: 'Handoff & Translate', icon: Languages },
    ],
  },
  {
    label: 'Channels',
    items: [{ id: 'whatsapp', label: 'WhatsApp & Outbound', icon: MessageSquare }],
  },
  {
    label: 'Reports & Settings',
    items: [
      { id: 'analytics', label: 'Analytics (Demo Basis)', icon: BarChart3 },
      { id: 'twilio-fastapi', label: 'Twilio & Backend', icon: Cpu },
      { id: 'blueprint', label: 'Product Blueprint', icon: BookOpen },
    ],
  },
];

const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((group) => group.items);

const ROLE_OPTIONS: Array<{ id: WorkspaceRole; label: string; defaultTab: NavTab }> = [
  { id: 'executive', label: 'Exec', defaultTab: 'analytics' },
  { id: 'dispatcher', label: 'Dispatch', defaultTab: 'live-desk' },
  { id: 'field_tech', label: 'Field', defaultTab: 'fleet' },
];

export default function App() {
  const [activeRole, setActiveRole] = useState<WorkspaceRole>(() => {
    try {
      const saved = window.localStorage.getItem('solarfix_role');
      if (saved === 'executive' || saved === 'dispatcher' || saved === 'field_tech') {
        return saved;
      }
    } catch {
      // Ignore storage errors
    }
    return 'dispatcher';
  });
  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    try {
      const saved = window.localStorage.getItem('solarfix_role');
      if (saved === 'executive') return 'analytics';
      if (saved === 'field_tech') return 'fleet';
    } catch {
      // Ignore
    }
    return 'live-desk';
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [selectedTenantId, setSelectedTenantId] = useState<string>('EPC-ALL');
  const [activeHandoffSiteId, setActiveHandoffSiteId] = useState<string>('DE-5012');

  const [sites, setSites] = useState<SolarSite[]>(INITIAL_SOLAR_SITES);
  const [tickets, setTickets] = useState<DispatchTicket[]>(INITIAL_DISPATCH_TICKETS);
  const [toolLogs, setToolLogs] = useState<ToolExecutionLog[]>([]);
  const [callSessions, setCallSessions] = useState<CallSessionRecord[]>(INITIAL_CALL_SESSIONS);
  const [handoffs, setHandoffs] = useState<HandoffBrief[]>(INITIAL_HANDOFF_BRIEFS);
  const [analytics, setAnalytics] = useState<AnalyticsSnapshot | null>(null);
  const [oemConnectors, setOemConnectors] = useState<OemConnector[]>(INITIAL_OEM_CONNECTORS);
  const [whatsappMessages, setWhatsappMessages] = useState<WhatsAppMessage[]>(
    INITIAL_WHATSAPP_MESSAGES
  );
  const [compliance, setCompliance] = useState<ComplianceSettings>(INITIAL_COMPLIANCE_SETTINGS);
  const [stormSurge, setStormSurge] = useState<StormOutageState>({
    active: false,
    stormName: '',
    region: 'ALL',
    triggeredAt: '',
    affectedCount: 0,
  });
  const [stormPriorityQueue, setStormPriorityQueue] = useState<StormPrioritySite[]>([]);
  const [predictiveRisks, setPredictiveRisks] = useState<PredictiveRiskSite[]>([]);
  const [switchboardQueue, setSwitchboardQueue] = useState<SwitchboardCaller[]>([]);
  const [vanInventory, setVanInventory] = useState<VanInventoryItem[]>(INITIAL_VAN_INVENTORY);
  const [geminiConfigured, setGeminiConfigured] = useState(true);
  const [twilioConfigured, setTwilioConfigured] = useState(false);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [currentUser, setCurrentUser] = useState<AuthenticatedUser | null>(null);
  const [resetting, setResetting] = useState(false);
  const [queuedSignOffs, setQueuedSignOffs] = useState<QueuedSignOff[]>([]);
  const [syncingQueue, setSyncingQueue] = useState(false);
  const { isOnline, simulatedOffline, setSimulatedOffline } = useOnlineStatus();

  const refreshOfflineQueue = useCallback(async () => {
    const items = await getQueuedSignOffs();
    setQueuedSignOffs(items);
  }, []);

  const handleRoleChange = (nextRole: WorkspaceRole) => {
    setActiveRole(nextRole);
    try {
      window.localStorage.setItem('solarfix_role', nextRole);
    } catch {
      // Ignore
    }
    const targetTab = ROLE_OPTIONS.find((r) => r.id === nextRole)?.defaultTab;
    if (targetTab) {
      setActiveTab(targetTab);
      setMobileNavOpen(false);
    }
  };

  const activeTenant =
    EPC_TENANTS.find((t) => t.tenantId === selectedTenantId) ?? EPC_TENANTS[0];

  const applyServerState = useCallback(
    (data: {
      sites?: SolarSite[];
      tickets?: DispatchTicket[];
      toolLogs?: ToolExecutionLog[];
      callSessions?: CallSessionRecord[];
      handoffs?: HandoffBrief[];
      analytics?: AnalyticsSnapshot;
      oemConnectors?: OemConnector[];
      whatsappMessages?: WhatsAppMessage[];
      compliance?: ComplianceSettings;
      stormSurge?: StormOutageState;
      stormPriorityQueue?: StormPrioritySite[];
      predictiveRisks?: PredictiveRiskSite[];
      switchboardQueue?: SwitchboardCaller[];
      vanInventory?: VanInventoryItem[];
      geminiConfigured?: boolean;
      twilioConfigured?: boolean;
    }) => {
      if (data.sites) setSites(data.sites);
      if (data.tickets) setTickets(data.tickets);
      if (data.toolLogs) setToolLogs(data.toolLogs);
      if (data.callSessions) setCallSessions(data.callSessions);
      if (data.handoffs) setHandoffs(data.handoffs);
      if (data.analytics) setAnalytics(data.analytics);
      if (data.oemConnectors) setOemConnectors(data.oemConnectors);
      if (data.whatsappMessages) setWhatsappMessages(data.whatsappMessages);
      if (data.compliance) setCompliance(data.compliance);
      if (data.stormSurge) setStormSurge(data.stormSurge);
      if (data.stormPriorityQueue) setStormPriorityQueue(data.stormPriorityQueue);
      if (data.predictiveRisks) setPredictiveRisks(data.predictiveRisks);
      if (data.switchboardQueue) setSwitchboardQueue(data.switchboardQueue);
      if (data.vanInventory) setVanInventory(data.vanInventory);
      if (data.sites && data.tickets) {
        void cacheFieldSnapshot(data.sites, data.tickets);
      }
      if (typeof data.geminiConfigured === 'boolean') {
        setGeminiConfigured(data.geminiConfigured);
      }
      if (typeof data.twilioConfigured === 'boolean') {
        setTwilioConfigured(data.twilioConfigured);
      }
    },
    []
  );

  const fetchState = useCallback(async () => {
    if (!isOnline) {
      const cached = await loadCachedFieldSnapshot();
      if (cached) {
        setSites(cached.sites);
        setTickets(cached.tickets);
      }
      return;
    }
    try {
      const res = await apiFetch('/api/state');
      if (res.ok) {
        const data = await res.json();
        applyServerState(data);
      }
    } catch {
      const cached = await loadCachedFieldSnapshot();
      if (cached) {
        setSites(cached.sites);
        setTickets(cached.tickets);
      }
    }
  }, [applyServerState, isOnline]);

  const handleSyncOfflineQueue = useCallback(async () => {
    if (!isOnline || syncingQueue) return;
    setSyncingQueue(true);
    try {
      const result = await flushQueuedSignOffs();
      setQueuedSignOffs(result.remaining);
      if (result.synced > 0) {
        await fetchState();
      }
    } finally {
      setSyncingQueue(false);
    }
  }, [fetchState, isOnline, syncingQueue]);

  useEffect(() => {
    void refreshOfflineQueue();
  }, [refreshOfflineQueue]);

  useEffect(() => {
    if (isOnline && queuedSignOffs.length > 0 && !syncingQueue) {
      void handleSyncOfflineQueue();
    }
  }, [handleSyncOfflineQueue, isOnline, queuedSignOffs.length, syncingQueue]);

  const loadAuthStatus = useCallback(async () => {
    try {
      const res = await apiFetch('/api/auth/status');
      if (res.ok) {
        const data = (await res.json()) as AuthStatusResponse;
        setAuthStatus(data);
        return;
      }
    } catch {
      // Fallback
    }
    setAuthStatus({
      needsSetup: false,
      envAdminConfigured: false,
      apiKeyProtectionEnabled: false,
      twilioSignatureEnforced: false,
    });
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setCurrentUser(null);
      void loadAuthStatus();
    });
    void loadAuthStatus();
    return () => {
      setUnauthorizedHandler(null);
    };
  }, [loadAuthStatus]);

  useEffect(() => {
    if (!currentUser) return;
    if (currentUser.role !== 'platform_admin') {
      setSelectedTenantId(currentUser.tenantId);
    }
    void fetchState();
    let cancelled = false;
    let stateWs: WebSocket | null = null;
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    void createWsUrlWithTicket(`${wsProto}//${window.location.host}/ws/state`)
      .then((wsUrl) => {
        if (cancelled) return;
        stateWs = new WebSocket(wsUrl);
        stateWs.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data) as {
              type?: string;
              state?: Parameters<typeof applyServerState>[0];
            };
            if (msg.type === 'state_update' && msg.state) {
              applyServerState(msg.state);
            }
          } catch {
            // Ignore
          }
        };
      })
      .catch(() => {
        // Fallback: initial REST fetch already loaded state
      });
    return () => {
      cancelled = true;
      stateWs?.close();
    };
  }, [applyServerState, currentUser, fetchState]);

  const handleAuthenticated = useCallback((token: string, user: AuthenticatedUser) => {
    setAuthToken(token);
    setCurrentUser(user);
    if (user.role !== 'platform_admin') {
      setSelectedTenantId(user.tenantId);
    }
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Clear local session regardless
    }
    setAuthToken(null);
    setCurrentUser(null);
    void loadAuthStatus();
  }, [loadAuthStatus]);

  const voiceState = useGeminiLiveVoice(fetchState);

  const handleResetDemo = async () => {
    setResetting(true);
    try {
      await clearOfflineFieldCaches();
      setQueuedSignOffs([]);
      const res = await apiFetch('/api/reset-demo', { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        if (data.state) applyServerState(data.state);
      }
    } finally {
      setResetting(false);
    }
  };

  const handleEscalateToHandoff = useCallback(
    async (siteId: string, transcriptText: string) => {
      setActiveHandoffSiteId(siteId);
      setActiveTab('handoff');
      const site = sites.find((s) => s.siteId === siteId);
      try {
        const res = await apiFetch('/api/handoff/whisper-brief', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            siteId,
            transcriptText: transcriptText || undefined,
            callerLanguage: site?.preferredLanguage ?? 'en',
            reason: 'Escalated directly from Live Call Desk for lead engineer takeover.',
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.state) applyServerState(data.state);
        }
      } catch {
        // User can retry inside Handoff view
      }
    },
    [applyServerState, sites]
  );

  const currentNavLabel =
    NAV_ITEMS.find((item) => item.id === activeTab)?.label ?? 'Live Call Desk';

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full justify-between p-5 bg-white border-r border-slate-200">
      <div className="space-y-6">
        <div className="flex items-center justify-between px-1">
          <a
            href="#live-desk"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('live-desk');
              setMobileNavOpen(false);
            }}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            SolarFix Voice
          </a>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900"
            aria-label="Close navigation"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Multi-Tenant EPC Selector */}
        <div className="space-y-1.5">
          <label
            htmlFor="epc-tenant-select"
            className="flex items-center gap-1.5 px-1 text-xs font-medium text-slate-500"
          >
            <Globe2 className="w-3.5 h-3.5 text-slate-400" />
            Global EPC Tenant
          </label>
          <select
            id="epc-tenant-select"
            value={selectedTenantId}
            disabled={Boolean(currentUser && currentUser.role !== 'platform_admin')}
            onChange={(e) => {
              const nextId = e.target.value;
              setSelectedTenantId(nextId);
              const t = EPC_TENANTS.find((item) => item.tenantId === nextId);
              if (t && voiceState.status === 'idle') {
                voiceState.setLanguage(t.defaultLanguage);
              }
            }}
            className="w-full h-9 px-2.5 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-800 disabled:opacity-70"
          >
            {(currentUser && currentUser.role !== 'platform_admin'
              ? EPC_TENANTS.filter((t) => t.tenantId === currentUser.tenantId)
              : EPC_TENANTS
            ).map((t) => (
              <option key={t.tenantId} value={t.tenantId}>
                {t.name}
              </option>
            ))}
          </select>
        </div>

        {/* Workspace View Switcher (local layout preference; backend RBAC is enforced separately) */}
        <div className="space-y-1.5">
          <span className="block px-1 text-xs font-medium text-slate-500">Workspace View</span>
          <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 border border-slate-200 rounded-lg">
            {ROLE_OPTIONS.map((role) => (
              <button
                key={role.id}
                type="button"
                onClick={() => handleRoleChange(role.id)}
                className={`py-1.5 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeRole === role.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {role.label}
              </button>
            ))}
          </div>
        </div>

        <nav className="space-y-4" aria-label="Workspace sections">
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="space-y-1">
              <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {group.label}
              </p>
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                      isActive
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${isActive ? 'text-amber-400' : 'text-slate-400'}`}
                    />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
      </div>

      <div className="pt-4 border-t border-slate-200 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/src/assets/images/field_technician_avatar_1796499531517.jpg"
            alt={currentUser?.name || 'SolarFix operator'}
            referrerPolicy="no-referrer"
            className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0"
          />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-900 truncate">
              {currentUser?.name || 'Operator'}
            </p>
            <p className="text-[11px] text-slate-500 truncate">
              {currentUser ? ROLE_LABELS[currentUser.role] : 'Dispatch'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleLogout()}
          title="Sign out"
          aria-label="Sign out"
          className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors shrink-0"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>
    </div>
  );

  if (!authStatus) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-xs text-slate-500">
        Loading SolarFix Voice…
      </div>
    );
  }

  if (!currentUser) {
    return <AuthGate authStatus={authStatus} onAuthenticated={handleAuthenticated} />;
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex">
      <aside className="hidden lg:block w-[248px] shrink-0 sticky top-0 h-screen">
        {renderSidebarContent()}
      </aside>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-[260px] h-full">{renderSidebarContent()}</div>
          <div className="flex-1 bg-slate-950/40" onClick={() => setMobileNavOpen(false)} />
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 px-6 bg-white border-b border-slate-200 flex items-center justify-between gap-8 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-500 font-medium">SolarFix Voice</span>
              <span className="text-slate-300" aria-hidden="true">/</span>
              <h1 className="font-semibold text-slate-900 truncate">{currentNavLabel}</h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            {currentUser?.role === 'platform_admin' && (
              <button
                type="button"
                disabled={resetting}
                onClick={() => void handleResetDemo()}
                className="h-9 px-3.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {resetting ? 'Resetting…' : 'Reset Demo'}
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-6 max-w-[1280px] w-full mx-auto">
          {!geminiConfigured && (
            <div className="mb-6 p-4 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900">
              GEMINI_API_KEY is not configured in the server environment. Add it in Settings &gt;
              Secrets to enable live Gemini audio, translation, vision, and whisper briefs.
            </div>
          )}

          {activeTab === 'live-desk' && (
            <LiveCallDesk
              sites={sites}
              activeTenant={activeTenant}
              compliance={compliance}
              toolLogs={toolLogs}
              callSessions={callSessions}
              switchboardQueue={switchboardQueue}
              twilioConfigured={twilioConfigured}
              voiceState={voiceState}
              onStateRefresh={fetchState}
              onEscalateToHandoff={handleEscalateToHandoff}
            />
          )}

          <Suspense
            fallback={
              <div className="p-8 bg-white border border-slate-200 rounded-xl text-xs text-slate-500">
                Loading workspace view…
              </div>
            }
          >
            {activeTab === 'handoff' && (
              <HumanHandoffView
                sites={sites}
                handoffs={handoffs}
                activeHandoffSiteId={activeHandoffSiteId}
                onRefreshState={fetchState}
              />
            )}

            {activeTab === 'analytics' && (
              <AnalyticsView
                activeTenant={activeTenant}
                initialAnalytics={analytics}
                compliance={compliance}
                callSessions={callSessions}
              />
            )}

            {activeTab === 'whatsapp' && (
              <WhatsAppChannelView
                sites={sites}
                activeTenant={activeTenant}
                messages={whatsappMessages}
                onRefreshState={fetchState}
              />
            )}

            {activeTab === 'fleet' && (
              <FleetDispatchView
                sites={sites}
                tickets={tickets}
                oemConnectors={oemConnectors}
                compliance={compliance}
                callSessions={callSessions}
                analytics={analytics}
                stormSurge={stormSurge}
                stormPriorityQueue={stormPriorityQueue}
                predictiveRisks={predictiveRisks}
                vanInventory={vanInventory}
                activeTenant={activeTenant}
                activeRole={activeRole}
                isOnline={isOnline}
                simulatedOffline={simulatedOffline}
                onToggleSimulatedOffline={() => setSimulatedOffline((prev) => !prev)}
                queuedSignOffs={queuedSignOffs}
                syncingQueue={syncingQueue}
                onRefreshOfflineQueue={refreshOfflineQueue}
                onSyncOfflineQueue={handleSyncOfflineQueue}
                onRefreshState={fetchState}
              />
            )}

            {activeTab === 'twilio-fastapi' && <TwilioFastApiView />}

            {activeTab === 'blueprint' && <StartupBlueprintView />}
          </Suspense>
        </main>
      </div>

      {(!isOnline || queuedSignOffs.length > 0) && (
        <div
          className={`fixed bottom-4 left-4 z-40 flex items-center gap-2.5 rounded-lg px-3.5 py-2 text-xs font-semibold shadow-lg ${
            !isOnline ? 'bg-amber-600 text-white' : 'bg-slate-900 text-white'
          }`}
        >
          {!isOnline ? (
            <>
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span>
                Offline Mode — Cached tickets active
                {queuedSignOffs.length > 0 ? ` · ${queuedSignOffs.length} queued` : ''}
              </span>
            </>
          ) : (
            <>
              <RefreshCw
                className={`w-3.5 h-3.5 text-amber-400 shrink-0 ${
                  syncingQueue ? 'animate-spin' : ''
                }`}
              />
              <span>
                {syncingQueue
                  ? 'Syncing queued sign-offs…'
                  : `${queuedSignOffs.length} sign-off${queuedSignOffs.length === 1 ? '' : 's'} ready to sync`}
              </span>
              {!syncingQueue && (
                <button
                  type="button"
                  onClick={() => void handleSyncOfflineQueue()}
                  className="underline text-amber-300 hover:text-amber-200 ml-1"
                >
                  Sync
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
