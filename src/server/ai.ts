import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';
import { q } from './db.js';
import { storage } from './storage.js';
import { ZONE_COUNT, zoneName, type Lang } from '../shared/zones.js';

export interface AiZone { zone: number; new_damage: boolean; text: string }
export interface AiResult { at: string; zones: AiZone[]; summary: string }

export const aiConfigured = () => !!config.anthropicApiKey;

const LANG_NAME: Record<Lang, string> = { cs: 'Czech', en: 'English', pl: 'Polish', ru: 'Russian' };

/**
 * Compares handover vs return photos zone by zone and reports new damage.
 * Uses the thumbnails-sized "full" photos already compressed on the phone.
 */
export async function aiCompare(protocolId: string, lang: Lang): Promise<AiResult> {
  if (!config.anthropicApiKey) throw new Error('AI not configured (ANTHROPIC_API_KEY)');
  const client = new Anthropic({ apiKey: config.anthropicApiKey });
  const photos = await q<{ side: string; zone: number; key_full: string }>(
    `SELECT side, zone, key_full FROM photos WHERE protocol_id = $1 AND kind = 'main'`, [protocolId]);
  const dmg = await q<{ side: string; zone: number; note: string }>('SELECT side, zone, note FROM damages WHERE protocol_id = $1', [protocolId]);

  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  const compared: number[] = [];
  for (let zone = 1; zone <= ZONE_COUNT; zone++) {
    const a = photos.find((p) => p.side === 'out' && p.zone === zone);
    const b = photos.find((p) => p.side === 'ret' && p.zone === zone);
    if (!a || !b) continue;
    const [ia, ib] = await Promise.all([storage.get(a.key_full), storage.get(b.key_full)]);
    const known = dmg.filter((d) => d.zone === zone).map((d) => `${d.side === 'out' ? 'noted at handover' : 'noted at return'}: ${d.note || '(no note)'}`).join('; ');
    content.push({ type: 'text', text: `Zone ${zone}: ${zoneName(zone, 'en')}.${known ? ` Staff notes — ${known}.` : ''} First image = handover, second image = return.` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: ia.toString('base64') } });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: ib.toString('base64') } });
    compared.push(zone);
  }
  if (!compared.length) throw new Error('no photo pairs to compare');

  content.push({
    type: 'text',
    text: `You check rental cars at return. For each zone above, compare the handover photo with the return photo and decide whether there is NEW damage (scratch, dent, crack, missing part, stain, broken glass) that is not visible at handover. Ignore dirt, water drops, light, angle and reflections. If the photos are too different in angle to judge, say so and set new_damage to false.
Reply with JSON only, no other text, in this exact shape:
{"zones":[{"zone":<number>,"new_damage":<true|false>,"text":"<one short sentence in ${LANG_NAME[lang]}>"}],"summary":"<one or two sentences in ${LANG_NAME[lang]}>"}
Include exactly these zones: ${compared.join(', ')}.`,
  });

  const stream = client.beta.messages.stream({
    model: config.aiModel,
    max_tokens: 16000,
    output_config: { effort: 'medium' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{ role: 'user', content }],
  } as any);
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('AI declined the request');
  const text = msg.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AI returned no JSON');
  const parsed = JSON.parse(m[0]);
  const zones: AiZone[] = (Array.isArray(parsed.zones) ? parsed.zones : [])
    .filter((z: any) => Number.isInteger(z?.zone) && z.zone >= 1 && z.zone <= ZONE_COUNT)
    .map((z: any) => ({ zone: z.zone, new_damage: z.new_damage === true, text: String(z.text ?? '').slice(0, 300) }));
  return { at: new Date().toISOString(), zones, summary: String(parsed.summary ?? '').slice(0, 600) };
}
