import {describe, expect, it} from 'vitest';

import {
  abilitiesOf,
  allows,
  catalogueProblems,
  CORE,
  definePermissions,
  ownCodename,
  scopeOf,
} from '../src/platform/auth/codenames';
import {type Abilities, abilitiesFor, CATALOGUE, NO_ABILITIES, PERMISSIONS} from '../src/server/permissions';

describe('the permission catalogue', () => {
  it('is well formed', () => {
    expect(catalogueProblems(CATALOGUE)).toEqual([]);
  });

  it('keeps the shipped codenames and ability keys', () => {
    expect(CORE.USER_READ).toBe('site:user:read');
    expect(CORE.USER_UPDATE).toBe('site:user:update');
    expect(CORE.ROLE_READ).toBe('site:role:read');
    expect(CORE.ROLE_UPDATE).toBe('site:role:update');
    expect(CORE.AUDIT_READ).toBe('site:audit:read');
    // The read-only codenames (the store demo's): every GET of their screens, never a write.
    expect(PERMISSIONS.SETUP_READ).toBe('site:setup:read');
    expect(PERMISSIONS.GROUP_MANAGE).toBe('site:group:manage');
    expect(PERMISSIONS.WEBHOOK_READ).toBe('site:webhook:read');
    expect(Object.keys(NO_ABILITIES).sort()).toEqual(
      [
        'editRoles',
        'manageRoles',
        'manageUsers',
        'readAudit',
        'updateUsers',
        'manageAppointments',
        'manageOwnAppointments',
        'manageMagicSlots',
        'manageSchedules',
        'manageOwnSchedules',
        'manageHostProfiles',
        'manageOwnHostProfile',
        'seeBookings',
        'seeOwnBookings',
        'manageBookings',
        'manageOwnBookings',
        'manageBookingSettings',
        'seeBookingEmails',
        'exportBookings',
        'exportOwnBookings',
        'manageWebhooks',
        'manageApiKeys',
        'manageGroups',
        'seeSetup',
        'seeWebhooks',
        'managePayments',
        'seePayments',
      ].sort()
    );
    expect(Object.values(NO_ABILITIES).every(v => v === false)).toBe(true);
  });

  it('derives the abilities from granted codenames, wildcards included', () => {
    const owner = abilitiesFor(new Set(['*']));
    expect(Object.values(owner).every(Boolean)).toBe(true);
    const admin = abilitiesFor(new Set(['site:user:*', 'site:role:read', 'site:audit:read', 'site:appointment:manage']));
    expect(admin).toEqual({
      manageUsers: true,
      updateUsers: true,
      manageRoles: true,
      editRoles: false,
      readAudit: true,
      manageAppointments: true,
      manageOwnAppointments: false,
      manageMagicSlots: false,
      manageSchedules: false,
      manageOwnSchedules: false,
      manageHostProfiles: false,
      manageOwnHostProfile: false,
      seeBookings: false,
      seeOwnBookings: false,
      manageBookings: false,
      manageOwnBookings: false,
      manageBookingSettings: false,
      seeBookingEmails: false,
      exportBookings: false,
      exportOwnBookings: false,
      manageWebhooks: false,
      manageApiKeys: false,
      manageGroups: false,
      seeSetup: false,
      seeWebhooks: false,
      managePayments: false,
      seePayments: false,
    } satisfies Abilities);
    // The type is exact: a key nobody declared does not exist.
    // @ts-expect-error not in the catalogue
    void NO_ABILITIES.manageEverything;
  });

  it('refuses a malformed entry at load', () => {
    expect(() => definePermissions({BAD: {codename: 'Site:Bad', title: 'Bad', group: 'X'}})).toThrow(/bad codename/);
    expect(() =>
      definePermissions({
        A: {codename: 'site:a:read', title: 'A', group: 'X', ability: 'seeA'},
        B: {codename: 'site:a:read', title: 'B', group: 'X', ability: 'seeA'},
      })
    ).toThrow(/declared twice/);
    expect(() => definePermissions({T: {codename: 'site:t:read', title: '', group: 'X'}})).toThrow(/title/);
  });

  it('a new entry is one edit: codename, ability and type follow', () => {
    const site = definePermissions({
      CRM_READ: {codename: 'site:crm:read', title: 'See contacts', group: 'CRM', ability: 'seeContacts', roles: ['admin']},
    });
    const flags = abilitiesOf(site, new Set(['site:crm:*']));
    expect(flags).toEqual({seeContacts: true});
    const typed: {seeContacts: boolean} = flags;
    expect(typed.seeContacts).toBe(true);
  });
});

describe('own-records permissions', () => {
  const ALL = new Set(['site:note:update']);
  const OWN = new Set(['site:note:update_own']);
  const NONE = new Set<string>(['site:note:read']);

  it('names the own variant', () => {
    expect(ownCodename('site:note:update')).toBe('site:note:update_own');
    expect(ownCodename('site:note:update_own')).toBe('site:note:update_own');
  });

  it('scopes all / own / none', () => {
    expect(scopeOf(ALL, 'site:note:update')).toBe('all');
    expect(scopeOf(OWN, 'site:note:update')).toBe('own');
    expect(scopeOf(NONE, 'site:note:update')).toBe('none');
    expect(scopeOf(new Set(['site:note:*']), 'site:note:update')).toBe('all');
    expect(scopeOf(new Set(['*']), 'site:note:update')).toBe('all');
  });

  it('allows the own variant only on the viewer’s own records', () => {
    expect(allows(ALL, 'site:note:update', 7, 99)).toBe(true);
    expect(allows(OWN, 'site:note:update', 7, 7)).toBe(true);
    expect(allows(OWN, 'site:note:update', 7, 99)).toBe(false);
    expect(allows(OWN, 'site:note:update', 7, null)).toBe(false); // nobody's record
    expect(allows(OWN, 'site:note:update', null, null)).toBe(false); // a guest
    expect(allows(OWN, 'site:note:update', 7, undefined)).toBe(false);
    expect(allows(NONE, 'site:note:update', 7, 7)).toBe(false);
  });
});
