<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { Instagram, Facebook, Bell, BellOff, Plug, KeyRound, Stethoscope, CheckCircle2, XCircle, BookOpen, Frame, Sticker, Trash2, Link2, Unlink, Users, AlertTriangle, Clock } from 'lucide-vue-next';
import { accountHealth } from '@/lib/accountHealth';
import { useAuthStore } from '@/stores/auth';
import { useFeedStore } from '@/stores/feed';
import { useAssetsStore } from '@/stores/assets';
import { api } from '@/api/client';
import { disablePush, enablePush, isPushEnabled, pushSupported } from '@/pwa/push';
import type { AssetKind, SocialAccount, TokenDiagnosis, User } from '@shared/types';

const auth = useAuthStore();
const feed = useFeedStore();
const assets = useAssetsStore();
const route = useRoute();

// Sections de la page (la section Membres n'apparaît qu'aux admins).
// `short` = libellé compact pour la barre d'onglets du bas (mode téléphone).
const sections = computed(() => [
  { id: 'sec-comptes', label: 'Comptes', short: 'Comptes', icon: Plug },
  { id: 'sec-connecter', label: 'Connecter un compte', short: 'Connexion', icon: KeyRound },
  { id: 'sec-rappels', label: 'Rappels', short: 'Rappels', icon: Bell },
  { id: 'sec-bibliotheque', label: 'Bibliothèque', short: 'Biblio', icon: Frame },
  ...(auth.user?.role === 'admin' ? [{ id: 'sec-membres', label: 'Membres', short: 'Membres', icon: Users }] : []),
]);
// Desktop : le menu latéral fait défiler jusqu'à la section.
function goTo(id: string): void {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Onglet actif (mode téléphone). La bascule desktop ⇄ mobile est entièrement gérée
// en CSS (media query 760px) pour ne dépendre d'aucun timing JS : `matchMedia` au
// montage n'est pas fiable (notamment en mode appareil de Firefox), alors que la
// media query CSS reflète toujours la vraie largeur d'affichage.
// Arrivée via un lien ciblant une section (ex. bandeau « Reconnecter » → #sec-connecter) :
// on ouvre directement cet onglet (mobile) et on y fait défiler (desktop).
const hashSection = route.hash.slice(1);
const activeSection = ref(sections.value.some((s) => s.id === hashSection) ? hashSection : 'sec-comptes');
if (hashSection) {
  onMounted(() => nextTick(() => document.getElementById(hashSection)?.scrollIntoView({ block: 'start' })));
}
function selectSection(id: string): void {
  activeSection.value = id;
  window.scrollTo({ top: 0, behavior: 'smooth' }); // repart en haut de la nouvelle section
}

// Position de repos du menu collant = bas réel du header + padding-top du main.
// Mesurée au montage pour caler le `top` au pixel (sinon le menu remonte au scroll).
const navTop = ref('5rem');
onMounted(() => {
  const nav = document.querySelector('.nav') as HTMLElement | null;
  const padTop = 16; // .app__main padding-top: 1rem
  const h = nav ? Math.round(nav.getBoundingClientRect().height) : 64;
  navTop.value = `${h + padTop}px`;
});

// Regroupe les comptes par « connexion » (Instagram + Page Facebook partagent page_id).
interface AccountGroup { key: string; instagram?: SocialAccount; facebook?: SocialAccount }
const accountGroups = computed<AccountGroup[]>(() => {
  const map = new Map<string, AccountGroup>();
  for (const a of feed.accounts) {
    const key = a.pageId ?? a.id;
    let g = map.get(key);
    if (!g) { g = { key }; map.set(key, g); }
    if (a.platform === 'instagram') g.instagram = a;
    else g.facebook = a;
  }
  return [...map.values()];
});

// Bibliothèque (cadres & stickers)
const libBusy = ref(false);
const libError = ref('');
async function onAssetFiles(e: Event, kind: AssetKind): Promise<void> {
  const input = e.target as HTMLInputElement;
  const files = input.files;
  if (!files?.length) return;
  libBusy.value = true;
  libError.value = '';
  try {
    for (const file of Array.from(files)) await assets.add(kind, file);
  } catch (err) {
    libError.value = (err as Error).message;
  } finally {
    libBusy.value = false;
    input.value = '';
  }
}
function renameAsset(id: string, e: Event): void {
  assets.rename(id, (e.target as HTMLInputElement).value.trim()).catch(() => {});
}

const pushOn = ref(false);
const pushBusy = ref(false);
const notice = ref('');
const members = ref<User[]>([]);

// Connexion par jeton collé
const tokenInput = ref('');
const tokenMsg = ref('');
const tokenBusy = ref(false);
const diagnosis = ref<TokenDiagnosis | null>(null);
const diagBusy = ref(false);

async function diagnose(): Promise<void> {
  tokenMsg.value = '';
  diagnosis.value = null;
  diagBusy.value = true;
  try {
    diagnosis.value = await feed.diagnoseToken(tokenInput.value.trim());
  } catch (e) {
    tokenMsg.value = (e as Error).message;
  } finally {
    diagBusy.value = false;
  }
}

// Invitation membre (admin)
const invite = ref({ email: '', displayName: '', password: '' });
const inviteMsg = ref('');

async function connectToken(): Promise<void> {
  tokenMsg.value = '';
  tokenBusy.value = true;
  try {
    const r = await feed.connectWithToken(tokenInput.value.trim());
    tokenMsg.value = `Connecté : @${r.username} (Page ${r.page}) ✅`;
    tokenInput.value = '';
    // Première connexion : on récupère tout de suite le feed réel (sync live)
    // pour le compte fraîchement connecté → cache prêt à l'ouverture de la grille.
    const ig = feed.accounts.find((a) => a.platform === 'instagram' && a.username === r.username);
    const fb = ig?.pageId
      ? feed.accounts.find((a) => a.platform === 'facebook' && (a.pageId ?? a.id) === ig.pageId)
      : undefined;
    await Promise.allSettled([
      feed.fetchFeed('instagram', ig?.id, true),
      fb ? feed.fetchFeed('facebook', fb.id, true) : Promise.resolve(),
    ]);
  } catch (e) {
    tokenMsg.value = (e as Error).message;
  } finally {
    tokenBusy.value = false;
  }
}

async function togglePush(): Promise<void> {
  pushBusy.value = true;
  notice.value = '';
  try {
    if (pushOn.value) { await disablePush(); pushOn.value = false; }
    else { await enablePush(); pushOn.value = true; }
  } catch (e) {
    notice.value = (e as Error).message;
  } finally {
    pushBusy.value = false;
  }
}

async function testPush(): Promise<void> {
  await api.post('/push/test');
}

async function sendInvite(): Promise<void> {
  inviteMsg.value = '';
  try {
    const u = await api.post<User>('/auth/register', invite.value);
    members.value.push(u);
    invite.value = { email: '', displayName: '', password: '' };
    inviteMsg.value = 'Membre ajouté ✅';
  } catch (e) {
    inviteMsg.value = (e as Error).message;
  }
}

onMounted(async () => {
  await feed.fetchAccounts();
  assets.fetchAll().catch(() => {});
  if (pushSupported()) pushOn.value = await isPushEnabled();
  if (auth.user?.role === 'admin') {
    try { members.value = await api.get<User[]>('/auth/users'); } catch { /* non-admin */ }
  }
});

const metaStatus = route.query.meta as string | undefined;
</script>

<template>
  <div class="settings" :style="{ '--nav-top': navTop }">
    <!-- Menu latéral -->
    <aside class="settings__nav">
      <nav class="settings__navlist">
        <button
          v-for="s in sections"
          :key="s.id"
          class="settings__navitem"
          @click="goTo(s.id)"
        >
          <component :is="s.icon" :size="15" /> {{ s.label }}
        </button>
      </nav>
    </aside>

    <div class="settings__content stack">
    <h1>Réglages</h1>

    <p v-if="metaStatus === 'ok'" class="ok">Compte Meta connecté ✅</p>
    <p v-else-if="metaStatus" class="err">Échec de la connexion Meta. Réessaie.</p>

    <!-- Comptes connectés -->
    <div id="sec-comptes" class="card stack" :class="{ 'is-active': activeSection === 'sec-comptes' }">
      <h2><Plug :size="18" /> Comptes</h2>
      <div v-if="accountGroups.length" class="stack" style="gap: 0.8rem;">
        <div
          v-for="g in accountGroups"
          :key="g.key"
          class="conn"
          :class="{ 'conn--linked': g.instagram && g.facebook }"
        >
          <div class="conn__head">
            <span v-if="g.instagram && g.facebook" class="conn__badge conn__badge--linked">
              <Link2 :size="13" /> Comptes reliés
            </span>
            <span v-else class="conn__badge conn__badge--alone">
              <Unlink :size="13" /> Compte seul
            </span>
          </div>
          <div v-if="g.instagram" class="acct">
            <Instagram :size="20" />
            <span>@{{ g.instagram.username ?? g.instagram.externalId }}</span>
            <span class="muted">Instagram</span>
            <span
              v-if="accountHealth(g.instagram).state === 'expired'"
              class="acct__health acct__health--expired"
              :title="g.instagram.tokenError ?? undefined"
            ><AlertTriangle :size="13" /> Connexion expirée</span>
            <span v-else-if="accountHealth(g.instagram).state === 'expiring'" class="acct__health acct__health--expiring">
              <Clock :size="13" /> Expire bientôt
            </span>
            <div class="spacer" />
            <button class="btn-danger acct__disc" title="Déconnecter" aria-label="Déconnecter" @click="feed.disconnect(g.instagram.id)">
              <Unlink :size="15" /><span class="acct__disc-txt">Déconnecter</span>
            </button>
          </div>
          <div v-if="g.facebook" class="acct">
            <Facebook :size="20" />
            <span>{{ g.facebook.username ?? g.facebook.externalId }}</span>
            <span class="muted">Facebook</span>
            <span
              v-if="accountHealth(g.facebook).state === 'expired'"
              class="acct__health acct__health--expired"
              :title="g.facebook.tokenError ?? undefined"
            ><AlertTriangle :size="13" /> Connexion expirée</span>
            <span v-else-if="accountHealth(g.facebook).state === 'expiring'" class="acct__health acct__health--expiring">
              <Clock :size="13" /> Expire bientôt
            </span>
            <div class="spacer" />
            <button class="btn-danger acct__disc" title="Déconnecter" aria-label="Déconnecter" @click="feed.disconnect(g.facebook.id)">
              <Unlink :size="15" /><span class="acct__disc-txt">Déconnecter</span>
            </button>
          </div>
        </div>
      </div>
      <p v-else class="muted">Aucun compte connecté.</p>
    </div>

    <!-- Connecter son compte Pro -->
    <div id="sec-connecter" class="card stack" :class="{ 'is-active': activeSection === 'sec-connecter' }">
      <h2><KeyRound :size="18" /> Connecter mon compte Pro</h2>
      <p class="muted">
        Connecter ton compte Instagram Pro (lié à ta Page Facebook) permet d'afficher ton feed réel
        dans la grille et de publier. Colle un jeton d'accès longue durée (généré depuis le tableau
        de bord Meta / Graph API Explorer). Pour renouveler un jeton expiré, colle simplement le
        nouveau : inutile de déconnecter le compte avant.
      </p>

      <details class="doc">
        <summary><BookOpen :size="15" /> Comment obtenir un jeton ? (guide détaillé)</summary>
        <div class="doc__body">
          <p class="doc__note">
            ⏱️ ~10 min la première fois. Tu restes en « mode développement » : pas besoin de validation
            (App Review) tant que c'est toi qui lis ton propre compte.
          </p>

          <h4>Prérequis</h4>
          <ul>
            <li>Ton compte Instagram est en <strong>Pro</strong> (Business ou Créateur).</li>
            <li>Il est <strong>relié à ta Page Facebook</strong> (Instagram → Réglages → Compte lié).</li>
            <li>Tu es <strong>administrateur</strong> de cette Page.</li>
          </ul>

          <h4>1 · Créer une app Meta (une seule fois)</h4>
          <ol>
            <li>Va sur <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener">developers.facebook.com/apps</a> → <strong>Créer une app</strong>.</li>
            <li>
              À l'écran <strong>« Cas d'utilisation »</strong> (ce que ton app doit faire), coche dès maintenant :
              <ul>
                <li><strong>« Gérer les messages et les contenus sur Instagram »</strong> (API Instagram) → apporte <code>instagram_basic</code> et <code>instagram_content_publish</code>.</li>
                <li><strong>« Tout gérer sur votre Page »</strong> (API Pages) → apporte <code>pages_read_engagement</code>, <code>pages_show_list</code> et <code>pages_manage_posts</code>.</li>
              </ul>
              Les choisir ici pré-charge les bonnes permissions et t'évite de devoir les activer après coup (étape 2).
            </li>
            <li>Type : <strong>Entreprise</strong> (Business). Donne un nom (ex. « Feed Studio »).</li>
          </ol>

          <h4>2 · Activer les permissions via les « Cas d'utilisation » (une seule fois)</h4>
          <p class="doc__note">
            ⚠️ Étape la plus oubliée. Les permissions <code>instagram_basic</code>,
            <code>instagram_content_publish</code>, <code>pages_read_engagement</code> et
            <code>pages_manage_posts</code> <strong>n'apparaissent dans l'Explorateur que si elles
            sont activées dans les cas d'utilisation de l'app</strong>. Sans ça, le menu « Ajouter une
            autorisation » ne proposera que <code>pages_show_list</code> et <code>business_management</code>.
            <br />(L'interface Meta récente a remplacé les anciens « Produits » par des
            <strong>Cas d'utilisation</strong> — ne cherche pas de bouton « Ajouter un produit ».)
          </p>
          <ol>
            <li>Sidebar gauche de l'app → <strong>Cas d'utilisation</strong>. Si tu as coché les deux cas d'utilisation à l'étape 1, ils sont déjà là — il s'agit juste de <strong>vérifier/activer</strong> les permissions ci-dessous. N'<em>ajoute</em> pas de nouveau cas d'utilisation.</li>
            <li>
              Sur <strong>« Gérer les messages et les contenus sur Instagram »</strong> → clique
              <strong>Personnaliser</strong> → onglet <strong>Autorisations</strong> → active
              <code>instagram_basic</code> et <code>instagram_content_publish</code> (publication).
            </li>
            <li>
              Sur <strong>« Tout gérer sur votre Page »</strong> → <strong>Personnaliser</strong> →
              <strong>Autorisations</strong> → active <code>pages_read_engagement</code>
              (la variante <em>read</em>, pas <code>pages_manage_engagement</code>) et
              <code>pages_manage_posts</code> (publication sur la Page). Si tu vois
              <code>pages_read_user_content</code>, <strong>retire-la</strong> : elle est obsolète et
              bloquera la génération du jeton.
            </li>
            <li>Vérifie que tu es bien <strong>admin/testeur</strong> de l'app (menu <strong>Rôles dans l'application</strong>) : en mode développement c'est ce qui te permet d'accorder ces permissions sans App Review.</li>
          </ol>

          <h4>3 · Générer le jeton</h4>
          <ol>
            <li>Ouvre l'<a href="https://developers.facebook.com/tools/explorer" target="_blank" rel="noopener">Explorateur de l'API Graph</a> (recharge la page si tu viens d'activer les permissions).</li>
            <li><strong>Application Meta</strong> : sélectionne ton app.</li>
            <li>Choisis <strong>Jeton d'accès utilisateur</strong>.</li>
            <li>Dans <strong>Autorisations</strong>, garde <strong>exactement ces six</strong> et rien d'autre : <code>instagram_basic</code>, <code>instagram_content_publish</code>, <code>pages_show_list</code>, <code>pages_read_engagement</code>, <code>pages_manage_posts</code>, <code>business_management</code>. Sans <code>instagram_content_publish</code> et <code>pages_manage_posts</code>, le feed s'affiche mais la publication échoue. Retire toute permission en trop (un scope obsolète comme <code>pages_read_user_content</code> ou <code>pages_manage_engagement</code> → erreur <em>« Invalid Scopes »</em> au moment du <em>Generate</em>).</li>
            <li>Clique <strong>Generate Access Token</strong>.</li>
            <li>
              ⚠️ Dans la fenêtre Facebook, <strong>ne va pas trop vite</strong> :
              à l'écran « Quelles Pages ? » <strong>coche ta Page</strong>, puis sélectionne ton
              <strong>compte Instagram</strong>. (Si tu sautes cette étape → erreur
              <code>pages_read_engagement</code>.)
            </li>
            <li>Copie le jeton affiché et colle-le ci-dessus.</li>
          </ol>

          <h4>4 · (Recommandé) Rendre le jeton durable</h4>
          <p>
            Le jeton de l'Explorer expire en ~1-2 h. Pour ~60 jours (à renouveler ensuite, sinon
            les publications échouent) : ouvre le
            <a href="https://developers.facebook.com/tools/debug/accesstoken" target="_blank" rel="noopener">Débogueur de jeton</a>,
            colle-le, et clique <strong>« Extend Access Token »</strong> en bas. Recopie le jeton long.
          </p>

          <h4>Vérifier avant de coller</h4>
          <p>
            Clique <strong>« Diagnostiquer »</strong> : l'app te dira si une permission manque, si ta
            Page est accordée et si un compte Instagram y est lié.
          </p>
        </div>
      </details>

      <input v-model="tokenInput" type="password" placeholder="Coller un jeton d'accès Meta" />
      <div class="row">
        <button class="btn-ghost" :disabled="diagBusy || !tokenInput" @click="diagnose">
          <Stethoscope :size="16" /> {{ diagBusy ? 'Analyse…' : 'Diagnostiquer' }}
        </button>
        <button class="btn-primary" :disabled="tokenBusy || !tokenInput" @click="connectToken">
          {{ tokenBusy ? 'Connexion…' : 'Connecter' }}
        </button>
      </div>
      <p v-if="tokenMsg" class="muted">{{ tokenMsg }}</p>

      <!-- Résultat du diagnostic -->
      <div v-if="diagnosis" class="diag" :class="{ ok: diagnosis.ok }">
        <div class="diag__verdict">
          <CheckCircle2 v-if="diagnosis.ok" :size="18" />
          <XCircle v-else :size="18" />
          <strong>{{ diagnosis.verdict }}</strong>
        </div>
        <ul v-if="diagnosis.advice.length" class="diag__advice">
          <li v-for="(a, i) in diagnosis.advice" :key="i">{{ a }}</li>
        </ul>
        <p v-if="diagnosis.missingScopes.length" class="muted">
          Permissions manquantes : <code>{{ diagnosis.missingScopes.join(', ') }}</code>
        </p>
        <p v-if="diagnosis.pages.length" class="muted">
          Pages : {{ diagnosis.pages.map((p) => `${p.name}${p.hasInstagram ? ' (IG lié ✓)' : ' (pas d\'IG)'}`).join(', ') }}
        </p>
      </div>
    </div>

    <!-- Notifications -->
    <div id="sec-rappels" class="card stack" :class="{ 'is-active': activeSection === 'sec-rappels' }">
      <h2><Bell :size="18" /> Rappels de publication</h2>
      <p class="muted">Reçois une notification au moment de publier un post planifié.</p>
      <div class="row">
        <button :class="pushOn ? 'btn-ghost' : 'btn-primary'" :disabled="pushBusy" @click="togglePush">
          <component :is="pushOn ? BellOff : Bell" :size="16" />
          {{ pushOn ? 'Désactiver' : 'Activer les notifications' }}
        </button>
        <button v-if="pushOn" class="btn-ghost" @click="testPush">Tester</button>
      </div>
      <p v-if="notice" class="err">{{ notice }}</p>
    </div>

    <!-- Bibliothèque (cadres & stickers) -->
    <div id="sec-bibliotheque" class="card stack" :class="{ 'is-active': activeSection === 'sec-bibliotheque' }">
      <h2><Frame :size="18" /> Bibliothèque</h2>
      <p class="muted">Cadres (image plein-format à superposer) et stickers (logos/images libres), réutilisables dans l'éditeur d'image de chaque publication.</p>

      <div class="lib">
        <div class="lib__col">
          <div class="lib__head">
            <span><Frame :size="15" /> Cadres</span>
            <label class="btn-ghost lib__add">
              <input type="file" accept="image/*" multiple hidden @change="(e) => onAssetFiles(e, 'frame')" />
              + Ajouter
            </label>
          </div>
          <div v-if="assets.frames.length" class="lib__grid">
            <div v-for="a in assets.frames" :key="a.id" class="lib__cell">
              <div class="lib__item">
                <img :src="a.url" alt="" referrerpolicy="no-referrer" />
                <button class="lib__del" @click="assets.remove(a.id)"><Trash2 :size="13" /></button>
              </div>
              <input class="lib__name" :value="a.name" placeholder="Nom…" @change="(e) => renameAsset(a.id, e)" />
            </div>
          </div>
          <p v-else class="muted lib__empty">Aucun cadre.</p>
        </div>

        <div class="lib__col">
          <div class="lib__head">
            <span><Sticker :size="15" /> Stickers</span>
            <label class="btn-ghost lib__add">
              <input type="file" accept="image/*" multiple hidden @change="(e) => onAssetFiles(e, 'sticker')" />
              + Ajouter
            </label>
          </div>
          <div v-if="assets.stickers.length" class="lib__grid">
            <div v-for="a in assets.stickers" :key="a.id" class="lib__cell">
              <div class="lib__item">
                <img :src="a.url" alt="" referrerpolicy="no-referrer" />
                <button class="lib__del" @click="assets.remove(a.id)"><Trash2 :size="13" /></button>
              </div>
              <input class="lib__name" :value="a.name" placeholder="Nom…" @change="(e) => renameAsset(a.id, e)" />
            </div>
          </div>
          <p v-else class="muted lib__empty">Aucun sticker.</p>
        </div>
      </div>
      <p v-if="libBusy" class="muted">Envoi…</p>
      <p v-if="libError" class="err">{{ libError }}</p>
    </div>

    <!-- Membres (admin) -->
    <div v-if="auth.user?.role === 'admin'" id="sec-membres" class="card stack" :class="{ 'is-active': activeSection === 'sec-membres' }">
      <h2>Membres du groupe</h2>
      <div v-for="m in members" :key="m.id" class="row">
        <span>{{ m.displayName }}</span>
        <span class="muted">{{ m.email }}</span>
        <span class="muted">{{ m.role }}</span>
      </div>
      <div class="stack" style="gap: 0.5rem; margin-top: 0.5rem;">
        <input v-model="invite.displayName" placeholder="Nom" />
        <input v-model="invite.email" type="email" placeholder="Email" />
        <input v-model="invite.password" type="password" placeholder="Mot de passe initial" />
        <button class="btn-primary" @click="sendInvite">Inviter un membre</button>
        <p v-if="inviteMsg" class="muted">{{ inviteMsg }}</p>
      </div>
    </div>
    </div>

    <!-- Barre d'onglets fixe en bas (mode téléphone) : accès direct aux sections.
         Masquée en desktop via CSS (@media). -->
    <nav class="settings__tabbar">
      <button
        v-for="s in sections"
        :key="s.id"
        class="settings__tab"
        :class="{ 'settings__tab--on': activeSection === s.id }"
        @click="selectSection(s.id)"
      >
        <component :is="s.icon" :size="20" />
        <span>{{ s.short }}</span>
      </button>
    </nav>
  </div>
