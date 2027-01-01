/** Ingreso, integrantes, cordadas y permisos. */
import { useEffect, useState } from 'preact/hooks';
import {
  cordadaName, cordadas, inCordada, invitationText, invited, readInvitation, roleName, ROLES, roster, session, type Me, type Person, type Role, type Scope,
} from '../equipo';
import { escritorio, localKey } from '../escritorio';
import { nativo } from '../nativo';
import { SOLO } from '../site';
import { enGrupo, msg, operation, panel, setting, settings, toast } from '../state';
import { login, logout, refreshRoster, renewKey, saveCordada, savePerson, saveRoles, serverOrigin, syncText } from '../sync';
import { PreparePhone } from './paquete';
import { copy, Field, Row, Select, Sheet, Toggle } from './bits';

const offline = (e: unknown) => (navigator.onLine ? msg(e) : 'Necesitas señal para llegar al servidor');
/** Escribe la dirección como se dicta: sin https:// ni barra final. */
function origin(text: string): string {
  const t = text.trim();
  const u = new URL(/^https?:\/\//.test(t) ? t : `https://${t}`);
  if (u.protocol !== 'https:' && !/^(localhost|127\.|\[::1\])/.test(u.hostname)) throw new Error('El servidor debe usar https://');
  return u.origin;
}

export function Login() {
  const from = invited.value;
  const [name, setName] = useState(from?.code ?? settings.value.name);
  const [key, setKey] = useState(from?.key ?? '');
  const [server, setServer] = useState(from?.server ?? '');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { invited.value = null; }, []);
  // La invitación completa se puede pegar en cualquier casilla.
  const typed = (set: (v: string) => void) => (e: { currentTarget: { value: string } }) => {
    const i = readInvitation(e.currentTarget.value);
    if (!i) { set(e.currentTarget.value); return; }
    setName(i.code); setKey(i.key); setServer(i.server);
  };
  const go = async (e: Event, local = false) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      if (local) await login(name.trim() || 'Puesto de mando', await localKey());
      else await login(name, key, SOLO ? origin(server) : '');
      panel.value = enGrupo.value ? { t: 'profile' } : operation.value ? null : { t: 'ops' };
    } catch (x) {
      setErr(!navigator.onLine ? 'No hay señal para llegar al servidor' : x instanceof TypeError ? 'No se pudo llegar a ese servidor: revisa la dirección' : msg(x));
    }
    setBusy(false);
  };
  return (
    <Sheet title="Ingresar al equipo">
      {escritorio && <>
        <p class="nota">Este es el computador del servidor. Para crear la operación y a las personas, entra como administración: el sistema pedirá permiso.</p>
        <button type="button" class="acento" disabled={busy} onClick={(e) => void go(e, true)}>Administrar desde este computador</button>
        <h3>O con código y clave</h3>
      </>}
      <form onSubmit={go}>
        {SOLO && <>
          <p class="nota">Pega aquí la invitación que te enviaron, o completa los datos.</p>
          <label class="campo"><span>Servidor o invitación</span><input value={server} inputMode="url" autocapitalize="off" autocomplete="off" spellcheck={false} placeholder="ranav.ejemplo.cl" onInput={typed(setServer)} /></label>
        </>}
        <label class="campo"><span>Tu código o nombre</span><input value={name} autocomplete="username" maxLength={400} placeholder="C1-R2" onInput={typed(setName)} /></label>
        <label class="campo"><span>Tu clave</span><input type="password" value={key} autocomplete="current-password" onInput={typed(setKey)} /></label>
        {err && <p class="error" role="alert">{err}</p>}
        <button class="principal" disabled={busy || !name.trim() || !key || (SOLO && !server.trim())}>{busy ? 'Ingresando…' : 'Ingresar'}</button>
      </form>
      <button type="button" onClick={() => { setting({ local: true }); panel.value = operation.value ? null : { t: 'ops' }; }}>Trabajar solo en este teléfono</button>
      <p class="nota">Sin ingresar puedes registrar todo; se enviará cuando ingreses.{SOLO ? '' : ' Los mapas sí requieren ingresar al menos una vez.'}</p>
    </Sheet>
  );
}

const CAN: Record<Scope, string> = { todo: 'todo', cordada: 'solo lo de tu cordada', nada: 'nada' };
const access = (m: Me) => (m.read === m.write ? `Lees y escribes ${CAN[m.read]}.` : `Lees ${CAN[m.read]} y escribes ${CAN[m.write]}.`);

