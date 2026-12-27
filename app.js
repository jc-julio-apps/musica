/* Música — el apartado de Música de Calma, en versión web para iPhone.
   Un sitio web no puede ver qué suena en otras apps del iPhone: la canción llega desde la
   cuenta de Spotify (Web API con PKCE, sin secreto). No hay servidor propio. */
'use strict';

const CLIENT_ID = '57033c6b0cde4e82a4d45deea68dd196';
/* Tiene que ser idéntica a la registrada en el panel de Spotify (con la barra final). */
const VUELTA = new URL('./', location.href).href;
const PERMISOS = 'user-read-playback-state user-modify-playback-state';
const CUENTAS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';

/* Cada cuánto se pregunta a Spotify. No publica su límite: mejor preguntar poco, y mover la
   línea de tiempo acá con el reloj del teléfono. */
const CADA_SONANDO = 10000;
const CADA_QUIETO = 20000;

const $ = id => document.getElementById(id);
const espera = ms => new Promise(r => setTimeout(r, ms));

// ---------- Guardado (el dominio se comparte con otras páginas: todo con prefijo) ----------

const guardado = {
  leer(k) { try { return JSON.parse(localStorage.getItem('musica.' + k)); } catch { return null; } },
  poner(k, v) { try { localStorage.setItem('musica.' + k, JSON.stringify(v)); return true; } catch { return false; } },
  quitar(k) { try { localStorage.removeItem('musica.' + k); } catch {} },
};

// ---------- Avisos ----------

let relojNota;
function nota(texto) {
  $('nota').textContent = texto;
  $('nota').hidden = false;
  clearTimeout(relojNota);
  relojNota = setTimeout(() => { $('nota').hidden = true; }, 4500);
}

class Falla extends Error {
  constructor(tipo, mensaje) { super(mensaje); this.tipo = tipo; }
}

// ---------- Cuenta de Spotify (PKCE) ----------

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const azar = n => base64url(crypto.getRandomValues(new Uint8Array(n)));

async function conectar() {
  const verificador = azar(64);
  const estado = azar(16);
  const huella = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verificador)));
  if (!guardado.poner('entrada', { verificador, estado })) {
    nota('Safari no deja guardar datos. Salí del modo privado y probá de nuevo.');
    return;
  }
  location.assign(CUENTAS + '/authorize?' + new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    redirect_uri: VUELTA,
    code_challenge_method: 'S256',
    code_challenge: base64url(huella),
    state: estado,
    scope: PERMISOS,
  }));
}

async function pedirTokens(datos) {
  let r;
  try {
    r = await fetch(CUENTAS + '/api/token', { method: 'POST', body: new URLSearchParams({ client_id: CLIENT_ID, ...datos }) });
  } catch { throw new Falla('red', 'Sin conexión a internet.'); }
  const j = await r.json().catch(() => ({}));
  if (r.ok && j.access_token) return j;
  if (j.error === 'invalid_grant') throw new Falla('sesion', 'La sesión de Spotify venció. Conectala de nuevo.');
  throw new Falla('servidor', `Spotify no responde (${r.status}).`);
}

function guardarTokens(j, renovarAnterior) {
  guardado.poner('tokens', {
    acceso: j.access_token,
    renovar: j.refresh_token || renovarAnterior,
    vence: Date.now() + ((j.expires_in || 3600) - 60) * 1000,
  });
}

/** Cambia el código de Spotify por la sesión. */
async function completar(codigo, estado) {
  const e = guardado.leer('entrada');
  if (!e || e.estado !== estado) throw new Falla('sesion', 'Ese código no es de este intento. Tocá «Conectar Spotify» de nuevo.');
  try {
    guardarTokens(await pedirTokens({
      grant_type: 'authorization_code', code: codigo, redirect_uri: VUELTA, code_verifier: e.verificador,
    }));
  } catch (f) {
    throw f.tipo === 'sesion' ? new Falla('sesion', 'El código venció. Tocá «Conectar Spotify» de nuevo.') : f;
  }
  guardado.quitar('entrada');
}

const conectado = () => guardado.leer('tokens') !== null;

