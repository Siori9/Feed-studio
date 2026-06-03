# Feed Studio

Outil de **feed-design** et de **planification** pour Instagram (compte Pro) et Facebook
(Page liée) — pensé pour gérer les réseaux d'un groupe de musique sans payer un Later/Planoly.

- 📅 **Préparer** des publications (visuels + légende) et les planifier.
- 🎨 **Designer le feed** : grille de prévisualisation où l'on glisse-dépose les publications
  **à venir** pour composer l'aspect du profil. (Les posts déjà publiés sont figés —
  c'est une limite des API Meta, aucun outil ne peut les réordonner.)
- 👀 **Visualiser** le vrai feed Instagram/Facebook (lecture via l'API Graph).
- 🔔 **Rappels** : au moment prévu, une notification (Web Push / PWA) invite à publier en 1 clic.

> **Publication : approche « rappels » pour démarrer.** L'auto-publication via l'API Graph
> (`POST /media` + `media_publish`) est prévue en **Phase 2** : l'architecture est déjà prête,
> il manquera surtout l'*App Review* de Meta. Voir [Phase 2](#phase-2--auto-publication).

## Architecture

Monorepo en deux apps déployables séparément sur **Clever Cloud** (cf. `clever.json`) :

| Dossier   | Rôle    | Stack |
|-----------|---------|-------|
| `client/` | Front   | Vue 3 + Vite + TS + Pinia + vue-router + vue-draggable + PWA (vite-plugin-pwa) |
| `server/` | API     | Fastify 5 + Postgres (`pg`, SQL brut) + JWT + S3/Cellar + Web Push + node-cron |
| `shared/` | Types   | Types TypeScript partagés (alias `@shared/*`) |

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
| `META_APP_ID` / `META_APP_SECRET` / `META_REDIRECT_URI` | App Meta (lecture du feed) |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web Push (`npx web-push generate-vapid-keys`) |
| `CELLAR_ADDON_*` / `CELLAR_BUCKET` | Stockage S3 (Cellar, injecté par l'add-on) |
| `CLIENT_ORIGIN` | Origine(s) CORS autorisée(s) |

Tout est optionnel sauf `DATABASE_URL`, `JWT_SECRET`, `TOKEN_ENC_KEY` : sans Meta/Cellar/VAPID,
l'app tourne quand même (les fonctionnalités concernées renvoient un 503 propre).

## Connexion Instagram / Facebook

1. Crée une app sur [developers.facebook.com](https://developers.facebook.com) (type *Business*).
2. Ajoute le produit **Facebook Login** ; mets `META_REDIRECT_URI` dans les *Valid OAuth Redirect URIs*.
3. En **mode développement**, ajoute-toi comme testeur/admin : tu peux alors **lire** ton feed
   sans App Review.
4. Renseigne `META_APP_ID` / `META_APP_SECRET`, puis dans l'app : Réglages → « Connecter
   Instagram / Facebook ».

L'OAuth récupère un token longue durée (~60 j), la Page FB et le compte Instagram Business lié ;
le token est **chiffré** avant stockage. Le feed réel est mis en cache et rafraîchi toutes les
30 min (ou via le bouton « Actualiser »).

## Déploiement Clever Cloud

Deux applications (cf. `clever.json`) :

- **feed-studio-server** (Node) — add-ons **PostgreSQL** + **Cellar** liés ; renseigner les
  variables d'env ci-dessus. `postinstall` build le TS et `migrate` s'exécute au démarrage.
- **feed-studio-client** (static) — build `npm run build`, sert `client/dist`. Définir
  `VITE_API_URL` vers l'URL du server.

> Note : le script `build` du server copie les fichiers `.sql` dans `dist` via `cp` (Linux) —
> compatible Clever Cloud.

## Phase 2 — Auto-publication

Pour publier réellement (au lieu d'un rappel) :

1. Demander la permission `instagram_content_publish` et passer l'**App Review** Meta
   (vérification business requise).
2. Côté server, remplacer l'envoi du rappel dans `server/src/lib/scheduler.ts` par :
   création d'un conteneur média (`POST /{ig-user-id}/media`, gérer les carrousels), puis
   `POST /{ig-user-id}/media_publish`. Le wrapper est dans `server/src/lib/meta.ts`.

## Statut

✅ Phase 1 livrée : auth, drafts, grille drag & drop, upload S3, lecture feed IG/FB, planification,
rappels Web Push, PWA installable. Vérifié de bout en bout (migrations, API, scheduler, build).
