import { useState } from 'react';
import { PageHead, useLoad, useToast, Loading, ErrorBox, Empty } from '../components/ui';
import { rpc } from '../lib/supabase';
import { fmtShort, money } from '../lib/format';
import { loadAllCases, type Case, type CaseDesc, type Status } from '../lib/discrepancies';
import { useSortOut } from '../components/SortOut';

const STATUS_LABEL: Record<Status, string> = { open: 'To sort out', ok: 'OK', watching: 'Watching', done: 'Sorted', reappeared: 'Came back' };
const STATUS_CLASS: Record<Status, string> = { open: 'short', ok: 'ok', watching: 'pending', done: 'ok', reappeared: 'over' };

const descFromCase = (c: Case): CaseDesc => ({
  ref_key: c.ref_key, kind: c.kind as CaseDesc['kind'], subkind: c.subkind, txn_date: c.txn_date,
  title: c.title, amount: c.amount, line_id: c.expect?.line_id, baseline: c.expect?.baseline,
});

export default function SortOutPage() {
  const toast = useToast();
  const list = useLoad(loadAllCases, []);
  const sort = useSortOut(() => list.reload());
  const [busy, setBusy] = useState(false);

  const groups: [string, Status[]][] = [['Needs you', ['open', 'reappeared']], ['Watching Semtek', ['watching']], ['Sorted', ['ok', 'done']]];
  const data = list.data ?? [];

  // The span of dates the cases in view cover — used for a one-click Semtek re-import.
  const dates = data.map(c => c.txn_date).filter((d): d is string => !!d).sort();
  const from = dates[0], to = dates[dates.length - 1];
  const reimport = async () => {
    if (!from || !to) { toast('No dated items to re-import.'); return; }
    setBusy(true);
    try { await rpc('semtek_reimport', { p_from: from, p_to: to }); toast(`Re-importing Semtek for ${fmtShort(from)}–${fmtShort(to)}. Give it a minute, then Refresh.`); }
    catch (e) { toast(String((e as Error).message), 'err'); }
    finally { setBusy(false); }
  };

  return (
    <>
      <PageHead title="To sort out" sub="Every Semtek discrepancy you’re working through. Tick off the ones that are fine, note what you did, attach a receipt, or tell the app you’ve amended it in Semtek and it’ll check on the next sync.">
        <button className="ghost" onClick={reimport} disabled={busy || !from}>{busy ? 'Starting…' : 'Re-import from Semtek'}</button>
        <button className="ghost" onClick={() => list.reload()} disabled={list.loading}>Refresh</button>
      </PageHead>
      {list.loading ? <Loading /> : list.error ? <ErrorBox error={list.error} /> : !data.length ? <Empty>Nothing here yet. Open the Against Semtek page and use “Sort out” on any difference.</Empty> : (
        <div className="stack">
          {groups.map(([label, statuses]) => {
            const rows = data.filter(c => statuses.includes(c.status));
            if (!rows.length) return null;
            return (
              <section key={label} className="card">
                <h2>{label} <span className="chip short">{rows.length}</span></h2>
                <div className="table-wrap"><table>
                  <thead><tr><th>Date</th><th>What</th><th className="r">Amount</th><th>Status</th><th>Note</th><th /></tr></thead>
                  <tbody>{rows.map(c => (
                    <tr key={c.id}>
                      <td className="nowrap">{c.txn_date ? fmtShort(c.txn_date) : '–'}</td>
                      <td className="wrap">{c.title}</td>
                      <td className="r num">{c.amount === null ? '' : money(Number(c.amount))}</td>
                      <td><span className={`chip ${STATUS_CLASS[c.status]}`}>{STATUS_LABEL[c.status]}</span></td>
                      <td className="small muted wrap">{(c.note ?? '').split('\n')[0]}</td>
                      <td><button className="ghost small" onClick={() => sort.open(descFromCase(c))}>Open</button></td>
                    </tr>
                  ))}</tbody>
                </table></div>
              </section>
            );
          })}
        </div>
      )}
      {sort.dialog}
    </>
  );
}