export function Team() {
  const m = session.value;
  const r = roster.value;
  const [err, setErr] = useState('');
  useEffect(() => { if (m) refreshRoster().catch((e) => setErr(offline(e))); }, []);
  if (!m) return (
    <Sheet title="Equipo" back={{ t: 'menu' }}>
      <p>Lo que registras está solo en este teléfono. Al ingresar al servidor del grupo se comparte con las cordadas, según el rol de cada persona.</p>
      <button type="button" class="acento" onClick={() => { panel.value = { t: 'login' }; }}>Ingresar al servidor del equipo</button>
      <button type="button" onClick={() => { panel.value = { t: 'io' }; }}>Compartir con archivos</button>
    </Sheet>
  );
  const people = (c: string | null) => (r?.people ?? []).filter((p) => p.cordada === c && (p.active || m.admin));
  const line = (p: Person) => {
    const sub = `${roleName(p.role)}${p.admin ? ' · administra' : ''}${p.active ? '' : ' · sin acceso'}`;
    return m.admin ? <Row key={p.id} icon="editar" title={`${p.code} · ${p.name}`} sub={sub} warn={!p.active} onClick={() => { panel.value = { t: 'person', id: p.id }; }} />
      : <p key={p.id} class="persona"><b>{p.code} · {p.name}</b><small>{sub}</small></p>;
  };
  return (
    <Sheet title="Equipo" back={{ t: 'menu' }}>
      <p class="estado"><b>{`${m.code} ${m.name}`.trim()}</b> · {roleName(m.role)}{m.cordada ? ` · ${cordadaName(m.cordada)}` : ''}</p>
      <p class="nota">{access(m)} {syncText()}.</p>
      {err && <p class="nota">Lista guardada en el teléfono: {err}</p>}
      {m.admin && <div class="botones">
        <button type="button" class="acento" onClick={() => { panel.value = { t: 'person' }; }}>Agregar persona</button>
        <button type="button" onClick={() => { panel.value = { t: 'cordada' }; }}>Agregar cordada</button>
        <button type="button" onClick={() => { panel.value = { t: 'roles' }; }}>Permisos por rol</button>
      </div>}
      {people(null).length > 0 && <section><h3>Mando</h3>{people(null).map(line)}</section>}
      {r?.cordadas.filter((c) => c.active || m.admin).map((c) => <section key={c.id}>
        <h3>{c.code} · {c.name}{c.active ? '' : ' (cerrada)'}{m.admin && <button type="button" class="icono" aria-label={`Editar ${c.name}`} onClick={() => { panel.value = { t: 'cordada', id: c.id }; }}>Editar</button>}</h3>
        {people(c.id).length ? people(c.id).map(line) : <p class="nota">Sin integrantes.</p>}
      </section>)}
      {m.admin && r && !r.people.length && <p class="nota">Empieza por las cordadas y después agrega a cada persona. Recibirá un código y una clave propios.</p>}
      <button type="button" onClick={() => { void logout(); panel.value = null; }}>Cerrar sesión</button>
    </Sheet>
  );
}

async function invite(text: string) {
  try {
    if (nativo) nativo.compartirTexto(text);
    else if (navigator.share) await navigator.share({ text });
    else await copy(text);
  } catch { /* cancelado por la persona */ }
}

export function PersonForm({ id }: { id?: string }) {
  const old = roster.value?.people.find((p) => p.id === id);
  const [p, setP] = useState<Partial<Person> & { role: Role }>(old ?? { name: '', code: '', role: 'rescatista', cordada: cordadas.value.length === 1 ? cordadas.value[0].id : null, admin: false, active: true });
  const [key, setKey] = useState('');
  const [me, setMe] = useState<Me | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (x: Partial<Person>) => setP((v) => ({ ...v, ...x }));
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setErr('');
    try { await f(); } catch (e) { setErr(offline(e)); }
    setBusy(false);
  };
  const back = { t: 'team' } as const;
  if (key) {
    const text = invitationText(serverOrigin(), p as Person, key);
    return (
      <Sheet title={`${p.code} · ${p.name}`} back={back}>
        <p>Envíale su invitación ahora: <b>la clave no se vuelve a mostrar.</b></p>
        {/^http:/.test(serverOrigin()) && <p class="error">Esta invitación solo sirve en este computador: falta publicar el servidor en internet.</p>}
        <dl class="datos"><div><dt>Código</dt><dd>{p.code}</dd></div><div><dt>Clave</dt><dd class="mono">{key}</dd></div></dl>
        <div class="botones">
          <button type="button" class="acento" onClick={() => void invite(text)}>Enviar invitación</button>
          <button type="button" onClick={() => void copy(text)}>Copiar</button>
        </div>
        {me && <PreparePhone identity={{ me, key, server: serverOrigin() }} />}
        <button type="button" onClick={() => { panel.value = back; }}>Listo</button>
      </Sheet>
    );
  }
  const needs = inCordada(p.role);
  return (
    <Sheet title={old ? `${old.code} · ${old.name}` : 'Agregar persona'} back={back}>
      <Field label="Nombre"><input value={p.name} maxLength={60} onInput={(e) => set({ name: e.currentTarget.value })} /></Field>
      <Select label="Rol" value={p.role} options={ROLES.filter(([r]) => !roster.value || roster.value.roles[r])} onChange={(role) => set({ role: role as Role })} />
      {needs && <Select label="Cordada" value={p.cordada ?? ''} options={[['', 'Elegir…'], ...cordadas.value.map((c) => [c.id, `${c.code} · ${c.name}`] as const)]} onChange={(c) => set({ cordada: c || null })} />}
      {needs && !cordadas.value.length && <p class="nota">Primero agrega una cordada.</p>}
      <Field label="Código" hint="Déjalo vacío para que se asigne según el rol, por ejemplo C1-N1"><input value={p.code} maxLength={16} autocapitalize="characters" onInput={(e) => set({ code: e.currentTarget.value })} /></Field>
      <Toggle label="Administra" hint="Puede agregar personas y cambiar permisos" value={!!p.admin} onChange={(admin) => set({ admin })} />
      {old && <Toggle label="Con acceso" hint="Al quitarlo deja de sincronizar; lo que ya tiene en su teléfono no se borra" value={!!p.active} onChange={(active) => set({ active })} />}
      {err && <p class="error" role="alert">{err}</p>}
      <button type="button" class="principal" disabled={busy || !p.name?.trim() || (needs && !p.cordada)} onClick={() => run(async () => {
        const r = await savePerson({ ...p, cordada: needs ? p.cordada : null });
        setP(r.person);
        setMe(r.me);
        if (r.key) setKey(r.key); else { toast(`Guardado: ${r.person.code} ${r.person.name}`); panel.value = back; }
      })}>{old ? 'Guardar cambios' : 'Crear acceso'}</button>
      {old && <button type="button" disabled={busy} onClick={() => run(async () => { const r = await renewKey(old.id); setMe(r.me); setKey(r.key); })}>Generar clave nueva</button>}
      {old && <p class="nota">La clave nueva cierra su sesión en el teléfono anterior: úsala si lo pierde.</p>}
    </Sheet>
  );
}