let renovando = null;
/** Token válido; si venció lo renueva una sola vez aunque lo pidan varios a la vez. */
async function token(forzar) {
  const t = guardado.leer('tokens');
  if (!t) throw new Falla('sesion', 'Conectá tu cuenta de Spotify.');
  if (!forzar && Date.now() < t.vence) return t.acceso;
  renovando ??= (async () => {
    try {
      const j = await pedirTokens({ grant_type: 'refresh_token', refresh_token: t.renovar });
      guardarTokens(j, t.renovar);
      return j.access_token;
    } catch (f) {
      if (f.tipo === 'sesion') {
        // Otra ventana pudo haberla renovado primero: ese token nuevo sirve.
        const ahora = guardado.leer('tokens');
        if (ahora && ahora.renovar !== t.renovar) return ahora.acceso;
        cerrarSesion();
      }
      throw f;
    } finally { renovando = null; }
  })();
  return renovando;
}

function cerrarSesion() {
  guardado.quitar('tokens');
  guardado.quitar('entrada');
  cancion = null;
  sinAparato = null;
  version++;
  clearTimeout(reloj);
  limpiarBusqueda();
  pintar();
}

// ---------- Web API ----------

let frenoHasta = 0;

async function api(metodo, ruta, cuerpo) {
  if (Date.now() < frenoHasta) throw new Falla('limite', 'Spotify pide esperar un momento.');
  for (let intento = 0; ; intento++) {
    const acceso = await token(intento > 0);
    let r;
    try {
      r = await fetch(API + ruta, {
        method: metodo,
        headers: { Authorization: 'Bearer ' + acceso, ...(cuerpo && { 'Content-Type': 'application/json' }) },
        body: cuerpo && JSON.stringify(cuerpo),
        cache: 'no-store',
      });
    } catch { throw new Falla('red', 'Sin conexión a internet.'); }
    if (r.status === 401 && intento === 0) continue;
    if (r.status === 401) { cerrarSesion(); throw new Falla('sesion', 'La sesión de Spotify venció. Conectala de nuevo.'); }
    if (r.status === 429) {
      const s = Number(r.headers.get('Retry-After')) || 60;
      frenoHasta = Date.now() + s * 1000;
      throw new Falla('limite', 'Spotify pide esperar un momento.');
    }
    // Los controles contestan vacío o con texto suelto: solo importa el JSON si lo hay.
    const texto = r.status === 204 ? '' : await r.text().catch(() => '');
    let j = null;
    try { j = texto ? JSON.parse(texto) : null; } catch {}
    if (r.ok) return j;
    throw fallaDe(r.status, j?.error);
  }
}

function fallaDe(codigo, error) {
  const m = error?.message || '';
  if (error?.reason === 'NO_ACTIVE_DEVICE' || codigo === 404) return new Falla('aparato', 'Spotify está cerrado.');
  if (codigo === 403) {
    if (/not registered/i.test(m)) return new Falla('permiso', 'Tu cuenta no está en «User Management» del panel de Spotify.');
    if (error?.reason === 'PREMIUM_REQUIRED' || /premium/i.test(m)) return new Falla('permiso', 'Spotify solo deja controlar la música con Premium.');
    if (/scope/i.test(m)) return new Falla('permiso', 'Falta un permiso: desconectá Spotify y conectalo de nuevo.');
    // «Restriction violated»: ya estaba en pausa, no hay anterior, es un anuncio…
    return new Falla('restringido', 'Spotify no deja hacer eso ahora.');
  }
  return new Falla('servidor', `Spotify no responde (${codigo}).`);
}

// ---------- Lo que suena ----------

let cancion = null;      // { id, titulo, artista, album, caratula, dura, va, en, sonando }
let sinAparato = null;   // null, o { uri } cuando hay que abrir Spotify a mano
let version = 0;         // sube con cada toque: descarta respuestas pedidas antes del toque
let reloj;

function leerEstado(j, en) {
  const x = j?.item;
  if (!x) {
    if (j?.is_playing && j.currently_playing_type === 'ad') {
      return { id: 'anuncio', titulo: 'Anuncio', artista: 'Spotify', album: '', caratula: null, dura: 0, va: 0, en, sonando: true };
    }
    return null;
  }
  const episodio = x.type === 'episode';
  const imagenes = (episodio ? x.images : x.album?.images) || [];
  return {
    id: x.uri || x.id || x.name,
    titulo: x.name || 'Sin título',
    artista: episodio ? (x.show?.name || '') : (x.artists || []).map(a => a.name).filter(Boolean).join(', '),
    album: episodio ? '' : (x.album?.name || ''),
    caratula: imagenes[0]?.url || null,
    dura: x.duration_ms || 0,
    va: j.progress_ms || 0,
    en,
    sonando: !!j.is_playing,
  };
}

