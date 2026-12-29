// ── Roles & permissions (client gate; mirrored by RLS on the server) ────────
// The same matrix is written to supabase as role_can(role, action) inside
// supabase/audit-conflicts-roles-migration.sql; pg-verify asserts the two
// agree for every action, so the UI can never offer what the server refuses.

export type Role = 'owner' | 'manager' | 'staff';

export const ROLES: Role[] = ['owner', 'manager', 'staff'];

export type Permission =
  | 'bill.create' | 'bill.discount' | 'bill.void' | 'quote.manage'
  | 'stock.adjust' | 'price.change' | 'item.delete'
  | 'supplier.manage' | 'staff.manage' | 'role.change'
  | 'closing.lock' | 'closing.reopen' | 'audit.view' | 'settings.change'
  | 'warranty.manage' | 'export.data';

/** Owner: everything. Manager: operations, no staff/role/settings changes.
 *  Staff: billing and quotes only, no destructive or financial-control actions. */
export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  owner: [
    'bill.create', 'bill.discount', 'bill.void', 'quote.manage', 'stock.adjust', 'price.change',
    'item.delete', 'supplier.manage', 'staff.manage', 'role.change', 'closing.lock',
    'closing.reopen', 'audit.view', 'settings.change', 'warranty.manage', 'export.data',
  ],
  manager: [
    'bill.create', 'bill.discount', 'quote.manage', 'stock.adjust', 'supplier.manage',
    'closing.lock', 'audit.view', 'warranty.manage',
  ],
  staff: ['bill.create', 'quote.manage'],
};

export function normalizeRole(raw: string | null | undefined): Role {
  const r = (raw || '').trim().toLowerCase();
  return (ROLES as string[]).includes(r) ? (r as Role) : 'staff';
}

export function can(role: string | null | undefined, permission: Permission): boolean {
  return ROLE_PERMISSIONS[normalizeRole(role)].includes(permission);
}

/** Human explanation for a refused action (shown, never silently swallowed). */
export function denyReason(role: string | null | undefined, permission: Permission): string {
  const r = normalizeRole(role);
  return r === 'staff'
    ? 'Staff accounts cannot do this — ask the owner or a manager.'
    : r === 'manager' ? 'Managers cannot do this — ask the owner.' : 'Not allowed.';
}

/** Actions that always require an audit entry. */
export const AUDITED_PERMISSIONS: Permission[] = ['price.change', 'stock.adjust', 'item.delete', 'role.change', 'staff.manage', 'closing.lock', 'closing.reopen', 'bill.void', 'warranty.manage'];
