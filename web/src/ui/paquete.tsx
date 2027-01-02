/** Compartir una operación completa y juntar las que llegan de otros equipos, sin red. */
import { useEffect, useState } from 'preact/hooks';
import * as db from '../db';
import { assigns, cordadas, mine, ownerName, roleName, session, signature } from '../equipo';
import { CAN_SHARE, download, saveName, shareFile, slug } from '../files';
import { Icon } from '../icons';
import { fit, pointsOf } from '../map';
import { adopt, contents, join, MIME, pack, plan, read, type Identity, type Options, type Package, type Plan } from '../paquete';
import { ents, msg, num, operation, operations, panel, setting, settings, toast, when } from '../state';
import { fetchBlob, schedule } from '../sync';
import { Select, Sheet, Text, Toggle } from './bits';

const size = (b: number) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : `${num(b / 1e6, b < 1e7 ? 1 : 0)} MB`);
const many = (n: number, one: string, more: string) => `${num(n)} ${n === 1 ? one : more}`;

async function build(o: { photos: boolean; cordada?: string; identity?: Identity }): Promise<File> {
  const r = await pack(o, fetchBlob);
  if (r.missing) toast(`${many(r.missing, 'foto no está', 'fotos no están')} en este equipo y no se incluyeron`, 'error');
  const who = o.identity?.me.code || (o.cordada ? cordadas.value.find((c) => c.id === o.cordada)?.code : session.value?.id && session.value.code) || '';
  return new File([r.blob], saveName([slug(operation.value?.data.name ?? 'acceso'), slug(who)].filter(Boolean).join('-'), 'ranav'), { type: MIME });
}

export function ShareOperation() {
  const [photos, setPhotos] = useState(true);
  const [cordada, setCordada] = useState('');
  const [busy, setBusy] = useState(false);
  const [weight, setWeight] = useState<[number, number]>([0, 0]);
  const list = contents({ photos, cordada });
  const images = list.filter((e) => !e.deleted && (e.data.kind === 'photo' || e.data.kind === 'overlay')).map((e) => e.id);
  const key = images.join();
  useEffect(() => {
    let live = true;
    void Promise.all(images.map((i) => db.getBlob(i))).then((b) => { if (live) setWeight([images.length, b.reduce((n, x) => n + (x?.blob.size ?? 0), 0)]); });
    return () => { live = false; };
  }, [key]);
  const nameless = !session.value && !settings.value.name.trim();
  const go = async (share: boolean) => {
    setBusy(true);
    try {
      const f = await build({ photos, cordada });
      if (share) await shareFile(f); else await download(f);
    } catch (e) { toast(msg(e), 'error'); }
    setBusy(false);
  };
  return <>
    <h3>Operación completa</h3>
    <p class="nota">Todo lo registrado, para juntarlo en otro teléfono o en el computador del puesto. Sirve sin señal: por Bluetooth, Quick Share, AirDrop o cable. Juntar dos veces el mismo archivo no duplica nada.</p>
    {assigns.value && <Select label="Para quién" value={cordada} options={[['', 'Mando y jefaturas: todo'], ...cordadas.value.map((c) => [c.id, `${c.code} · ${c.name}: solo lo suyo`] as const)]} onChange={setCordada} />}
    {weight[0] > 0 && <Toggle label="Con las fotos" hint={`${many(weight[0], 'imagen', 'imágenes')}, ${size(weight[1])}`} value={photos} onChange={setPhotos} />}
    {!session.value && <Text label="Tu nombre" hint="Para saber quién registró cada cosa" value={settings.value.name} onChange={(name) => setting({ name: name.trim() })} />}
    <div class="botones">
      {CAN_SHARE && <button type="button" class="acento" disabled={busy || nameless} onClick={() => void go(true)}><Icon n="compartir" />{busy ? 'Preparando…' : 'Compartir operación'}</button>}
      <button type="button" class={CAN_SHARE ? '' : 'acento'} disabled={busy || nameless} onClick={() => void go(false)}><Icon n="descarga" />Guardar archivo</button>
    </div>
    <p class="nota">El archivo no va cifrado: entrégalo solo a gente del equipo.</p>
  </>;
}

