// Configuration de l'application.
// Laisser SUPABASE_URL vide pour lancer le MODE DÉMO (données stockées dans le navigateur).
export const CONFIG = {
  SUPABASE_URL: '',        // ex. 'https://xxxxxxxx.supabase.co'
  SUPABASE_ANON_KEY: '',   // clé "anon public" (Project Settings → API)

  // Moteur d'itinéraire. Le serveur de démo OSRM convient pour un petit volume ;
  // pour la production, héberger OSRM ou utiliser un fournisseur équivalent.
  OSRM_URL: 'https://router.project-osrm.org',

  // Nom neutre affiché avant connexion. Le nom de l'étude est stocké en base
  // (Administration → Paramètres) et n'apparaît qu'après connexion.
  APP_NAME: 'Carnet de route',
  APP_INITIALS: 'CR',

  // Rayon (mètres) sous lequel l'agent est considéré « arrivé » à une adresse.
  ARRIVAL_RADIUS_M: 150,
  // Fréquence d'envoi de la trace GPS au serveur (ms).
  TRACK_FLUSH_MS: 60000,
};
