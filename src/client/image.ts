// Compress a camera photo on the phone before upload: a full image and a small thumbnail.
function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('image'));
    img.src = URL.createObjectURL(file);
  });
}

function toJpeg(img: HTMLImageElement, max: number, quality: number): Promise<Blob> {
  const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * s);
  c.height = Math.round(img.naturalHeight * s);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('toBlob'))), 'image/jpeg', quality));
}

export async function compress(file: Blob): Promise<{ full: Blob; thumb: Blob }> {
  const img = await loadImage(file);
  try {
    const full = await toJpeg(img, 1600, 0.72);
    const thumb = await toJpeg(img, 360, 0.6);
    return { full, thumb };
  } finally {
    URL.revokeObjectURL(img.src);
  }
}
