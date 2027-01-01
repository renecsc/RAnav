/** Pictogramas de 24×24 en trazo; los de categoría también se usan en el mapa. */
export const P: Record<string, string> = {
  // Categorías de punto
  ultimo_avistamiento: 'M12 4a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM6 20c0-4 2.500-7 6-7s6 3 6 7',
  indicio: 'M10.500 5a5.500 5.500 0 1 1 0 11 5.500 5.500 0 0 1 0-11zM14.500 14.500L20 20',
  hallazgo: 'M12 3l2.700 5.700 6.300.8-4.600 4.300 1.200 6.200L12 17l-5.600 3 1.200-6.200L3 9.500l6.300-.8z',
  peligro: 'M12 4l9 16H3zM12 10v5M12 17.500v.5',
  puesto_mando: 'M6 21V4M6 5h12l-3 4 3 4H6',
  campamento: 'M12 5L3 20h18zM12 12l-4 8M12 12l4 8',
  helipunto: 'M8 6v12M16 6v12M8 12h8',
  agua: 'M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11z',
  refugio: 'M4 11l8-7 8 7M6 10v10h12V10M10 20v-5h4v5',
  vehiculo: 'M4 16v-4l2-5h12l2 5v4zM4 12h16M7 16v3M17 16v3',
  acceso: 'M12 21V4M12 5h6l2.500 2.500L18 10h-6M12 12H6l-2.500 2L6 16h6',
  radio: 'M12 21V11M8 21h8M8.500 11.500a5 5 0 0 1 0-7M15.500 4.500a5 5 0 0 1 0 7M5.500 14a9 9 0 0 1 0-12M18.500 2a9 9 0 0 1 0 12',
  otro: 'M12 21c-4-5-6-8-6-11a6 6 0 0 1 12 0c0 3-2 6-6 11zM12 8.500v3',
  foto: 'M4 8h4l1.500-2.500h5L16 8h4v11H4zM12 10a3.500 3.500 0 1 1 0 7 3.500 3.500 0 0 1 0-7z',
  // Interfaz
  marcar: 'M12 21c-4-5-6-8-6-11a6 6 0 0 1 12 0c0 3-2 6-6 11zM12 7v6M9 10h6',
  busqueda: 'M5 4v16M10 4v16M15 4v16M20 4v16M5 20h5M10 4h5M15 20h5',
  grabar: 'M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10z',
  detener: 'M7 7h10v10H7z',
  aviso: 'M6 16V11a6 6 0 0 1 12 0v5l2 2.500H4zM10 21h4M12 3v2',
  persona: 'M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM4.500 21c0-4.500 3-7.500 7.500-7.500s7.500 3 7.500 7.500',
  salud: 'M9.500 4h5v5.500H20v5h-5.500V20h-5v-5.500H4v-5h5.500z',
  documento: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
  calendario: 'M4 6h16v14H4zM4 10.500h16M8 3.500V8M16 3.500V8M8.500 15.500l2.500 2 4.500-4',
  equipo: 'M9 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM3 20c0-4 2.500-6.500 6-6.500s6 2.500 6 6.500M16 5.300a3 3 0 0 1 0 5.400M17.500 14c2.300.8 3.500 3 3.500 6',
  menu: 'M4 7h16M4 12h16M4 17h16',
  capas: 'M12 4l9 5-9 5-9-5zM3 14l9 5 9-5',
  ubicar: 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM12 2v4M12 18v4M2 12h4M18 12h4',
  cerrar: 'M6 6l12 12M18 6L6 18',
  volver: 'M15 5l-7 7 7 7',
  ruta: 'M6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 18h7a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h7',
  recorrido: 'M4 19c3-1 3-5 6-6s3 2 6 0 2-6 4-8',
  area: 'M5 8l7-4 8 5-2 10-11 1z',
  brujula: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM15.500 8.500l-2 5-5 2 2-5z',
  coordenadas: 'M12 3v18M3 12h18M7 7h.01M17 17h.01M17 7h.01M7 17h.01',
  triangular: 'M5 19L12 5l7 14M5 19h.01M19 19h.01M8.500 12h7',
  escala: 'M3 9h18v6H3zM7 9v3M11 9v3M15 9v3',
  archivo: 'M12 4v11M8 11l4 4 4-4M4 19h16',
  descarga: 'M12 4v10M8 10l4 4 4-4M5 20h14',
  carta: 'M4 6l5-2 6 2 5-2v14l-5 2-6-2-5 2zM9 4v14M15 6v14',
  ajustes: 'M5 7h9M18 7h1M5 17h1M10 17h9M16 5v4M8 15v4',
  casco: 'M4 15a8 8 0 0 1 16 0M2.500 15h19v3h-19zM9.500 7.500V12M14.500 7.500V12',
  caja: 'M4 8l8-4 8 4v9l-8 4-8-4zM4 8l8 4 8-4M12 12v9',
  lista: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  operacion: 'M4 7h6l2 2h8v10H4z',
  ir: 'M12 3l6 17-6-4-6 4z',
  centrar: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M12 11.500v1',
  compartir: 'M12 15V4M8 8l4-4 4 4M5 13v7h14v-7',
  editar: 'M5 19l1-4L16 5l3 3L9 18zM14 7l3 3',
  borrar: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
  invertir: 'M7 4L4 7l3 3M4 7h13M17 14l3 3-3 3M20 17H7',
  mas: 'M12 5v14M5 12h14',
  menos: 'M5 12h14',
  ampliar: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M4 4l6 6M20 4l-6 6M20 20l-6-6M4 20l6-6',
  reducir: 'M10 5v5H5M14 5v5h5M19 14h-5v5M10 19v-5H5M10 10L4 4M14 10l6-6M14 14l6 6M10 14l-6 6',
  deshacer: 'M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3',
  listo: 'M5 12l5 5 9-10',
  medir: 'M4 16L16 4l4 4L8 20zM8 12l2 2M11 9l2 2M14 6l2 2',
  // Clima
  sol: 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2',
  luna: 'M19 14.500A8 8 0 0 1 9.500 5a8 8 0 1 0 9.500 9.500z',
  nube: 'M7 18a4 4 0 0 1-.500-8 5.500 5.500 0 0 1 10.500 1 3.500 3.500 0 0 1 0 7z',
  parcial: 'M8 19a3.500 3.500 0 0 1-.500-7 5 5 0 0 1 9.500 1 3 3 0 0 1 0 6zM12 5.500a3.500 3.500 0 0 1 6 3.500M15.500 1.500v1.500M20.500 3.500l-1 1M22 8.500h-1.500M10.500 3.500l1 1',
  niebla: 'M6 11a5.500 5.500 0 0 1 11-1 3 3 0 0 1 1.500 1M4 14h16M6 17.500h12M9 21h6',
  lluvia: 'M7 14a3.500 3.500 0 0 1-.500-7 5.500 5.500 0 0 1 10.500 1 3 3 0 0 1 0 6zM8 17l-1 3M12.500 17l-1 3M17 17l-1 3',
  nieve: 'M7 14a3.500 3.500 0 0 1-.500-7 5.500 5.500 0 0 1 10.500 1 3 3 0 0 1 0 6zM8 18h.01M12 17.500h.01M16 18h.01M10 21h.01M14 21h.01',
  tormenta: 'M7 14a3.500 3.500 0 0 1-.500-7 5.500 5.500 0 0 1 10.500 1 3 3 0 0 1 0 6M12.500 11.500l-3 5h4l-2.500 5',
  viento: 'M3 9h11a3 3 0 1 0-3-3M3 13h15a3 3 0 1 1-3 3M3 17h7a2 2 0 1 1-2 2',
  reproducir: 'M8 5l11 7-11 7z',
  pausa: 'M8 5v14M16 5v14',
  galeria: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9h.01',
};

export const Icon = ({ n, size = 24 }: { n: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d={P[n] ?? P.otro} />
  </svg>
);

/** Color de fondo de cada categoría en el mapa. */
export const PIN: Record<string, string> = {
  ultimo_avistamiento: '#b3160c', hallazgo: '#b3160c', indicio: '#8a5a00', peligro: '#14211c', foto: '#1b5f94',
};
export const pinSvg = (n: string) => {
  const bg = PIN[n] ?? '#2f5a48';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="68" height="68" viewBox="0 0 34 34"><circle cx="17" cy="17" r="14.500" fill="${bg}" stroke="#fff" stroke-width="2.500"/><g transform="translate(8 8) scale(.75)" fill="none" stroke="#fff" stroke-width="2.300" stroke-linecap="round" stroke-linejoin="round"><path d="${P[n] ?? P.otro}"/></g></svg>`;
};
