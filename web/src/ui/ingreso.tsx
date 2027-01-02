/** Lo primero que se ve: entrar con la cuenta propia, como administración o como invitado. */
import { useEffect, useState } from 'preact/hooks';
import { invited, readInvitation, session } from '../equipo';
import { escritorio, localKey } from '../escritorio';
import { Icon } from '../icons';
import { SOLO } from '../site';
import { enGrupo, msg, operation, panel, pending, setting, settings, soltarOculta } from '../state';
import { login, makeAdmin } from '../sync';
import { Field } from './forms';
import { pickImport } from './io';

/** Escribe la dirección como se dicta: sin https:// ni barra final. */
function origin(text: string): string {
  const t = text.trim();
  const u = new URL(/^https?:\/\//.test(t) ? t : `https://${t}`);
  if (u.protocol !== 'https:' && !/^(localhost|127\.|\[::1\])/.test(u.hostname)) throw new Error('El servidor debe usar https://');
  return u.origin;
}
const equipo = escritorio ? 'computador' : 'teléfono';
const why = (x: unknown) => (!navigator.onLine && !escritorio ? 'No hay señal para llegar al servidor' : x instanceof TypeError ? 'No se pudo llegar a ese servidor: revisa la dirección' : msg(x));
/** Lo que estaba abierto al ingresar, como un archivo recibido, sigue abierto. */
const listo = () => { if (!panel.value || panel.value.t === 'login') panel.value = enGrupo.value ? { t: 'profile' } : operation.value ? null : { t: 'ops' }; };

type Modo = 'persona' | 'admin' | 'cuenta';
const enlace = (texto: string, ir: () => void) => <button type="button" class="enlace-simple" onClick={ir}>{texto}</button>;

export function Ingreso() {
  const [cuenta, setCuenta] = useState<boolean | undefined>();
  // El computador es del puesto: parte por administración. El teléfono y la web, por el código de cada persona.
  const [modo, setModo] = useState<Modo>(escritorio && !invited.value ? 'admin' : 'persona');
  useEffect(() => {
    if (!SOLO) fetch('./api/salud').then((r) => r.json()).then((x: { cuenta?: boolean }) => setCuenta(x.cuenta)).catch(() => {});
  }, []);
  // Una invitación puede llegar con esta pantalla ya abierta.
  useEffect(() => { if (invited.value) setModo('persona'); }, [invited.value]);
  // Recién instalado, lo primero es crear la cuenta.
  const ve: Modo = modo === 'admin' && cuenta === false ? 'cuenta' : modo;
  const waiting = pending.value > 0 && !session.value;
  return <div class="ingreso"><main>
    <p class="marca"><img src="./icono.svg" alt="" width="44" height="44" /><b>RAnav</b></p>
    {ve === 'cuenta' ? <Administrador nueva={!cuenta} /> : <Entrar key={ve} admin={ve === 'admin'} />}
    <div class="enlaces">
      {ve === 'persona' && enlace('Abrir archivo de acceso', pickImport)}
      {ve === 'persona' ? enlace('Acceso de administrador', () => setModo('admin')) : enlace('Ingresar con mi código', () => setModo('persona'))}
      {ve === 'admin' && !SOLO && cuenta && enlace('Olvidé la contraseña', () => setModo('cuenta'))}
      {ve === 'cuenta' && cuenta && enlace('Ya tengo la contraseña', () => setModo('admin'))}
    </div>
    {session.value || (settings.value.local && panel.value?.t === 'login')
      ? <button type="button" onClick={() => { invited.value = null; panel.value = operation.value ? null : { t: 'ops' }; }}><Icon n="volver" />Volver al mapa</button>
      : <div class="invitado">
        <button type="button" onClick={() => { setting({ local: true }); soltarOculta(); listo(); }}>Entrar como invitado</button>
        <p class="nota">Mapa y registros solo en este {equipo}, sin ver nada del grupo. Después puedes exportarlos y compartirlos.</p>
      </div>}
    {waiting && <p class="nota">Hay {pending.value} {pending.value === 1 ? 'registro' : 'registros'} en este {equipo}: se enviarán al servidor cuando ingreses.</p>}
  </main></div>;
}

function Entrar({ admin }: { admin: boolean }) {
  const from = invited.value;
  const [name, setName] = useState(from?.code ?? (settings.value.user === 'admin' ? '' : settings.value.user));
  const [key, setKey] = useState(from?.key ?? '');
  const [server, setServer] = useState(from?.server ?? settings.value.server);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { const i = invited.value; if (i && !admin) { setName(i.code); setKey(i.key); setServer(i.server); invited.value = null; } }, [invited.value]);
  // La invitación completa se puede pegar en cualquier casilla.
  const typed = (set: (v: string) => void) => (e: { currentTarget: { value: string } }) => {
    const i = readInvitation(e.currentTarget.value);
    if (!i) { set(e.currentTarget.value); return; }
    setName(i.code); setKey(i.key); setServer(i.server);
  };
  const go = async (e: Event) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      const at = SOLO ? origin(server) : '';
      const who = admin ? 'admin' : name.trim();
      await login(who, key, at);
      setting({ user: who, server: at });
      listo();
    } catch (x) { setErr(why(x)); }
    setBusy(false);
  };
  return <form onSubmit={go}>
    <h1>{admin ? 'Administrador' : 'Ingresar'}</h1>
    {SOLO && <Field label={admin ? 'Servidor' : 'Servidor o invitación'} hint={admin ? undefined : 'Puedes pegar aquí la invitación completa'}><input value={server} inputMode="url" autocapitalize="off" autocomplete="off" spellcheck={false} placeholder="ranav.ejemplo.cl" onInput={admin ? (e) => setServer(e.currentTarget.value) : typed(setServer)} /></Field>}
    {admin
      ? <input type="text" value="admin" autocomplete="username" readOnly hidden />
      : <Field label="Tu código o nombre"><input value={name} autocapitalize="off" autocomplete="username" spellcheck={false} maxLength={400} placeholder="C1-R2" onInput={typed(setName)} /></Field>}
    <Field label={admin ? 'Contraseña' : 'Tu clave'}><input type="password" value={key} autocomplete="current-password" onInput={admin ? (e) => setKey(e.currentTarget.value) : typed(setKey)} /></Field>
    {err && <p class="error" role="alert">{err}</p>}
    <button class="principal" disabled={busy || (!admin && !name.trim()) || !key || (SOLO && !server.trim())}>{busy ? 'Ingresando…' : 'Ingresar'}</button>
  </form>;
}

