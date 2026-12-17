import { q, supabase } from './supabase';

// A "case": a discrepancy the user is working through. Keyed by a stable ref_key
// so the live Against-Semtek figures can always find the case that belongs to them.

export type Status = 'open' | 'ok' | 'watching' | 'done' | 'reappeared';
export type Amended = 'amount' | 'method' | 'deleted' | 'added';

export type Expect = { what: Amended; detail?: string; line_id?: string; baseline?: Record<string, number> } | null;

export type Case = {
  id: string; ref_key: string; kind: string; subkind: string | null; txn_date: string | null;
  title: string; amount: number | null; status: Status; expect: Expect; note: string | null;
  watch_since: string | null; created_at: string; updated_at: string; created_by: string | null;
  updated_by: string | null; resolved_at: string | null; last_checked_at: string | null;
};

// What the caller knows about a discrepancy before any case exists for it.
export type CaseDesc = {
  ref_key: string; kind: 'day' | 'card' | 'cheque' | 'bacs' | 'semline'; subkind?: string | null;
  txn_date?: string | null; title: string; amount?: number | null;
  line_id?: string;                       // the Semtek line this is tied to, if any
  baseline?: Record<string, number>;      // its figures now, to spot the change later
};

export const BUCKET = 'discrepancy-files';
const BUSY: Status[] = ['ok', 'watching', 'done'];
export const isSorted = (c: Case | undefined | null) => !!c && BUSY.includes(c.status);

// Stable keys. The same discrepancy must always produce the same string.
export const keyDay = (date: string, sub: string) => `day:${sub}:${date}`;
export const keyLine = (semtekLineId: string) => `semline:${semtekLineId}`;
export const keyCard = (cardTxnId: string) => `card:${cardTxnId}`;
export const keyCheque = (chequeId: string) => `cheque:${chequeId}`;
export const keyBacs = (bacsId: string) => `bacs:${bacsId}`;

export const myEmail = async () => (await supabase.auth.getSession()).data.session?.user.email ?? 'someone';

const SEL = 'id,ref_key,kind,subkind,txn_date,title,amount,status,expect,note,watch_since,created_at,updated_at,created_by,updated_by,resolved_at,last_checked_at';

/** Load the cases for a set of ref_keys, as a map. */
export async function loadCases(keys: string[]): Promise<Map<string, Case>> {
  const map = new Map<string, Case>();
  if (!keys.length) return map;
  for (let i = 0; i < keys.length; i += 150) {
    const rows = await q(supabase.from('discrepancies').select(SEL).in('ref_key', keys.slice(i, i + 150))) as Case[];
    for (const r of rows) map.set(r.ref_key, r);
  }
  return map;
}

/** Every case, newest first — for the "To sort out" page. */
export async function loadAllCases(): Promise<Case[]> {
  return await q(supabase.from('discrepancies').select(SEL).order('updated_at', { ascending: false })) as Case[];
}

/** Find the case for a discrepancy, creating it (status "open") the first time it is opened. */
export async function ensureCase(d: CaseDesc): Promise<Case> {
  const got = await q(supabase.from('discrepancies').select(SEL).eq('ref_key', d.ref_key).maybeSingle()) as Case | null;
  if (got) return got;
  const who = await myEmail();
  return await q(supabase.from('discrepancies').insert({
    ref_key: d.ref_key, kind: d.kind, subkind: d.subkind ?? null, txn_date: d.txn_date ?? null,
    title: d.title, amount: d.amount ?? null, status: 'open', created_by: who, updated_by: who,
  }).select(SEL).single()) as Case;
}

export async function updateCase(id: string, patch: Partial<Case>): Promise<Case> {
  const who = await myEmail();
  return await q(supabase.from('discrepancies').update({ ...patch, updated_by: who, updated_at: new Date().toISOString() }).eq('id', id).select(SEL).single()) as Case;
}

// ---- files (Supabase storage, private bucket) --------------------------------
export type CaseFile = { id: string; name: string; path: string; size: number | null; mime: string | null; created_at: string; created_by: string | null };

export async function listFiles(caseId: string): Promise<CaseFile[]> {
  return await q(supabase.from('discrepancy_files').select('id,name,path,size,mime,created_at,created_by').eq('discrepancy_id', caseId).order('created_at')) as CaseFile[];
}

export async function uploadFile(caseId: string, file: File): Promise<void> {
  const safe = file.name.replace(/[^\w.\-]+/g, '_');
  const path = `${caseId}/${Date.now()}_${safe}`;
  const up = await supabase.storage.from(BUCKET).upload(path, file, { upsert: false, contentType: file.type || undefined });
  if (up.error) throw new Error(up.error.message);
  const who = await myEmail();
  await q(supabase.from('discrepancy_files').insert({ discrepancy_id: caseId, path, name: file.name, size: file.size, mime: file.type || null, created_by: who }));
}

export async function removeFile(f: CaseFile): Promise<void> {
  await supabase.storage.from(BUCKET).remove([f.path]);
  await q(supabase.from('discrepancy_files').delete().eq('id', f.id));
}

export async function signedUrl(path: string): Promise<string> {
  const r = await supabase.storage.from(BUCKET).createSignedUrl(path, 3600);
  if (r.error) throw new Error(r.error.message);
  return r.data.signedUrl;
}
