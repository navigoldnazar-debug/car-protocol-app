import PDFDocument from 'pdfkit';
import { createRequire } from 'node:module';
import path from 'node:path';
import { q, one } from './db.js';
import { storage } from './storage.js';
import { config } from './config.js';
import { ZONE_COUNT, zoneName, type Lang } from '../shared/zones.js';
import { accName } from '../shared/accessories.js';

const require = createRequire(import.meta.url);
const fontDir = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');
const FONT = path.join(fontDir, 'DejaVuSans.ttf');
const FONT_BOLD = path.join(fontDir, 'DejaVuSans-Bold.ttf');

const T: Record<Lang, Record<string, string>> = {
  cs: {
    analysis: 'Analýza poškození', anAi: 'zaměstnanec, s pomocí AI', anManual: 'zaměstnanec', accessories: 'Příslušenství', accNone: 'žádné', accBack: 'vráceno', accMissing: 'CHYBÍ', handover: 'Předávací protokol', ret: 'Protokol o vrácení vozidla', branch: 'Pobočka', contract: 'Číslo smlouvy',
    plate: 'SPZ', dateOut: 'Datum výdeje', dateBack: 'Datum vrácení', email: 'E-mail klienta', fuel: 'Palivo', accPhotoBelow: 'viz foto níže',
    km: 'Stav km', created: 'Vytvořil', returnedBy: 'Vrácení převzal', signature: 'Podpis klienta', photos: 'Fotografie',
    atHandover: 'Při výdeji', atReturn: 'Při vrácení', damage: 'Poškození', noPhoto: 'bez fotografie', closeUp: 'Detail',
    generated: 'Vytvořeno', ai: 'Kontrola AI', noSig: 'bez podpisu', page: 'Strana',
  },
  pl: {
    analysis: 'Analiza uszkodzeń', anAi: 'pracownik, z pomocą AI', anManual: 'pracownik', accessories: 'Akcesoria', accNone: 'brak', accBack: 'zwrócono', accMissing: 'BRAK', handover: 'Protokół wydania pojazdu', ret: 'Protokół zwrotu pojazdu', branch: 'Oddział', contract: 'Numer umowy',
    plate: 'Nr rejestracyjny', dateOut: 'Data wydania', dateBack: 'Data zwrotu', email: 'E-mail klienta', fuel: 'Paliwo', accPhotoBelow: 'zob. zdjęcie poniżej',
    km: 'Przebieg', created: 'Wydał', returnedBy: 'Zwrot przyjął', signature: 'Podpis klienta', photos: 'Zdjęcia',
    atHandover: 'Przy wydaniu', atReturn: 'Przy zwrocie', damage: 'Uszkodzenie', noPhoto: 'brak zdjęcia', closeUp: 'Zbliżenie',
    generated: 'Utworzono', ai: 'Kontrola AI', noSig: 'brak podpisu', page: 'Strona',
  },
  en: {
    analysis: 'Damage analysis', anAi: 'employee, with AI help', anManual: 'employee', accessories: 'Accessories', accNone: 'none', accBack: 'returned', accMissing: 'MISSING', handover: 'Vehicle handover protocol', ret: 'Vehicle return protocol', branch: 'Branch', contract: 'Contract no.',
    plate: 'Plate', dateOut: 'Handover date', dateBack: 'Return date', email: 'Customer e-mail', fuel: 'Fuel', accPhotoBelow: 'see photo below',
    km: 'Mileage', created: 'Handed over by', returnedBy: 'Return taken by', signature: 'Customer signature', photos: 'Photos',
    atHandover: 'At handover', atReturn: 'At return', damage: 'Damage', noPhoto: 'no photo', closeUp: 'Close-up',
    generated: 'Generated', ai: 'AI check', noSig: 'not signed', page: 'Page',
  },
  ru: {
    analysis: 'Анализ повреждений', anAi: 'сотрудник, с помощью AI', anManual: 'сотрудник', accessories: 'Аксессуары', accNone: 'нет', accBack: 'вернули', accMissing: 'НЕ ВЕРНУЛИ', handover: 'Протокол выдачи автомобиля', ret: 'Протокол возврата автомобиля', branch: 'Филиал', contract: 'Номер договора',
    plate: 'Номер машины', dateOut: 'Дата выдачи', dateBack: 'Дата возврата', email: 'E-mail клиента', fuel: 'Топливо', accPhotoBelow: 'см. фото ниже',
    km: 'Пробег', created: 'Выдал', returnedBy: 'Возврат принял', signature: 'Подпись клиента', photos: 'Фото',
    atHandover: 'При выдаче', atReturn: 'При возврате', damage: 'Повреждение', noPhoto: 'нет фото', closeUp: 'Крупный план',
    generated: 'Создано', ai: 'Проверка AI', noSig: 'без подписи', page: 'Стр.',
  },
};

