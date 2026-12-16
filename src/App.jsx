import { useState, useEffect, useRef } from 'react';
import { supabase } from './supabase';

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


  // Primero actualizamos el informe que se va a imprimir y, cuando React
  // ya lo ha pintado en pantalla, abrimos el diálogo de impresión.
  const imprimirInforme = (tipo) => {
    setModoImpresion(tipo);
  };

  useEffect(() => {
    if (!modoImpresion) return;

    let segundoFrame;
    const primerFrame = window.requestAnimationFrame(() => {
      segundoFrame = window.requestAnimationFrame(() => {
        try {
          if (typeof window.print === 'function') {
            window.print();
          } else {
            window.alert('Este navegador no permite imprimir desde la aplicación. Abre Portacontrol en Chrome o Edge para imprimir.');
            setModoImpresion(null);
          }
        } catch (error) {
          console.error('Error al abrir la impresión:', error);
          window.alert('No se ha podido abrir la impresión. Prueba a abrir Portacontrol en Chrome o Edge.');
          setModoImpresion(null);
        }
      });
    });

    return () => {
      window.cancelAnimationFrame(primerFrame);
      if (segundoFrame) window.cancelAnimationFrame(segundoFrame);
    };
  }, [modoImpresion]);

  useEffect(() => {
    const limpiarImpresion = () => setModoImpresion(null);
    window.addEventListener('afterprint', limpiarImpresion);
    return () => window.removeEventListener('afterprint', limpiarImpresion);
  }, []);

  const temaPortacontrol = config.temaPortacontrol || 'verde';
  const colorAcentoPortacontrol = config.colorAcentoPortacontrol || (temaPortacontrol === 'azul' ? '#2585e8' : '#4CAF50');

  const inputStyle = { width: '100%', padding: '12px', borderRadius: '8px', fontSize: '16px', border: '1px solid #333', backgroundColor: '#000', color: '#fff', boxSizing: 'border-box', marginBottom: '10px' };

  return (
    <>
    <style>{`
      .pc-app { --pc-accent: ${colorAcentoPortacontrol}; --pc-accent-soft: color-mix(in srgb, ${colorAcentoPortacontrol} 18%, transparent); }
      .pc-app button { transition: transform .16s ease, box-shadow .18s ease, filter .18s ease; }
      .pc-app button:active { transform: scale(.985); }
      .pc-app input { accent-color: var(--pc-accent); }
      .pc-print-only { display: none; }
      .pc-app { box-sizing: border-box; }
      .pc-app *, .pc-app *::before, .pc-app *::after { box-sizing: border-box; }
      @media screen and (min-width: 760px) {
        #app-shell { max-width: 1240px !important; padding: 28px 34px 42px !important; }
        #app-shell > div:first-child { padding: 20px 24px !important; margin-bottom: 22px !important; border-radius: 16px !important; }
        #app-shell > div:first-child img { width: 58px !important; height: 58px !important; }
        #app-shell > div:first-child h1 { font-size: 24px !important; }
        #app-shell > div:first-child p { font-size: 14px !important; }
        #app-shell > div:nth-child(2) { gap: 10px !important; margin-bottom: 24px !important; }
        #app-shell > div:nth-child(2) button { padding: 15px 12px !important; font-size: 13px !important; border-radius: 11px !important; letter-spacing: .35px; }
        .pc-view-diario, .pc-view-mensual, .pc-view-anual, .pc-view-calendario, .pc-view-ajustes { border-radius: 18px !important; }
        .pc-view-diario { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 18px; align-items: start; }
        .pc-view-diario > :nth-child(1), .pc-view-diario > :nth-child(2), .pc-view-diario > :nth-child(3), .pc-view-diario > :nth-child(6) { grid-column: 1 / -1; }
        .pc-view-diario > :nth-child(1) { padding: 18px 22px !important; }
        .pc-view-diario > :nth-child(1) span { font-size: 19px !important; }
        .pc-view-diario > :nth-child(4), .pc-view-diario > :nth-child(5) { height: 100%; padding: 22px !important; border-radius: 16px !important; }
        .pc-view-diario > :nth-child(4) h3, .pc-view-diario > :nth-child(5) h3 { font-size: 19px !important; }
        .pc-view-diario > :nth-child(4) input, .pc-view-diario > :nth-child(5) input { padding: 14px 16px !important; }
        .pc-view-diario > :nth-child(6) { padding: 22px 26px !important; }
        .pc-view-diario > :nth-child(6) h3 { font-size: 19px !important; }
        .pc-view-mensual { padding: 30px 34px !important; }
        .pc-view-mensual h2, .pc-view-anual h2, .pc-view-calendario h2, .pc-view-ajustes h2 { font-size: 25px !important; }
        .pc-view-mensual > div:not(:last-child) { font-size: 18px !important; }
        .pc-view-mensual > div:last-child { padding: 22px 26px !important; font-size: 22px !important; border-radius: 14px !important; }
        .pc-view-anual { padding: 28px !important; }
        .pc-view-anual > div:not(:first-child) { display: grid !important; grid-template-columns: 1.1fr 1fr 1fr 1fr; gap: 14px; align-items: center; padding: 18px 20px !important; margin: 10px 0; border: 1px solid #303b33; border-radius: 12px; background: #141a16; font-size: 16px !important; }
        .pc-view-anual > div:not(:first-child) span { width: auto !important; min-width: 0 !important; text-align: left !important; }
        .pc-view-calendario { padding: 28px !important; }
        .pc-view-calendario > div:last-child { gap: 10px !important; }
        .pc-view-calendario > div:last-child button { min-height: 105px !important; padding: 30px 8px !important; font-size: 20px !important; border-radius: 13px !important; }
        .pc-view-calendario > div:last-child button span { font-size: 23px !important; }
        .pc-view-ajustes { padding: 30px !important; }
        .pc-view-ajustes input:not([type="checkbox"]):not([type="color"]) { max-width: 100%; }
      }
      @media screen and (min-width: 1200px) {
        #app-shell { max-width: 1440px !important; padding-left: 48px !important; padding-right: 48px !important; }
        .pc-view-diario { gap: 22px; }
        .pc-view-diario > :nth-child(4), .pc-view-diario > :nth-child(5) { padding: 26px !important; }
        .pc-view-calendario > div:last-child button { min-height: 125px !important; }
      }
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
    <div id="app-shell" className={`pc-app pc-theme-${temaPortacontrol}`} style={{ padding: '15px', backgroundColor: '#121212', color: 'white', minHeight: '100vh', fontFamily: 'sans-serif', width: '100%', maxWidth: '480px', margin: '0 auto', boxSizing: 'border-box', '--pc-accent': colorAcentoPortacontrol }}>
      
      {/* Cabecera con el logo */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '15px', marginBottom: '15px', background: '#1a1a1a', padding: '14px 18px', borderRadius: '12px', border: '1px solid #2a2a2a' }}>
        <img src="/logo.png" alt="Logo" style={{ width: '48px', height: '48px', borderRadius: '10px', objectFit: 'cover' }} />
        <div>
          <h1 style={{ fontSize: '17px', margin: 0, color: 'var(--pc-accent)', fontWeight: 'bold' }}>Portacontrol</h1>
          <p style={{ fontSize: '12px', margin: 0, color: '#aaa' }}>Gestión de Autónomo</p>
        </div>
      </div>

      {/* Menú de pestañas */}
      <div style={{ display: 'flex', gap: '4px', marginBottom: '18px' }}>
        {['diario', 'mensual', 'anual', 'calendario', 'ajustes'].map(v => (
          <button key={v} onClick={() => setVistaActual(v)} style={{ flex: 1, padding: '11px 2px', borderRadius: '8px', border: 'none', background: vistaActual === v ? 'var(--pc-accent)' : '#1e1e1e', color: vistaActual === v ? '#000' : 'white', fontWeight: 'bold', textTransform: 'uppercase', fontSize: '10px', cursor: 'pointer' }}>{v}</button>
        ))}
      </div>

      {/* VISTA DIARIO */}
      {vistaActual === 'diario' && (
        <div className="pc-view-diario">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px', background: '#1a1a1a', padding: '14px 20px', borderRadius: '12px', border: '1px solid #2a2a2a' }}>
            <button onClick={() => setFecha(new Date(year, month, fecha.getDate()-1))} style={{fontSize: '22px', background:'none', border:'none', color:'white', cursor: 'pointer', padding: '0 5px'}}>&lt;</button>
            <span style={{ fontWeight: 'bold', fontSize: '15px', color: '#fff', textTransform: 'capitalize' }}>
              {fecha.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' })}
            </span>
            <button onClick={() => setFecha(new Date(year, month, fecha.getDate()+1))} style={{fontSize: '22px', background:'none', border:'none', color:'white', cursor: 'pointer', padding: '0 5px'}}>&gt;</button>
          </div>
          <button onClick={() => imprimirInforme('diario')} style={{ width: '100%', padding: '12px', marginBottom: '14px', border: '1px solid var(--pc-accent)', borderRadius: '10px', background: 'var(--pc-accent-soft)', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}>🖨️ Imprimir resumen del día</button>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#1a1a1a', padding: '12px 16px', borderRadius: '10px', marginBottom: '15px', border: '1px solid #2a2a2a', fontSize: '14px' }}>
            <span>Aplicar IVA ({config.porcentajeIva}%):</span>
            <input type="checkbox" checked={llevaIva} onChange={(e) => setLlevaIva(e.target.checked)} style={{ width: '22px', height: '22px', accentColor: 'var(--pc-accent)', cursor: 'pointer' }} />
          </div>

          <div style={{ background: '#1a1a1a', padding: '16px', borderRadius: '12px', marginBottom: '15px', border: '1px solid var(--pc-accent)' }}>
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

          <div style={{ background: '#1a1a1a', padding: '16px', borderRadius: '12px', border: '1px solid #c62828' }}>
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

          <div style={{ marginTop: '15px', padding: '16px', borderRadius: '12px', background: '#1a1a1a', border: '1px solid #3a3a3a' }}>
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
        <div className="pc-view-mensual" style={{ background: '#1a1a1a', padding: '22px', borderRadius: '12px', border: '1px solid #2a2a2a' }}>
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
        <div className="pc-view-anual" style={{ background: '#1a1a1a', padding: '18px', borderRadius: '12px', border: '1px solid #2a2a2a' }}>
          <h2 style={{ textAlign: 'center', marginBottom: '18px', fontSize: '19px', color: '#fff' }}>Resumen Anual ({year})</h2>
          {['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'].map((nombreMes, index) => {
            const t = calcularTotalesMes(index, year);
            return (
              <div key={nombreMes} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 6px', borderBottom: '1px solid #2a2a2a', fontSize: '14px' }}>
                <span style={{ width: '90px', fontWeight: 'bold', color: '#ddd' }}>{nombreMes}:</span>
                <span style={{ color: 'var(--pc-accent)' }}>Ing: {t.tIngresos.toFixed(0)}€</span>
                <span style={{ color: '#ff4d4d' }}>Gas: {t.tGastosTotales.toFixed(0)}€</span>
                <span style={{ fontWeight: 'bold', color: t.beneficioNeto >= 0 ? 'var(--pc-accent)' : '#ff4d4d', minWidth: '65px', textAlign: 'right' }}>{t.beneficioNeto.toFixed(0)}€</span>
              </div>
            );
          })}
        </div>
      )}

      {/* VISTA CALENDARIO */}
      {vistaActual === 'calendario' && (
        <div className="pc-view-calendario" style={{ background: '#1a1a1a', padding: '18px', borderRadius: '12px', border: '1px solid #2a2a2a' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px' }}>
            <button onClick={() => setFecha(new Date(year, month - 1, 1))} style={{ fontSize: '14px', background: '#222', border: '1px solid #333', color: '#fff', borderRadius: '8px', padding: '9px 14px', cursor: 'pointer', fontWeight: 'bold' }}>&lt; Mes</button>
            <h2 style={{ margin: 0, textTransform: 'capitalize', fontSize: '17px', color: '#ffffff', fontWeight: 'bold', letterSpacing: '0.5px' }}>{fecha.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' })}</h2>
            <button onClick={() => setFecha(new Date(year, month + 1, 1))} style={{ fontSize: '14px', background: '#222', border: '1px solid #333', color: '#fff', borderRadius: '8px', padding: '9px 14px', cursor: 'pointer', fontWeight: 'bold' }}>Mes &gt;</button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '6px' }}>
            {['Lu','Ma','Mi','Ju','Vi','Sa','Do'].map(d => <div key={d} style={{ textAlign: 'center', color: 'var(--pc-accent)', fontSize: '13px', fontWeight: 'bold', paddingBottom: '8px' }}>{d}</div>)}
            {[...Array((new Date(year, month, 1).getDay() + 6) % 7)].map((_, i) => <div key={`empty-${i}`}></div>)}
            {[...Array(new Date(year, month + 1, 0).getDate())].map((_, i) => {
              const diaReal = i + 1;
              const esHoy = new Date().toDateString() === new Date(year, month, diaReal).toDateString();

              return (
                <button 
                  key={diaReal} 
                  onClick={() => { setFecha(new Date(year, month, diaReal)); setVistaActual('diario'); }} 
                  style={{ 
                    padding: '24px 2px', 
                    backgroundColor: esHoy ?  'color-mix(in srgb, var(--pc-accent) 24%, #121212)'  : '#141c16', 
                    border: esHoy ? '2px solid var(--pc-accent)' : '1px solid #1e3d25', 
                    borderRadius: '10px', 
                    color: 'white', 
                    display: 'flex', 
                    flexDirection: 'column', 
                    alignItems: 'center', 
                    justifyContent: 'center',
                    cursor: 'pointer',
                    minHeight: '75px',
                    boxShadow: esHoy ? '0 0 12px rgba(76, 175, 80, 0.6)' : 'none'
                  }}>
                  <span style={{ fontWeight: '900', fontSize: esHoy ? '20px' : '17px', color: esHoy ? 'var(--pc-accent)' : '#ffffff' }}>{diaReal}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* VISTA AJUSTES (INCLUYE CONFIGURACIÓN Y COPIAS DE SEGURIDAD) */}
      {vistaActual === 'ajustes' && (
        <div className="pc-view-ajustes" style={{ background: '#1a1a1a', padding: '20px', borderRadius: '12px', border: '1px solid #2a2a2a' }}>
          <h2 style={{ textAlign: 'center', marginBottom: '8px', fontSize: '19px', color: '#fff' }}>Configuración General</h2>
          <p style={{ fontSize: '13px', color: '#aaa', marginBottom: '20px', textAlign: 'center' }}>Gastos fijos mensuales y porcentaje de IVA aplicable.</p>
          
          <div style={{ background: '#111', border: '1px solid #333', borderRadius: '12px', padding: '14px', marginBottom: '18px' }}>
            <h3 style={{ margin: '0 0 10px', color: 'var(--pc-accent)', fontSize: '15px' }}>Personaliza Portacontrol</h3>
            <label style={{ display: 'block', marginBottom: '7px', color: '#ddd', fontSize: '13px' }}>Tema visual</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <button onClick={() => setConfig(prev => ({ ...prev, temaPortacontrol: 'verde', colorAcentoPortacontrol: '#4CAF50' }))} style={{ padding: '11px', borderRadius: '9px', border: temaPortacontrol === 'verde' ? '2px solid #4CAF50' : '1px solid #444', background: '#17321e', color: '#fff', fontWeight: 'bold' }}>💚 Pro Verde</button>
              <button onClick={() => setConfig(prev => ({ ...prev, temaPortacontrol: 'azul', colorAcentoPortacontrol: '#2585e8' }))} style={{ padding: '11px', borderRadius: '9px', border: temaPortacontrol === 'azul' ? '2px solid #2585e8' : '1px solid #444', background: '#142b45', color: '#fff', fontWeight: 'bold' }}>💙 Pro Azul</button>
            </div>
            <label style={{ display: 'block', margin: '12px 0 7px', color: '#ddd', fontSize: '13px' }}>Color de acento personalizado</label>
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
          <div style={{ background: '#111', border: '1px solid #333', borderRadius: '10px', padding: '12px', marginTop: '12px' }}>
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
            <div style={{ background: '#111', border: '1px solid #333', borderRadius: '10px', padding: '13px' }}>
              <p style={{ color: '#aaa', fontSize: '12px', textAlign: 'center' }}>Entra con tu correo electrónico y contraseña.</p>
              <input type="email" value={usuarioInput} onChange={e => setUsuarioInput(e.target.value)} autoComplete="email" autoCapitalize="none" placeholder="Correo electrónico" style={inputStyle} />
              <input value={passwordInput} onChange={e => setPasswordInput(e.target.value)} type="password" autoComplete="current-password" placeholder="Contraseña (mínimo 8 caracteres)" style={inputStyle} />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button disabled={nubePendiente} onClick={() => accederCuenta(false)} style={{ padding: '12px 5px', border: 0, borderRadius: '8px', background: 'var(--pc-accent)', fontWeight: 'bold' }}>Iniciar sesión</button>
                <button disabled={nubePendiente} onClick={() => accederCuenta(true)} style={{ padding: '12px 5px', border: '1px solid var(--pc-accent)', borderRadius: '8px', background: '#222', color: '#fff', fontWeight: 'bold' }}>Crear cuenta</button>
              </div>
            </div>
          ) : (
            <div style={{ background: '#111', border: '1px solid var(--pc-accent)', borderRadius: '10px', padding: '13px' }}>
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