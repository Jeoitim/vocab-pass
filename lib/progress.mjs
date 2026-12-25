const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const index = k => /^(0|[1-9]\d{0,4})$/.test(k) && Number(k) <= 65535;

function binaryLength(value) {
  if (typeof value !== 'string' || value.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return -1;
  return value.length / 4 * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
}

function validCards(cards) {
  if (!object(cards)) return false;
  for (const [key, card] of Object.entries(cards)) {
    if (!index(key)) return false;
    if (Array.isArray(card)) {
      if (card.length < 5 || card.length > 7 || !card.every(Number.isFinite)) return false;
    } else if (!object(card) || !Number.isFinite(card.reps) ||
        !Object.values(card).every(Number.isFinite)) return false;
  }
  return true;
}

export function validProgress(p) {
  if (!object(p) || (p.v !== undefined && ![1, 2].includes(p.v)) ||
      (p.updated !== undefined && !Number.isSafeInteger(p.updated))) return false;
  if (!Object.keys(p).every(k => ['v','updated','settings','marks','mf','m','n','f','ff','fsrs'].includes(k))) return false;
  if (p.settings !== undefined && (!object(p.settings) ||
      !Object.values(p.settings).every(v => typeof v === 'boolean' || Number.isFinite(v) ||
        (typeof v === 'string' && v.length <= 128)))) return false;
  if (p.mf === 'b2') {
    if (!Number.isInteger(p.n) || p.n < 1 || p.n > 65536 || binaryLength(p.m) !== Math.ceil(p.n / 4)) return false;
  } else {
    if (p.mf !== undefined && p.mf !== 'sp') return false;
    const marks = p.mf === 'sp' ? p.m : p.marks;
    if (!object(marks)) return false;
    for (const k in marks) if (!index(k) || ![0,1,2,3].includes(marks[k])) return false;
  }
  if (p.mf !== undefined ? p.marks !== undefined : p.m !== undefined) return false;
  if (p.fsrs !== undefined && (p.f !== undefined || !validCards(p.fsrs))) return false;
  if (p.ff !== undefined) return p.ff === 'b10' && binaryLength(p.f) % 10 === 0;
  return p.f === undefined || validCards(p.f);
}
