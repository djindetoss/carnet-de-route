// Export Excel (.xlsx) généré dans le navigateur avec SheetJS, chargé à la demande.
// (La bibliothèque n'est utilisée qu'en ÉCRITURE : aucun fichier extérieur n'est lu.)
let lib = null;
const loadLib = () => (lib ||= import('https://esm.sh/xlsx@0.18.5'));

const FMT = { km: '#,##0.0', eur: '#,##0.00 "€"', int: '0', date: 'dd/mm/yyyy' };

// sheets : [{ name, rows: [[...]], widths: [..], formats: { colIndex: 'km' | 'eur' | 'int' | 'date' }, fromRow }]
// Les nombres restent des nombres (calculables dans Excel) ; les dates sont de vraies dates.
export async function buildXlsx(sheets) {
  const XLSX = await loadLib();
  const wb = XLSX.utils.book_new();
  for (const sh of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(sh.rows, { cellDates: true });
    ws['!cols'] = (sh.widths || []).map((w) => ({ wch: w }));
    const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
    for (let r = sh.fromRow || 0; r <= range.e.r; r++) {
      for (const [c, f] of Object.entries(sh.formats || {})) {
        const cell = ws[XLSX.utils.encode_cell({ r, c: +c })];
        if (cell && (cell.t === 'n' || cell.t === 'd')) cell.z = FMT[f] || f;
      }
    }
    for (const [addr, f] of Object.entries(sh.cellFormats || {})) if (ws[addr]) ws[addr].z = FMT[f] || f;
    if (sh.freeze) ws['!freeze'] = sh.freeze;
    XLSX.utils.book_append_sheet(wb, ws, sh.name.slice(0, 31));
  }
  const data = XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true });
  return new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