/** Teléfono listo para trabajar sin haber tenido nunca señal: identidad, clave y operación en un archivo. */
export function PreparePhone({ identity }: { identity: Identity }) {
  const [busy, setBusy] = useState(false);
  const go = async (share: boolean) => {
    setBusy(true);
    try { const f = await build({ photos: false, identity }); if (share) await shareFile(f); else await download(f); } catch (e) { toast(msg(e), 'error'); }
    setBusy(false);
  };
  return <>
    <h3>Si no tendrá señal</h3>
    <p class="nota">Pásale este archivo por cable o Bluetooth. Al abrirlo en RAnav, su teléfono queda con su nombre, su rol y {operation.value ? `«${operation.value.data.name}»` : 'su cordada'}. Lleva su clave: es solo para esa persona.</p>
    <div class="botones">
      <button type="button" disabled={busy} onClick={() => void go(false)}><Icon n="descarga" />Guardar archivo de acceso</button>
      {CAN_SHARE && <button type="button" disabled={busy} onClick={() => void go(true)}><Icon n="compartir" />Compartir acceso</button>}
    </div>
  </>;
}

type Item = { name: string; p?: Package; error?: string };

export function Receive({ files }: { files: File[] }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [opts, setOpts] = useState<Options[]>(files.map(() => ({})));
  const [plans, setPlans] = useState<(Plan | null)[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string[] | null>(null);
  useEffect(() => {
    void Promise.all(files.map(async (f): Promise<Item> => {
      try { return { name: f.name, p: await read(f) }; } catch (e) { return { name: f.name, error: msg(e) }; }
    })).then(setItems);
  }, []);
  useEffect(() => {
    if (!items || done) return;
    let live = true;
    void Promise.all(items.map((i, k) => (i.p ? plan(i.p, opts[k]) : null))).then((x) => { if (live) setPlans(x); });
    return () => { live = false; };
  }, [items, opts, session.value, done]);

  const set = (k: number, o: Options) => setOpts(opts.map((x, i) => (i === k ? { ...x, ...o } : x)));
  const go = async () => {
    setBusy(true);
    const out: string[] = [];
    const seen: Plan[] = [];
    for (const [k, i] of items!.entries()) if (i.p) try {
      const r = await plan(i.p, opts[k]); // lo anterior pudo cambiar lo que falta
      const { photos, broken } = await join(i.p, r);
      seen.push(r);
      out.push(`${i.name}: ${[many(r.added, 'elemento nuevo', 'elementos nuevos'), r.updated && many(r.updated, 'actualizado', 'actualizados'), photos && many(photos, 'foto', 'fotos')].filter(Boolean).join(', ')}.${broken ? ` ${many(broken, 'foto llegó dañada', 'fotos llegaron dañadas')}: pídelas otra vez.` : ''}`);
    } catch (e) { out.push(`${i.name}: ${msg(e)}`); }
    schedule(200);
    // Ya está guardado: que el mapa no alcance a encuadrarlo no puede dejar la hoja en «Juntando…».
    setBusy(false);
    setDone(out);
    fit(seen.flatMap((r) => r.list).filter((e) => !e.deleted).flatMap((e) => pointsOf(e.data)));
  };

  if (!items) return <Sheet title="Juntar operación"><p class="nota">Revisando {files.length === 1 ? files[0].name : `${files.length} archivos`}…</p></Sheet>;
  if (done) return (
    <Sheet title="Operación junta">
      <ul class="junta">{done.map((t) => <li key={t}>{t}</li>)}</ul>
      <button type="button" class="principal" onClick={() => { panel.value = null; }}>Ver en el mapa</button>
      <button type="button" onClick={() => { panel.value = { t: 'list' }; }}>Ver la lista</button>
    </Sheet>
  );
  const usable = items.some((i) => i.p);
  const wait = items.some((i) => i.p?.m.persona && !isMe(i.p.m.persona));
  return (
    <Sheet title="Juntar operación" back={{ t: 'io' }}>
      {items.map((i, k) => {
        if (!i.p) return <section key={k}><h3>{i.name}</h3><p class="error" role="alert">{i.error}</p></section>;
        const { m, invalid } = i.p;
        const r = plans[k];
        const here = !!m.op && ents.value.has(m.op);
        return (
          <section key={k}>
            <h3>{m.nombre || i.name}</h3>
            <p class="nota">{[m.de && `De ${m.de}`, when(m.creado)].filter(Boolean).join(' · ')}</p>
            {m.persona && <Adopt i={m.persona} />}
            {!here && m.op && operations.value.length > 0 && <Select label="Juntar en" value={opts[k].into ?? ''} onChange={(into) => set(k, { into })}
              options={[['', `«${m.nombre}», como operación aparte`], ...operations.value.map((o) => [o.id, `«${o.data.name}», si es la misma búsqueda`] as const)]} />}
            {!!r?.loose && assigns.value && <Select label={`${many(r.loose, 'elemento no trae', 'elementos no traen')} cordada. ¿De quién ${r.loose === 1 ? 'es' : 'son'}?`} value={opts[k].owner ?? mine() ?? ''} onChange={(owner) => set(k, { owner })}
              options={['', ...cordadas.value.map((c) => c.id), '*'].map((c) => [c, ownerName(c)] as const)} />}
            {r && !(m.persona && !isMe(m.persona)) && <dl class="datos">
              <div><dt>Nuevos</dt><dd>{num(r.added)}</dd></div>
              <div><dt>Actualizados</dt><dd>{num(r.updated)}</dd></div>
              <div><dt>Ya los tenías</dt><dd>{num(r.same)}</dd></div>
              <div><dt>Fotos nuevas</dt><dd>{num(r.photos.length)}</dd></div>
            </dl>}
            {!!r?.hidden && <p class="nota">{many(r.hidden, 'elemento es', 'elementos son')} de otras cordadas y tu rol no permite verlos: no se guardan.</p>}
            {!!r?.both.length && <p class="nota">Cambiaron en ambos equipos: {r.both.slice(0, 5).join(', ')}{r.both.length > 5 ? ` y ${r.both.length - 5} más` : ''}. Queda lo más reciente; la otra versión se guarda en el historial del servidor.</p>}
            {invalid > 0 && <p class="error">{many(invalid, 'elemento no se entiende y se omite', 'elementos no se entienden y se omiten')}: puede venir de una versión más nueva.</p>}
          </section>
        );
      })}
      {usable && <button type="button" class="principal" disabled={busy || wait || !plans.length} onClick={() => void go()}>{busy ? 'Juntando…' : 'Juntar'}</button>}
    </Sheet>
  );
}

const isMe = (i: Identity) => !!session.value && session.value.id === i.me.id && session.value.sign === i.me.sign;
function Adopt({ i }: { i: Identity }) {
  const old = session.value;
  if (isMe(i)) return <p class="estado">Este teléfono ya está a nombre de <b>{signature(i.me)}</b>.</p>;
  return <>
    <p>Prepara este teléfono para <b>{signature(i.me)}</b>, {roleName(i.me.role)}.{old ? ` Ahora está a nombre de ${signature(old) || 'administración'}.` : ''}</p>
    <button type="button" class="acento" onClick={() => { try { adopt(i); toast(`Teléfono a nombre de ${signature(i.me)}`); } catch (e) { toast(msg(e), 'error'); } }}>Usar a nombre de {i.me.name}</button>
  </>;
}
