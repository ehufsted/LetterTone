// A minimal PDF writer: objects, streams (Flate-compressed when a deflate
// function is given), cross-reference table, trailer. Just enough for filled
// vector outlines, form XObjects, and the base-14 fonts used without
// embedding (labels and the invisible text layer).

const enc = new TextEncoder();

export const PT_PER_MM = 72 / 25.4;

/** A number for a content stream: at most `dp` decimals, no exponent. */
export function fmt(v, dp = 3) {
  const p = 10 ** dp;
  const r = Math.round(v * p) / p;
  return Object.is(r, -0) ? '0' : String(r);
}

/** A PDF literal string, ASCII only, with ( ) \ escaped. */
export function pdfString(s) {
  return '(' + String(s).replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, (c) => '\\' + c) + ')';
}

export class PdfDoc {
  constructor() { this.objs = []; }

  /** Reserve an object number. */
  ref() { this.objs.push(null); return this.objs.length; }

  /** Set object `n` to a dictionary (or any value) given as text. */
  set(n, text) { this.objs[n - 1] = { text }; return n; }

  /** Set object `n` to a stream with dictionary entries `dict` (text, without << >>). */
  setStream(n, dict, data) { this.objs[n - 1] = { dict, data: typeof data === 'string' ? enc.encode(data) : data }; return n; }

  add(text) { return this.set(this.ref(), text); }
  addStream(dict, data) { return this.setStream(this.ref(), dict, data); }

  /**
   * @param root     object number of the catalog
   * @param deflate  async (Uint8Array) => Uint8Array in zlib format, or null
   * @returns {Promise<Uint8Array>}
   */
  async bytes(root, deflate = null, info = null) {
    const parts = [];
    let pos = 0;
    const push = (b) => { const u = typeof b === 'string' ? enc.encode(b) : b; parts.push(u); pos += u.length; };
    push('%PDF-1.6\n%\xe2\xe3\xcf\xd3\n');
    const offsets = [];
    let infoRef = null;
    if (info) infoRef = this.add(info);
    for (let i = 0; i < this.objs.length; i++) {
      const o = this.objs[i];
      if (!o) throw new Error(`PDF object ${i + 1} was reserved but never set`);
      offsets.push(pos);
      push(`${i + 1} 0 obj\n`);
      if (o.data) {
        let data = o.data, filter = '';
        if (deflate && data.length > 64) { data = await deflate(data); filter = ' /Filter /FlateDecode'; }
        push(`<< ${o.dict}${filter} /Length ${data.length} >>\nstream\n`);
        push(data);
        push('\nendstream\nendobj\n');
      } else {
        push(o.text + '\nendobj\n');
      }
    }
    const xref = pos;
    let x = `xref\n0 ${this.objs.length + 1}\n0000000000 65535 f \n`;
    for (const off of offsets) x += String(off).padStart(10, '0') + ' 00000 n \n';
    push(x);
    push(`trailer\n<< /Size ${this.objs.length + 1} /Root ${root} 0 R${infoRef ? ` /Info ${infoRef} 0 R` : ''} >>\nstartxref\n${xref}\n%%EOF\n`);
    const out = new Uint8Array(pos);
    let p = 0;
    for (const u of parts) { out.set(u, p); p += u.length; }
    return out;
  }
}

/** zlib deflate via the browser's CompressionStream, or null where it is missing. */
export function browserDeflate() {
  if (typeof CompressionStream === 'undefined') return null;
  return async (bytes) => {
    const cs = new CompressionStream('deflate');
    const stream = new Blob([bytes]).stream().pipeThrough(cs);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  };
}
