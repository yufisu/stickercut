import { batch } from '@preact/signals';
import { store } from '../store';
import { cutKey } from '../cut-key';
import { arrangePack, applyShifts } from '../../../../src/core/arrange';
import type { Pt } from '../../../../src/core/geometry';
import { commit, mutate } from './edit';
import { scheduleDocSave } from './autosave';
import { dismissToast, toast } from './jobs';

/** Kesimleri fazla yakın sticker'ları olabildiğince az kaydırır; tek geçmiş adımıdır, bildirimden de geri alınır. */
export function arrangeNow(): void {
  const doc = store.doc.value;
  if (!doc) return;
  const cuts = new Map<string, Pt[]>();
  for (const item of doc.items) {
    const c = store.cuts.get(item.id);
    if (c && c.key === cutKey(doc, item)) cuts.set(item.id, c.points);
  }
  const draft = structuredClone(doc), res = arrangePack(draft, cuts);
  if (!res) return;
  batch(() => {
    commit(draft);
    store.initMessages.value = [...store.initMessages.value.filter((m) => m.code !== 'ARRANGED'), res.message];
  });
  scheduleDocSave();
  const most = Math.max(...res.shifts.map((s) => s.mm)), left = res.tight.length ? ` ${res.tight.length} yer hâlâ dar; Kontrol sekmesinde.` : '';
  const id = toast(`Kesimler arasında boşluk kalsın diye ${res.shifts.length} sticker en çok ${most.toFixed(1)} mm kaydırıldı.${left}`, 'info', {
    label: 'Geri al',
    run: () => { dismissToast(id); mutate((d) => applyShifts(d, res.shifts, -1)); },
  }, 12_000);
}