export function pdfLangForBranch(branch: string): Lang {
  return branch === 'PL' ? 'pl' : 'cs';
}

interface PhotoRow { side: 'out' | 'ret'; zone: number; kind: 'main' | 'close' | 'acc'; key_full: string }
interface DmgRow { side: 'out' | 'ret'; zone: number; note: string }

async function loadImg(key: string | undefined): Promise<Buffer | null> {
  if (!key) return null;
  try { return await storage.get(key); } catch { return null; }
}

function fmtDate(d: string | null): string {
  if (!d) return '—';
  const [y, m, day] = d.split('-');
  return `${day}.${m}.${y}`;
}

function fmtTs(d: Date | null): string {
  if (!d) return '—';
  return new Date(d).toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' });
}

/** Builds the protocol PDF. kind = 'out' (handover) or 'ret' (return, shows both sides). */
export async function buildPdf(protocolId: string, kind: 'out' | 'ret', lang: Lang): Promise<Buffer> {
  const p = await one(
    `SELECT p.*, cu.name AS created_name, uu.name AS updated_name, (SELECT name FROM users WHERE id = p.checked_by) AS checked_name
     FROM protocols p LEFT JOIN users cu ON cu.id = p.created_by LEFT JOIN users uu ON uu.id = p.updated_by
     WHERE p.id = $1`, [protocolId]);
  if (!p) throw new Error('protocol not found');
  const photos = await q<PhotoRow>('SELECT side, zone, kind, key_full FROM photos WHERE protocol_id = $1', [protocolId]);
  const dmg = await q<DmgRow>('SELECT side, zone, note FROM damages WHERE protocol_id = $1', [protocolId]);
  const t = T[lang];
  const photo = (side: string, zone: number, k: string) => photos.find((x) => x.side === side && x.zone === zone && x.kind === k)?.key_full;
  const damage = (side: string, zone: number) => dmg.find((x) => x.side === side && x.zone === zone);

  const doc = new PDFDocument({ size: 'A4', margin: 36, bufferPages: true, info: { Title: `${kind === 'out' ? t.handover : t.ret} ${p.contract}` } });
  doc.registerFont('r', FONT);
  doc.registerFont('b', FONT_BOLD);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));

  const W = doc.page.width - 72;
  // brand bar
  doc.rect(0, 0, doc.page.width, 46).fill('#0e1114');
  doc.font('b').fontSize(12);
  const bw = doc.widthOfString('ACE Protocol') + 18;
  doc.roundedRect(36, 12, bw, 22, 5).fill('#d4f25a');
  doc.fillColor('#101300').text('ACE Protocol', 45, 16, { lineBreak: false });
  doc.font('r').fontSize(9).fillColor('#cfd3d8').text(config.companyName, 36, 19, { width: W, align: 'right' });
  doc.x = 36; doc.y = 64;
  doc.font('b').fontSize(18).fillColor('#000').text(kind === 'out' ? t.handover : t.ret);
  doc.moveDown(0.4);

  const rows: [string, string][] = [
    [t.contract, p.contract || '—'],
    [t.plate, p.plate || '—'],
    [t.branch, p.branch === 'PL' ? 'Polska' : 'Česko'],
    [t.dateOut, fmtDate(p.date_out)],
    [t.dateBack, fmtDate(p.date_back)],
    [t.email, p.email || '—'],
    [t.created, p.created_name || '—'],
  ];
  if (kind === 'out') rows.push([t.fuel, p.fuel_out || '—']);
  if (kind === 'ret') {
    rows.push([t.fuel, `${t.atHandover}: ${p.fuel_out || '—'} · ${t.atReturn}: ${p.fuel || '—'}`], [t.km, p.km != null ? String(p.km) : '—'], [t.returnedBy, p.updated_name || '—']);
    if (p.checked_at) rows.push([t.analysis, `${p.check_kind === 'ai' ? t.anAi : t.anManual} · ${p.checked_name || ''} · ${fmtTs(new Date(p.checked_at))}`]);
  }
  const acc: string[] = Array.isArray(p.accessories) ? p.accessories : [];
  const back: string[] | null = Array.isArray(p.acc_ret) ? p.acc_ret : null;
  const accList = acc.map((k) => kind === 'ret' && back ? `${accName(k, lang)} (${back.includes(k) ? t.accBack : t.accMissing})` : accName(k, lang)).join(', ');
  const accHasPhoto = photos.some((x) => x.kind === 'acc' && (kind === 'ret' || x.side === 'out'));
  const accText = [accList, p.acc_note, accHasPhoto ? t.accPhotoBelow : ''].filter(Boolean).join(' · ') || t.accNone;
  rows.push([t.accessories, accText]);
  for (const [k, v] of rows) {
    const y = doc.y;
    doc.font('r').fontSize(10).fillColor('#555').text(k, 36, y, { width: 150 });
    doc.font('b').fontSize(10).fillColor('#000').text(v, 190, y, { width: W - 154 });
    doc.moveDown(0.15);
  }

  // Signatures: the return protocol shows both, handover and return, next to each other
  doc.moveDown(0.5);
  const sigs: [string, unknown][] = kind === 'out' ? [[t.signature, p.sig_out]] : [[`${t.signature} · ${t.atHandover}`, p.sig_out], [`${t.signature} · ${t.atReturn}`, p.sig_ret]];
  const sy = doc.y;
  sigs.forEach(([label, sig], i) => {
    const x = 36 + i * 250;
    doc.font('r').fontSize(10).fillColor('#555').text(label, x, sy, { width: 240 });
    const y = sy + 14;
    if (sig && typeof sig === 'string' && sig.startsWith('data:image/png;base64,')) {
      doc.rect(x, y, 220, 80).strokeColor('#bbb').stroke();
      try { doc.image(Buffer.from(sig.split(',')[1], 'base64'), x + 2, y + 2, { fit: [216, 76] }); } catch { /* bad image */ }
    } else {
      doc.font('r').fontSize(10).fillColor('#000').text(t.noSig, x, y + 4);
    }
  });
  doc.x = 36; doc.y = sy + 14 + 86;
  doc.font('r').fontSize(8).fillColor('#777').text(`${t.generated}: ${fmtTs(new Date())}`, 36);

  // Photos
  doc.moveDown(1);
  doc.font('b').fontSize(14).fillColor('#000').text(t.photos, 36);
  doc.moveDown(0.3);

  if (kind === 'out') {
    // handover: two zones per row
    const cw = (W - 12) / 2, ih = cw * 0.75;
    for (let zone = 1; zone <= ZONE_COUNT; zone += 2) {
      const pair = [zone, zone + 1].filter((z) => z <= ZONE_COUNT);
      const notesH = Math.max(...pair.map((z) => (damage('out', z) ? 30 : 0) + (photo('out', z, 'close') ? 84 : 0)));
      const blockH = 16 + ih + notesH + 12;
      if (doc.y + blockH > doc.page.height - 40) doc.addPage();
      const top = doc.y;
      for (let i = 0; i < pair.length; i++) {
        const z = pair[i];
        const x = 36 + i * (cw + 12);
        doc.font('b').fontSize(10).fillColor('#000').text(`${z}. ${zoneName(z, lang)}`, x, top, { width: cw, lineBreak: false, ellipsis: true });
        const y0 = top + 15;
        const img = await loadImg(photo('out', z, 'main'));
        if (img) {
          try { doc.image(img, x, y0, { fit: [cw, ih], align: 'center', valign: 'center' }); } catch { doc.rect(x, y0, cw, ih).strokeColor('#ccc').stroke(); }
        } else {
          doc.rect(x, y0, cw, ih).strokeColor('#ccc').stroke();
          doc.font('r').fontSize(9).fillColor('#999').text(t.noPhoto, x, y0 + ih / 2 - 5, { width: cw, align: 'center' });
        }
        let y = y0 + ih + 3;
        const d = damage('out', z);
        if (d) {
          doc.font('b').fontSize(9).fillColor('#c0392b').text(`⚠ ${t.damage}: `, x, y, { continued: true, width: cw })
            .font('r').fillColor('#000').text(d.note || '—', { width: cw });
          y = doc.y + 2;
        }
        const close = await loadImg(photo('out', z, 'close'));
        if (close) {
          try { doc.image(close, x, y, { fit: [110, 80] }); } catch { /* skip */ }
          doc.font('r').fontSize(8).fillColor('#666').text(t.closeUp, x + 116, y);
        }
      }
      doc.y = top + blockH;
      doc.x = 36;
    }
  }

  const ai = kind === 'ret' && Array.isArray(p.ai_result?.zones) ? p.ai_result.zones as { zone: number; new_damage: boolean; text: string }[] : [];

  for (let zone = 1; kind === 'ret' && zone <= ZONE_COUNT; zone++) {
    const sides: ('out' | 'ret')[] = ['out', 'ret'];
    const imgW = (W - 10) / 2;
    const imgH = imgW * 0.75;
    const notes = sides.map((s) => damage(s, zone)).filter(Boolean) as DmgRow[];
    const aiZone = ai.find((a) => a.zone === zone);
    const blockH = 18 + imgH + notes.length * 26 + (aiZone ? 16 : 0) + 14;
    if (doc.y + blockH > doc.page.height - 40) doc.addPage();

    const top = doc.y;
    doc.font('b').fontSize(11).fillColor('#000').text(`${zone}. ${zoneName(zone, lang)}`, 36, top);
    const iy = top + 16;
    for (let i = 0; i < sides.length; i++) {
      const s = sides[i];
      const x = 36 + i * (imgW + 10);
      const img = await loadImg(photo(s, zone, 'main'));
      doc.font('r').fontSize(8).fillColor('#666').text(s === 'out' ? t.atHandover : t.atReturn, x, iy - 1);
      const y0 = iy + 10;
      if (img) {
        try { doc.image(img, x, y0, { fit: [imgW, imgH], align: 'center', valign: 'center' }); }
        catch { doc.rect(x, y0, imgW, imgH).strokeColor('#ccc').stroke(); }
      } else {
        doc.rect(x, y0, imgW, imgH).strokeColor('#ccc').stroke();
        doc.font('r').fontSize(9).fillColor('#999').text(t.noPhoto, x, y0 + imgH / 2 - 5, { width: imgW, align: 'center' });
      }
    }
    doc.y = iy + imgH + 14;
    for (const n of notes) {
      const label = ` (${n.side === 'out' ? t.atHandover : t.atReturn})`;
      doc.font('b').fontSize(9).fillColor('#c0392b').text(`⚠ ${t.damage}${label}: `, 36, doc.y, { continued: true })
        .font('r').fillColor('#000').text(n.note || '—');
    }
    if (aiZone) {
      doc.font('r').fontSize(9).fillColor(aiZone.new_damage ? '#c0392b' : '#1e7e4a').text(`${t.ai}: ${aiZone.text}`, 36);
    }
    // return close-ups (small, under the pair)
    {
      const closes = await Promise.all(sides.map((s) => loadImg(photo(s, zone, 'close'))));
      if (closes.some(Boolean)) {
        if (doc.y + 100 > doc.page.height - 40) doc.addPage();
        const cy = doc.y + 2;
        closes.forEach((c, i) => {
          if (!c) return;
          const x = 36 + i * (imgW + 10);
          doc.font('r').fontSize(8).fillColor('#666').text(t.closeUp, x, cy);
          try { doc.image(c, x, cy + 10, { fit: [imgW / 2, 90] }); } catch { /* skip */ }
        });
        doc.y = cy + 104;
      }
    }
    doc.moveDown(0.6);
  }

  // Accessories photo: handover only, or handover vs return side by side
  {
    const sides: ('out' | 'ret')[] = kind === 'out' ? ['out'] : ['out', 'ret'];
    const imgs = await Promise.all(sides.map((s) => loadImg(photo(s, 1, 'acc'))));
    if (imgs.some(Boolean)) {
      const imgW = (W - 10) / 2, imgH = imgW * 0.75;
      if (doc.y + 30 + imgH > doc.page.height - 40) doc.addPage();
      const top = doc.y;
      doc.font('b').fontSize(11).fillColor('#000').text(t.accessories, 36, top);
      const iy = top + 16;
      for (let i = 0; i < sides.length; i++) {
        const x = 36 + i * (imgW + 10);
        if (kind === 'ret') doc.font('r').fontSize(8).fillColor('#666').text(sides[i] === 'out' ? t.atHandover : t.atReturn, x, iy - 1);
        const y0 = iy + 10, img = imgs[i];
        if (img) { try { doc.image(img, x, y0, { fit: [imgW, imgH], align: 'center', valign: 'center' }); } catch { doc.rect(x, y0, imgW, imgH).strokeColor('#ccc').stroke(); } }
        else { doc.rect(x, y0, imgW, imgH).strokeColor('#ccc').stroke(); doc.font('r').fontSize(9).fillColor('#999').text(t.noPhoto, x, y0 + imgH / 2 - 5, { width: imgW, align: 'center' }); }
      }
      doc.y = iy + imgH + 20; doc.x = 36;
    }
  }

  // Page numbers
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.page.margins.bottom = 0;
    doc.font('r').fontSize(8).fillColor('#999').text(
      `${p.contract || ''} · ${p.plate || ''} · ${t.page} ${i + 1}/${range.count}`, 36, doc.page.height - 28,
      { width: W, align: 'center', lineBreak: false });
  }
  doc.end();
  return done;
}
