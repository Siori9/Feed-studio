import type { SocialAccount } from '@shared/types';

/** Délai avant expiration à partir duquel on prévient (jours). */
export const EXPIRY_WARNING_DAYS = 7;

export type AccountHealth =
  | { state: 'ok' }
  | { state: 'expired'; reason: string }
  | { state: 'expiring'; daysLeft: number };

/**
 * État de la connexion Meta d'un compte connecté :
 *  - expired  : Meta a rejeté le jeton (synchro/publication), ou sa date d'expiration est passée ;
 *  - expiring : le jeton expire dans moins de EXPIRY_WARNING_DAYS jours ;
 *  - ok       : sinon (et toujours pour les comptes « découverts », sans jeton propre).
 */
export function accountHealth(a: SocialAccount, now = Date.now()): AccountHealth {
  if (a.kind !== 'connected') return { state: 'ok' };
  if (a.tokenError) return { state: 'expired', reason: a.tokenError };
  if (a.tokenExpiresAt) {
    const msLeft = new Date(a.tokenExpiresAt).getTime() - now;
    if (msLeft <= 0) return { state: 'expired', reason: 'Le jeton a atteint sa date d’expiration.' };
    const daysLeft = Math.ceil(msLeft / 86_400_000);
    if (daysLeft <= EXPIRY_WARNING_DAYS) return { state: 'expiring', daysLeft };
  }
  return { state: 'ok' };
}

/** Nom lisible d'un compte (@pseudo Instagram, nom de Page Facebook). */
export function accountLabel(a: SocialAccount): string {
  const name = a.username ?? a.externalId;
  return a.platform === 'instagram' ? `@${name}` : name;
}
