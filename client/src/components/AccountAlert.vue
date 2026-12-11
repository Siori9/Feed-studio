<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import { AlertTriangle, Clock } from 'lucide-vue-next';
import { useFeedStore } from '@/stores/feed';
import { accountHealth, accountLabel } from '@/lib/accountHealth';

/**
 * Bandeau global : prévient quand la connexion Meta d'un ou plusieurs comptes est expirée
 * (ou va l'être), car les publications programmées échoueraient alors en silence.
 */
const feed = useFeedStore();
const route = useRoute();

// Recharge la liste des comptes à chaque changement d'écran : l'état est mis à jour côté
// serveur par la synchro (toutes les 30 min) et par les publications.
function refresh(): void {
  feed.fetchAccounts().catch(() => {});
}
onMounted(refresh);
watch(() => route.name, refresh);

const issues = computed(() =>
  feed.accounts
    .map((a) => ({ account: a, health: accountHealth(a) }))
    .filter((x) => x.health.state !== 'ok'),
);
const expired = computed(() => issues.value.filter((x) => x.health.state === 'expired'));
const expiring = computed(() => issues.value.filter((x) => x.health.state === 'expiring'));

function names(list: typeof issues.value): string {
  return list.map((x) => accountLabel(x.account)).join(', ');
}
function daysText(): string {
  const days = Math.min(...expiring.value.map((x) => (x.health.state === 'expiring' ? x.health.daysLeft : Infinity)));
  return days <= 1 ? 'moins d’un jour' : `${days} jours`;
}
</script>

<template>
  <div v-if="expired.length" class="alert alert--danger" role="alert">
    <AlertTriangle :size="18" class="alert__icon" />
    <div class="alert__text">
      <strong>Connexion expirée : {{ names(expired) }}.</strong>
      Les publications sur {{ expired.length > 1 ? 'ces comptes' : 'ce compte' }} échoueront tant
      que tu ne l'auras pas reconnecté avec un nouveau jeton.
    </div>
    <RouterLink v-if="route.name !== 'settings'" class="alert__cta" :to="{ name: 'settings', hash: '#sec-connecter' }">
      Reconnecter
    </RouterLink>
  </div>
  <div v-else-if="expiring.length" class="alert alert--warn" role="status">
    <Clock :size="18" class="alert__icon" />
    <div class="alert__text">
      <strong>Connexion bientôt expirée : {{ names(expiring) }}.</strong>
      Le jeton expire dans {{ daysText() }} : colle un nouveau jeton pour éviter un échec de publication.
    </div>
    <RouterLink v-if="route.name !== 'settings'" class="alert__cta" :to="{ name: 'settings', hash: '#sec-connecter' }">
      Renouveler
    </RouterLink>
  </div>
</template>

<style scoped>
.alert {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
  padding: 0.75rem 0.9rem;
  margin-bottom: 1rem;
  border-radius: var(--radius);
  border: 1px solid;
  font-size: 0.92rem;
  line-height: 1.35;
}
.alert--danger { background: rgba(239, 68, 68, 0.12); border-color: rgba(239, 68, 68, 0.45); }
.alert--warn { background: rgba(245, 158, 11, 0.12); border-color: rgba(245, 158, 11, 0.45); }
.alert--danger .alert__icon { color: var(--danger); }
.alert--warn .alert__icon { color: #f59e0b; }
.alert__icon { flex-shrink: 0; }
.alert__text { flex: 1; min-width: 12rem; }
.alert__cta {
  flex-shrink: 0;
  padding: 0.4rem 0.8rem;
  border-radius: 8px;
  background: var(--text);
  color: var(--bg);
  font-weight: 600;
  font-size: 0.85rem;
}
</style>
