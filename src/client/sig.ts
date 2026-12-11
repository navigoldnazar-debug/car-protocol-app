// Finger signature pad on a <canvas>.
export class SigPad {
  dirty = false;
  private drawing = false;
  private ctx: CanvasRenderingContext2D;
  constructor(private c: HTMLCanvasElement, initial?: string | null) {
    this.ctx = c.getContext('2d')!;
    this.resize(initial);
    const pos = (e: PointerEvent) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    c.addEventListener('pointerdown', (e) => {
      this.drawing = true; this.dirty = true; c.setPointerCapture(e.pointerId);
      const [x, y] = pos(e); this.ctx.beginPath(); this.ctx.moveTo(x, y); this.ctx.lineTo(x + 0.1, y + 0.1); this.ctx.stroke();
    });
    c.addEventListener('pointermove', (e) => { if (!this.drawing) return; const [x, y] = pos(e); this.ctx.lineTo(x, y); this.ctx.stroke(); });
    const end = () => { this.drawing = false; };
    c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
  }
  private resize(initial?: string | null) {
    const dpr = window.devicePixelRatio || 1;
    const w = this.c.clientWidth || 600, h = this.c.clientHeight || 160;
    this.c.width = w * dpr; this.c.height = h * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.lineWidth = 2.6; this.ctx.lineCap = 'round'; this.ctx.lineJoin = 'round'; this.ctx.strokeStyle = '#111';
    if (initial) {
      const i = new Image();
      i.onload = () => this.ctx.drawImage(i, 0, 0, w, h);
      i.src = initial; this.dirty = true;
    }
  }
  clear() { this.ctx.clearRect(0, 0, this.c.width, this.c.height); this.dirty = false; }
  data(): string | null { return this.dirty ? this.c.toDataURL('image/png') : null; }
}
