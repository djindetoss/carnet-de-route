// Configuration de l'application.
// Laisser SUPABASE_URL vide pour lancer le MODE DÉMO (données stockées dans le navigateur).
export const CONFIG = {
  SUPABASE_URL: 'https://kdzlcrgolbwlszmnfwni.supabase.co',        // ex. 'https://xxxxxxxx.supabase.co'
  SUPABASE_ANON_KEY: 'sb_publishable_iwcDz507gHHaDfVuCWIkfQ_2vRN9k8X',   // clé "anon public" (Project Settings → API)

  // Moteur d'itinéraire. Le serveur de démo OSRM convient pour un petit volume ;
  // pour la production, héberger OSRM ou utiliser un fournisseur équivalent.
  OSRM_URL: 'https://router.project-osrm.org',

  // Identité de l'étude (valeurs par défaut ; modifiables dans Administration → Paramètres).
  APP_NAME: 'Maître Rokia ADJAGBA',
  APP_TITLE: 'Commissaire de Justice',
  APP_INITIALS: 'RA',

  // Rayon (mètres) sous lequel l'agent est considéré « arrivé » à une adresse.
  ARRIVAL_RADIUS_M: 150,
  // Fréquence d'envoi de la trace GPS au serveur (ms).
  TRACK_FLUSH_MS: 60000,
};
