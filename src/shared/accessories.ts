import type { Lang } from './zones.js';

// Accessories that can go out with a car. Keys are stored in the database; names are shown in 4 languages.
export const ACCESSORIES: { key: string; ru: string; cs: string; pl: string; en: string }[] = [
  { key: 'child_seat', ru: 'Детское кресло', cs: 'Dětská sedačka', pl: 'Fotelik dziecięcy', en: 'Child seat' },
  { key: 'booster', ru: 'Бустер', cs: 'Podsedák', pl: 'Podstawka (booster)', en: 'Booster seat' },
  { key: 'gps', ru: 'Навигация GPS', cs: 'Navigace GPS', pl: 'Nawigacja GPS', en: 'GPS navigation' },
  { key: 'wifi', ru: 'Wi-Fi роутер', cs: 'Wi-Fi router', pl: 'Router Wi-Fi', en: 'Wi-Fi router' },
  { key: 'chains', ru: 'Зимние цепи', cs: 'Sněhové řetězy', pl: 'Łańcuchy śniegowe', en: 'Snow chains' },
  { key: 'roof_box', ru: 'Бокс на крышу', cs: 'Střešní box', pl: 'Box dachowy', en: 'Roof box' },
  { key: 'bike_rack', ru: 'Крепление для велосипеда', cs: 'Nosič kol', pl: 'Bagażnik rowerowy', en: 'Bike rack' },
  { key: 'charging_cable', ru: 'Зарядный кабель', cs: 'Nabíjecí kabel', pl: 'Kabel do ładowania', en: 'Charging cable' },
  { key: 'spare_key', ru: 'Второй ключ', cs: 'Druhý klíč', pl: 'Drugi kluczyk', en: 'Spare key' },
  { key: 'safety_kit', ru: 'Аптечка, жилет, треугольник', cs: 'Lékárnička, vesta, trojúhelník', pl: 'Apteczka, kamizelka, trójkąt', en: 'First-aid kit, vest, triangle' },
  { key: 'spare_wheel', ru: 'Запасное колесо', cs: 'Rezervní kolo', pl: 'Koło zapasowe', en: 'Spare wheel' },
  { key: 'documents', ru: 'Документы на машину', cs: 'Doklady k vozu', pl: 'Dokumenty pojazdu', en: 'Car documents' },
  { key: 'vignette', ru: 'Виньетка', cs: 'Dálniční známka', pl: 'Winieta', en: 'Motorway vignette' },
];
export const ACC_KEYS = ACCESSORIES.map((a) => a.key);
export const accName = (key: string, lang: Lang) => ACCESSORIES.find((a) => a.key === key)?.[lang] ?? key;
