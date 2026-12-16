// Relevé mensuel des indemnités kilométriques au format PDF (généré dans le navigateur).
// Bibliothèques chargées à la demande : jsPDF + jsPDF-AutoTable.
let libs = null;
async function loadLibs() {
  libs ||= Promise.all([
    import('https://esm.sh/jspdf@2.5.2'),
    import('https://esm.sh/jspdf-autotable@3.8.4?deps=jspdf@2.5.2'),
  ]).then(([j, a]) => {
    const fn = [a.autoTable, a.default, a.default?.autoTable, a.default?.default].find((f) => typeof f === 'function');
    return { jsPDF: j.jsPDF || j.default?.jsPDF || j.default, autoTable: fn };
  });
  return libs;
}

// Les polices standard du PDF ne couvrent que le jeu de caractères Windows-1252 :
// on remplace les espaces fines (séparateurs français) et quelques symboles.
const T = (s) => String(s ?? '')
  .replace(/[   ]/g, ' ')
  .replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/→/g, '>').replace(/−/g, '-')
  .replace(/[’‘]/g, "'");

const NAVY = [26, 46, 74], CORAL = [224, 92, 58], MUTED = [90, 103, 122], LINE = [213, 219, 228], SOFT = [240, 242, 245];

function page(doc, autoTable, d) {
  const W = doc.internal.pageSize.getWidth(), M = 15;
  let y = M;
  // En-tête : sceau + identité de l'étude
  doc.setFillColor(...CORAL); doc.roundedRect(M, y, 16, 16, 2, 2, 'F');
  doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.text(T(d.office.initials), M + 8, y + 8, { align: 'center' });
  doc.setFontSize(5.5); doc.text('CDJ', M + 8, y + 12.5, { align: 'center' });
  doc.setTextColor(...NAVY); doc.setFontSize(14); doc.text(T(d.office.name), M + 21, y + 6);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...MUTED);
  doc.text(T(d.office.sub), M + 21, y + 10.5);
  if (d.office.address) doc.text(T(d.office.address), M + 21, y + 14.5);
  y += 20; doc.setDrawColor(...CORAL); doc.setLineWidth(0.8); doc.line(M, y, W - M, y);

  y += 10; doc.setTextColor(...NAVY); doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
  doc.text('Relevé des indemnités kilométriques', M, y);
  y += 6; doc.setTextColor(...CORAL); doc.setFontSize(10); doc.text(T(d.month).toUpperCase(), M, y);

  autoTable(doc, {
    startY: y + 4, margin: { left: M, right: M }, theme: 'plain',
    styles: { font: 'helvetica', fontSize: 9, textColor: NAVY, cellPadding: 1.6, lineColor: LINE, lineWidth: { bottom: 0.2 } },
    columnStyles: { 0: { textColor: MUTED, cellWidth: 26 }, 2: { textColor: MUTED, cellWidth: 30 } },
    body: [
      [T(d.agentLabel || 'Agent'), T(d.agent.name), 'Véhicule', T(d.agent.vehicle)],
      ['E-mail', T(d.agent.email), 'Puissance fiscale', T(d.agent.power)],
    ],
  });

  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + 5, margin: { left: M, right: M }, theme: 'plain',
    rowPageBreak: 'avoid', showFoot: 'lastPage',
    head: [(d.columns || ['Date', 'Trajet', 'Adresses', 'Visites', 'Km prévus', 'Km retenus']).map(T)],
    body: d.rows.length ? d.rows.map((r) => r.map(T)) : [[{ content: 'Aucune tournée terminée ce mois-ci.', colSpan: 6, styles: { halign: 'center', textColor: MUTED } }]],
    foot: [[{ content: T(d.totalLabel), colSpan: 3 }, T(d.totalStops), '', T(d.totalKm)]],
    styles: { font: 'helvetica', fontSize: 8.5, textColor: NAVY, cellPadding: 1.6, lineColor: LINE, lineWidth: { bottom: 0.2 }, valign: 'top' },
    headStyles: { fillColor: SOFT, fontStyle: 'bold', fontSize: 7.5 },
    footStyles: { fontStyle: 'bold', lineColor: NAVY, lineWidth: { top: 0.5 } },
    columnStyles: {
      0: { cellWidth: 20 }, 1: { cellWidth: 32, fontSize: 7.5 }, 2: { fontSize: 7.5, cellWidth: 'auto' },
      3: { halign: 'right', cellWidth: 15 }, 4: { halign: 'right', cellWidth: 18 }, 5: { halign: 'right', fontStyle: 'bold', cellWidth: 20 },
    },
    didParseCell: (c) => { if (c.column.index >= 3 && c.section !== 'body') c.cell.styles.halign = 'right'; },
  });

  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + 5, margin: { left: M, right: M }, theme: 'plain',
    body: d.calc.map(([a, b]) => [T(a), T(b)]),
    foot: [[T(d.amountLabel), T(d.amount)]],
    styles: { font: 'helvetica', fontSize: 9, textColor: NAVY, cellPadding: 1.8, lineColor: LINE, lineWidth: { bottom: 0.2 } },
    footStyles: { fontStyle: 'bold', fontSize: 12, lineColor: NAVY, lineWidth: { top: 0.5 } },
    columnStyles: { 1: { halign: 'right', cellWidth: 75 } },
    didParseCell: (c) => { if (c.column.index === 1) c.cell.styles.halign = 'right'; },
  });

  y = doc.lastAutoTable.finalY + 5;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...MUTED);
  for (const n of d.notes) { const lines = doc.splitTextToSize(T(n), W - 2 * M); doc.text(lines, M, y); y += lines.length * 3.4 + 1.5; }

  // Cadres de signature (nouvelle page si nécessaire)
  const H = doc.internal.pageSize.getHeight();
  if (y + 40 > H - M) { doc.addPage(); y = M; }
  y += 6;
  const bw = (W - 2 * M - 10) / 2;
  [[d.signLabel || 'L\'agent', 'Date et signature'], ['Pour l\'étude', 'Date, signature et cachet']].forEach(([t, s], i) => {
    const x = M + i * (bw + 10);
    doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.roundedRect(x, y, bw, 30, 1.5, 1.5);
    doc.setTextColor(...NAVY); doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.text(T(t), x + 3, y + 5);
    doc.setTextColor(...MUTED); doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.text(T(s), x + 3, y + 9);
  });
  doc.setFontSize(7); doc.text(T(d.generated), M, H - 8);
}

// statements : tableau de relevés (un par page / agent). Télécharge le fichier.
export async function downloadStatements(statements, filename) {
  const { jsPDF, autoTable } = await loadLibs();
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  statements.forEach((d, i) => { if (i) doc.addPage(); page(doc, autoTable, d); });
  doc.setProperties({ title: filename.replace(/\.pdf$/, ''), creator: 'Tournées' });
  const blob = doc.output('blob');
  // Téléchargement (sur iPhone, le PDF s'ouvre avec le bouton Partager / Enregistrer).
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
