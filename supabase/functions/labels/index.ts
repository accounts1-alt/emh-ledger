// Reads photos of subtotal label sheets with Gemini for the Em H Orders app.
//  POST /labels { images: [base64 jpeg...], expect: [{ name, item_id, how }...] (what is on the order), extra: [{ name, item_id }...] (items that could be added) }
//  -> { labels: [{ photo, name, match, add_item_id, why, kind, crossed_out, packets, kg, total }] }
// Two steps: 1) read every label off the photos (printed or handwritten); 2) work out which item each label is –
// first from what was learnt before (ord_label_memory, saved when people confirm), then by thinking it through (text only, more thinking).
// Only admin / processing logins. The Gemini key lives in ord_secrets (no read access for any login).
import { createClient } from 'npm:@supabase/supabase-js@2';

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
// Google retires model names often: try the newest Flash first, then whatever Flash models this key can use.
const PREFERRED = ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash'];
let goodModel: string | null = null;
const db = createClient(SB_URL, SERVICE, { auth: { persistSession: false } });
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
class Fail extends Error {}

const PROMPT = (expect: string[]) => `You are reading photos of butcher's label sheets. Each photo shows several printed labels stuck on a sheet; photos may be rotated or sideways.
Kinds of label:
- "subtotal": shows an item name, the word "Transactions" with a number under it (= number of packets), and a box with "Weight" (kg) and "TOTAL" (£).
- "pack": a single-packet label with a barcode and a box with "£ / kg", "kg" and a price.
- "handwritten": a label or note written by hand that gives an item and its figures (e.g. "Necks 12 pk 9.6kg"), used when a printed subtotal is missing. Read handwriting carefully.
A label crossed out with pen (a big X or scribble over it) is "crossed_out": true. A printed label corrected by hand (a number crossed out and rewritten): use the handwritten number.
Return EVERY label you can see, one entry per label, in reading order per photo:
- photo: index of the photo, starting at 0
- name: the item name exactly as written on the label (e.g. "Minced Beef", "Top Rib Cubed"); ignore handwriting that is only a date or "Samples"
- kind: "subtotal", "pack", "handwritten" (or "other" if it is none of these)
- crossed_out: true/false
- packets: the Transactions number (subtotal only, else null)
- kg: the weight in kg as a number (subtotal: the Weight box; pack: the kg box)
- total: the £ amount as a number (subtotal: TOTAL; pack: the price)
- match: if the label is the same product as one of these order items, copy that order item text exactly; otherwise "".
Order items: ${expect.length ? expect.map(e => JSON.stringify(e)).join(', ') : '(none given)'}
Read digits carefully; never guess a number you cannot read – use null instead.`;

// step 2: match label names to items by thinking (no photos – quick even with more thinking)
const MATCH_PROMPT = (labels: { i: number; name: string }[], expect: string[], extra: string[], memory: string[], notes: string) => `You work in a kosher butcher's packing room. Labels were read off packed meat; each label names a product, sometimes abbreviated, misspelt, handwritten, in another word order, with a pack size, or using the shop's own nickname.
For each label decide which item it is. Think like an experienced butcher: "Mince" = "Minced Beef", "Shnitzel"/"Schnitzel"/"Chicken Schnitzel" = the schnitzel on the order, "Legs x4" = "Chicken Legs (4)", "1/4's" = quarters, plural/singular, spelling differences, extra words like "Thin", "Value Pack", or a pack size in brackets do not make it a different product, "Top Rib Cubed" vs "Cubed Top Rib" are the same; but different cuts are different (Minced Beef ≠ Minced Steak, Flank ≠ Top Rib, Skin On ≠ Skin Off).
The labels come from packing THIS order, so almost every label is one of the ORDER ITEMS – look there first and pick the closest one.
1) If it is one of the ORDER ITEMS, put that text exactly in "match".
2) Otherwise, if it is one of the OTHER ITEMS (products not on this order), put that text exactly in "add_item".
3) If you are not reasonably sure, leave both "". Never force a match.
Give a very short "why".
${notes ? `Things this shop told you:\n${notes}\n` : ''}${memory.length ? `Matches people confirmed before, possibly for other customers (label → item) – use as hints only:\n${memory.join('\n')}\n` : ''}
ORDER ITEMS: ${expect.map(e => JSON.stringify(e)).join(', ') || '(none)'}
OTHER ITEMS: ${extra.map(e => JSON.stringify(e)).join(', ') || '(none)'}
LABELS: ${labels.map(l => `${l.i}: ${JSON.stringify(l.name)}`).join('\n')}`;
const MATCH_SCHEMA = { type: 'OBJECT', properties: { matches: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
  i: { type: 'INTEGER' }, match: { type: 'STRING' }, add_item: { type: 'STRING' }, why: { type: 'STRING' } }, required: ['i', 'match', 'add_item'] } } }, required: ['matches'] };
