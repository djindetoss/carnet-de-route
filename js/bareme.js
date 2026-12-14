// Barème kilométrique fiscal (voitures). Valeurs du barème publié au BOFiP
// (revenus 2024, reconduit pour 2025). À vérifier/mettre à jour chaque année
// dans Administration → Paramètres.
export const DEFAULT_BAREME = {
  label: 'Barème fiscal voitures (BOFiP)',
  year: 2025,
  electric_bonus: 0.20, // majoration de 20 % pour les véhicules 100 % électriques
  rows: [
    { cv: 3, a1: 0.529, a2: 0.316, b2: 1065, a3: 0.370 },
    { cv: 4, a1: 0.606, a2: 0.340, b2: 1330, a3: 0.407 },
    { cv: 5, a1: 0.636, a2: 0.357, b2: 1395, a3: 0.427 },
    { cv: 6, a1: 0.665, a2: 0.374, b2: 1457, a3: 0.447 },
    { cv: 7, a1: 0.697, a2: 0.394, b2: 1515, a3: 0.470 }, // 7 CV et plus
  ],
};

export function rowFor(cv, bareme = DEFAULT_BAREME) {
  const rows = [...bareme.rows].sort((a, b) => a.cv - b.cv);
  const c = Math.max(rows[0].cv, Math.min(Number(cv) || 5, rows[rows.length - 1].cv));
  return rows.find((r) => r.cv === c) || rows[rows.length - 1];
}

// Montant annuel pour une distance annuelle d (km).
export function annualAmount(d, cv, bareme = DEFAULT_BAREME, electric = false) {
  const r = rowFor(cv, bareme);
  let amt;
  if (d <= 5000) amt = d * r.a1;
  else if (d <= 20000) amt = d * r.a2 + r.b2;
  else amt = d * r.a3;
  if (electric) amt *= 1 + (Number(bareme.electric_bonus) || 0);
  return amt;
}

// Indemnité d'un mois = barème(cumul fin de mois) − barème(cumul début de mois).
// Ainsi la somme des mois égale exactement le barème annuel, quelle que soit la tranche.
export function monthAmount(kmBefore, kmMonth, cv, bareme = DEFAULT_BAREME, electric = false) {
  return annualAmount(kmBefore + kmMonth, cv, bareme, electric) - annualAmount(kmBefore, cv, bareme, electric);
}
