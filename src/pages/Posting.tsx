import { useEffect, useState } from 'react';
import { q, rpc, supabase } from '../lib/supabase';
import { loadSettings } from '../lib/data';
import { fmtDate, money, r2, today } from '../lib/format';
import { VOUCH } from '../lib/denoms';
import { PageHead, Tabs, useLoad, useToast, Loading, ErrorBox, Empty, ReasonDialog } from '../components/ui';

export type ChequeRec = { id: string; received_date: string; bank: string | null; cheque_no: string | null; payer: string | null; amount: number; posting_id: string | null; banking_id: string | null; status: string; bounced: boolean; against_pos: boolean; created_at: string; updated_at: string };
type Lot = { id: string; received_date: string; amount: number; count_id: string | null; entry_id: string | null; posting_id: string | null; v5: number; v10: number; v20: number; v50: number };
const vnum = (r: Lot, k: string) => Number((r as unknown as Record<string, number>)[k]) || 0;
const vcount = (r: Lot) => VOUCH.reduce((s, [k]) => s + vnum(r, k), 0);
type PostingRec = { id: string; ref: number; posting_date: string; kind: 'cheque' | 'voucher'; fee_fixed: number; fee_pct: number; banking_id: string | null; note: string | null };

export default function PostingPage() {
  const [tab, setTab] = useState<'new' | 'list'>('new');
  return (
    <>
      <PageHead title="Posting" sub="Cheques taken to the bank and vouchers sent to the voucher company. They stay “posted” until you record them as banked." />
      <Tabs value={tab} onChange={setTab} items={[['new', 'New posting'], ['list', 'Postings']]} />
      <p className="small muted">Cheques and vouchers one by one, with where each one is now, are on the Records page.</p>
      {tab === 'new' ? <NewPosting onDone={() => setTab('list')} /> : <PostingList />}
    </>
  );
}