/** Posición estimada ahora: Spotify solo la manda cada tanto. */
function posicion(c) {
  const p = c.sonando ? c.va + (performance.now() - c.en) : c.va;
  return Math.max(0, c.dura ? Math.min(p, c.dura) : p);
}

function programar(ms) {
  clearTimeout(reloj);
  if (document.hidden || !conectado()) return;
  let pausa = ms;
  if (pausa === undefined) {
    pausa = cancion?.sonando ? CADA_SONANDO : CADA_QUIETO;
    // Justo al terminar la canción, para que la siguiente aparezca enseguida.
    if (cancion?.sonando && cancion.dura) pausa = Math.min(pausa, cancion.dura - posicion(cancion) + 900);
  }
  reloj = setTimeout(refrescar, Math.max(pausa, frenoHasta - Date.now(), 400));
}

async function refrescar() {
  clearTimeout(reloj);
  if (!conectado()) return;
  const v = version;
  const salida = performance.now();
  try {
    const j = await api('GET', '/me/player?additional_types=track,episode');
    if (v !== version) return;
    cancion = leerEstado(j, (salida + performance.now()) / 2);
    if (cancion?.sonando) sinAparato = null;
    pintar();
  } catch (f) {
    if (!(f instanceof Falla)) throw f;
    // Cerrar la sesión sube «version»: este aviso va antes de comparar.
    if (f.tipo === 'sesion') nota(f.message);
    if (v !== version) return;
    // Los tropiezos de red del sondeo no se anuncian: se reintenta solo.
    if (f.tipo === 'permiso') nota(f.message);
  }
  if (v === version) programar();
}

/** Hace algo en Spotify: lo muestra de una vez y después confirma con el estado real. */
async function mandar(accion, alInstante) {
  const v = ++version;
  clearTimeout(reloj);
  if (alInstante) { alInstante(); pintar(); }
  try {
    await accion();
    if (v !== version) return;
    sinAparato = null;
    pintar();
    await espera(500);
  } catch (f) {
    if (!(f instanceof Falla)) throw f;
    if (f.tipo === 'sesion') nota(f.message);
    if (v !== version) return;
    if (f.tipo === 'aparato') { sinAparato ??= { uri: null }; pintar(); }
    else nota(f.message);
  }
  if (v === version) refrescar();
}

/** Dónde tocar si Spotify no está sonando: el aparato activo o el teléfono, nunca otro (la PC). */
async function aparato(uri) {
  const j = await api('GET', '/me/player/devices');
  const libres = (j?.devices || []).filter(d => d.id && !d.is_restricted);
  const d = libres.find(x => x.is_active) || libres.find(x => /iphone/i.test(x.name)) || libres.find(x => x.type === 'Smartphone');
  if (!d) {
    sinAparato = { uri: uri || null };
    throw new Falla('aparato', 'Spotify está cerrado.');
  }
  return d.id;
}

async function reproducir(cuerpo, uri) {
  const id = encodeURIComponent(await aparato(uri));
  await api('PUT', '/me/player/play?device_id=' + id, cuerpo);
}

function playPausa() {
  const c = cancion;
  if (c?.sonando) {
    mandar(() => api('PUT', '/me/player/pause'), () => { c.va = posicion(c); c.sonando = false; });
  } else {
    mandar(() => reproducir(), c && (() => { c.en = performance.now(); c.sonando = true; }));
  }
}

function irA(ms) {
  const c = cancion;
  if (!c?.dura) return;
  const destino = Math.round(Math.min(Math.max(ms, 0), c.dura));
  mandar(() => api('PUT', '/me/player/seek?position_ms=' + destino), () => { c.va = destino; c.en = performance.now(); });
}

