# Feed Studio

Outil de **feed-design**, d'**édition visuelle** et de **planification / publication** pour
Instagram (compte Pro) et Facebook (Page liée).

- 📅 **Préparer & planifier** des publications (visuels + légende), en brouillon ou programmées.
- 🎨 **Designer le feed** : grille de prévisualisation où l'on glisse-dépose les publications
  **à venir** pour composer l'aspect du profil. (Les posts déjà publiés sont figés — c'est une
  limite des API Meta, aucun outil ne peut les réordonner.)
- 🖼️ **Éditer les visuels** dans l'app : recadrage / format, filtres, surimpressions (images &
  émojis), fond, cadres — et découpe **« puzzle »** d'une image sur plusieurs posts (mosaïque de
  grille). Édition vidéo non-destructive (recadrage, rognage, calques), composée à la publication.
- 🚀 **Publier** immédiatement ou **automatiquement** à l'heure prévue (Instagram + Facebook ;
  carrousels et puzzles inclus) via l'API Graph.
- 🔔 **Rappels** : si l'auto-publication n'est pas activée, une notification (Web Push / PWA)
  invite à publier en 1 clic à l'heure prévue.
- 👀 **Visualiser** le vrai feed Instagram/Facebook (lecture via l'API Graph).
- 🗂️ **Bibliothèque d'assets** (cadres, surimpressions) réutilisables dans l'éditeur.
- 📱 **PWA installable**, interface adaptée au mobile.

## Architecture

Monorepo en deux apps déployables séparément sur **Clever Cloud** (cf. `clever.json`) :

| Dossier   | Rôle    | Stack |
|-----------|---------|-------|
| `client/` | Front   | Vue 3 + Vite + TS + Pinia + vue-router + vue-draggable + PWA (vite-plugin-pwa) |
| `server/` | API     | Fastify 5 + Postgres (`pg`, SQL brut) + JWT + S3/Cellar + Web Push + node-cron |
| `shared/` | Types   | Types TypeScript partagés (alias `@shared/*`) |

L'édition d'image/vidéo est entièrement côté client (canvas) ; la recette d'édition est stockée en
base (`edit_recipe`) pour ré-édition, et la vidéo finale est composée au moment de publier.

## Démarrage local

Prérequis : Node 22+, un Postgres accessible.

```bash
# 1. Installer (à la racine, client et server ont leurs propres deps)
npm install --prefix server
npm install --prefix client
npm install            # concurrently à la racine

# 2. Configurer le server
cp server/.env.example server/.env   # puis renseigner DATABASE_URL, JWT_SECRET, TOKEN_ENC_KEY…
cp client/.env.example client/.env   # VITE_API_URL=http://localhost:3000

# 3. Créer le premier compte admin (applique aussi les migrations)
npm run seed --prefix server          # interactif, ou : EMAIL=.. PASSWORD=.. NAME=.. npm run seed --prefix server

# 4. Lancer client + server
npm run dev                           # server :3000 (tsx watch) + client :5173 (vite)
```

`TOKEN_ENC_KEY` doit faire 32 octets en hexadécimal (64 caractères) :
`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

## Variables d'environnement (server)

| Variable | Rôle |
|----------|------|
| `DATABASE_URL` | Postgres (injecté par l'add-on Clever) |
| `JWT_SECRET` | Signature des JWT |
| `TOKEN_ENC_KEY` | Clé AES-256-GCM (64 hex) pour chiffrer les tokens Meta en base |
| `META_APP_ID` / `META_APP_SECRET` / `META_REDIRECT_URI` | App Meta (lecture du feed + publication) |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web Push (`npx web-push generate-vapid-keys`) |
| `CELLAR_ADDON_*` / `CELLAR_BUCKET` | Stockage S3 (Cellar, injecté par l'add-on) |
| `CLIENT_ORIGIN` | Origine(s) CORS autorisée(s) |

Tout est optionnel sauf `DATABASE_URL`, `JWT_SECRET`, `TOKEN_ENC_KEY` : sans Meta/Cellar/VAPID,
l'app tourne quand même (les fonctionnalités concernées renvoient un 503 propre).

## Connexion Instagram / Facebook

1. Crée une app sur [developers.facebook.com](https://developers.facebook.com) (type *Business*).
2. Ajoute le produit **Facebook Login** ; mets `META_REDIRECT_URI` dans les *Valid OAuth Redirect URIs*.
3. En **mode développement**, ajoute-toi comme testeur/admin : tu peux alors **lire ET publier**
   sur tes propres comptes sans App Review.
4. Renseigne `META_APP_ID` / `META_APP_SECRET`, puis dans l'app : Réglages → « Connecter
   Instagram / Facebook ».

L'OAuth demande les permissions de lecture **et de publication** (`instagram_basic`,
`instagram_content_publish`, `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`…),
récupère un token longue durée (~60 j), la Page FB et le compte Instagram Business lié ; le token
est **chiffré** avant stockage. Le feed réel est mis en cache et rafraîchi toutes les 30 min (ou
via le bouton « Actualiser »).

## Publication

La publication réelle est implémentée (Instagram + Facebook) :

- **Publier maintenant** ou **auto-publication** à l'heure planifiée (case « Publier
  automatiquement à l'heure prévue »). Le scheduler (`server/src/lib/scheduler.ts`) publie via
  `server/src/lib/publish.ts` ; sinon il envoie un rappel Web Push.
- Gère les **carrousels** et les **puzzles** (chaque tranche postée dans l'ordre pour reconstituer
  l'image sur la grille).
- Le flux Graph — conteneur média `POST /{ig-user-id}/media` puis `media_publish` — est dans
  `server/src/lib/meta.ts`.

> ⚠️ **App Review Meta** : en **mode développement**, les testeurs/admins de l'app publient sur
> **leurs propres** comptes sans review. Pour publier sur des comptes tiers **en production**,
> l'App Review Meta (vérification business) reste requise.

## Statut

Livré : auth, brouillons & planification, grille drag & drop, éditeur image/vidéo (recadrage,
filtres, surimpressions, fond, cadres, puzzles), bibliothèque d'assets, upload S3, lecture du feed
IG/FB, **publication immédiate & auto-publication** IG/FB (carrousels + puzzles), rappels Web Push,
PWA installable, interface mobile.