</template>

<style scoped>
/* Deux colonnes : menu latéral collant à gauche, contenu à droite. */
.settings { display: flex; gap: 1.5rem; align-items: flex-start; }
/* top = position de repos réelle du menu (mesurée au montage via --nav-top)
   pour qu'il colle immédiatement, sans remonter au scroll. */
.settings__nav { flex: none; width: 200px; position: sticky; top: var(--nav-top, 5rem); }
.settings__navlist { display: flex; flex-direction: column; gap: 0.2rem; }
.settings__navitem {
  display: flex; align-items: center; gap: 0.5rem; width: 100%; justify-content: flex-start;
  padding: 0.5rem 0.7rem; border-radius: 8px; background: transparent; color: var(--muted);
  font-size: 0.85rem; text-align: left;
}
.settings__navitem:hover { background: var(--surface-2); color: var(--text, #fff); }
.settings__content { flex: 1; min-width: 0; }
/* Décalage = hauteur du header collant, pour que la section visée ne passe pas dessous. */
.settings__content > .card { scroll-margin-top: var(--nav-top, 5rem); }
@media (max-width: 760px) {
  .settings { flex-direction: column; }
  /* Sur téléphone, le menu latéral est remplacé par la barre d'onglets du bas. */
  .settings__nav { display: none; }
  /* Espace pour que la dernière section ne passe pas sous la barre d'onglets fixe. */
  .settings__content { padding-bottom: calc(4rem + env(safe-area-inset-bottom)); }
  /* Système d'onglets : une seule section affichée à la fois (l'onglet actif). */
  .settings__content > .card { display: none; }
  .settings__content > .card.is-active { display: flex; }
  /* La barre d'onglets fixe n'apparaît qu'en mode téléphone. */
  .settings__tabbar { display: flex; }
}

/* Barre d'onglets fixe en bas : masquée par défaut, elle n'apparaît qu'en mode
   téléphone (media query ci-dessous). Le `display: none` est la valeur de base
   pour qu'aucune règle desktop ne puisse la ré-afficher par ordre de source. */
.settings__tabbar {
  display: none;
  position: fixed;
  left: 0; right: 0; bottom: 0;
  z-index: 20;
  background: rgba(15, 15, 16, 0.97);
  backdrop-filter: blur(12px);
  border-top: 1px solid var(--border);
  box-shadow: 0 -6px 20px rgba(0, 0, 0, 0.35);
  /* Décalage sous la barre d'accueil / bords arrondis (zones sûres). */
  padding-bottom: env(safe-area-inset-bottom);
  padding-left: env(safe-area-inset-left);
  padding-right: env(safe-area-inset-right);
}
.settings__tab {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 0.5rem 0.15rem;
  background: transparent;
  border-radius: 0;
  color: var(--muted); /* les icônes lucide suivent la couleur (currentColor) */
  font-size: 0.64rem;
}
.settings__tab span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.settings__tab--on { color: var(--text); box-shadow: inset 0 2px 0 var(--accent-2); }

/* flex-wrap : sur écran étroit, le bouton « Déconnecter » passe à la ligne au lieu
   de déborder hors de la carte. */
.acct { display: flex; align-items: center; flex-wrap: wrap; gap: 0.4rem 0.6rem; background: var(--surface-2); padding: 0.6rem 0.8rem; border-radius: 10px; }
.acct > .btn-danger { margin-left: auto; }
/* Sur écran étroit (téléphone), « Déconnecter » se réduit à son icône pour tenir
   sur la ligne sans déborder ni passer à la ligne. */
@media (max-width: 560px) {
  .acct__disc-txt { display: none; }
  .acct__disc { padding: 0.5rem; }
}

/* Connexion = un compte Instagram + sa Page Facebook reliés (ou un compte seul). */
.conn { display: flex; flex-direction: column; gap: 0.4rem; padding: 0.6rem; border-radius: 12px; border: 1px solid var(--border, #2a2f3a); }
.conn--linked { border-left: 3px solid var(--accent-2, #6366f1); }
.conn__head { display: flex; }
.conn__badge { display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.72rem; font-weight: 600; padding: 0.15rem 0.5rem; border-radius: 999px; }
.conn__badge--linked { color: #c7d2fe; background: rgba(99, 102, 241, 0.18); }
.conn__badge--alone { color: #fbbf24; background: rgba(251, 191, 36, 0.15); }
/* Quand les deux comptes sont reliés, on les rapproche visuellement (connecteur). */
.conn--linked .acct + .acct { position: relative; }
.conn--linked .acct + .acct::before {
  content: ''; position: absolute; left: 1.05rem; top: -0.4rem; height: 0.4rem;
  border-left: 2px solid var(--accent-2, #6366f1);
}
.ok { color: #22c55e; }
.acct__health {
  display: inline-flex; align-items: center; gap: 0.25rem;
  font-size: 0.75rem; font-weight: 600; padding: 0.15rem 0.5rem; border-radius: 999px;
}
.acct__health--expired { color: var(--danger); background: rgba(239, 68, 68, 0.15); }
.acct__health--expiring { color: #f59e0b; background: rgba(245, 158, 11, 0.15); }
.err { color: var(--danger); }

.diag {
  border: 1px solid var(--danger);
  border-radius: var(--radius);
  padding: 0.8rem;
  background: rgba(239, 68, 68, 0.08);
}
.diag.ok { border-color: #22c55e; background: rgba(34, 197, 94, 0.08); }

.lib { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
@media (max-width: 560px) { .lib { grid-template-columns: 1fr; } }
.lib__head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.5rem; font-weight: 600; font-size: 0.9rem; }
.lib__head span { display: inline-flex; align-items: center; gap: 0.4rem; }
.lib__add { padding: 0.3rem 0.6rem; font-size: 0.82rem; cursor: pointer; }
.lib__grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: 8px; }
.lib__cell { display: flex; flex-direction: column; gap: 3px; }
.lib__name { width: 100%; padding: 0.2rem 0.35rem; font-size: 0.72rem; border-radius: 6px; }
.lib__item { position: relative; aspect-ratio: 1; border-radius: 8px; overflow: hidden; background: var(--surface-2); border: 1px solid var(--border); }
.lib__item img { width: 100%; height: 100%; object-fit: contain; display: block; }
.lib__del { position: absolute; top: 3px; right: 3px; padding: 3px; background: rgba(0,0,0,0.7); border-radius: 6px; color: #fff; }
.lib__empty { margin: 0; }
.diag__verdict { display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.5rem; }
.diag__advice { margin: 0.3rem 0; padding-left: 1.2rem; font-size: 0.9rem; color: var(--muted); }
.diag__advice li { margin-bottom: 0.2rem; }
code { background: var(--surface-2); padding: 1px 6px; border-radius: 4px; font-size: 0.85em; }

.doc { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface-2); }
.doc > summary {
  cursor: pointer;
  padding: 0.7rem 0.9rem;
  font-size: 0.9rem;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  list-style: none;
  user-select: none;
}
.doc > summary::-webkit-details-marker { display: none; }
.doc[open] > summary { border-bottom: 1px solid var(--border); }
.doc__body { padding: 0.4rem 1rem 1rem; font-size: 0.9rem; line-height: 1.5; }
.doc__body h4 { margin: 1rem 0 0.3rem; font-size: 0.9rem; }
.doc__body ul, .doc__body ol { margin: 0.3rem 0; padding-left: 1.3rem; }
.doc__body li { margin-bottom: 0.3rem; }
.doc__body a { color: #8aa0ff; text-decoration: underline; }
.doc__note {
  margin: 0.4rem 0 0;
  padding: 0.5rem 0.7rem;
  background: var(--surface);
  border-radius: 8px;
  color: var(--muted);
}
</style>
