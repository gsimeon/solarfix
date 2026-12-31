export type UserRole =
  | 'platform_admin'
  | 'epc_admin'
  | 'dispatcher'
  | 'field_tech'
  | 'viewer';

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  tenantId: string;
  createdAt: string;
}

export interface AuthStatusResponse {
  needsSetup: boolean;
  envAdminConfigured: boolean;
  apiKeyProtectionEnabled: boolean;
  twilioSignatureEnforced: boolean;
  sessionCount?: number;
}

export interface AuditEvent {
  id: string;
  timestamp: string;
  actorId: string;
  actorEmail: string;
  actorRole: UserRole | 'system' | 'twilio';
  tenantId: string;
  action: string;
  target: string;
  status: 'allowed' | 'denied' | 'failed';
  detail: string;
}

export const ROLE_LABELS: Record<UserRole, string> = {
  platform_admin: 'Platform Admin',
  epc_admin: 'EPC Admin',
  dispatcher: 'Dispatcher',
  field_tech: 'Field Tech',
  viewer: 'Viewer',
};