/** Toca una canción buscada dentro de su disco, para que después siga sonando algo. */
function tocarPista(p) {
  mandar(async () => {
    try {
      await reproducir(p.disco ? { context_uri: p.disco, offset: { uri: p.uri } } : { uris: [p.uri] }, p.uri);
    } catch (f) {
      if (!p.disco || (f.tipo !== 'restringido' && f.tipo !== 'servidor')) throw f;
      await reproducir({ uris: [p.uri] }, p.uri);
    }
  }, () => {
    cancion = { id: p.uri, titulo: p.nombre, artista: p.artistas, album: p.album, caratula: p.caratula, dura: p.dura, va: 0, en: performance.now(), sonando: true };
    scrollTo(0, 0);
  });
}

function abrirSpotify() {
  const uri = sinAparato?.uri;
  location.href = uri && /^spotify:(track|episode):[A-Za-z0-9]+$/.test(uri) ? uri : 'spotify:';
}

// ---------- Búsqueda ----------

let turnoBusqueda = 0;

function estadoBusqueda(texto, suave) {
  $('estado-buscar').textContent = texto || '';
  $('estado-buscar').hidden = !texto;
  $('estado-buscar').classList.toggle('suave', !!suave);
}

function limpiarBusqueda() {
  turnoBusqueda++;
  $('resultados').replaceChildren();
  $('c-buscar').value = '';
  estadoBusqueda('');
}

async function buscar(texto) {
  const turno = ++turnoBusqueda;
  $('resultados').replaceChildren();
  if (!texto) return estadoBusqueda('');
  estadoBusqueda('Buscando…', true);
  try {
    const j = await api('GET', '/search?' + new URLSearchParams({ q: texto, type: 'track', limit: '10' }));
    if (turno !== turnoBusqueda) return;
    const pistas = (j?.tracks?.items || []).filter(t => t?.uri).map(t => ({
      uri: t.uri,
      nombre: t.name || 'Sin título',
      artistas: (t.artists || []).map(a => a.name).filter(Boolean).join(', '),
      album: t.album?.name || '',
      disco: t.album?.uri || null,
      caratula: t.album?.images?.[0]?.url || null,
      dura: t.duration_ms || 0,
    }));
    estadoBusqueda(pistas.length ? '' : 'Sin resultados.', true);
    $('resultados').replaceChildren(...pistas.map(filaPista));
  } catch (f) {
    if (!(f instanceof Falla)) throw f;
    if (turno === turnoBusqueda) estadoBusqueda(f.message);
  }
}

function filaPista(p) {
  const fila = document.createElement('button');
  fila.type = 'button';
  fila.className = 'pista';
  const caja = document.createElement('span');
  const nombre = document.createElement('b');
  const detalle = document.createElement('i');
  nombre.textContent = p.nombre;
  detalle.textContent = [p.artistas, p.album].filter(Boolean).join(' · ');
  caja.append(nombre, detalle);
  fila.append(caja);
  if (p.dura) {
    const dura = document.createElement('u');
    dura.textContent = tiempo(p.dura);
    fila.append(dura);
  }
  fila.addEventListener('click', () => tocarPista(p));
  return fila;
}

// ---------- Pantalla ----------

