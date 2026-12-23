# stickercut

Tam tasarım, stickersız arka plan ve tek tek şeffaf sticker PNG'lerinden, Illustrator kalitesinde (tamamen kübik Bézier, G1 sürekli) kesim çizgileri olan iki sayfalı PDF üretir. İlk sayfa baskı, ikinci sayfa kesim içindir. Her şey tarayıcıda (ya da CLI'da) çalışır; dosyalar cihazdan çıkmaz.

**Canlı uygulama:** https://yufisu.github.io/stickercut/

## Web atölyesi

`npm ci && npm run dev` ile yerel arayüzü aç (`http://localhost:5173`). iPad Safari ve Mac tarayıcısında çalışır.

1. **Kurulum:** En kısa yol: yalnızca sticker dolu sayfayı bırak (**tek sayfa modu**, aşağıya bak). Daha kesin sonuç için sticker'sız arka planı ve tek tek sticker PNG'lerini de ekle. PNG'leri bırak ya da *Dosyalar'dan seç* (iPad'de *Fotoğraflar'dan* seçersen dosya adları `IMG_…` olur; rolleri kartlardan düzelt). Aynı boyutlu iki opak PNG tam tasarım ve arka plan olarak otomatik tanınır. Sayfa ölçüsü tasarım PNG'sinin dpi bilgisinden gelir (1378×1929 px, 350 dpi → 100×140 mm); dpi tam milimetre vermiyorsa genişlik 80 mm kalır, elle yaz. Kesim stili varsayılan olarak **Beyaz kenar 1 mm**'dir (**Yapışık** ve **0.5 mm pay** da var). **Yerleştir**'e dokun: sticker'ların yeri bulunur, kesimler çizilir, birbirine 2 mm'den yakın kesimler en çok 1.5 mm kaydırılarak aralanır (bildirimden ya da ⌘Z ile geri alınır). İlk kez deniyorsan *Örnek pack'i dene*.
2. **Editör:** Sol araç çubuğu (seç, gez, sticker ekle, bölge, ölçü), mm cetvelli tuval, altta katman listesi, sağda sekmeli denetçi (*Sticker · Sayfa · Kesim · Kontrol*), altta durum çubuğu. Sürükle-taşı, köşeden ölçekle, üst tutamaçla döndür; Shift ile çoklu seçim, ok tuşlarıyla 0.1 mm it, hizalama/dağıtma düğmeleri. Hizalama kılavuzlarına yapışır (Alt kapatır). Görünüm: *Düzenle · Kesim sayfası · Baskı önizleme*. iPad'de denetçi alt sayfa, katmanlar soldan kayan panel; iki parmakla yakınlaştır.
3. **Kesim ayarları:** Ofset (mm, işaretli), otomatik girinti köprüleme (kapatınca elle sıkılık), yumuşatma, sadeleştirme toleransı, köşe koruma, dışbükey köşe yuvarlama, dikdörtgen köşe yarıçapı (varsayılan 0: sivri), parça köprüleme, alfa eşiği. Her ayar sticker başına da ezilebilir.
4. **Kontrol:** Kesim ve nokta sayısı, *Boşlukları aç* düğmesi (dar yer varsa), belirsiz yerleşimler, eşleşmeyen bölgeler (tuvalde numaralı işaret; *Bu bölgeye yerleştir* ya da *Yok say*), kullanılmayan PNG'ler, kesimler arası en az boşluk, sayfa kenarı, çakışma ve çizime girme uyarıları. Elle hazırlanmış bir Illustrator PDF'ini **referans** olarak yükleyip çizgileri üst üste ve ölçülerle karşılaştırabilirsin.
5. **Dışa aktarma:** PDF (Baskı/Kesim OCG katmanlı, isteğe bağlı spot renk `CutContour` ve taşma payı), yalnızca kesim PDF'i, SVG (mm), kesim silüetine göre kırpılmış sticker PNG'leri (.zip), baskıcı paketi (.zip + Türkçe README) ve proje .zip'i. Proje bu tarayıcıda otomatik kaydedilir; `?` ile kısayol listesi.

**PNG'si olmayan çizimler:** Tasarımda olup sticker PNG'si verilmeyen her çizim, tasarımın kendisinden kesilen bir *bölge öğesi* olur. Yalnızca tam tasarım + arka plan ile de çalışır.

**PDF girdisi (web):** PNG yerine PDF ya da PDF uyumlu kaydedilmiş Illustrator `.ai` dosyası da bırakılabilir. Her çizimli sayfa 500 dpi PNG'ye çevrilir (8 MP üstü tabakalarda çözünürlük düşer); zemini olmayan sayfa şeffaf kalır. Yalnızca kesim çizgisi olan sayfalar (ör. `kahve pack.pdf`'in 2. sayfası, `… kesim.pdf`) ve boş sayfalar atlanır. Tam tasarım PDF'ten geldiyse sayfa genişliği PDF'in ölçüsünden alınır. Editörde *Yeni dosya* ile eklenen sticker PDF'i fiziksel ölçüsüyle yerleşir. pdf.js yalnızca PDF bırakılınca yüklenir. CLI PDF okumaz; orada PNG kullan.

