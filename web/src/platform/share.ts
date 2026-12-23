export async function shareOrDownload(bytes: Uint8Array, name: string, type: string): Promise<void> {
  name = name.normalize('NFD'); // macOS'ta AirDrop, adı NFC olan Türkçe karakterli dosyayı göndermiyor
  const file = new File([bytes as BlobPart], name, { type });
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if ((e as Error).name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