function NewPosting({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [kind, setKind] = useState<'cheque' | 'voucher'>('cheque');
  const settings = useLoad(loadSettings, []);
  const items = useLoad(async () => kind === 'cheque'
    ? (q(supabase.from('cheques').select('*').eq('voided', false).eq('status', 'office').order('received_date')) as Promise<ChequeRec[]>)
    : (q(supabase.from('voucher_lots').select('*').eq('voided', false).is('posting_id', null).order('received_date')) as Promise<Lot[]>), [kind]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [date, setDate] = useState(today()); const [feeFixed, setFeeFixed] = useState('0'); const [feePct, setFeePct] = useState('0'); const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setSel(new Set()); setFeeFixed('0'); setFeePct(kind === 'voucher' ? String(settings.data?.voucher_fee_pct ?? 1) : '0'); }, [kind, settings.data]);
  const rows = (items.data ?? []) as (ChequeRec | Lot)[];
  const gross = r2(rows.filter(r => sel.has(r.id)).reduce((s, r) => s + Number(r.amount), 0));
  const fee = r2((Number(feeFixed) || 0) + gross * (Number(feePct) || 0) / 100);
  const toggle = (id: string) => setSel(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const ref = await rpc<number>('create_posting', { p_kind: kind, p_date: date, p_fee_fixed: Number(feeFixed) || 0, p_fee_pct: Number(feePct) || 0, p_note: note || null, p_items: [...sel] });
      toast(`Posting #${ref} saved: ${sel.size} item${sel.size > 1 ? 's' : ''}, ${money(gross)}.`); onDone();
    } catch (e) { setErr(String((e as Error).message)); }
    setBusy(false);
  };

  return (
    <section className="card">
      <div className="seg" role="radiogroup" aria-label="What are you posting">
        <button role="radio" aria-checked={kind === 'cheque'} className={kind === 'cheque' ? 'on' : ''} onClick={() => setKind('cheque')}>Cheques</button>
        <button role="radio" aria-checked={kind === 'voucher'} className={kind === 'voucher' ? 'on' : ''} onClick={() => setKind('voucher')}>Vouchers</button>
      </div>
      {items.loading ? <Loading /> : items.error ? <ErrorBox error={items.error} /> : !rows.length ? <Empty>Nothing waiting to be posted. Every {kind} received has already been posted.</Empty> : kind === 'cheque' ? (
        <div className="table-wrap"><table>
          <thead><tr><th><input type="checkbox" aria-label="Select all" checked={sel.size === rows.length} onChange={e => setSel(e.target.checked ? new Set(rows.map(r => r.id)) : new Set())} /></th>
            <th>Received</th><th>Name</th><th>Bank</th><th>Cheque no.</th><th className="r">Amount</th></tr></thead>
          <tbody>{(rows as ChequeRec[]).map(r => (
            <tr key={r.id} className="click" onClick={() => toggle(r.id)}>
              <td><input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} onClick={e => e.stopPropagation()} aria-label="Select" /></td>
              <td className="nowrap">{fmtDate(r.received_date)}</td><td>{r.payer}</td><td>{r.bank}</td><td>{r.cheque_no}</td>
              <td className="r num">{money(r.amount)}</td>
            </tr>))}</tbody>
        </table></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th><input type="checkbox" aria-label="Select all" checked={sel.size === rows.length} onChange={e => setSel(e.target.checked ? new Set(rows.map(r => r.id)) : new Set())} /></th>
            <th>Received</th><th>From</th>{VOUCH.map(([k, l]) => <th key={k} className="r">{l}</th>)}<th className="r">Vouchers</th><th className="r">Amount</th></tr></thead>
          <tbody>{(rows as Lot[]).map(r => (
            <tr key={r.id} className="click" onClick={() => toggle(r.id)}>
              <td><input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} onClick={e => e.stopPropagation()} aria-label="Select" /></td>
              <td className="nowrap">{fmtDate(r.received_date)}</td><td>{r.count_id ? 'Weekly count' : 'Entry'}</td>
              {VOUCH.map(([k]) => <td key={k} className="r num">{vnum(r, k) || ''}</td>)}
              <td className="r num">{vcount(r) || ''}</td><td className="r num">{money(r.amount)}</td>
            </tr>))}</tbody>
          <tfoot><tr><td /><td /><td className="r muted">Selected</td>
            {VOUCH.map(([k]) => <td key={k} className="r num"><strong>{(rows as Lot[]).filter(r => sel.has(r.id)).reduce((s, r) => s + vnum(r, k), 0) || ''}</strong></td>)}
            <td className="r num"><strong>{(rows as Lot[]).filter(r => sel.has(r.id)).reduce((s, r) => s + vcount(r), 0) || ''}</strong></td>
            <td className="r num"><strong>{money(gross)}</strong></td></tr></tfoot>
        </table></div>
      )}
      <div className="grid4">
        <label className="field"><span>Posted on</span><input id="p-date" type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        <label className="field"><span>Fixed fee £</span><input id="p-fee-fixed" type="number" step="0.01" min="0" value={feeFixed} onChange={e => setFeeFixed(e.target.value)} /></label>
        <label className="field"><span>Fee %</span><input id="p-fee-pct" type="number" step="0.01" min="0" value={feePct} onChange={e => setFeePct(e.target.value)} /></label>
        <label className="field"><span>Note</span><input id="p-note" value={note} onChange={e => setNote(e.target.value)} /></label>
      </div>
      <div className="totals">
        <div><span>Selected</span><strong>{sel.size} · {money(gross)}</strong></div>
        <div><span>Fees</span><strong>{money(fee)}</strong></div>
        <div><span>Expected in the bank</span><strong>{money(gross - fee)}</strong></div>
      </div>
      {err && <ErrorBox error={err} />}
      <div className="row end"><button className="primary" disabled={busy || !sel.size} onClick={save}>{busy ? 'Saving…' : 'Save posting'}</button></div>
    </section>
  );
}

