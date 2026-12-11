// The 24 photo zones, confirmed by Nazar on 2026-12-11 (photo-zones-24.md).
// Order: walk around the car clockwise, starting at the front and going right,
// then roof, engine and interior. The same 24 zones are used at handover and return.

export type Lang = 'cs' | 'en' | 'pl' | 'ru';
export const LANGS: Lang[] = ['cs', 'en', 'pl', 'ru'];
export const ZONE_COUNT = 24;

export const ZONES: Record<Lang, string>[] = [
  { ru: 'Передний бампер', cs: 'Přední nárazník', en: 'Front bumper', pl: 'Przedni zderzak' },
  { ru: 'Передний бампер справа', cs: 'Přední nárazník vpravo', en: 'Front bumper, right corner', pl: 'Przedni zderzak z prawej' },
  { ru: 'Правое переднее крыло и колесо', cs: 'Pravý přední blatník a kolo', en: 'Right front wing and wheel', pl: 'Prawy przedni błotnik i koło' },
  { ru: 'Правая передняя дверь', cs: 'Pravé přední dveře', en: 'Right front door', pl: 'Prawe przednie drzwi' },
  { ru: 'Правая задняя дверь', cs: 'Pravé zadní dveře', en: 'Right rear door', pl: 'Prawe tylne drzwi' },
  { ru: 'Правое заднее крыло и колесо', cs: 'Pravý zadní blatník a kolo', en: 'Right rear wing and wheel', pl: 'Prawy tylny błotnik i koło' },
  { ru: 'Задний бампер справа', cs: 'Zadní nárazník vpravo', en: 'Rear bumper, right corner', pl: 'Tylny zderzak z prawej' },
  { ru: 'Задняя часть (багажник, номер, фонари)', cs: 'Zadní část (víko kufru, SPZ, světla)', en: 'Rear (boot lid, plate, lights)', pl: 'Tył (klapa, tablica, lampy)' },
  { ru: 'Задний бампер слева', cs: 'Zadní nárazník vlevo', en: 'Rear bumper, left corner', pl: 'Tylny zderzak z lewej' },
  { ru: 'Левое заднее крыло и колесо', cs: 'Levý zadní blatník a kolo', en: 'Left rear wing and wheel', pl: 'Lewy tylny błotnik i koło' },
  { ru: 'Левая задняя дверь', cs: 'Levé zadní dveře', en: 'Left rear door', pl: 'Lewe tylne drzwi' },
  { ru: 'Левая передняя дверь', cs: 'Levé přední dveře', en: 'Left front door', pl: 'Lewe przednie drzwi' },
  { ru: 'Левое переднее крыло и колесо', cs: 'Levý přední blatník a kolo', en: 'Left front wing and wheel', pl: 'Lewy przedni błotnik i koło' },
  { ru: 'Передний бампер слева', cs: 'Přední nárazník vlevo', en: 'Front bumper, left corner', pl: 'Przedni zderzak z lewej' },
  { ru: 'Капот и лобовое стекло', cs: 'Kapota a čelní sklo', en: 'Bonnet and windscreen', pl: 'Maska i przednia szyba' },
  { ru: 'Крыша', cs: 'Střecha', en: 'Roof', pl: 'Dach' },
  { ru: 'Мотор (двигатель)', cs: 'Motorový prostor', en: 'Engine bay', pl: 'Komora silnika' },
  { ru: 'Приборная панель', cs: 'Přístrojová deska', en: 'Dashboard', pl: 'Deska rozdzielcza' },
  { ru: 'Передние сиденья и руль', cs: 'Přední sedadla a volant', en: 'Front seats and steering wheel', pl: 'Przednie fotele i kierownica' },
  { ru: 'Задние сиденья', cs: 'Zadní sedadla', en: 'Rear seats', pl: 'Tylne siedzenia' },
  { ru: 'Пол и коврики', cs: 'Podlaha a koberečky', en: 'Floor and mats', pl: 'Podłoga i dywaniki' },
  { ru: 'Багажник', cs: 'Zavazadlový prostor', en: 'Boot', pl: 'Bagażnik' },
  { ru: 'Запаска / ремкомплект, знак, жилет', cs: 'Rezerva / sada na opravu, trojúhelník, vesta', en: 'Spare wheel / repair kit, triangle, vest', pl: 'Koło zapasowe / zestaw naprawczy, trójkąt, kamizelka' },
  { ru: 'Потолок и стёкла изнутри', cs: 'Strop a skla zevnitř', en: 'Headliner and windows from inside', pl: 'Podsufitka i szyby od środka' },
];

export function zoneName(zone: number, lang: Lang): string {
  const z = ZONES[zone - 1];
  return z ? z[lang] : `#${zone}`;
}

export type Branch = 'CZ' | 'PL';
export type Status = 'draft' | 'saved' | 'out' | 'review' | 'closed';
export type Side = 'out' | 'ret';