export function CordadaForm({ id }: { id?: string }) {
  const old = roster.value?.cordadas.find((c) => c.id === id);
  const [name, setName] = useState(old?.name ?? '');
  const [code, setCode] = useState(old?.code ?? '');
  const [active, setActive] = useState(old?.active ?? true);
  const [err, setErr] = useState('');
  return (
    <Sheet title={old ? old.name : 'Agregar cordada'} back={{ t: 'team' }}>
      <Field label="Nombre" hint="Vacío: Cordada y su número"><input value={name} maxLength={60} onInput={(e) => setName(e.currentTarget.value)} /></Field>
      <Field label="Código" hint="Vacío: C1, C2, C3…"><input value={code} maxLength={12} autocapitalize="characters" onInput={(e) => setCode(e.currentTarget.value)} /></Field>
      {old && <Toggle label="En servicio" hint="Lo que registró se conserva" value={active} onChange={setActive} />}
      {err && <p class="error" role="alert">{err}</p>}
      <button type="button" class="principal" onClick={async () => {
        try { const c = await saveCordada({ id: old?.id ?? '', name, code, active }); toast(`Guardada: ${c.code} ${c.name}`); panel.value = { t: 'team' }; } catch (e) { setErr(offline(e)); }
      }}>Guardar cordada</button>
    </Sheet>
  );
}

const ORDER: Scope[] = ['nada', 'cordada', 'todo'];
const writesMore = (p: { read: Scope; write: Scope }) => ORDER.indexOf(p.write) > ORDER.indexOf(p.read);
const LEVELS: [Scope, string][] = [['todo', 'Todo'], ['cordada', 'Solo su cordada'], ['nada', 'Nada']];
export function RolesForm() {
  const roles = roster.value?.roles;
  const [err, setErr] = useState('');
  if (!roles) return null;
  const save = async (role: Role, x: { read?: Scope; write?: Scope }) => {
    setErr('');
    const v = { ...roles[role], ...x };
    try { await saveRoles({ ...roles, [role]: v }); toast('Permisos guardados'); } catch (e) { setErr(offline(e)); }
  };
  return (
    <Sheet title="Permisos por rol" back={{ t: 'team' }}>
      <p class="nota">Rige para todas las personas de cada rol en su próxima sincronización. Si alguien deja de leer algo, se borra de su teléfono.</p>
      {err && <p class="error" role="alert">{err}</p>}
      {ROLES.filter(([r]) => roles[r]).map(([role, label]) => {
        const levels = inCordada(role) ? LEVELS : LEVELS.filter((l) => l[0] !== 'cordada');
        return <fieldset key={role} class="posicion"><legend>{label}</legend>
          <Select label="Lee" value={roles[role].read} options={levels} onChange={(v) => void save(role, { read: v as Scope })} />
          <Select label="Escribe" value={roles[role].write} options={levels} onChange={(v) => void save(role, { write: v as Scope })} />
          {writesMore(roles[role]) && <p class="nota">Escribe más de lo que lee: seguirá viendo lo que registre, pero no lo que registren otros.</p>}
        </fieldset>;
      })}
    </Sheet>
  );
}
