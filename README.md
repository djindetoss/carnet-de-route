# Tournées — Maître Rokia ADJAGBA, Commissaire de Justice

Application web installable (PWA) pour la gestion des tournées des agents :

1. **Planifier** : saisie des adresses de la journée (autocomplétion Base Adresse Nationale ou liste collée, avec réf. dossier), puis calcul de l’**ordre de passage optimal** (temps de trajet réels OSRM ; optimum exact jusqu’à 9 adresses, heuristique 2-opt/or-opt au-delà). Options : partir de l’étude, retour au point de départ, arrivée imposée.
2. **Ma tournée** : l’agent démarre sa tournée, l’application **suit sa position GPS**, l’emmène vers l’adresse suivante (Google Maps / Waze / Plans), détecte l’arrivée (< 150 m) et l’agent **valide le passage** (effectuée / absent / reportée + note, horodatage et position). Puis adresse suivante.
3. **Fin de journée** : la trace complète, les statuts et la **distance parcourue** (GPS, trous complétés par la distance routière) sont enregistrés.
4. **Administration** : suivi des tournées en cours, **validation des km**, **rapport mensuel des indemnités kilométriques** par agent (barème fiscal appliqué au cumul annuel, export CSV, impression PDF), **invitation des agents** par e-mail, paramètres (adresse de l’étude, barème).

## Essayer tout de suite (mode démo)

Sans configuration, l’application tourne en **mode démo** : données dans le navigateur, profils fictifs (1 admin, 2 agents) et historique d’exemple.

```bash
python3 -m http.server 8765
```

Puis ouvrir http://localhost:8765. Le bouton « Simuler le trajet (démo) » fait avancer un faux GPS le long de l’itinéraire.

## Mise en production (Supabase + hébergement statique)

### 1. Projet Supabase
1. Créer un projet sur https://supabase.com (région UE, ex. Paris/Francfort).
2. **SQL Editor** → coller et exécuter [`supabase/migrations/20261215000000_init.sql`](supabase/migrations/20261215000000_init.sql) (ou `supabase db push`).
3. **Authentication → Sign In / Providers** : désactiver « Allow new users to sign up » (accès uniquement sur invitation).
4. **Authentication → URL Configuration** : *Site URL* = l’URL de l’application ; ajouter la même URL dans *Redirect URLs*.
5. **Authentication → Emails** : traduire les modèles « Invite user » et « Reset password » en français. Pour un envoi fiable, configurer un SMTP (Brevo, OVH, etc.) : le SMTP par défaut de Supabase est limité à quelques e-mails par heure.
6. **Premier administrateur** : *Authentication → Users → Invite user* avec l’e-mail du titulaire de l’étude. Le **premier compte créé devient automatiquement administrateur** ; tous les suivants sont agents (ou admin si l’invitation le précise).

### 2. Fonction d’invitation
```bash
npm i -g supabase          # ou: brew install supabase/tap/supabase
supabase login
supabase link --project-ref <ref-du-projet>
supabase functions deploy invite-agent
supabase functions deploy delete-agent
```

### 3. Configuration de l’application
Après la première connexion admin : Administration → Paramètres → renseigner le nom de l’étude et son adresse.

Dans [`js/config.js`](js/config.js), renseigner `SUPABASE_URL` et `SUPABASE_ANON_KEY` (Project Settings → API). La clé *anon* est publique par conception : la sécurité repose sur les règles RLS du schéma.

### 4. Hébergement
N’importe quel hébergement statique en HTTPS (obligatoire pour le GPS) : GitHub Pages, Netlify, Vercel, OVH… Sur iPhone : Safari → Partager → « Sur l’écran d’accueil ».

## Sécurité et droits

| | Agent | Administrateur |
|---|---|---|
| Voir ses tournées / en créer pour soi | ✔ | ✔ |
| Voir et créer les tournées de tous | | ✔ |
| Modifier véhicule / CV / rôle | | ✔ |
| Valider les km, modifier une tournée terminée | | ✔ |
| Inviter, désactiver des comptes | | ✔ |
| Barème et adresse de l’étude | | ✔ |

Ces règles sont appliquées **côté base** (RLS + triggers), pas seulement dans l’interface.

## Points d’attention

- **GPS en arrière-plan** : une application web ne peut pas suivre la position écran verrouillé sur iPhone. L’application garde l’écran allumé (Wake Lock) et complète les trous par la distance routière. Si un suivi strictement continu est exigé, il faudra une application native (Capacitor/React Native) — la base Supabase reste la même.
- **Km retenus** pour le remboursement = km validés par l’admin, à défaut km GPS, à défaut km prévus. Le rapport signale les tournées non validées.
- **Barème** : valeurs du barème fiscal publié (revenus 2024, reconduit pour 2025). À vérifier chaque année et à mettre à jour dans Administration → Paramètres. L’indemnité du mois = barème(cumul annuel fin de mois) − barème(cumul début de mois), si bien que le total annuel correspond exactement au barème.
- **Serveur d’itinéraire** : le serveur public de démonstration OSRM n’est pas destiné à un usage intensif ; pour la production, prévoir une instance OSRM hébergée ou un fournisseur (OpenRouteService, GraphHopper…) et changer `OSRM_URL`.
- **RGPD** : la géolocalisation des salariés est encadrée (information préalable des agents, finalité limitée au calcul des frais, pas de suivi hors tournée — d’où le bouton « pause » —, durée de conservation à définir, mention au registre des traitements). Voir les recommandations de la CNIL sur la géolocalisation des véhicules des salariés.
- **Identité de l’étude** : nom, sous-titre et adresse de l’étude sont préremplis (Maître Rokia ADJAGBA, 867 avenue de la République, Marcq-en-Barœul) et modifiables dans Administration → Paramètres. Le site de l’étude mentionne aussi le 8 place Lisfranc : à confirmer. Le site n’est pas indexé par les moteurs de recherche.

## Structure

```
index.html, css/app.css      interface
js/app.js                    écrans et logique
js/geo.js                    adresses (BAN), optimisation, itinéraires (OSRM), suivi GPS
js/bareme.js                 barème kilométrique
js/data-supabase.js          accès aux données (production)
js/data-local.js             accès aux données (démo)
supabase/migrations/        tables, droits (RLS), triggers
supabase/functions/invite-agent  invitation des agents (Edge Function)
sw.js, manifest.webmanifest  installation sur téléphone
```

## Sauvegardes

Sauvegarde chiffrée chaque nuit dans un dépôt privé séparé (instructions de restauration dans son README). La clé privée de déchiffrement n’est jamais sur GitHub.