function PostingList() {
  const toast = useToast();
  const data = useLoad(async () => {
    const [p, c, v] = await Promise.all([
      q(supabase.from('postings').select('*, bankings(ref,banking_date)').eq('voided', false).order('posting_date', { ascending: false }).limit(60)),
      q(supabase.from('cheques').select('posting_id,amount,banking_id,bankings(ref)').eq('voided', false).not('posting_id', 'is', null).is('bounce_of', null)),
      q(supabase.from('voucher_lots').select('posting_id,amount').eq('voided', false).not('posting_id', 'is', null)),
    ]) as [PostingRec[], { posting_id: string; amount: number; banking_id: string | null }[], { posting_id: string; amount: number }[]];
    return p.map(x => {
      const items = x.kind === 'cheque' ? c.filter(i => i.posting_id === x.id) : v.filter(i => i.posting_id === x.id);
      const gross = r2(items.reduce((s, i) => s + Number(i.amount), 0));
      const fee = r2(Number(x.fee_fixed) + gross * Number(x.fee_pct) / 100);
      const refs = x.kind === 'cheque' ? [...new Set((c as unknown as { posting_id: string; bankings: { ref: number } | null }[]).filter(i => i.posting_id === x.id && i.bankings).map(i => i.bankings!.ref))] : ((x as unknown as { bankings: { ref: number } | null }).bankings ? [(x as unknown as { bankings: { ref: number } }).bankings.ref] : []);
      const banked = x.kind === 'cheque' ? (c.filter(i => i.posting_id === x.id && i.banking_id).length) : (x.banking_id ? items.length : 0);
      return { ...x, n: items.length, gross, fee, banked, refs };
    });
  }, []);
  const [voiding, setVoiding] = useState<PostingRec | null>(null);
  if (data.loading) return <Loading />; if (data.error) return <ErrorBox error={data.error} />;
  if (!data.data?.length) return <Empty>No postings yet.</Empty>;
  return (
    <section className="card flush"><div className="table-wrap"><table>
      <thead><tr><th>#</th><th>Posted</th><th>What</th><th className="r">Items</th><th className="r">Amount</th><th className="r">Fees</th><th className="r">Expected</th><th>Banked</th><th /></tr></thead>
      <tbody>{data.data.map(p => (
        <tr key={p.id}><td className="muted">{p.ref}</td><td className="nowrap">{fmtDate(p.posting_date)}</td><td>{p.kind === 'cheque' ? 'Cheques' : 'Vouchers'}{p.note ? <span className="muted small"> · {p.note}</span> : null}</td>
          <td className="r num">{p.n}</td><td className="r num">{money(p.gross)}</td><td className="r num">{money(p.fee, { blankZero: true })}</td><td className="r num">{money(p.gross - p.fee)}</td>
          <td>{p.banked === 0 ? <span className="chip pending">waiting</span> : p.banked < p.n ? <span className="chip pending">{p.banked} of {p.n}</span> : <span className="chip ok">banked</span>}
            {p.refs.length > 0 && <span className="small muted"> in banking #{p.refs.join(', #')}</span>}</td>
          <td>{p.banked === 0 ? <button className="ghost small" onClick={() => setVoiding(p)}>Void</button> : <span className="small muted" title="Void the banking first on the Banking page">void banking first</span>}</td></tr>
      ))}</tbody>
    </table></div>
    {voiding && <ReasonDialog title={`Void posting #${voiding.ref}`} danger confirm="Void posting" onCancel={() => setVoiding(null)}
      prompt="Everything in this posting goes back to the office, ready to post again."
      onConfirm={async reason => { await rpc('void_posting', { p_id: voiding.id, p_reason: reason }); setVoiding(null); data.reload(); toast('Posting voided.'); }} />}
    </section>
  );
}
