// Medida y limpieza del texto de un SMS. Lo usan la web (contador) y el servidor (lo que de verdad se envía).
(function (root) {
  const GSM = new Set('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà');
  const DOUBLE = new Set('^{}\\[~]|€');
  const PLAIN = { á: 'a', í: 'i', ó: 'o', ú: 'u', Á: 'A', Í: 'I', Ó: 'O', Ú: 'U' };

  /** Comillas, guiones y puntos suspensivos «de imprenta» a los normales; y, si se pide, á í ó ú sin tilde */
  function clean(text, stripAccents) {
    let t = String(text ?? '').trim().replace(/\r\n/g, '\n').replace(/[“”«»]/g, '"').replace(/[‘’]/g, "'").replace(/[–—]/g, '-').replace(/…/g, '...').replace(/\u00a0/g, ' ');
    if (stripAccents) t = t.replace(/[áíóúÁÍÓÚ]/g, (c) => PLAIN[c]);
    return t;
  }

  /** { length, parts, unicode, max }: 160 caracteres (153 si son varios); con á í ó ú o emojis, 70 (67) */
  function measure(text) {
    let length = 0;
    let unicode = false;
    for (const c of text) {
      if (GSM.has(c)) length += 1;
      else if (DOUBLE.has(c)) length += 2;
      else { unicode = true; break; }
    }
    if (unicode) length = text.length;
    const [one, many] = unicode ? [70, 67] : [160, 153];
    const parts = length <= one ? 1 : Math.ceil(length / many);
    return { length, parts, unicode, max: parts === 1 ? one : parts * many };
  }

  const api = { clean, measure };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.smsText = api;
})(this);