**Tek sayfa modu:** Yalnızca sticker sayfası yüklenirse arka plan sayfanın kendisinden çıkarılır. Baskın düz renk ya da şeffaf alanlar arka plan sayılır, ondan ayrışan her ada bir şekil olur. Sticker'sız arka plan, şekillerin yeri çevre rengiyle doldurularak üretilir; böylece baskı sayfası yüklenen sayfanın birebir aynısı kalır, küçük süsler ve yazılar yerinde durur. Sayfa kenarına dayanan alanlar (başlık bandı, çerçeve, köşe süsü) kesilmez. Başlık ve yazılar da şekil sayılabilir; kesilmesin istediklerini katman listesinde makasla "sadece baskı" yap (silme: silinen şekil baskıdan da kalkar). Arka plan desenli, ızgaralı ya da resimliyse şekiller ayrılamaz; uygulama bunu söyler ve sticker'sız arka planı istemeyi önerir.

## CLI

Node 22 veya üstü gerekir.

```sh
npm ci
node bin/stickercut.mjs init "<pack klasörü>" --page 80x140          # pack.json + önizleme (--page yoksa ölçü tasarımın dpi'ından; tek sayfa varsa <pack>.arkaplan.png üretir)
node bin/stickercut.mjs build "<pack klasörü>/pack.json"              # 2 sayfalı PDF
node bin/stickercut.mjs doctor "<pack.json>" --strict                 # kalite raporu, hata varsa 1 döner
node bin/stickercut.mjs compare "<pack.json>" "<illustrator.pdf>"      # referansla ölçülü karşılaştırma
```

`build` bayrakları: `--offset mm`, `--white-border`, `--stroke pt`, `--closing mm`, `--corner-radius mm`, `--smooth mm`, `--simplify mm`, `--svg`, `--print-svg`, `--png-dir klasör --dpi 300`, `--package`, `--cut-only`, `--spot [--spot-name CutContour]`, `--no-layers`, `--bleed mm`. `init --no-regions` bölge öğelerini, `--no-arrange` otomatik aralamayı kapatır; `--style snug|margin|white` kesim stilini, `--min-gap mm` istenen boşluğu seçer. `--closing` verilince otomatik köprüleme susar. Tüm komutlar `--json` ile makine okunur çıktı verir. Kalite istatistikleri için `npm run cut:stats -- pack.json`; gerçek pack'lerde yerleşim, nokta sayısı ve süre ölçümü için `STICKERS_DIR=… npm run bench -- [pack adı]`.

Klasörde birden çok pack varsa `init` için `--design`, `--background` ve `-o` kullan. Agent akışı [AGENTS.md](AGENTS.md) içinde; tasarım kararları [spec](docs/superpowers/specs/2026-09-28-stickercut-design.md) ve v2 planında.

## Kalite notları

- **Yer bulma:** her sticker, tasarımla piksel farkı en aza inecek biçimde konum, ölçek ve açıda alt piksel oturtulur; önce fark adalarının biçiminden, bulunamazsa tarayarak. Tasarımda olmayan PNG yerleştirilmez, arka plan görseline çizilmiş kopya da kesilir.
- **En az nokta:** çok noktalı yol kesim makinesini yavaşlatıp kâğıdı deliyor. Kesim, alt piksel konturdan 0.2 mm sapma ve en az 0.5 mm yarıçap sınırıyla en az sayıda G1 kübiğe indirilir (dinamik programlama → ortak iyileştirme → nokta silme); fincan 5, karmaşık figür ~12 nokta. Girintilerin ne kadar köprüleneceğini araç nokta sayısıyla eklenen beyaz alanı tartarak seçer. 20 noktayı aşan kesim uyarılır.
- Beyaz zemin kesimin 0.3 mm dışına taşar; sticker görselleri PDF'e kırpılıp en çok 600 dpi gömülür.
- **Yapışık** stilde çizgi çizimin alfa kenarını izler ve ölçümlerde çizime en fazla ~0.1 mm girer. Elle hazırlanmış Illustrator referansları ±1 mm salınır; `compare` bu farkı ölçer.
- Düz kenarlı dikdörtgen ve kareler (şeffaflığı olmayan fotoğraf/washi PNG'leri, sayfadaki kartlar; döndürülmüş olsa da) 4 köşe noktası ve düz kenarla, sivri köşeli kesilir; kenarı elle çizilmiş dalgalı kart da kesim payı yettiği sürece dört köşedir (dikse dikdörtgen, değilse yamuk). Köşe yuvarlamak istersen Kesim sekmesinde *Dikdörtgen köşe yarıçapı*'nı aç. Yuvarlak köşeli çizilmiş kartlar dikdörtgene zorlanmaz, köşesini izler.

## Geliştirme

`npm test` (vitest), `npm run typecheck`, `npm run build:web`, `npm run test:e2e` (Playwright, Chromium + iPad WebKit; `npx playwright install chromium webkit`). Gerçek pack testi: `STICKERS_DIR=~/Desktop/stickers npx vitest run tests/real-pack.test.ts`. Web, Preact + signals; `src/core` saf TypeScript olup web worker ve CLI tarafından paylaşılır.

## Yayınlama

Kaynak kod `main`, yayımlanan statik dosyalar `gh-pages` dalındadır. `npm run publish:pages` tür denetimi, testler ve build'den sonra `dist/` çıktısını Pages dalına gönderir.
