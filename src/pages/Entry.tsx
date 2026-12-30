import { useState } from 'react';
import { q, supabase } from '../lib/supabase';
import { loadCategories, type Category } from '../lib/data';
import { ENTRY_ACCOUNT_LABEL, MERCHANT_LABEL, fmtDate, money, today } from '../lib/format';
import { PageHead, useLoad, useToast, Loading, ErrorBox, Empty, EditDialog, ReasonDialog, HistoryDialog, AdjustedMark, type FieldDef } from '../components/ui';
import { CashInput, emptyDenoms, denomTotal, denomInts, DENOMS, type Denoms } from '../components/CashInput';
import { VOUCH } from '../lib/denoms';

type EntryRec = { id: string; ref: number; entry_date: string; direction: 'in' | 'out'; account: string; category_id: string; against_pos: boolean; amount: number; reference: string | null; note: string | null; created_at: string; updated_at: string };
const IN_ACCOUNTS = ['cash', 'cheque', 'voucher', 'card', 'bacs'];
const OUT_ACCOUNTS = ['cash', 'cheque', 'voucher', 'card', 'bacs'];

export default function EntryPage() {
  const toast = useToast();
  const cats = useLoad(loadCategories, []);
  const recent = useLoad(() => q(supabase.from('entries').select('*').eq('voided', false).order('entry_date', { ascending: false }).order('ref', { ascending: false }).limit(50)) as Promise<EntryRec[]>, []);
  const blank = { direction: 'in' as 'in' | 'out', entry_date: today(), account: 'cash', merchant: 'stripe_shop', category_id: '', amount: '', reference: '', note: '', bank: '', cheque_no: '', payer: '' };
  const [f, setF] = useState(blank);
  const [denoms, setDenoms] = useState<Denoms>(emptyDenoms());
  const [vd, setVd] = useState<Record<string, string>>({ v5: '', v10: '', v20: '', v50: '' });
  const isCash = f.account === 'cash';
  const isVoucher = f.account === 'voucher';
  const vTotal = VOUCH.reduce((s, [k, , v]) => s + (Number(vd[k]) || 0) * v, 0);
  const vInts = () => Object.fromEntries(VOUCH.map(([k]) => [k, Number(vd[k]) || 0]));
  const amount = isCash ? denomTotal(denoms) : isVoucher ? vTotal : Number(f.amount);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<EntryRec | null>(null); const [voiding, setVoiding] = useState<EntryRec | null>(null); const [hist, setHist] = useState<EntryRec | null>(null);
  const catList = (cats.data ?? []).filter(c => !c.voided && c.direction === f.direction);
  const catName = (id: string) => cats.data?.find(c => c.id === id)?.name ?? '';
  const set = (k: keyof typeof blank, v: unknown) => setF(x => {
    const n = { ...x, [k]: v } as typeof blank;
    if (k === 'direction') { n.category_id = ''; if (v === 'out' && !OUT_ACCOUNTS.includes(n.account)) n.account = 'cash'; }
    return n;
  });

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      if (!f.category_id) throw new Error('Choose a category.');
      if (!(amount > 0)) throw new Error(isCash ? 'Enter how many of each coin and note.' : isVoucher ? 'Enter how many of each voucher.' : 'Enter an amount above £0.');
      // A card-account entry is a transaction inside that card account (fee, refund, or a
      // card payment outside Semtek). It lives with the card takings so the payout nets it off.
      if (f.account === 'card') {
        await q(supabase.from('card_txns').insert({
          merchant: f.merchant, ext_id: `manual:${crypto.randomUUID()}`, txn_date: f.entry_date,
          amount: (f.direction === 'in' ? 1 : -1) * amount, fee: 0,
          category_id: f.category_id, customer: f.reference || null, description: f.note || null,
        }));
        toast('Card entry saved.');
        setF({ ...blank, direction: f.direction, entry_date: f.entry_date, account: 'card', merchant: f.merchant });
        setBusy(false);
        return;
      }
      // A BACS entry goes straight into the BACS ledger (reference + amount).
      if (f.account === 'bacs') {
        await q(supabase.from('bacs_lines').insert({
          txn_date: f.entry_date, amount: (f.direction === 'in' ? 1 : -1) * amount,
          description: [f.reference, f.note].filter(Boolean).join(' · ') || 'Entered by hand', category_id: f.category_id,
        }));
        toast('BACS entry saved.');
        setF({ ...blank, direction: f.direction, entry_date: f.entry_date, account: 'bacs' });
        setBusy(false);
        return;
      }
      const e = await q(supabase.from('entries').insert({
        entry_date: f.entry_date, direction: f.direction, account: f.account, category_id: f.category_id,
        amount, reference: f.reference || null, note: f.note || null,
        ...(isCash ? denomInts(denoms) : {}), ...(isVoucher ? vInts() : {}),
      }).select('id,ref').single()) as { id: string; ref: number };
      if (f.direction === 'in' && f.account === 'cheque') {
        await q(supabase.from('cheques').insert({ received_date: f.entry_date, bank: f.bank || null, cheque_no: f.cheque_no || null, payer: f.payer || f.reference || null, amount, entry_id: e.id, category_id: f.category_id }));
      }
      toast(`Entry #${e.ref} saved.`); setF({ ...blank, direction: f.direction, entry_date: f.entry_date }); setDenoms(emptyDenoms()); setVd({ v5: '', v10: '', v20: '', v50: '' }); recent.reload();
    } catch (x) { setErr(String((x as Error).message)); }
    setBusy(false);
  };

  return (
    <>
      <PageHead title="Add entry" sub="One payment received or one payment made, outside the weekly count." />
      <section className="card form-card">
        <div className="seg" role="radiogroup" aria-label="Direction">
          <button role="radio" aria-checked={f.direction === 'in'} className={f.direction === 'in' ? 'on' : ''} onClick={() => set('direction', 'in')}>Money received</button>
          <button role="radio" aria-checked={f.direction === 'out'} className={f.direction === 'out' ? 'on' : ''} onClick={() => set('direction', 'out')}>Money spent</button>
        </div>
        <div className="grid3">
          <label className="field"><span>Date</span><input id="e-date" type="date" value={f.entry_date} onChange={e => set('entry_date', e.target.value)} /></label>
          <label className="field"><span>Account</span><select id="e-account" value={f.account} onChange={e => set('account', e.target.value)}>
            {(f.direction === 'in' ? IN_ACCOUNTS : OUT_ACCOUNTS).map(a => <option key={a} value={a}>{ENTRY_ACCOUNT_LABEL[a]}</option>)}</select></label>
          {isCash
            ? <div className="field"><span>Amount £</span><div className="calc-amount num">{money(amount)}</div></div>
            : <label className="field"><span>Amount £</span><input id="e-amount" type="number" step="0.01" min="0" value={f.amount} onChange={e => set('amount', e.target.value)} /></label>}
          <label className="field"><span>Category</span>
            {cats.loading ? <select disabled><option>Loading…</option></select> : <select id="e-cat" value={f.category_id} onChange={e => set('category_id', e.target.value)}>
              <option value="">Choose…</option>{catList.map((c: Category) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
          </label>
          <label className="field"><span>Reference</span><input id="e-ref" value={f.reference} onChange={e => set('reference', e.target.value)} placeholder="Customer, supplier, invoice…" /></label>
          <label className="field"><span>Note</span><input id="e-note" value={f.note} onChange={e => set('note', e.target.value)} /></label>
        </div>
        {f.account === 'card' && (
          <label className="field"><span>Which card account</span><select id="e-merchant" value={f.merchant} onChange={e => set('merchant', e.target.value)}>
            {Object.entries(MERCHANT_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        )}
        {isCash && <CashInput idPrefix="e-cash" value={denoms} onChange={setDenoms} />}
        {isVoucher && (
          <div className="row wrap-row" style={{ gap: 12, alignItems: 'flex-end' }}>
            {VOUCH.map(([k, l]) => <label key={k} className="field" style={{ maxWidth: 90 }}><span>{l} (number)</span><input id={`e-${k}`} type="number" min="0" inputMode="numeric" value={vd[k]} onChange={e => setVd({ ...vd, [k]: e.target.value })} /></label>)}
            <div className="field"><span>Total</span><div className="calc-amount num">{money(vTotal)}</div></div>
          </div>
        )}
        {f.account === 'cheque' && (
          <div className="grid3">
            <label className="field"><span>Bank</span><input id="e-bank" value={f.bank} onChange={e => set('bank', e.target.value)} /></label>
            <label className="field"><span>Cheque no.</span><input id="e-chqno" value={f.cheque_no} onChange={e => set('cheque_no', e.target.value)} /></label>
            <label className="field"><span>Name on cheque</span><input id="e-payer" value={f.payer} onChange={e => set('payer', e.target.value)} /></label>
          </div>
        )}
        {err && <ErrorBox error={err} />}
        <div className="row end"><button className="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : f.direction === 'in' ? 'Save money received' : 'Save money spent'}</button></div>
      </section>

      <section className="card">
        <h2>Recent entries</h2>
        {recent.loading ? <Loading /> : recent.error ? <ErrorBox error={recent.error} /> : !recent.data?.length ? <Empty>No entries yet.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>#</th><th>Date</th><th>Category</th><th>Account</th><th>Reference</th><th className="r">In</th><th className="r">Out</th><th>Semtek?</th><th /></tr></thead>
            <tbody>{recent.data.map(e => (
              <tr key={e.id}><td className="muted">{e.ref}</td><td className="nowrap">{fmtDate(e.entry_date)} <AdjustedMark row={e} onClick={() => setHist(e)} /></td><td>{catName(e.category_id)}</td>
                <td>{ENTRY_ACCOUNT_LABEL[e.account]}</td><td className="wrap">{e.reference}{e.note ? <span className="muted"> · {e.note}</span> : null}</td>
                <td className="r num">{e.direction === 'in' ? money(e.amount) : ''}</td><td className="r num">{e.direction === 'out' ? money(e.amount) : ''}</td>
                <td>{e.direction === 'in' ? (e.against_pos ? 'Yes' : 'Separate') : ''}</td>
                <td className="nowrap"><button className="ghost small" onClick={() => setEdit(e)}>Adjust</button><button className="ghost small" onClick={() => setVoiding(e)}>Void</button></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </section>
      {edit && <EditDialog table="entries" row={edit} title={`Adjust entry #${edit.ref}`} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); recent.reload(); }}
        fields={[{ key: 'entry_date', label: 'Date', type: 'date' },
          ...(edit.account === 'cash' ? DENOMS.map(([k, l]) => ({ key: k, label: `${l} (number)`, type: 'int' } as FieldDef)) : []),
          ...(edit.account === 'voucher' ? VOUCH.map(([k, l]) => ({ key: k, label: `${l} voucher (number)`, type: 'int' } as FieldDef)) : []),
          { key: 'amount', label: edit.account === 'cash' || edit.account === 'voucher' ? 'Amount £ (worked out from the counts if they are filled in)' : 'Amount £', type: 'number' },
          { key: 'category_id', label: 'Category', type: 'select', options: (cats.data ?? []).filter(c => c.direction === edit.direction && !c.voided).map(c => [c.id, c.name]) },
          { key: 'reference', label: 'Reference', type: 'text' }, { key: 'note', label: 'Note', type: 'text' }]} />}
      {voiding && <ReasonDialog title={`Void entry #${voiding.ref}`} danger confirm="Void entry" onCancel={() => setVoiding(null)}
        prompt={<>{money(voiding.amount)} {catName(voiding.category_id)} on {fmtDate(voiding.entry_date)} will be removed from every report. It stays in the change history.</>}
        onConfirm={async reason => {
          await q(supabase.from('cheques').update({ voided: true, change_reason: `Entry #${voiding.ref} voided: ${reason}` }).eq('entry_id', voiding.id).eq('voided', false).is('posting_id', null));
          await q(supabase.from('entries').update({ voided: true, change_reason: reason }).eq('id', voiding.id));
          setVoiding(null); recent.reload(); toast('Entry voided.');
        }} />}
      {hist && <HistoryDialog table="entries" id={hist.id} title={`History of entry #${hist.ref}`} onClose={() => setHist(null)} />}
    </>
  );
}

