import { batch } from '@preact/signals';
import { store } from '../store';
import { cutKey } from '../cut-key';
import { arrangePack } from '../../../../src/core/arrange';
import type { Pt } from '../../../../src/core/geometry';
import type { Pack } from '../../../../src/core/project';
import { commit, mutate } from './edit';
import { scheduleDocSave } from './autosave';
import { dismissToast, toast } from './jobs';

/** Kesimleri fazla yakın sticker'ları olabildiğince az kaydırır; tek geçmiş adımıdır, bildirimden de geri alınır. Kaydıracak bir şey yoksa false. */
export function arrangeNow(): boolean {
  const doc = store.doc.value;
  if (!doc) return false;
  const cuts = new Map<string, Pt[]>();
  for (const item of doc.items) {
    const c = store.cuts.get(item.id);
    if (c && c.key === cutKey(doc, item)) cuts.set(item.id, c.points);
  }
  const draft = structuredClone(doc), earlier = store.initMessages.value.find((m) => m.code === 'ARRANGED')?.moved;
  const res = arrangePack(draft, cuts, { earlier });
  if (!res) return false;
  batch(() => {
    commit(draft);
    store.initMessages.value = [...store.initMessages.value.filter((m) => m.code !== 'ARRANGED'), res.message];
  });
  scheduleDocSave();
  const most = Math.max(...res.shifts.map((s) => s.mm)), left = res.tight.length ? ` ${res.tight.length} yer hâlâ dar; Kontrol sekmesinde.` : '';
  const id = toast(`Kesimler arasında boşluk kalsın diye ${res.shifts.length} sticker en çok ${most.toFixed(1)} mm kaydırıldı.${left}`, 'info', {
    label: 'Geri al',
    run: () => {
      dismissToast(id);
      // Bildirim dururken ⌘Z yapılmış, sticker oynatılmış ya da başka proje açılmış olabilir: yalnız kaydırıldığı yerde duran döner.
      mutate((d) => {
        let back = 0;
        for (const { id: moved } of res.shifts) {
          const at = (p: Pack) => p.items.find((i) => i.id === moved), now = at(d), was = at(doc), put = at(draft);
          if (now && was && put && now.x === put.x && now.y === put.y) { now.x = was.x; now.y = was.y; back++; }
        }
        if (!back) return false;
      });
    },
  }, 12_000);
  return true;
}
