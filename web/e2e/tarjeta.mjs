/**
 * Corre dentro de la página y devuelve lo que tapa, corta o saca de la tarjeta de coordenadas.
 * Mira cada texto arriba, al medio y abajo: tapado a medias también es tapado.
 */
export function revisarTarjeta() {
  const out = [], at = (e) => e.getBoundingClientRect();
  const card = at(document.querySelector('.barra')), sheet = document.querySelector('.panel .hoja');
  if (sheet && at(sheet).top < card.bottom && at(sheet).left < card.right) out.push(`la hoja tapa ${Math.round(card.bottom - at(sheet).top)} px de la tarjeta`);
  for (const t of document.querySelectorAll('.tostadas div')) if (at(t).top < card.bottom && at(t).left < card.right) out.push(`un mensaje tapa la tarjeta: ${t.textContent}`);
  for (const b of document.querySelectorAll('.operacion-actual button, .lecturas > *, .coordenada > span')) {
    const r = at(b);
    if (!r.width) out.push(`no se ve: ${b.textContent}`);
    if (r.left < card.left - 0.5 || r.right > card.right + 0.5 || r.bottom > card.bottom + 0.5) out.push(`se sale de la tarjeta: ${b.textContent}`);
    for (const y of [r.top + 2, r.top + r.height / 2, r.bottom - 2]) {
      const hit = document.elementFromPoint(r.left + r.width / 2, y);
      if (!(b.contains(hit) || hit?.contains(b) && hit.closest('.barra'))) { out.push(`tapado: ${b.textContent}`); break; }
    }
  }
  const box = at(document.querySelector('.lectura-pos'));
  for (const x of document.querySelectorAll('.coordenada > span')) {
    const g = document.createRange(); g.selectNodeContents(x);
    const w = at(g);
    if (w.left < box.left - 0.5 || w.right > box.right + 0.5) out.push(`no cabe: ${x.textContent}`);
  }
  return out;
}