const norm = (s: string) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    labels: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          photo: { type: 'INTEGER' }, name: { type: 'STRING' }, match: { type: 'STRING' },
          kind: { type: 'STRING', enum: ['subtotal', 'pack', 'handwritten', 'other'] }, crossed_out: { type: 'BOOLEAN' },
          packets: { type: 'NUMBER', nullable: true }, kg: { type: 'NUMBER', nullable: true }, total: { type: 'NUMBER', nullable: true },
        },
        required: ['photo', 'name', 'kind', 'crossed_out', 'match'],
      },
    },
  },
  required: ['labels'],
};

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    if (req.method !== 'POST') throw new Fail('Not found');
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: au } = await db.auth.getUser(token);
    const email = au.user?.email?.toLowerCase();
    if (!email) throw new Fail('Please sign in again');
    const { data: u } = await db.from('ord_users').select('role').eq('email', email).maybeSingle();
    if (!u || !['admin', 'processing'].includes(u.role)) throw new Fail('Only processing can read labels');

    const { data: k } = await db.from('ord_secrets').select('value').eq('key', 'gemini_api_key').maybeSingle();
    if (!k?.value) throw new Fail('The Gemini key is not set yet – an admin needs to add it in Settings');

    const b = await req.json().catch(() => ({}));
    const images: string[] = Array.isArray(b.images) ? b.images.filter((x: unknown) => typeof x === 'string' && x.length > 100) : [];
    type Tg = { name: string; item_id: number | null; how: string };
    const tg = (x: any): Tg | null => typeof x === 'string' ? { name: x, item_id: null, how: '' } : x && typeof x.name === 'string' ? { name: x.name, item_id: Number(x.item_id) || null, how: String(x.how ?? '') } : null;
    const expT: Tg[] = (Array.isArray(b.expect) ? b.expect : []).map(tg).filter(Boolean).slice(0, 200) as Tg[];
    const extT: Tg[] = (Array.isArray(b.extra) ? b.extra : []).map(tg).filter(Boolean).slice(0, 400) as Tg[];
    const expect = expT.map(t => t.name);
    const cid = Number(b.customer_id) || null;
    if (!images.length) throw new Fail('Take at least one photo');
    if (images.length > 12) throw new Fail('At most 12 photos at a time');

    const body = JSON.stringify({
      contents: [{ parts: [{ text: PROMPT(expect) }, ...images.map(d => ({ inline_data: { mime_type: 'image/jpeg', data: d.replace(/^data:image\/\w+;base64,/, '') } }))] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: SCHEMA, thinkingConfig: { thinkingLevel: 'low' } },   // low thinking: full thinking took over a minute
    });
    const t0 = Date.now();
    const call = (model: string) => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k.value }, body, signal: AbortSignal.timeout(Math.max(8000, 110000 - (Date.now() - t0))) });
    const gone = (status: number, m: string) => status === 404 || /no longer available|not found|is not supported|deprecated|retired/i.test(m);
    const busy = (status: number, m: string) => status === 503 || status === 429 || status === 500 || /high demand|overloaded|try again|unavailable|resource has been exhausted/i.test(m);
    // One quick pass: a busy model gets one other model tried, then we hand back {busy:true} and the app retries once.
    let busyCount = 0;
    let candidates = goodModel ? [goodModel, ...PREFERRED.filter(x => x !== goodModel)] : [...PREFERRED];
    let listed = false, out: any = {}, r: Response | null = null, lastMsg = '';
    for (let i = 0; i < candidates.length; i++) {
      try { r = await call(candidates[i]); }
      catch { return json({ busy: true, error: 'Gemini took too long to answer' }); }   // timed out
      out = await r.json().catch(() => ({}));
      if (r.ok) { goodModel = candidates[i]; break; }
      lastMsg = String(out?.error?.message ?? r.status);
      if (r.status === 400 && /API key/i.test(lastMsg)) throw new Fail('Gemini did not accept the key – check it in Settings');
      if (busy(r.status, lastMsg)) { if (++busyCount >= 2 || Date.now() - t0 > 100000) return json({ busy: true, error: lastMsg }); continue; }
      if (!gone(r.status, lastMsg)) throw new Fail(`Gemini said: ${lastMsg}`);
      if (i === candidates.length - 1 && !listed) {
        // ask Google which Flash models this key may use, newest first
        listed = true;
        const lr = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': k.value } });
        const lj = await lr.json().catch(() => ({}));
        const ver = (n: string) => Number((n.match(/gemini-(\d+(?:\.\d+)?)/) ?? [])[1] ?? 0);
        const more = ((lj.models ?? []) as { name: string; supportedGenerationMethods?: string[] }[])
          .filter(x => x.supportedGenerationMethods?.includes('generateContent'))
          .map(x => x.name.replace(/^models\//, ''))
          .filter(n => /^gemini-[\d.]+-flash(-latest)?$/.test(n) && !candidates.includes(n))
          .sort((a, b) => ver(b) - ver(a));
        candidates = [...candidates, ...more];
      }
    }
    if (!r?.ok) { if (busyCount) return json({ busy: true, error: lastMsg }); throw new Fail(`Gemini said: ${lastMsg}`); }
    const text = out?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('') ?? '';
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new Fail('Could not read the labels – try a clearer photo'); }
    const labels = (parsed.labels ?? []).map((l: Record<string, unknown>) => ({
      photo: Number(l.photo) || 0, name: String(l.name ?? '').trim(), match: String(l.match ?? '').trim(), add_item_id: null as number | null, why: '', learnt: false,
      kind: l.kind, crossed_out: !!l.crossed_out,
      packets: l.packets == null ? null : Number(l.packets), kg: l.kg == null ? null : Number(l.kg), total: l.total == null ? null : Number(l.total),
    }));
    const usable = (l: any) => (l.kind === 'subtotal' || l.kind === 'handwritten') && !l.crossed_out;
    labels.forEach((l: any) => { if (l.match && !expect.includes(l.match)) l.match = ''; });

    // 2a) what was learnt before: the label text people already matched by hand
    const { data: mem } = await db.from('ord_label_memory').select('label_norm, label_text, item_id, how, uses, customer_id').order('uses', { ascending: false }).limit(2000);
    const { data: itemRows } = await db.from('ord_items').select('id, name');
    const iname = new Map((itemRows ?? []).map(i => [i.id, i.name]));
    for (const l of labels) {
      if (!usable(l)) continue;
      // used straight away only for an item already ON this order, and this customer's (or a general) match first;
      // anything else – another customer's habit, or adding an item – goes to the thinking step as a hint
      const hits = (mem ?? []).filter(m => m.label_norm === norm(l.name)).sort((a, b) => (b.customer_id === cid ? 1 : 0) - (a.customer_id === cid ? 1 : 0));
      for (const h of hits) {
        const t = expT.find(x => x.item_id === h.item_id && (x.how || '') === (h.how || '')) || expT.find(x => x.item_id === h.item_id);
        if (t) { l.match = t.name; l.add_item_id = null; l.learnt = true; l.why = 'learnt before'; break; }
      }
    }
    // 2b) the rest: think it through (text only)
    const open = labels.map((l: any, i: number) => ({ l, i })).filter(({ l }: any) => usable(l) && !l.match && !l.add_item_id);
    let matchMs = 0;
    if (open.length && goodModel && Date.now() - t0 < 95000) {
      const t1 = Date.now();
      try {
        const { data: nt } = await db.from('ord_settings').select('value').eq('key', 'label_notes').maybeSingle();
        const memLines = (mem ?? []).slice(0, 120).map(m => `${JSON.stringify(m.label_text)} → ${JSON.stringify((iname.get(m.item_id) ?? '?') + (m.how ? ' – ' + m.how : ''))}`);
        const extraNames = extT.filter(x => !expect.includes(x.name)).map(x => x.name);
        const mr = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${goodModel}:generateContent`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k.value }, signal: AbortSignal.timeout(Math.max(8000, 135000 - (Date.now() - t0))),
          body: JSON.stringify({ contents: [{ parts: [{ text: MATCH_PROMPT(open.map(({ l, i }: any) => ({ i, name: l.name })), expect, extraNames, memLines, (nt?.value ?? '').slice(0, 4000)) }] }],
            generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: MATCH_SCHEMA, thinkingConfig: { thinkingLevel: 'medium' } } }) });
        const mj = await mr.json().catch(() => ({}));
        if (mr.ok) {
          const mt = mj?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('') ?? '';
          for (const x of (JSON.parse(mt).matches ?? [])) {
            const l = labels[Number(x.i)]; if (!l || l.match || l.add_item_id) continue;
            const m = String(x.match ?? '').trim(), a = String(x.add_item ?? '').trim();
            if (m && expect.includes(m)) { l.match = m; l.why = String(x.why ?? '').slice(0, 120); }
            else if (a) { const e = extT.find(z => z.name === a); if (e?.item_id) { l.add_item_id = e.item_id; l.why = String(x.why ?? '').slice(0, 120); } }
          }
        }
      } catch { /* matching is a bonus – the figures are still returned */ }
      matchMs = Date.now() - t1;
    }
    return json({ labels, model: goodModel, ms: Date.now() - t0, match_ms: matchMs });
  } catch (e) {
    const msg = e instanceof Fail ? e.message : `Something went wrong: ${(e as Error).message}`;
    return json({ error: msg }, e instanceof Fail ? 400 : 500);
  }
});