/** 3:07 o 1:02:45. */
function tiempo(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const dos = n => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${dos(m)}:${dos(s % 60)}` : `${m}:${dos(s % 60)}`;
}

let arrastre = null;   // fracción de 0 a 1 mientras el dedo mueve la línea

function pintarTiempo() {
  const c = cancion;
  if (!c?.dura) return;
  const va = arrastre === null ? posicion(c) : arrastre * c.dura;
  $('linea').style.setProperty('--f', (va / c.dura).toFixed(4));
  $('linea').setAttribute('aria-valuemax', Math.round(c.dura / 1000));
  $('linea').setAttribute('aria-valuenow', Math.round(va / 1000));
  $('linea').setAttribute('aria-valuetext', `${tiempo(va)} de ${tiempo(c.dura)}`);
  $('t-va').textContent = tiempo(va);
  $('t-dura').textContent = tiempo(c.dura);
}

function pintar() {
  const c = cancion;
  const si = conectado();
  const conCaratula = guardado.leer('caratula') === true;

  $('titulo').textContent = c ? c.titulo : 'Nada sonando';
  $('artista').textContent = c ? c.artista : si ? 'Play retoma lo último de Spotify' : '';
  $('album').textContent = c ? c.album : '';

  const url = conCaratula && c?.caratula || '';
  if ($('caratula').dataset.url !== url) {
    $('caratula').dataset.url = url;
    if (url) $('caratula').src = url; else $('caratula').removeAttribute('src');
  }
  $('caratula').hidden = !url;

  $('tiempo').hidden = !c?.dura;
  $('controles').hidden = !si;
  $('controles').classList.toggle('solo', !c);
  $('u-play').setAttribute('href', c?.sonando ? '#i-pausa' : '#i-play');
  $('b-play').setAttribute('aria-label', c?.sonando ? 'Pausa' : 'Reproducir');
  $('sin-aparato').hidden = !(si && sinAparato);
  pintarTiempo();

  $('v-conectar').hidden = si;
  $('f-codigo').hidden = !guardado.leer('entrada');
  $('v-buscar').hidden = !si;
  $('texto-cuenta').textContent = si ? 'Conectada · mantené presionado para desconectar' : 'Sin conectar';
  $('a-caratula').setAttribute('aria-checked', conCaratula);
  $('texto-caratula').textContent = conCaratula ? 'En blanco y negro' : 'Sin carátula';
}

/** Grano de papel de Calma (nivel «Suave»): mosaico de 512 px sin costuras, 1:1 con la pantalla. */
function grano() {
  const L = 512, alfa = 0.07;
  let semilla = 7;
  const azar1 = () => { // mulberry32: siempre el mismo papel
    semilla = (semilla + 0x6D2B79F5) | 0;
    let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
  };
  const suave = t => t * t * (3 - 2 * t);
  const out = new Float32Array(L * L);
  for (let i = 0; i < out.length; i++) out[i] = azar1() * 0.5;
  for (const [celda, peso] of [[3, .22], [9, .18], [32, .14], [128, .10]]) {
    const n = Math.floor(L / celda);
    const g = Float32Array.from({ length: n * n }, azar1);
    for (let y = 0; y < L; y++) {
      const y0 = Math.floor(y / celda), ty = suave(y / celda - y0);
      const a0 = (y0 % n) * n, a1 = ((y0 + 1) % n) * n;
      for (let x = 0; x < L; x++) {
        const x0 = Math.floor(x / celda), tx = suave(x / celda - x0);
        const b0 = x0 % n, b1 = (x0 + 1) % n;
        const arriba = g[a0 + b0] + (g[a0 + b1] - g[a0 + b0]) * tx;
        const abajo = g[a1 + b0] + (g[a1 + b1] - g[a1 + b0]) * tx;
        out[y * L + x] += (arriba + (abajo - arriba) * ty) * peso;
      }
    }
  }
  const lienzo = document.createElement('canvas');
  lienzo.width = lienzo.height = L;
  const ctx = lienzo.getContext('2d');
  const img = ctx.createImageData(L, L);
  for (let i = 0; i < out.length; i++) {
    const v = out[i], a = Math.min(1, Math.abs(v)) * alfa * 255;
    if (v >= 0) img.data.fill(255, i * 4, i * 4 + 3);
    img.data[i * 4 + 3] = v < 0 ? a : a * 2 / 3;
  }
  ctx.putImageData(img, 0, 0);
  lienzo.toBlob(b => {
    if (!b) return;
    const lado = L / (window.devicePixelRatio || 1);
    document.documentElement.style.backgroundImage = `url(${URL.createObjectURL(b)})`;
    document.documentElement.style.backgroundSize = `${lado}px ${lado}px`;
  });
}

// ---------- Toques ----------

$('b-play').addEventListener('click', playPausa);
$('b-siguiente').addEventListener('click', () => mandar(() => api('POST', '/me/player/next')));
$('b-anterior').addEventListener('click', () => {
  // Como cualquier reproductor: pasados 3 s, «anterior» regresa al inicio de la canción.
  if (cancion?.dura && posicion(cancion) > 3000) irA(0);
  else mandar(() => api('POST', '/me/player/previous'));
});
$('b-abrir').addEventListener('click', abrirSpotify);
$('b-conectar').addEventListener('click', conectar);

const linea = $('linea');
const fraccion = e => {
  const r = linea.getBoundingClientRect();
  return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
};
const soltar = () => { arrastre = null; linea.classList.remove('arrastrando'); pintarTiempo(); };
linea.addEventListener('pointerdown', e => {
  if (!cancion?.dura || (e.pointerType === 'mouse' && e.button)) return;
  linea.setPointerCapture(e.pointerId);
  arrastre = fraccion(e);
  linea.classList.add('arrastrando');
  pintarTiempo();
});
linea.addEventListener('pointermove', e => { if (arrastre !== null) { arrastre = fraccion(e); pintarTiempo(); } });
linea.addEventListener('pointerup', e => {
  if (arrastre === null) return;
  const destino = fraccion(e) * (cancion?.dura || 0);
  soltar();
  irA(destino);
});
linea.addEventListener('pointercancel', soltar);
linea.addEventListener('keydown', e => {
  const paso = { ArrowRight: 5000, ArrowUp: 5000, ArrowLeft: -5000, ArrowDown: -5000 }[e.key];
  if (paso && cancion) { e.preventDefault(); irA(posicion(cancion) + paso); }
});

$('f-buscar').addEventListener('submit', e => {
  e.preventDefault();
  $('c-buscar').blur();
  buscar($('c-buscar').value.trim());
});

$('f-codigo').addEventListener('submit', async e => {
  e.preventDefault();
  const [codigo, estado] = $('c-codigo').value.trim().split('|');
  if (!codigo || !estado) return nota('Ese código está incompleto. Copialo de nuevo desde Safari.');
  await entrar(codigo, estado);
  $('c-codigo').value = '';
});

$('a-caratula').addEventListener('click', () => {
  guardado.poner('caratula', guardado.leer('caratula') !== true);
  pintar();
});

$('a-instalar').addEventListener('click', () => nota('Tocá el botón Compartir de Safari y elegí «Agregar a inicio».'));

// Cuenta: un toque explica (o conecta), mantener presionado desconecta.
let relojCuenta, yaDesconecto = false;
const cuenta = $('a-cuenta');
cuenta.addEventListener('pointerdown', () => {
  yaDesconecto = false;
  clearTimeout(relojCuenta);
  if (conectado()) relojCuenta = setTimeout(() => { yaDesconecto = true; cerrarSesion(); nota('Spotify desconectado.'); }, 700);
});
for (const t of ['pointerup', 'pointercancel', 'pointerleave']) cuenta.addEventListener(t, () => clearTimeout(relojCuenta));
cuenta.addEventListener('contextmenu', e => e.preventDefault());
cuenta.addEventListener('click', () => {
  if (yaDesconecto) { yaDesconecto = false; return; }
  if (conectado()) nota('Mantené presionado para desconectar Spotify.');
  else conectar();
});

// ---------- Arranque ----------

async function entrar(codigo, estado) {
  try {
    await completar(codigo, estado);
    pintar();
    await refrescar();
  } catch (f) {
    if (!(f instanceof Falla)) throw f;
    nota(f.message);
    pintar();
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(reloj);
  else refrescar();
});
addEventListener('pageshow', e => { if (e.persisted) { pintar(); refrescar(); } });
addEventListener('online', () => refrescar());
setInterval(() => { if (!document.hidden && cancion?.sonando) pintarTiempo(); }, 500);

function arrancar() {
  grano();
  const comoApp = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  $('a-instalar').hidden = comoApp || !/iPhone|iPad|iPod/.test(navigator.userAgent);
  if (!$('a-instalar').hidden) {
    $('texto-conectar').textContent = 'Primero ponela en tu inicio: botón Compartir de Safari → «Agregar a inicio». Abrila desde ahí y conectá tu cuenta de Spotify.';
  }

  const p = new URLSearchParams(location.search);
  const codigo = p.get('code'), estado = p.get('state'), error = p.get('error');
  // El código no se queda en la dirección ni en el historial.
  if (codigo || error) history.replaceState(null, '', VUELTA);

  if (codigo && guardado.leer('entrada')?.estado !== estado) {
    $('v-app').hidden = true;
    $('v-codigo').hidden = false;
    $('b-copiar').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(`${codigo}|${estado}`);
        nota('Copiado. Ahora abrí Música desde tu inicio.');
      } catch { nota('No se pudo copiar. Probá de nuevo.'); }
    });
    return;
  }
  pintar();
  if (error) nota(error === 'access_denied' ? 'Cancelaste la conexión con Spotify.' : 'Spotify dijo: ' + error);
  if (codigo) entrar(codigo, estado);
  else refrescar();
}
arrancar();

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
