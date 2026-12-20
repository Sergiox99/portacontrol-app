import { useState, useEffect, useRef } from 'react';
import { supabase } from './supabase';
import './App.css';

function App() {
  const [vistaActual, setVistaActual] = useState('diario');
  const [fecha, setFecha] = useState(new Date());

  const [config, setConfig] = useState(() => {
    const guardado = localStorage.getItem('portacontrol_ajustes');
    const anterior = guardado ? JSON.parse(guardado) : {
      cuotaCamion: 1200, seguro: 350, gestoria: 100, otrosFijos: 200, porcentajeIva: 21
    };
    // Migración compatible: conserva los cuatro gastos fijos que ya existían.
    const gastosFijos = Array.isArray(anterior.gastosFijos) ? anterior.gastosFijos : [
      { id: 'cuotaCamion', concepto: 'Cuota camión', importe: Number(anterior.cuotaCamion) || 0 },
      { id: 'seguro', concepto: 'Seguro', importe: Number(anterior.seguro) || 0 },
      { id: 'gestoria', concepto: 'Gestoría', importe: Number(anterior.gestoria) || 0 },
      { id: 'otrosFijos', concepto: 'Otros gastos fijos', importe: Number(anterior.otrosFijos) || 0 }
    ];
    return { ...anterior, gastosFijos };
  });

  const [datosDiarios, setDatosDiarios] = useState(() => {
    const guardado = localStorage.getItem('portacontrol_datos');
    return guardado ? JSON.parse(guardado) : {};
  });

  const [ingresoInput, setIngresoInput] = useState('');
  const [conceptoIngreso, setConceptoIngreso] = useState('');
  const [gastoInput, setGastoInput] = useState('');
  const [conceptoGasto, setConceptoGasto] = useState('');
  const [llevaIva, setLlevaIva] = useState(true);
  const [nuevoFijoNombre, setNuevoFijoNombre] = useState('');
  const [nuevoFijoImporte, setNuevoFijoImporte] = useState('');
  const [usuarioInput, setUsuarioInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [sesion, setSesion] = useState(null);
  const [estadoNube, setEstadoNube] = useState('Sin conectar');
  const [nubePendiente, setNubePendiente] = useState(false);
  const [mostrarAcceso, setMostrarAcceso] = useState(false);
  const [modoImpresion, setModoImpresion] = useState(null);
  const [fechaCalendarioSeleccionada, setFechaCalendarioSeleccionada] = useState(null);
  const [mostrarGestionCalendario, setMostrarGestionCalendario] = useState(false);

  // Referencias para sincronización automática y Realtime.
  const syncReadyRef = useRef(false);
  const lastSyncedSnapshotRef = useRef(null);
  const syncTimerRef = useRef(null);

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => setSesion(data.session));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => setSesion(session));
    return () => listener.subscription.unsubscribe();
  }, []);

  // Al iniciar sesión, descarga la copia existente y escucha cambios remotos.
  useEffect(() => {
    if (!supabase || !sesion?.user?.id) {
      syncReadyRef.current = false;
      lastSyncedSnapshotRef.current = null;
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      return;
    }

    let activo = true;
    const userId = sesion.user.id;
    syncReadyRef.current = false;
    setEstadoNube('Conectando con la nube…');

    const aplicarDatosRemotos = async () => {
      const { data, error } = await supabase
        .from('portacontrol_user_data')
        .select('data')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) throw error;
      if (!activo) return;

      if (data?.data) {
        const remoto = {
          datosDiarios: data.data.datosDiarios || {},
          config: data.data.config || config,
        };
        lastSyncedSnapshotRef.current = JSON.stringify(remoto);
        setDatosDiarios(remoto.datosDiarios);
        setConfig(remoto.config);
        setEstadoNube('Conectado · datos de la nube cargados.');
      } else {
        // Sin fila remota, conserva los datos locales y no los sube por iniciativa propia.
        lastSyncedSnapshotRef.current = JSON.stringify({ datosDiarios, config });
        setEstadoNube('Conectado · todavía no hay copia en la nube.');
      }
      syncReadyRef.current = true;
    };

    aplicarDatosRemotos().catch(error => {
      if (activo) setEstadoNube(`Error al conectar con la nube: ${error.message || error}`);
    });

    const channel = supabase
      .channel(`portacontrol-${userId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'portacontrol_user_data',
        filter: `user_id=eq.${userId}`,
      }, async () => {
        try {
          const { data, error } = await supabase
            .from('portacontrol_user_data')
            .select('data')
            .eq('user_id', userId)
            .maybeSingle();

          if (error) throw error;
          if (!activo || !data?.data) return;

          const remoto = {
            datosDiarios: data.data.datosDiarios || {},
            config: data.data.config || config,
          };
          const snapshot = JSON.stringify(remoto);

          // Ignora el eco de los propios guardados.
          if (snapshot === lastSyncedSnapshotRef.current) return;

          lastSyncedSnapshotRef.current = snapshot;
          setDatosDiarios(remoto.datosDiarios);
          setConfig(remoto.config);
          setEstadoNube('Sincronizado · cambios recibidos de otro dispositivo.');
        } catch (error) {
          if (activo) setEstadoNube(`Error recibiendo cambios: ${error.message || error}`);
        }
      })
      .subscribe(status => {
        if (!activo) return;
        if (status === 'SUBSCRIBED') {
          setEstadoNube('Conectado · sincronización en tiempo real activa.');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setEstadoNube('Conectado, pero Realtime no está disponible. Reintentando…');
        }
      });

    return () => {
      activo = false;
      syncReadyRef.current = false;
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      supabase.removeChannel(channel);
    };
  // La carga inicial se hace una vez por sesión/usuario.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sesion?.user?.id]);

  // Guarda automáticamente en la nube cuando cambian los datos o los ajustes.
  useEffect(() => {
    if (!supabase || !sesion?.user?.id || !syncReadyRef.current) return;

    const userId = sesion.user.id;
    const payload = { datosDiarios, config, actualizadoEn: new Date().toISOString() };
    const snapshot = JSON.stringify({ datosDiarios, config });

    if (snapshot === lastSyncedSnapshotRef.current) return;

    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(async () => {
      try {
        const { error } = await supabase
          .from('portacontrol_user_data')
          .upsert({ user_id: userId, data: payload }, { onConflict: 'user_id' });

        if (error) throw error;
        lastSyncedSnapshotRef.current = snapshot;
        setEstadoNube('Guardado automáticamente · sincronización activa.');
      } catch (error) {
        setEstadoNube(`No se pudo sincronizar: ${error.message || error}`);
      }
    }, 650);

    return () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    };
  }, [datosDiarios, config, sesion?.user?.id]);

  useEffect(() => {
    localStorage.setItem('portacontrol_datos', JSON.stringify(datosDiarios));
  }, [datosDiarios]);

  useEffect(() => {
    localStorage.setItem('portacontrol_ajustes', JSON.stringify(config));
  }, [config]);

  // Funciones de Copia de Seguridad (Exportar / Importar)
  const exportarDatos = async () => {
    const copia = { app: 'Portacontrol', version: 1, fechaCopia: new Date().toISOString(), datosDiarios, config };
    const contenido = JSON.stringify(copia, null, 2);
    const archivo = new File([contenido], `copia-seguridad-portacontrol-${new Date().toISOString().slice(0, 10)}.json`, { type: 'application/json' });

    if (navigator.share && navigator.canShare && navigator.canShare({ files: [archivo] })) {
      try {
        await navigator.share({ title: 'Copia de seguridad - Portacontrol', files: [archivo] });
        return;
      } catch (error) { if (error?.name === 'AbortError') return; }
    }

    const url = URL.createObjectURL(archivo);
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = archivo.name;
    document.body.appendChild(enlace);
    enlace.click();
    enlace.remove();
    URL.revokeObjectURL(url);
  };

  const importarDatos = (event) => {
    const archivo = event.target.files?.[0];
    if (!archivo) return;
    const lector = new FileReader();
    lector.onload = (e) => {
      try {
        const copia = JSON.parse(e.target.result);
        if (!copia || !copia.datosDiarios || !copia.config) throw new Error('Formato no válido');
        if (!window.confirm('¿Quieres sustituir los datos actuales por esta copia de seguridad?')) return;
        setDatosDiarios(copia.datosDiarios);
        const cfg = copia.config;
        const gastosFijos = Array.isArray(cfg.gastosFijos) ? cfg.gastosFijos : [
          { id: 'cuotaCamion', concepto: 'Cuota camión', importe: Number(cfg.cuotaCamion) || 0 },
          { id: 'seguro', concepto: 'Seguro', importe: Number(cfg.seguro) || 0 },
          { id: 'gestoria', concepto: 'Gestoría', importe: Number(cfg.gestoria) || 0 },
          { id: 'otrosFijos', concepto: 'Otros gastos fijos', importe: Number(cfg.otrosFijos) || 0 }
        ];
        setConfig({ ...cfg, gastosFijos });
        alert('¡Copia de seguridad restaurada correctamente!');
      } catch (error) {
        alert('No se ha podido importar el archivo.');
      } finally {
        event.target.value = '';
      }
    };
    lector.readAsText(archivo);
  };

  const year = fecha.getFullYear();
  const month = fecha.getMonth();
  const fechaKey = `${year}-${(month + 1).toString().padStart(2, '0')}-${fecha.getDate().toString().padStart(2, '0')}`;

  const datosDia = datosDiarios[fechaKey] || { ingresos: [], gastos: [], notas: '' };

  const agregarIngreso = () => {
    const monto = parseFloat(ingresoInput);
    if (monto > 0) {
      const aplicableIva = llevaIva;
      const nuevoIngreso = { 
        id: Date.now(), 
        concepto: conceptoIngreso || 'Viaje / Portacoches', 
        monto, 
        iva: aplicableIva ? monto * (config.porcentajeIva / 100) : 0 
      };
      const nuevosIngresos = [...(datosDia.ingresos || []), nuevoIngreso];
      setDatosDiarios(prev => ({ ...prev, [fechaKey]: { ...datosDia, ingresos: nuevosIngresos } }));
      setIngresoInput('');
      setConceptoIngreso('');
    }
  };

  const eliminarIngreso = (id) => {
    const nuevosIngresos = datosDia.ingresos.filter(i => i.id !== id);
    setDatosDiarios(prev => ({ ...prev, [fechaKey]: { ...datosDia, ingresos: nuevosIngresos } }));
  };

  const agregarGasto = () => {
    const monto = parseFloat(gastoInput);
    if (monto > 0) {
      const aplicableIva = llevaIva;
      const nuevoGasto = { 
        id: Date.now(), 
        concepto: conceptoGasto || 'Gasoil / Varios', 
        monto,
        iva: aplicableIva ? monto * (config.porcentajeIva / 100) : 0
      };
      const nuevosGastos = [...(datosDia.gastos || []), nuevoGasto];
      setDatosDiarios(prev => ({ ...prev, [fechaKey]: { ...datosDia, gastos: nuevosGastos } }));
      setGastoInput('');
      setConceptoGasto('');
    }
  };

  const eliminarGasto = (id) => {
    const nuevosGastos = datosDia.gastos.filter(g => g.id !== id);
    setDatosDiarios(prev => ({ ...prev, [fechaKey]: { ...datosDia, gastos: nuevosGastos } }));
  };

  const calcularTotalesMes = (m, y) => {
    let tIngresos = 0;
    let tIvaRepercutido = 0;
    let tGastosVariables = 0;
    let tIvaSoportado = 0;
    const prefijo = `${y}-${(m + 1).toString().padStart(2, '0')}`;

    Object.keys(datosDiarios).forEach(key => {
      if (key.startsWith(prefijo)) {
        const d = datosDiarios[key];
        (d.ingresos || []).forEach(i => {
          tIngresos += i.monto;
          tIvaRepercutido += (i.iva || 0);
        });
        (d.gastos || []).forEach(g => {
          tGastosVariables += g.monto;
          tIvaSoportado += (g.iva || 0);
        });
      }
    });

    const totalGastosFijos = (config.gastosFijos || []).reduce((total, gasto) => total + (parseFloat(gasto.importe) || 0), 0);
    const tGastosTotales = tGastosVariables + totalGastosFijos;
    const beneficioNeto = tIngresos - tGastosTotales;
    const balanceIva = tIvaRepercutido - tIvaSoportado;

    return { tIngresos, tIvaRepercutido, tGastosVariables, tIvaSoportado, totalGastosFijos, tGastosTotales, beneficioNeto, balanceIva };
  };

  const mesActualTotales = calcularTotalesMes(month, year);
  const totalGastosFijos = (config.gastosFijos || []).reduce((total, gasto) => total + (parseFloat(gasto.importe) || 0), 0);
  const totalIngresosDia = (datosDia.ingresos || []).reduce((total, item) => total + (Number(item.monto) || 0), 0);
  const totalGastosDia = (datosDia.gastos || []).reduce((total, item) => total + (Number(item.monto) || 0), 0);
  const totalIvaIngresosDia = (datosDia.ingresos || []).reduce((total, item) => total + (Number(item.iva) || 0), 0);
  const totalIvaGastosDia = (datosDia.gastos || []).reduce((total, item) => total + (Number(item.iva) || 0), 0);
  const beneficioDia = totalIngresosDia - totalGastosDia;

  const agregarGastoFijo = () => {
    const concepto = nuevoFijoNombre.trim();
    const importe = Number(String(nuevoFijoImporte).replace(',', '.'));
    if (!concepto || !Number.isFinite(importe) || importe < 0) return;
    setConfig(prev => ({ ...prev, gastosFijos: [...(prev.gastosFijos || []), { id: `fijo-${Date.now()}`, concepto, importe }] }));
    setNuevoFijoNombre(''); setNuevoFijoImporte('');
  };
  const modificarGastoFijo = (id, campo, valor) => setConfig(prev => ({
    ...prev, gastosFijos: (prev.gastosFijos || []).map(item => item.id === id ? { ...item, [campo]: campo === 'importe' ? (valor === '' ? '' : Number(String(valor).replace(',', '.')) || 0) : valor } : item)
  }));
  const eliminarGastoFijo = (id) => setConfig(prev => ({ ...prev, gastosFijos: (prev.gastosFijos || []).filter(item => item.id !== id) }));

  const accederCuenta = async (crear = false) => {
    if (!supabase) { setEstadoNube('Faltan las variables de Supabase en Vercel'); return; }
    const email = usuarioInput.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || passwordInput.length < 8) {
      setEstadoNube('Introduce un correo electrónico válido y una contraseña de al menos 8 caracteres.'); return;
    }
    setNubePendiente(true); setEstadoNube('Conectando…');
    try {
      const resultado = crear
        ? await supabase.auth.signUp({ email, password: passwordInput })
        : await supabase.auth.signInWithPassword({ email, password: passwordInput });
      if (resultado.error) throw resultado.error;
      if (crear && !resultado.data.session) {
        setEstadoNube('Cuenta creada. Revisa tu correo para confirmar el registro y después inicia sesión.');
      } else if (crear) {
        setEstadoNube('Cuenta creada y sesión iniciada. Ya puedes configurar la nube.');
      } else {
        setEstadoNube('Sesión iniciada. Elige cómo quieres sincronizar los datos.');
      }
    } catch (error) { setEstadoNube(error.message || 'No se ha podido conectar.'); }
    finally { setNubePendiente(false); }
  };

  const sincronizarNube = async (direccion) => {
    if (!supabase || !sesion?.user) return;
    setNubePendiente(true); setEstadoNube('Comprobando datos…');
    try {
      const userId = sesion.user.id;
      if (direccion === 'descargar') {
        const { data, error } = await supabase.from('portacontrol_user_data').select('data').eq('user_id', userId).maybeSingle();
        if (error) throw error;
        if (!data?.data || !window.confirm('Se sustituirán los datos de este dispositivo por los datos guardados en la nube. ¿Continuar?')) return;
        setDatosDiarios(data.data.datosDiarios || {});
        setConfig(data.data.config || config);
        setEstadoNube('Datos de la nube cargados en este dispositivo.');
      } else {
        if (!window.confirm('Se enviarán a la nube los datos actuales de este dispositivo para esta cuenta. ¿Continuar?')) return;
        const payload = { datosDiarios, config, actualizadoEn: new Date().toISOString() };
        const { error } = await supabase.from('portacontrol_user_data').upsert({ user_id: userId, data: payload }, { onConflict: 'user_id' });
        if (error) throw error;
        setEstadoNube('Copia local subida a la nube correctamente.');
      }
    } catch (error) { setEstadoNube(error.message || 'Error al sincronizar.'); }
    finally { setNubePendiente(false); }
  };


  const imprimirInforme = (tipo) => {
    setModoImpresion(tipo);
    window.setTimeout(() => window.print(), 180);
  };

  useEffect(() => {
    const limpiarImpresion = () => setModoImpresion(null);
    window.addEventListener('afterprint', limpiarImpresion);
    return () => window.removeEventListener('afterprint', limpiarImpresion);
  }, []);

  const temaPortacontrol = config.temaPortacontrol || 'verde';
  const colorAcentoPortacontrol = config.colorAcentoPortacontrol || (temaPortacontrol.includes('azul') ? '#2585e8' : '#4CAF50');
  const estiloTarjetas = config.estiloTarjetas || 'normal';
  const colorLuzTarjetas = config.colorLuzTarjetas || colorAcentoPortacontrol;
  const intensidadLuzTarjetas = Number(config.intensidadLuzTarjetas ?? 2);
  const bordeIluminadoActivo = config.bordeIluminadoActivo ?? (estiloTarjetas === 'borde');
  const tarjetaIluminadaActiva = config.tarjetaIluminadaActiva ?? (estiloTarjetas === 'luminosa');
  const calendarioLaboral = config.calendarioLaboral || {};
  const mesesAnio = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  const festivoAutomatico = (y, m, d) => {
    const fechaDia = new Date(y, m, d);
    const clave = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const fijos = {
      [`${y}-01-01`]: 'Año Nuevo', [`${y}-01-06`]: 'Reyes', [`${y}-05-01`]: 'Día del Trabajo',
      [`${y}-08-15`]: 'Asunción', [`${y}-10-09`]: 'Día de la Comunitat Valenciana',
      [`${y}-10-12`]: 'Fiesta Nacional', [`${y}-11-01`]: 'Todos los Santos',
      [`${y}-12-06`]: 'Día de la Constitución', [`${y}-12-08`]: 'Inmaculada', [`${y}-12-25`]: 'Navidad'
    };
    if (fijos[clave]) return fijos[clave];
    // Cálculo de Pascua (calendario gregoriano) para señalar Semana Santa.
    const a=y%19,b=Math.floor(y/100),c=y%100,d0=Math.floor(b/4),e=b%4,f=Math.floor((b+8)/25),g=Math.floor((b-f+1)/3),h=(19*a+b-d0-g+15)%30,i=Math.floor(c/4),k=c%4,l=(32+2*e+2*i-h-k)%7,mm=Math.floor((a+11*h+22*l)/451);
    const mesP=Math.floor((h+l-7*mm+114)/31)-1, diaP=((h+l-7*mm+114)%31)+1;
    const pascua=new Date(y,mesP,diaP); const viernes=new Date(pascua); viernes.setDate(pascua.getDate()-2); const lunes=new Date(pascua); lunes.setDate(pascua.getDate()+1);
    const claveFecha = x => `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`;
    if (clave === claveFecha(viernes)) return 'Viernes Santo';
    if (clave === claveFecha(lunes)) return 'Lunes de Pascua';
    if (m === 2 && d === 19) return 'San José';
    return '';
  };
  const marcarDiaLaboral = (tipo) => {
    if (!fechaCalendarioSeleccionada) return;
    setConfig(prev => {
      const calendario = { ...(prev.calendarioLaboral || {}) };
      if (tipo === 'ninguno') delete calendario[fechaCalendarioSeleccionada];
      else calendario[fechaCalendarioSeleccionada] = { tipo };
      return { ...prev, calendarioLaboral: calendario };
    });
  };

  const totalesAnio = mesesAnio.reduce((acumulado, _nombre, indice) => {
    const t = calcularTotalesMes(indice, year);
    return { ingresos: acumulado.ingresos + t.tIngresos, gastos: acumulado.gastos + t.tGastosTotales, neto: acumulado.neto + t.beneficioNeto };
  }, { ingresos: 0, gastos: 0, neto: 0 });

  const irAlDiaSeleccionado = () => {
    if (!fechaCalendarioSeleccionada) return;
    const [anio, mesSeleccionado, diaSeleccionado] = fechaCalendarioSeleccionada.split('-').map(Number);
    setFecha(new Date(anio, mesSeleccionado - 1, diaSeleccionado));
    setVistaActual('diario');
  };

  const inputStyle = { width: '100%', padding: '12px', borderRadius: '8px', fontSize: '16px', border: '1px solid #333', backgroundColor: '#000', color: '#fff', boxSizing: 'border-box', marginBottom: '10px' };

  return (
    <>
    <style>{`
      .pc-app { --pc-accent: ${colorAcentoPortacontrol}; --pc-accent-soft: color-mix(in srgb, ${colorAcentoPortacontrol} 18%, transparent); }
      .pc-app button { transition: transform .16s ease, box-shadow .18s ease, filter .18s ease; }
      .pc-app button:active { transform: scale(.985); }
      .pc-app input { accent-color: var(--pc-accent); }
      .pc-print-only { display: none; }
      @media print {
        @page { size: A4; margin: 14mm; }
        body { background: #fff !important; color: #111 !important; }
        body * { visibility: hidden !important; }
        #print-report, #print-report * { visibility: visible !important; }
        #print-report { display: block !important; position: absolute; inset: 0; width: 100%; color: #111 !important; background: #fff !important; font-family: Arial, sans-serif; font-size: 11pt; }
        #print-report h1 { font-size: 21pt; margin: 0 0 4mm; color: #183b27 !important; }
        #print-report h2 { font-size: 14pt; margin: 7mm 0 3mm; color: #183b27 !important; border-bottom: 1px solid #bbb; padding-bottom: 2mm; }
        #print-report .print-meta { color: #555; margin-bottom: 7mm; }
        #print-report .print-card { border: 1px solid #d5d5d5; border-radius: 8px; padding: 4mm; margin: 3mm 0; break-inside: avoid; }
        #print-report .print-row { display: flex; justify-content: space-between; gap: 8mm; padding: 2.2mm 0; border-bottom: 1px solid #eee; }
        #print-report .print-total { font-weight: 700; font-size: 13pt; border-top: 2px solid #333; margin-top: 3mm; padding-top: 3mm; }
        #print-report table { width: 100%; border-collapse: collapse; }
        #print-report th, #print-report td { text-align: left; padding: 2.5mm; border-bottom: 1px solid #ddd; }
        #print-report th:last-child, #print-report td:last-child { text-align: right; }
      }
    `}</style>
    <div id="app-shell" className={`pc-app pc-theme-${temaPortacontrol} ${bordeIluminadoActivo ? 'pc-glow-border' : ''} ${tarjetaIluminadaActiva ? 'pc-glow-card' : ''}`} style={{ padding: '15px', color: 'var(--pc-text)', minHeight: '100vh', fontFamily: 'sans-serif', maxWidth: '760px', margin: '0 auto', '--pc-accent': colorAcentoPortacontrol, '--pc-glow-color': colorLuzTarjetas, '--pc-glow-strength': intensidadLuzTarjetas, '--pc-glow-alpha': ['7%','12%','18%','25%'][intensidadLuzTarjetas-1] || '12%', '--pc-glow-blur': ['5px','10px','16px','23px'][intensidadLuzTarjetas-1] || '10px', '--pc-glow-fill': ['3%','6%','10%','14%'][intensidadLuzTarjetas-1] || '6%' }}>
      
      {/* Cabecera con el logo */}
      <div className="pc-panel pc-header" style={{ display: 'flex', alignItems: 'center', gap: '15px', marginBottom: '15px', padding: '14px 18px', borderRadius: '16px' }}>
        <img src="/logo.png" alt="Logo" style={{ width: '48px', height: '48px', borderRadius: '10px', objectFit: 'cover' }} />
        <div>
          <h1 style={{ fontSize: '17px', margin: 0, color: 'var(--pc-accent)', fontWeight: 'bold' }}>Portacontrol</h1>
          <p style={{ fontSize: '12px', margin: 0, color: '#aaa' }}>Gestión de Autónomo</p>
        </div>
      </div>

      {/* Menú de pestañas */}
      <nav className="pc-nav" aria-label="Navegación principal">
        {[['diario','📖','Diario'],['mensual','📊','Mensual'],['anual','🗓️','Anual'],['calendario','📅','Calendario'],['ajustes','⚙️','Ajustes']].map(([v, icono, nombre]) => (
          <button key={v} onClick={() => setVistaActual(v)} className={vistaActual === v ? 'pc-nav-item pc-nav-active' : 'pc-nav-item'} aria-current={vistaActual === v ? 'page' : undefined}>
            <span className="pc-nav-icon" aria-hidden="true">{icono}</span><span>{nombre}</span>
          </button>
        ))}
      </nav>

      {/* VISTA DIARIO */}
      {vistaActual === 'diario' && (
        <div>
          <div className="pc-surface" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px', padding: '14px 20px', borderRadius: '12px' }}>
            <button onClick={() => setFecha(new Date(year, month, fecha.getDate()-1))} style={{fontSize: '22px', background:'none', border:'none', color:'white', cursor: 'pointer', padding: '0 5px'}}>&lt;</button>
            <span style={{ fontWeight: 'bold', fontSize: '15px', color: '#fff', textTransform: 'capitalize' }}>
              {fecha.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' })}
            </span>
            <button onClick={() => setFecha(new Date(year, month, fecha.getDate()+1))} style={{fontSize: '22px', background:'none', border:'none', color:'white', cursor: 'pointer', padding: '0 5px'}}>&gt;</button>
          </div>
          <button onClick={() => imprimirInforme('diario')} style={{ width: '100%', padding: '12px', marginBottom: '14px', border: '1px solid var(--pc-accent)', borderRadius: '10px', background: 'var(--pc-accent-soft)', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}>🖨️ Imprimir resumen del día</button>

          <div className="pc-surface" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderRadius: '10px', marginBottom: '15px', fontSize: '14px' }}>
            <span>Aplicar IVA ({config.porcentajeIva}%):</span>
            <input type="checkbox" checked={llevaIva} onChange={(e) => setLlevaIva(e.target.checked)} style={{ width: '22px', height: '22px', accentColor: 'var(--pc-accent)', cursor: 'pointer' }} />
          </div>

          <div className="pc-surface pc-entry-card" style={{ padding: '16px', borderRadius: '12px', marginBottom: '15px' }}>
            <h3 style={{ margin: '0 0 12px 0', color: 'var(--pc-accent)', fontSize: '16px' }}>Ingresos del Día</h3>
            <input type="text" placeholder="Concepto (ej: Portes Madrid)" value={conceptoIngreso} onChange={(e) => setConceptoIngreso(e.target.value)} style={inputStyle} />
            <input type="number" inputMode="decimal" placeholder="Importe (€)" value={ingresoInput} onChange={(e) => setIngresoInput(e.target.value)} style={inputStyle} />
            <button onClick={agregarIngreso} style={{ width: '100%', padding: '13px', background: 'var(--pc-accent)', color: 'white', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '16px' }}>Añadir Ingreso</button>
            
            {datosDia.ingresos?.map(i => (
              <div key={i.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '10px', background: '#111', padding: '11px', borderRadius: '6px' }}>
                <span style={{ fontSize: '14px' }}>{i.concepto}: <strong>{i.monto.toFixed(2)}€</strong> {i.iva > 0 && <span style={{color: '#aaa', fontSize: '12px'}}>(IVA: {i.iva.toFixed(2)}€)</span>}</span>
                <button onClick={() => eliminarIngreso(i.id)} style={{ background: '#ff4d4d', border: 'none', color: 'white', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer', fontWeight: 'bold' }}>X</button>
              </div>
            ))}
          </div>

          <div className="pc-surface pc-entry-card" style={{ padding: '16px', borderRadius: '12px' }}>
            <h3 style={{ margin: '0 0 12px 0', color: '#ff4d4d', fontSize: '16px' }}>Gastos Variables (Gasoil, Peajes...)</h3>
            <input type="text" placeholder="Concepto (ej: Gasoil Repsol)" value={conceptoGasto} onChange={(e) => setConceptoGasto(e.target.value)} style={inputStyle} />
            <input type="number" inputMode="decimal" placeholder="Importe (€)" value={gastoInput} onChange={(e) => setGastoInput(e.target.value)} style={inputStyle} />
            <button onClick={agregarGasto} style={{ width: '100%', padding: '13px', background: '#ff4d4d', color: 'white', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '16px' }}>Añadir Gasto</button>
            
            {datosDia.gastos?.map(g => (
              <div key={g.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '10px', background: '#111', padding: '11px', borderRadius: '6px' }}>
                <span style={{ fontSize: '14px' }}>{g.concepto}: <strong>{g.monto.toFixed(2)}€</strong> {g.iva > 0 && <span style={{color: '#aaa', fontSize: '12px'}}>(IVA: {g.iva.toFixed(2)}€)</span>}</span>
                <button onClick={() => eliminarGasto(g.id)} style={{ background: '#ff4d4d', border: 'none', color: 'white', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer', fontWeight: 'bold' }}>X</button>
              </div>
            ))}
          </div>

          <div className="pc-surface pc-entry-card" style={{ marginTop: '15px', padding: '16px', borderRadius: '12px' }}>
            <h3 style={{ margin: '0 0 12px', color: '#fff', fontSize: '16px' }}>Totales del día</h3>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}><span>Ingresos</span><strong style={{ color: 'var(--pc-accent)' }}>{totalIngresosDia.toFixed(2)} €</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}><span>Gastos</span><strong style={{ color: '#ff6b6b' }}>{totalGastosDia.toFixed(2)} €</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', color: '#aaa', fontSize: '13px' }}><span>IVA ingresos / gastos</span><span>{totalIvaIngresosDia.toFixed(2)} € / {totalIvaGastosDia.toFixed(2)} €</span></div>
            <div style={{ borderTop: '1px solid #444', paddingTop: '11px', marginTop: '8px', display: 'flex', justifyContent: 'space-between', fontSize: '17px', fontWeight: 'bold' }}><span>Balance del día</span><strong style={{ color: beneficioDia >= 0 ? 'var(--pc-accent)' : '#ff6b6b' }}>{beneficioDia.toFixed(2)} €</strong></div>
          </div>
        </div>
      )}

      {/* VISTA RESUMEN MENSUAL */}
      {vistaActual === 'mensual' && (
        <div className="pc-panel pc-section" style={{ padding: '22px', borderRadius: '12px' }}>
          <h2 style={{ textAlign: 'center', marginBottom: '20px', textTransform: 'capitalize', fontSize: '19px', color: '#fff' }}>Resumen de {fecha.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' })}</h2>
          <button onClick={() => imprimirInforme('mensual')} style={{ width: '100%', padding: '12px', marginBottom: '18px', border: '1px solid var(--pc-accent)', borderRadius: '10px', background: 'var(--pc-accent-soft)', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}>🖨️ Imprimir resumen mensual</button>
          
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px', fontSize: '15px' }}><span>Total Facturado (Base):</span><strong style={{color: 'var(--pc-accent)'}}>{mesActualTotales.tIngresos.toFixed(2)}€</strong></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '16px', fontSize: '14px', color: '#aaa' }}><span>IVA Repercutido (Cobrado):</span><span>+{mesActualTotales.tIvaRepercutido.toFixed(2)}€</span></div>

          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px', fontSize: '15px' }}><span>Gastos Variables:</span><span style={{color: '#ff4d4d'}}>{mesActualTotales.tGastosVariables.toFixed(2)}€</span></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px', fontSize: '15px' }}><span>Gastos Fijos:</span><span style={{color: '#ff4d4d'}}>{mesActualTotales.totalGastosFijos.toFixed(2)}€</span></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '18px', fontSize: '14px', color: '#aaa' }}><span>IVA Soportado (Pagado):</span><span>-{mesActualTotales.tIvaSoportado.toFixed(2)}€</span></div>

          <hr style={{ borderColor: '#333', margin: '18px 0' }}/>
          
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '16px', fontSize: '16px' }}>
            <span>Balance IVA (A ingresar):</span>
            <strong style={{color: '#2196F3'}}>{mesActualTotales.balanceIva.toFixed(2)}€</strong>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '18px', fontWeight: 'bold', background: '#111', padding: '16px', borderRadius: '10px', border: '1px solid #333' }}>
            <span>Beneficio Neto:</span><span style={{ color: mesActualTotales.beneficioNeto >= 0 ? 'var(--pc-accent)' : '#ff4d4d' }}>{mesActualTotales.beneficioNeto.toFixed(2)}€</span>
          </div>
        </div>
      )}

      {/* VISTA RESUMEN ANUAL */}
      {vistaActual === 'anual' && (
        <section className="pc-panel pc-section">
          <div className="pc-section-head">
            <div><span className="pc-eyebrow">BALANCE Y EVOLUCIÓN</span><h2>Resumen anual · {year}</h2><p>Toca un mes para consultar todos sus datos.</p></div>
            <div className="pc-year-controls"><button onClick={() => setFecha(new Date(year - 1, month, 1))}>‹</button><button onClick={() => setFecha(new Date(year + 1, month, 1))}>›</button></div>
          </div>
          <div className="pc-year-overview" aria-label="Totales del año">
            <div className="pc-year-total pc-year-income"><span>↗ Ingresos del año</span><strong>{totalesAnio.ingresos.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</strong></div>
            <div className="pc-year-total pc-year-expense"><span>↘ Gastos del año</span><strong>{totalesAnio.gastos.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</strong></div>
            <div className={`pc-year-total pc-year-net ${totalesAnio.neto < 0 ? 'is-negative' : ''}`}><span>Balance neto anual</span><strong>{totalesAnio.neto.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</strong></div>
          </div>
          <div className="pc-year-legend"><span><i className="income-dot"/> Ingresos</span><span><i className="expense-dot"/> Gastos</span><span><i className="net-dot"/> Balance neto</span></div>
          <div className="pc-year-grid">
            {mesesAnio.map((nombreMes, index) => {
              const t = calcularTotalesMes(index, year);
              const maximo = Math.max(t.tIngresos, t.tGastosTotales, 1);
              const porcentajeIngresos = Math.max(0, Math.min(100, (t.tIngresos / maximo) * 100));
              const porcentajeGastos = Math.max(0, Math.min(100, (t.tGastosTotales / maximo) * 100));
              return <button className="pc-month-card" key={nombreMes} onClick={() => { setFecha(new Date(year, index, 1)); setVistaActual('mensual'); }} aria-label={`${nombreMes}: balance neto ${t.beneficioNeto.toFixed(2)} euros. Abrir resumen mensual.`}>
                <span className="pc-month-card-top"><span className="pc-month-name">{nombreMes}</span><span className="pc-month-arrow" aria-hidden="true">↗</span></span>
                <span className="pc-month-caption">BALANCE NETO</span>
                <strong className={`pc-month-net ${t.beneficioNeto >= 0 ? 'pc-positive' : 'pc-negative'}`}>{t.beneficioNeto.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</strong>
                <div className="pc-month-finance pc-month-income"><span><i>↗</i> Ingresos</span><b>{t.tIngresos.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</b></div>
                <div className="pc-month-bar"><span style={{ width: `${porcentajeIngresos}%` }}/></div>
                <div className="pc-month-finance pc-month-expense"><span><i>↘</i> Gastos</span><b>{t.tGastosTotales.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</b></div>
                <div className="pc-month-bar expense"><span style={{ width: `${porcentajeGastos}%` }}/></div>
                <span className="pc-month-open">Ver detalle del mes <span aria-hidden="true">→</span></span>
              </button>;
            })}
          </div>
        </section>
      )}

      {/* VISTA CALENDARIO LABORAL */}
      {vistaActual === 'calendario' && (
        <section className="pc-panel pc-section">
          <div className="pc-section-head">
            <div><span className="pc-eyebrow">PLANIFICACIÓN PERSONAL</span><h2>Calendario laboral</h2><p>Marca vacaciones, días libres y festivos. Los cambios se guardan y sincronizan.</p></div>
          </div>
          <div className="pc-calendar-toolbar"><button onClick={() => setFecha(new Date(year, month - 1, 1))}>‹ Mes anterior</button><strong>{fecha.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' })}</strong><button onClick={() => setFecha(new Date(year, month + 1, 1))}>Mes siguiente ›</button></div>
          <div className="pc-calendar-grid">
            {['L', 'M', 'X', 'J', 'V', 'S', 'D'].map(d => <div className="pc-weekday" key={d}>{d}</div>)}
            {[...Array((new Date(year, month, 1).getDay() + 6) % 7)].map((_, i) => <div key={`empty-${i}`} />)}
            {[...Array(new Date(year, month + 1, 0).getDate())].map((_, i) => {
              const diaReal = i + 1;
              const dateKey = `${year}-${String(month + 1).padStart(2, '0')}-${String(diaReal).padStart(2, '0')}`;
              const marca = calendarioLaboral[dateKey]?.tipo;
              const fechaCelda = new Date(year, month, diaReal);
              const esHoy = new Date().toDateString() === fechaCelda.toDateString();
              const esDomingo = fechaCelda.getDay() === 0;
              const festivo = !marca ? festivoAutomatico(year, month, diaReal) : '';
              const etiqueta = marca === 'vacaciones' ? 'Vacaciones' : marca === 'libre' ? 'Libre' : marca === 'festivo' ? 'Festivo' : festivo;
              return <button key={diaReal} className={`pc-day ${marca ? `pc-day-${marca}` : ''} ${esDomingo ? 'pc-day-sunday' : ''} ${festivo ? 'pc-day-holiday' : ''} ${esHoy ? 'pc-day-today' : ''} ${fechaCalendarioSeleccionada === dateKey ? 'pc-day-selected' : ''}`} onClick={() => setFechaCalendarioSeleccionada(dateKey)} title={etiqueta || (esDomingo ? 'Domingo' : '')}><b>{diaReal}</b>{etiqueta && <small>{etiqueta}</small>}</button>;
            })}
          </div>
          <div className="pc-calendar-legend"><span><i className="hoy"/>Hoy</span><span><i className="domingo"/>Domingos</span><span><i className="automatico"/>Festivos generales</span><span><i className="vacaciones"/>Vacaciones</span><span><i className="libre"/>Día libre</span><span><i className="festivo"/>Festivo personalizado</span></div>
          <div className="pc-day-editor">
            <div className="pc-day-editor-heading"><div><strong>{fechaCalendarioSeleccionada ? new Date(`${fechaCalendarioSeleccionada}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : 'Selecciona un día'}</strong><small>{fechaCalendarioSeleccionada && calendarioLaboral[fechaCalendarioSeleccionada] ? `Marcado como ${calendarioLaboral[fechaCalendarioSeleccionada].tipo}` : 'Selecciona una fecha para consultar su jornada o gestionarla.'}</small></div><button className="pc-go-day" disabled={!fechaCalendarioSeleccionada} onClick={irAlDiaSeleccionado}>📖 Ir a este día</button></div>
            <button className="pc-manage-calendar-toggle" onClick={() => setMostrarGestionCalendario(prev => !prev)} aria-expanded={mostrarGestionCalendario}>{mostrarGestionCalendario ? '✕ Cerrar gestión del calendario' : '⚙️ Gestionar calendario'}</button>
            {mostrarGestionCalendario && <div className="pc-calendar-management"><p>Marca la fecha seleccionada como vacaciones, día libre o festivo. Puedes quitar la marca cuando quieras.</p><div className="pc-day-actions"><button disabled={!fechaCalendarioSeleccionada} onClick={() => marcarDiaLaboral('vacaciones')}>🌴 Vacaciones</button><button disabled={!fechaCalendarioSeleccionada} onClick={() => marcarDiaLaboral('libre')}>☀️ Día libre</button><button disabled={!fechaCalendarioSeleccionada} onClick={() => marcarDiaLaboral('festivo')}>🎉 Festivo</button><button className="pc-clear-day" disabled={!fechaCalendarioSeleccionada} onClick={() => marcarDiaLaboral('ninguno')}>Quitar marca</button></div></div>}
          </div>
        </section>
      )}

      {/* VISTA AJUSTES (INCLUYE CONFIGURACIÓN Y COPIAS DE SEGURIDAD) */}
      {vistaActual === 'ajustes' && (
        <div className="pc-panel pc-section" style={{ padding: '20px', borderRadius: '12px' }}>
          <h2 style={{ textAlign: 'center', marginBottom: '8px', fontSize: '19px', color: '#fff' }}>Configuración General</h2>
          <p style={{ fontSize: '13px', color: '#aaa', marginBottom: '20px', textAlign: 'center' }}>Gastos fijos mensuales y porcentaje de IVA aplicable.</p>
          
          <div className="pc-surface" style={{ borderRadius: '12px', padding: '14px', marginBottom: '18px' }}>
            <h3 style={{ margin: '0 0 10px', color: 'var(--pc-accent)', fontSize: '15px' }}>Personaliza Portacontrol</h3>
            <label style={{ display: 'block', marginBottom: '7px', color: '#ddd', fontSize: '13px' }}>Tema visual</label>
            <div className="pc-theme-picker">
              {[['verde', 'Verde actual', '💚'], ['claro', 'Claro', '☀️'], ['oscuro', 'Oscuro', '🌙'], ['azul-claro', 'Azul claro', '🩵'], ['azul-oscuro', 'Azul oscuro', '💙']].map(([id, label, icon]) => <button key={id} className={temaPortacontrol === id ? 'selected' : ''} onClick={() => setConfig(prev => ({ ...prev, temaPortacontrol: id, colorAcentoPortacontrol: id.includes('azul') ? '#3289ed' : id === 'claro' ? '#3478c8' : id === 'oscuro' ? '#8bb8ff' : '#4CAF50' }))}>{icon} {label}</button>)}
            </div>
            <label style={{ display: 'block', margin: '14px 0 7px', color: '#ddd', fontSize: '13px' }}>Acabado de tarjetas</label>
            <div className="pc-glow-options">
              <label className="pc-toggle-option"><input type="checkbox" checked={bordeIluminadoActivo} onChange={e => setConfig(prev => ({ ...prev, bordeIluminadoActivo: e.target.checked, estiloTarjetas: 'normal' }))}/><span><b>✧ Borde iluminado</b><small>Resplandor alrededor de las tarjetas</small></span></label>
              <label className="pc-toggle-option"><input type="checkbox" checked={tarjetaIluminadaActiva} onChange={e => setConfig(prev => ({ ...prev, tarjetaIluminadaActiva: e.target.checked, estiloTarjetas: 'normal' }))}/><span><b>✦ Tarjeta iluminada</b><small>Color y luz también en el interior</small></span></label>
              <label className="pc-toggle-option"><input type="checkbox" checked={!bordeIluminadoActivo && !tarjetaIluminadaActiva} onChange={() => setConfig(prev => ({ ...prev, bordeIluminadoActivo: false, tarjetaIluminadaActiva: false, estiloTarjetas: 'normal' }))}/><span><b>▢ Aspecto original</b><small>Sin iluminación adicional</small></span></label>
            </div>
            <label className="pc-setting-label">Color de la iluminación</label>
            <input type="color" value={colorLuzTarjetas} onChange={e => setConfig(prev => ({ ...prev, colorLuzTarjetas: e.target.value }))} className="pc-color-input" />
            <label className="pc-setting-label">Intensidad de la iluminación: {['Suave','Media','Alta','Muy alta'][intensidadLuzTarjetas-1] || 'Media'}</label>
            <input className="pc-intensity" type="range" min="1" max="4" step="1" value={intensidadLuzTarjetas} onChange={e => setConfig(prev => ({ ...prev, intensidadLuzTarjetas: Number(e.target.value) }))}/>
            <label className="pc-setting-label">Color de acento personalizado</label>
            <input type="color" value={colorAcentoPortacontrol} onChange={e => setConfig(prev => ({ ...prev, colorAcentoPortacontrol: e.target.value, temaPortacontrol: 'personalizado' }))} style={{ width: '100%', height: '42px', padding: '4px', border: '1px solid #444', borderRadius: '8px', background: '#111' }} />
          </div>

          <div style={{ marginBottom: '16px' }}>
            <label style={{ display: 'block', marginBottom: '6px', fontWeight: 'bold', color: 'var(--pc-accent)', fontSize: '14px' }}>Porcentaje de IVA (%)</label>
            <input type="number" inputMode="decimal" value={config.porcentajeIva} onChange={(e) => setConfig({ ...config, porcentajeIva: parseFloat(e.target.value) || 0 })} style={inputStyle} />
          </div>

          <hr style={{ borderColor: '#333', margin: '20px 0' }}/>

          <h3 style={{ color: 'var(--pc-accent)', fontSize: '16px', margin: '18px 0 12px' }}>Gastos fijos mensuales</h3>
          {(config.gastosFijos || []).map((item) => (
            <div key={item.id} style={{ display: 'grid', gridTemplateColumns: '1fr 105px 38px', gap: '7px', alignItems: 'center', marginBottom: '9px' }}>
              <input aria-label="Concepto de gasto fijo" value={item.concepto} onChange={e => modificarGastoFijo(item.id, 'concepto', e.target.value)} style={{ ...inputStyle, marginBottom: 0 }} />
              <input aria-label="Importe de gasto fijo" type="number" inputMode="decimal" value={item.importe} onChange={e => modificarGastoFijo(item.id, 'importe', e.target.value)} style={{ ...inputStyle, marginBottom: 0 }} />
              <button onClick={() => eliminarGastoFijo(item.id)} title="Eliminar gasto fijo" style={{ height: '43px', border: 0, borderRadius: '8px', background: '#8f2929', color: '#fff', fontWeight: 'bold' }}>×</button>
            </div>
          ))}
          <div className="pc-surface" style={{ borderRadius: '10px', padding: '12px', marginTop: '12px' }}>
            <strong style={{ display: 'block', marginBottom: '10px', color: '#ddd' }}>Añadir otro gasto fijo</strong>
            <input value={nuevoFijoNombre} onChange={e => setNuevoFijoNombre(e.target.value)} placeholder="Concepto (por ejemplo, teléfono)" style={inputStyle} />
            <input type="number" inputMode="decimal" value={nuevoFijoImporte} onChange={e => setNuevoFijoImporte(e.target.value)} placeholder="Importe mensual (€)" style={inputStyle} />
            <button onClick={agregarGastoFijo} style={{ width: '100%', padding: '12px', border: 0, borderRadius: '8px', background: 'var(--pc-accent)', color: '#07130b', fontWeight: 'bold' }}>＋ Añadir gasto fijo</button>
          </div>
          <div style={{ textAlign: 'right', marginTop: '12px', color: '#ddd', fontWeight: 'bold' }}>Total gastos fijos: {totalGastosFijos.toFixed(2)} €</div>

          <hr style={{ borderColor: '#333', margin: '20px 0' }}/>

          <hr style={{ borderColor: '#333', margin: '20px 0' }}/>
          <h3 style={{ textAlign: 'center', fontSize: '16px', marginBottom: '12px', color: 'var(--pc-accent)' }}>☁️ Cuenta y nube</h3>
          {!sesion ? (
            <div className="pc-surface" style={{ borderRadius: '10px', padding: '13px' }}>
              <p style={{ color: '#aaa', fontSize: '12px', textAlign: 'center' }}>Entra con tu correo electrónico y contraseña.</p>
              <input type="email" value={usuarioInput} onChange={e => setUsuarioInput(e.target.value)} autoComplete="email" autoCapitalize="none" placeholder="Correo electrónico" style={inputStyle} />
              <input value={passwordInput} onChange={e => setPasswordInput(e.target.value)} type="password" autoComplete="current-password" placeholder="Contraseña (mínimo 8 caracteres)" style={inputStyle} />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button disabled={nubePendiente} onClick={() => accederCuenta(false)} style={{ padding: '12px 5px', border: 0, borderRadius: '8px', background: 'var(--pc-accent)', fontWeight: 'bold' }}>Iniciar sesión</button>
                <button disabled={nubePendiente} onClick={() => accederCuenta(true)} style={{ padding: '12px 5px', border: '1px solid var(--pc-accent)', borderRadius: '8px', background: '#222', color: '#fff', fontWeight: 'bold' }}>Crear cuenta</button>
              </div>
            </div>
          ) : (
            <div className="pc-surface" style={{ borderRadius: '10px', padding: '13px' }}>
              <p style={{ color: '#b7e5bf', fontSize: '13px' }}>Sesión iniciada. Los datos locales no se han enviado ni sustituido.</p>
              <button disabled={nubePendiente} onClick={() => sincronizarNube('descargar')} style={{ width: '100%', padding: '12px', marginBottom: '8px', border: '1px solid var(--pc-accent)', borderRadius: '8px', background: '#222', color: '#fff', fontWeight: 'bold' }}>Cargar datos de la nube en este dispositivo</button>
              <button disabled={nubePendiente} onClick={() => sincronizarNube('subir')} style={{ width: '100%', padding: '12px', marginBottom: '8px', border: 0, borderRadius: '8px', background: 'var(--pc-accent)', color: '#07130b', fontWeight: 'bold' }}>Guardar los datos de este dispositivo en la nube</button>
              <button onClick={async () => { await supabase.auth.signOut(); setEstadoNube('Sesión cerrada'); }} style={{ width: '100%', padding: '10px', border: '1px solid #555', borderRadius: '8px', background: '#222', color: '#fff' }}>Cerrar sesión</button>
            </div>
          )}
          <p style={{ color: '#aaa', fontSize: '12px', textAlign: 'center', marginTop: '10px' }}>{estadoNube}</p>

          <h3 style={{ textAlign: 'center', fontSize: '16px', margin: '20px 0 12px', color: 'var(--pc-accent)' }}>💾 Copias de Seguridad</h3>
          <p style={{ fontSize: '12px', color: '#aaa', textAlign: 'center', marginBottom: '15px' }}>Exporta tus datos o restáuralos para llevarlos entre el móvil y el ordenador.</p>
          
          <div style={{ display: 'flex', gap: '10px', flexDirection: 'column' }}>
            <button 
              onClick={exportarDatos} 
              style={{ padding: '14px', borderRadius: '8px', background: 'var(--pc-accent)', color: '#000', border: 'none', fontWeight: 'bold', fontSize: '15px', cursor: 'pointer' }}
            >
              📤 Exportar Copia de Seguridad
            </button>

            <label style={{ padding: '14px', borderRadius: '8px', background: '#222', border: '1px solid #333', color: '#fff', fontWeight: 'bold', textAlign: 'center', cursor: 'pointer', fontSize: '15px' }}>
              📥 Restaurar / Importar Copia
              <input type="file" accept=".json,application/json" onChange={importarDatos} style={{ display: 'none' }} />
            </label>
          </div>
        </div>
      )}


    </div>
    <div id="print-report" className="pc-print-only">
      <h1>Portacontrol</h1>
      {modoImpresion === 'diario' && (
        <>
          <div className="print-meta">Resumen diario · {fecha.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
          <div className="print-card">
            <h2>Ingresos</h2>
            <table>
              <thead><tr><th>Concepto</th><th>Importe</th><th>IVA</th></tr></thead>
              <tbody>
                {(datosDia.ingresos || []).map(item => <tr key={item.id}><td>{item.concepto}</td><td>{Number(item.monto || 0).toFixed(2)} €</td><td>{Number(item.iva || 0).toFixed(2)} €</td></tr>)}
                {!(datosDia.ingresos || []).length && <tr><td colSpan="3">Sin ingresos registrados</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="print-card">
            <h2>Gastos</h2>
            <table>
              <thead><tr><th>Concepto</th><th>Importe</th><th>IVA</th></tr></thead>
              <tbody>
                {(datosDia.gastos || []).map(item => <tr key={item.id}><td>{item.concepto}</td><td>{Number(item.monto || 0).toFixed(2)} €</td><td>{Number(item.iva || 0).toFixed(2)} €</td></tr>)}
                {!(datosDia.gastos || []).length && <tr><td colSpan="3">Sin gastos registrados</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="print-card">
            <div className="print-row"><span>Total ingresos</span><strong>{totalIngresosDia.toFixed(2)} €</strong></div>
            <div className="print-row"><span>Total gastos</span><strong>{totalGastosDia.toFixed(2)} €</strong></div>
            <div className="print-row"><span>IVA ingresos / gastos</span><strong>{totalIvaIngresosDia.toFixed(2)} € / {totalIvaGastosDia.toFixed(2)} €</strong></div>
            <div className="print-row print-total"><span>Balance del día</span><strong>{beneficioDia.toFixed(2)} €</strong></div>
          </div>
        </>
      )}
      {modoImpresion === 'mensual' && (
        <>
          <div className="print-meta">Resumen mensual · {fecha.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' })}</div>
          <div className="print-card">
            <div className="print-row"><span>Total facturado (base)</span><strong>{mesActualTotales.tIngresos.toFixed(2)} €</strong></div>
            <div className="print-row"><span>IVA repercutido</span><strong>{mesActualTotales.tIvaRepercutido.toFixed(2)} €</strong></div>
            <div className="print-row"><span>Gastos variables</span><strong>{mesActualTotales.tGastosVariables.toFixed(2)} €</strong></div>
            <div className="print-row"><span>Gastos fijos</span><strong>{mesActualTotales.totalGastosFijos.toFixed(2)} €</strong></div>
            <div className="print-row"><span>IVA soportado</span><strong>{mesActualTotales.tIvaSoportado.toFixed(2)} €</strong></div>
            <div className="print-row"><span>Balance IVA</span><strong>{mesActualTotales.balanceIva.toFixed(2)} €</strong></div>
            <div className="print-row print-total"><span>Beneficio neto</span><strong>{mesActualTotales.beneficioNeto.toFixed(2)} €</strong></div>
          </div>
          <h2>Gastos fijos incluidos</h2>
          <table>
            <thead><tr><th>Concepto</th><th>Importe mensual</th></tr></thead>
            <tbody>
              {(config.gastosFijos || []).map(item => <tr key={item.id}><td>{item.concepto}</td><td>{Number(item.importe || 0).toFixed(2)} €</td></tr>)}
            </tbody>
          </table>
        </>
      )}
      <div className="print-meta" style={{ marginTop: '12mm' }}>Generado desde Portacontrol · {new Date().toLocaleString('es-ES')}</div>
    </div>
    </>
  );
}

export default App;