/** Crear la cuenta o poner otra contraseña. En la app del computador, la clave del servidor la trae el sistema después de pedir permiso. */
function Administrador({ nueva }: { nueva: boolean }) {
  const [name, setName] = useState('');
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [key, setKey] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (e: Event) => {
    e.preventDefault();
    if (a !== b) { setErr('Las dos contraseñas no son iguales'); return; }
    setBusy(true); setErr('');
    try {
      await makeAdmin(escritorio ? await localKey() : key, name, a);
      setting({ user: 'admin' });
      listo();
    } catch (x) { setErr(why(x)); }
    setBusy(false);
  };
  return <form onSubmit={go}>
    <h1>{nueva ? 'Crear la cuenta de administrador' : 'Cambiar la contraseña de administrador'}</h1>
    <p class="nota">Entrarás con el usuario <b>admin</b> y esta contraseña. Es aparte de tu cuenta de rescatista.{nueva ? '' : ' Se cerrarán las otras sesiones de administración.'}</p>
    <input type="text" value="admin" autocomplete="username" readOnly hidden />
    <Field label="Tu nombre" hint="Queda anotado en los cambios que hagas"><input value={name} maxLength={60} onInput={(e) => setName(e.currentTarget.value)} /></Field>
    <Field label="Contraseña" hint="Al menos 10 caracteres"><input type="password" value={a} autocomplete="new-password" onInput={(e) => setA(e.currentTarget.value)} /></Field>
    <Field label="Repite la contraseña"><input type="password" value={b} autocomplete="new-password" onInput={(e) => setB(e.currentTarget.value)} /></Field>
    {!escritorio && <Field label="Clave del servidor" hint="En Arch se ve con: sudo ranav clave"><input type="password" value={key} autocomplete="off" onInput={(e) => setKey(e.currentTarget.value)} /></Field>}
    {escritorio && <p class="nota">El sistema pedirá la contraseña de este computador, para comprobar que lo administras.</p>}
    {err && <p class="error" role="alert">{err}</p>}
    <button class="principal" disabled={busy || !name.trim() || a.length < 10 || !b || (!escritorio && !key)}>{busy ? 'Guardando…' : nueva ? 'Crear cuenta e ingresar' : 'Cambiar e ingresar'}</button>
  </form>;
}
