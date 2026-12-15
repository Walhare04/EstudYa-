/* ============================================================
   TRACKER MUSICAL TDAH — app.js
   Lógica de la aplicación (compatible con file://, sin módulos ni fetch).
   Dependencias: window.PLAN_MUSICAL (plan-data.js) y el DOM de index.html.

   Reglas clave:
   - Fechas SIEMPRE locales: new Date(anio, mesIndex, dia). Nunca convertir la fecha pasando por UTC.
   - localStorage SIEMPRE en try/catch.
   - Semana del plan: Math.floor(diasTranscurridos / 7) + 1, acotado 1..12.
   ============================================================ */

(function () {
  'use strict';

  /* ---------- Constantes del plan ---------- */
  var INICIO_ANIO = 2026;
  var INICIO_MES = 11; // diciembre (mesIndex: 0-11)
  var INICIO_DIA = 21;
  var TOTAL_SEMANAS = 12;

  var DIAS_SEMANA = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
    'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

  var CLAVE_SESIONES = 'tracker-musical-sesiones';
  var CLAVE_CONFIG = 'tracker-musical-config';

  /* ---------- Estado de la aplicación ---------- */
  var estado = {
    perfilActivo: 'guitarra',
    fechaSimulada: null,      // string "AAAA-MM-DD" o null (hoy real)
    turnoActivo: 'manana',   // 'manana' | 'tarde'
    dia: null,               // objeto día actual de PLAN_MUSICAL
    temporizador: {
      corriendo: false,
      bloqueIndice: 0,       // micro-bloque en curso (base 0)
      segundosRestantes: 0,  // segundos del bloque en curso
      bloques: [],           // [{ texto, minutos }]
      intervalo: null,       // id de setInterval
      turnoOrigen: null,     // 'manana' | 'tarde' | 'extra'
      perfilOrigen: null,    // perfil al iniciar la sesion (para guardar sin mezclar)
      fechaOrigen: null,     // "AAAA-MM-DD" al iniciar la sesion
      segundosAcumulados: 0  // tiempo real practicado en esta sesión viva
    }
  };

  /* ---------- Utilidades de fecha (SIEMPRE locales) ---------- */

  // Convierte Date local a "AAAA-MM-DD" sin pasar por UTC.
  function aCadenaLocal(fecha) {
    var anio = fecha.getFullYear();
    var mes = ('0' + (fecha.getMonth() + 1)).slice(-2);
    var dia = ('0' + fecha.getDate()).slice(-2);
    return anio + '-' + mes + '-' + dia;
  }

  // Convierte "AAAA-MM-DD" a Date LOCAL (evita el desfase UTC de new Date("...")).
  function deCadenaLocal(cadena) {
    var partes = cadena.split('-');
    return new Date(parseInt(partes[0], 10), parseInt(partes[1], 10) - 1, parseInt(partes[2], 10));
  }

  // Diferencia en días calendario locales entre dos fechas (sin horas).
  function diasEntre(inicio, fin) {
    var a = new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate());
    var b = new Date(fin.getFullYear(), fin.getMonth(), fin.getDate());
    return Math.round((b - a) / 86400000);
  }

  // Fecha de hoy según el reloj local del navegador.
  function hoyLocal() {
    var ahora = new Date();
    return new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
  }

  // Fecha que la app debe mostrar (hoy real o simulada).
  function fechaVisible() {
    if (estado.fechaSimulada) return deCadenaLocal(estado.fechaSimulada);
    return hoyLocal();
  }

  // Semana del plan (1-12) para una fecha dada. 0 si aún no inicia.
  function semanaDePlan(fecha) {
    var inicio = new Date(INICIO_ANIO, INICIO_MES, INICIO_DIA);
    var transcurridos = diasEntre(inicio, fecha);
    if (transcurridos < 0) return 0;
    return Math.min(Math.floor(transcurridos / 7) + 1, TOTAL_SEMANAS);
  }

  // Formato legible: "2 h 15 min" o "45 min".
  function formatearMinutos(min) {
    if (min <= 0) return '0 min';
    if (min < 60) return min + ' min';
    var horas = Math.floor(min / 60);
    var resto = min % 60;
    if (resto === 0) return horas + ' h';
    return horas + ' h ' + resto + ' min';
  }

  // Fecha larga legible: "Lunes 21 de diciembre de 2026".
  function fechaLarga(fecha) {
    return DIAS_SEMANA[fecha.getDay()] + ' ' + fecha.getDate() +
      ' de ' + MESES[fecha.getMonth()] + ' de ' + fecha.getFullYear();
  }

  /* ---------- Almacenamiento (con try/catch) ---------- */

  function leerSesiones() {
    try {
      var crudo = localStorage.getItem(CLAVE_SESIONES);
      if (!crudo) return [];
      var datos = JSON.parse(crudo);
      return Array.isArray(datos) ? datos : [];
    } catch (e) {
      return [];
    }
  }

  function guardarSesiones(sesiones) {
    try {
      localStorage.setItem(CLAVE_SESIONES, JSON.stringify(sesiones));
    } catch (e) {
      // Silencioso: la app sigue funcionando aunque no pueda persistir.
    }
  }

  function leerConfig() {
    try {
      var crudo = localStorage.getItem(CLAVE_CONFIG);
      if (crudo) {
        var datos = JSON.parse(crudo);
        if (datos && (datos.perfilActivo === 'guitarra' || datos.perfilActivo === 'piano')) {
          return datos;
        }
      }
    } catch (e) { /* valor corrupto: usar valores por defecto */ }
    return { perfilActivo: 'guitarra' };
  }

  function guardarConfig(config) {
    try {
      localStorage.setItem(CLAVE_CONFIG, JSON.stringify(config));
    } catch (e) { /* silencioso */ }
  }

  /* ---------- Cálculo del día en el plan ---------- */

  function obtenerPerfil() {
    return window.PLAN_MUSICAL.perfiles[estado.perfilActivo];
  }

  function obtenerDiaDePlan(fecha) {
    var cadena = aCadenaLocal(fecha);
    var dias = obtenerPerfil().dias;
    for (var i = 0; i < dias.length; i++) {
      if (dias[i].fecha === cadena) return dias[i];
    }
    return null;
  }

  // Micro-bloques del turno indicado del día dado.
  // Mañana: microBloques reales del Excel (variable: 2, 3 o 4 bloques).
  // Tarde: la descripción se divide en 2 partes de 15 min si hay "+" (consolidación).
  function bloquesDelTurno(dia, turno) {
    if (!dia || dia.esDescanso) return [];
    if (turno === 'manana') {
      return (dia.manana.microBloques || []).map(function (texto) {
        return { texto: texto, minutos: extraerMinutos(texto) };
      });
    }
    // Tarde (30 min): dividir por " + " en partes iguales de consolidación.
    var descripcion = dia.tarde.descripcion || '';
    var partes = descripcion.split(' + ');
    var porParte = Math.max(1, Math.round(30 / partes.length));
    return partes.map(function (texto) {
      return { texto: texto, minutos: porParte };
    });
  }

  // Extrae "(15m)" -> 15. Si no hay marca, devuelve 15 por defecto.
  function extraerMinutos(texto) {
    var match = texto && texto.match(/\((\d+)m\)/);
    return match ? parseInt(match[1], 10) : 15;
  }

  /* ---------- Referencias del DOM ---------- */

  function $(id) { return document.getElementById(id); }

  var ui = {};
  function cachearDom() {
    ui.fechaActual = $('fecha-actual');
    ui.chipSemana = $('chip-semana');
    ui.chipEtapa = $('chip-etapa');
    ui.inputFechaSimulada = $('input-fecha-simulada');
    ui.btnAplicarFecha = $('btn-aplicar-fecha');
    ui.btnUsarHoy = $('btn-usar-hoy');
    ui.btnPerfilGuitarra = $('btn-perfil-guitarra');
    ui.btnPerfilPiano = $('btn-perfil-piano');
    ui.vistaPreparacion = $('vista-preparacion');
    ui.cuentaRegresiva = $('cuenta-regresiva');
    ui.btnProbarSemana1 = $('btn-probar-semana1');
    ui.vistaDescanso = $('vista-descanso');
    ui.sugerenciaDescanso = $('sugerencia-descanso');
    ui.btnPracticaLibre = $('btn-practica-libre');
    ui.vistaPractica = $('vista-practica');
    ui.turnoEtiqueta = $('turno-etiqueta');
    ui.turnoTitulo = $('turno-titulo');
    ui.etapaDia = $('etapa-dia');
    ui.listaMicrobloques = $('lista-microbloques');
    ui.detalleTarde = $('detalle-tarde');
    ui.detalleTardeResumen = $('detalle-tarde-resumen');
    ui.detalleTardeTexto = $('detalle-tarde-texto');
    ui.enlaceYoutube = $('enlace-youtube');
    ui.videoTitulo = $('video-titulo');
    ui.btnTurnoManana = $('btn-turno-manana');
    ui.btnTurnoTarde = $('btn-turno-tarde');
    ui.displayTemporizador = $('display-temporizador');
    ui.bloqueActual = $('bloque-actual');
    ui.segmentosTemporizador = $('segmentos-temporizador');
    ui.btnIniciar = $('btn-iniciar');
    ui.btnPausar = $('btn-pausar');
    ui.btnReiniciar = $('btn-reiniciar');
    ui.confirmacion = $('confirmacion');
    ui.btnSeguirEstudiando = $('btn-seguir-estudiando');
    ui.btnFinalizarHoy = $('btn-finalizar-hoy');
    ui.totalManana = $('total-manana');
    ui.totalTarde = $('total-tarde');
    ui.totalSemana = $('total-semana');
    ui.barraRelleno = $('barra-relleno');
    ui.barraProgreso = $('barra-progreso');
    ui.resumenSemanaNumero = $('resumen-semana-numero');
    ui.tarjetaTemporizador = $('temporizador');
  }

  /* ---------- Renderizado ---------- */

  function mostrarVista(nombre) {
    // nombre: 'preparacion' | 'descanso' | 'practica'
    ui.vistaPreparacion.hidden = nombre !== 'preparacion';
    ui.vistaDescanso.hidden = nombre !== 'descanso';
    ui.vistaPractica.hidden = nombre !== 'practica';
    // El temporizador solo se muestra en dias de practica (incluida la libre):
    // en descanso no debe sentirse como una obligacion pendiente.
    ui.tarjetaTemporizador.hidden = nombre !== 'practica';
  }

  function actualizarCabecera(fecha) {
    ui.fechaActual.textContent = fechaLarga(fecha);

    var semana = semanaDePlan(fecha);
    if (semana === 0) {
      ui.chipSemana.textContent = 'Antes del inicio · Semana 1 el 21/12/2026';
      ui.chipEtapa.textContent = 'Preparación';
      return;
    }
    ui.chipSemana.textContent = 'Semana ' + semana + ' de 12';
    ui.chipEtapa.textContent = etapaNombre(semana);
  }

  function etapaNombre(semana) {
    var etapas = obtenerPerfil().etapas;
    for (var i = 0; i < etapas.length; i++) {
      if (etapas[i].semanas.indexOf(semana) !== -1) return etapas[i].nombre;
    }
    return 'Etapa —';
  }

  function renderizarDia(fecha) {
    var dia = obtenerDiaDePlan(fecha);
    estado.dia = dia;

    // Actualizar cabecera con la etapa del día.
    actualizarCabecera(fecha);

    // El resumen semanal se actualiza SIEMPRE (independiente de la vista).
    renderizarResumenSemanal();

    if (!dia) {
      // Fecha fuera del plan: antes del 21/12/2026 o después del 14/03/2027.
      var inicio = new Date(INICIO_ANIO, INICIO_MES, INICIO_DIA);
      mostrarVista('preparacion');
      if (diasEntre(inicio, fecha) < 0) {
        // Antes del inicio: cuenta regresiva al arranque.
        var faltan = Math.abs(diasEntre(inicio, fecha));
        ui.cuentaRegresiva.textContent = 'Faltan ' + faltan +
          (faltan === 1 ? ' día' : ' días') + ' para comenzar. ¡Prepara tu instrumento con calma!';
        ui.btnProbarSemana1.textContent = 'Probar cómo será la Semana 1';
      } else {
        // Después del fin del cronograma.
        ui.cuentaRegresiva.textContent = '¡Plan completado! 🎉 El cronograma terminó el 14 de marzo de 2027.';
        ui.btnProbarSemana1.textContent = 'Revisar la Semana 12';
      }
      ocultarConfirmacion();
      resetearTemporizador();
      return;
    }

    if (dia.esDescanso) {
      mostrarVista('descanso');
      ui.sugerenciaDescanso.textContent = dia.tarde.descripcion || 'Escucha música que te guste para educar el oído.';
      ocultarConfirmacion();
      detenerTemporizador();
      resetearTemporizador();
      return;
    }

    // Día de práctica.
    mostrarVista('practica');
    ui.etapaDia.textContent = dia.etapa;

    // Turno sugerido: solo si la fecha visible ES hoy se usa la hora real
    // (<12:00 manana, luego tarde). Al simular otro dia no hay "hora" del
    // plan, asi que se abre siempre en Manana para explorar con calma.
    var esHoy = aCadenaLocal(fecha) === aCadenaLocal(hoyLocal());
    var ahora = new Date();
    estado.turnoActivo = (esHoy && ahora.getHours() >= 12) ? 'tarde' : 'manana';

    renderizarTurno();
    renderizarVideo(dia);
    renderizarResumenSemanal();
  }

  function renderizarTurno() {
    var dia = estado.dia;
    var turno = estado.turnoActivo;

    ui.turnoEtiqueta.textContent = 'Turno ' + (turno === 'manana' ? 'Mañana' : 'Tarde');
    ui.turnoEtiqueta.className = 'estado__turno ' +
      (turno === 'manana' ? 'estado__turno--manana' : 'estado__turno--tarde');
    ui.turnoTitulo.textContent = (turno === 'manana' ? 'Mañana · 10:00 a. m. · 45 min'
      : 'Tarde · 3:00 p. m. · 30 min');

    // Micro-bloques reales del turno.
    var bloques = bloquesDelTurno(dia, turno);
    ui.listaMicrobloques.innerHTML = '';
    bloques.forEach(function (bloque) {
      var li = document.createElement('li');
      li.className = 'microbloque';

      var numero = document.createElement('span');
      numero.className = 'microbloque__numero';
      numero.textContent = bloques.indexOf(bloque) + 1;

      var texto = document.createElement('span');
      texto.className = 'microbloque__texto';
      texto.textContent = bloque.texto.replace(/\s*\(\d+m\)\s*$/, '');

      var minutos = document.createElement('span');
      minutos.className = 'microbloque__minutos';
      minutos.textContent = bloque.minutos + ' min';

      li.appendChild(numero);
      li.appendChild(texto);
      li.appendChild(minutos);
      ui.listaMicrobloques.appendChild(li);
    });

    // Detalle del otro turno (plegado, para mantener un solo foco).
    var otro = turno === 'manana' ? dia.tarde : dia.manana;
    ui.detalleTardeResumen.textContent = turno === 'manana'
      ? 'Clase de la tarde (3:00 p. m. · 30 min)'
      : 'Clase de la mañana (10:00 a. m. · 45 min)';
    ui.detalleTardeTexto.textContent = otro.descripcion;

    // Chips del temporizador.
    ui.btnTurnoManana.setAttribute('aria-pressed', turno === 'manana' ? 'true' : 'false');
    ui.btnTurnoTarde.setAttribute('aria-pressed', turno === 'tarde' ? 'true' : 'false');

    // Preparar temporizador del turno.
    prepararTemporizador(bloques, turno);
  }

  function renderizarVideo(dia) {
    if (dia.video && dia.video.url) {
      ui.enlaceYoutube.href = dia.video.url;
      ui.enlaceYoutube.hidden = false;
      ui.videoTitulo.textContent = dia.video.titulo || '';
    } else {
      ui.enlaceYoutube.hidden = true;
      ui.videoTitulo.textContent = '';
    }
  }

  /* ---------- Resumen semanal (Mañana vs. Tarde) ---------- */

  function minutosDeSesion(sesion) {
    return typeof sesion.minutos === 'number' && sesion.minutos > 0 ? sesion.minutos : 0;
  }

  function renderizarResumenSemanal() {
    var semana = semanaDePlan(fechaVisible()) || 1;
    var sesiones = leerSesiones();

    var totalManana = 0;
    var totalTarde = 0;
    var totalExtra = 0;

    sesiones.forEach(function (s) {
      if (s.perfil !== estado.perfilActivo || s.semana !== semana) return;
      var min = minutosDeSesion(s);
      if (s.turno === 'manana') totalManana += min;
      else if (s.turno === 'tarde') totalTarde += min;
      else totalExtra += min;
    });

    ui.resumenSemanaNumero.textContent = '(Semana ' + semana + ')';
    ui.totalManana.textContent = formatearMinutos(totalManana);
    ui.totalTarde.textContent = formatearMinutos(totalTarde);

    var total = totalManana + totalTarde + totalExtra;
    ui.totalSemana.textContent = formatearMinutos(total);

    // Meta semanal: 5 días × (45 + 30) = 375 min.
    var meta = 375;
    var porcentaje = Math.min(100, Math.round((total / meta) * 100));
    ui.barraRelleno.style.width = porcentaje + '%';
    ui.barraProgreso.setAttribute('aria-valuenow', String(porcentaje));
  }

  /* ---------- Temporizador ---------- */

  function prepararTemporizador(bloques, turno) {
    // Guardar el avance de la sesion anterior antes de descartar su estado
    // (p. ej. al cambiar de turno, perfil o fecha con el temporizador en curso).
    guardarSesionAlCerrar(false);
    detenerTemporizador();
    estado.temporizador.bloques = bloques;
    estado.temporizador.bloqueIndice = 0;
    estado.temporizador.turnoOrigen = turno;
    estado.temporizador.perfilOrigen = estado.perfilActivo;
    estado.temporizador.fechaOrigen = aCadenaLocal(fechaVisible());
    estado.temporizador.segundosAcumulados = 0;
    if (bloques.length > 0) {
      estado.temporizador.segundosRestantes = bloques[0].minutos * 60;
    }
    pintarTemporizador();
    pintarSegmentos();
    ocultarConfirmacion();
  }

  function pintarTemporizador() {
    var seg = estado.temporizador.segundosRestantes;
    var mm = Math.floor(seg / 60);
    var ss = seg % 60;
    ui.displayTemporizador.textContent =
      ('0' + mm).slice(-2) + ':' + ('0' + ss).slice(-2);

    var total = estado.temporizador.bloques.length;
    if (total === 0) {
      ui.bloqueActual.textContent = 'Bloque — de —';
    } else {
      var idx = Math.min(estado.temporizador.bloqueIndice, total - 1);
      ui.bloqueActual.textContent = 'Bloque ' + (idx + 1) + ' de ' + total;
    }
  }

  function pintarSegmentos() {
    ui.segmentosTemporizador.innerHTML = '';
    var t = estado.temporizador;
    var bloques = t.bloques;
    for (var i = 0; i < bloques.length; i++) {
      var punto = document.createElement('span');
      punto.className = 'segmento';
      if (i < t.bloqueIndice ||
        (i === t.bloqueIndice && t.segundosRestantes === 0)) {
        punto.classList.add('segmento--completado');
      } else if (i === t.bloqueIndice) {
        punto.classList.add('segmento--activo');
      }
      ui.segmentosTemporizador.appendChild(punto);
    }
    pintarBloquesLista();
  }

  // Marca en la lista visible que bloque va activo y cuales ya se completaron.
  function pintarBloquesLista() {
    var t = estado.temporizador;
    var hijos = ui.listaMicrobloques.children;
    for (var i = 0; i < hijos.length; i++) {
      hijos[i].classList.remove('microbloque--activo');
      hijos[i].classList.remove('microbloque--completado');
      if (i < t.bloqueIndice ||
        (i === t.bloqueIndice && t.bloques.length > 0 && t.segundosRestantes === 0)) {
        hijos[i].classList.add('microbloque--completado');
      } else if (i === t.bloqueIndice && t.bloques.length > 0) {
        hijos[i].classList.add('microbloque--activo');
      }
    }
  }

  function iniciarTemporizador() {
    var t = estado.temporizador;
    if (t.corriendo || t.bloques.length === 0) return;
    t.corriendo = true;
    t.intervalo = setInterval(ticTemporizador, 1000);
    pintarSegmentos();
    ui.btnPausar.focus();
  }

  function ticTemporizador() {
    var t = estado.temporizador;
    t.segundosRestantes--;
    t.segundosAcumulados++;

    if (t.segundosRestantes > 0) {
      pintarTemporizador();
      return;
    }

    // Bloque completado.
    detenerTemporizador();
    pintarTemporizador();
    pintarSegmentos();
    sonarAlertaSuave();
    mostrarConfirmacion();
  }

  function pausarTemporizador() {
    if (!estado.temporizador.corriendo) return;
    detenerTemporizador();
    pintarSegmentos();
    ui.btnIniciar.focus();
  }

  function reiniciarTemporizador() {
    var t = estado.temporizador;
    if (t.bloques.length === 0) return;
    t.bloqueIndice = 0;
    t.segundosRestantes = t.bloques[0].minutos * 60;
    t.segundosAcumulados = 0;
    t.corriendo = false;
    clearInterval(t.intervalo);
    t.intervalo = null;
    pintarTemporizador();
    pintarSegmentos();
    ocultarConfirmacion();
  }

  function detenerTemporizador() {
    var t = estado.temporizador;
    t.corriendo = false;
    if (t.intervalo !== null) {
      clearInterval(t.intervalo);
      t.intervalo = null;
    }
  }

  function resetearTemporizador() {
    // Guardar el avance antes de limpiar (p. ej. al pasar a un dia de descanso).
    guardarSesionAlCerrar(false);
    var t = estado.temporizador;
    detenerTemporizador();
    t.bloques = [];
    t.bloqueIndice = 0;
    t.segundosRestantes = 0;
    t.segundosAcumulados = 0;
    t.turnoOrigen = null;
    t.perfilOrigen = null;
    t.fechaOrigen = null;
    pintarTemporizador();
    pintarSegmentos();
  }

  /* ---------- Confirmación "¿Seguir estudiando?" ---------- */

  function mostrarConfirmacion() {
    ui.confirmacion.hidden = false;
    ui.btnSeguirEstudiando.focus();
    // Desplazar hasta el dialogo sin perder el foco visual (respetando movimiento reducido).
    var reducirMovimiento = window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    ui.confirmacion.scrollIntoView({
      behavior: reducirMovimiento ? 'auto' : 'smooth',
      block: 'nearest'
    });
  }

  function ocultarConfirmacion() {
    ui.confirmacion.hidden = true;
  }

  // "Seguir con el siguiente bloque": si hay mas, guarda el avance y continua;
  // si era el ultimo bloque, cierra el turno marcando la sesion como completada.
  function seguirEstudiando() {
    var t = estado.temporizador;
    if (t.bloqueIndice < t.bloques.length - 1) {
      guardarSesionAlCerrar(false);
      t.bloqueIndice++;
      t.segundosRestantes = t.bloques[t.bloqueIndice].minutos * 60;
      ocultarConfirmacion();
      pintarTemporizador();
      pintarSegmentos();
      iniciarTemporizador();
    } else {
      finalizarPorHoy();
    }
  }

  // "Finalizar por hoy": guarda el tiempo real acumulado y cierra el turno.
  function finalizarPorHoy() {
    guardarSesionAlCerrar(true);
    var t = estado.temporizador;
    detenerTemporizador();
    t.bloques = [];
    t.bloqueIndice = 0;
    t.segundosRestantes = 0;
    t.turnoOrigen = null;
    t.perfilOrigen = null;
    t.fechaOrigen = null;
    pintarTemporizador();
    pintarSegmentos();
    ocultarConfirmacion();
    renderizarResumenSemanal();
    ui.btnIniciar.focus();
  }

  // Guarda (o actualiza) la sesión de HOY con los minutos reales practicados.
  // cierreCompleto=true registra todo el turno; false guarda el avance actual.
  function guardarSesionAlCerrar(cierreCompleto) {
    var t = estado.temporizador;
    if (t.turnoOrigen === null || t.segundosAcumulados === 0) return;

    var minutos = Math.max(1, Math.round(t.segundosAcumulados / 60));
    if (cierreCompleto) {
      var totalBloques = 0;
      t.bloques.forEach(function (b) { totalBloques += b.minutos; });
      minutos = Math.max(minutos, Math.min(totalBloques, minutos));
    }

    // La sesion se atribuye al perfil/fecha de origen (los que tenia al
    // iniciar), aunque el usuario haya cambiado de perfil o de fecha.
    var perfilSesion = t.perfilOrigen || estado.perfilActivo;
    var cadena = t.fechaOrigen || aCadenaLocal(fechaVisible());
    var semana = semanaDePlan(deCadenaLocal(cadena)) || 1;
    var sesiones = leerSesiones();

    // Buscar una sesión de hoy mismo, mismo perfil y turno para actualizarla.
    var existente = null;
    for (var i = 0; i < sesiones.length; i++) {
      var s = sesiones[i];
      if (s.perfil === perfilSesion && s.fecha === cadena &&
        s.turno === t.turnoOrigen) {
        existente = s;
        break;
      }
    }

    if (existente) {
      existente.minutos = (existente.minutos || 0) + minutos;
      existente.completado = cierreCompleto;
    } else {
      sesiones.push({
        id: Date.now(),
        perfil: perfilSesion,
        fecha: cadena,
        semana: semana,
        turno: t.turnoOrigen,
        minutos: minutos,
        completado: cierreCompleto
      });
    }
    guardarSesiones(sesiones);
    t.segundosAcumulados = 0;
  }

  /* ---------- Alerta sonora suave (Web Audio, sin archivos) ---------- */

  function sonarAlertaSuave() {
    try {
      var contexto = new (window.AudioContext || window.webkitAudioContext)();
      if (contexto.state === 'suspended' && contexto.resume) {
        var promesa = contexto.resume();
        if (promesa && promesa.catch) promesa.catch(function () { /* sin audio */ });
      }
      var oscilador = contexto.createOscillator();
      var ganancia = contexto.createGain();
      oscilador.type = 'sine';
      oscilador.frequency.value = 523.25; // Do5 suave
      ganancia.gain.setValueAtTime(0.0001, contexto.currentTime);
      ganancia.gain.exponentialRampToValueAtTime(0.2, contexto.currentTime + 0.05);
      ganancia.gain.exponentialRampToValueAtTime(0.0001, contexto.currentTime + 1.2);
      oscilador.connect(ganancia);
      ganancia.connect(contexto.destination);
      oscilador.start();
      oscilador.stop(contexto.currentTime + 1.3);
    } catch (e) { /* sin audio: la confirmación visual es suficiente */ }
  }

  /* ---------- Perfiles y simulación ---------- */

  function activarPerfil(idPerfil) {
    if (idPerfil !== 'guitarra' && idPerfil !== 'piano') return;
    estado.perfilActivo = idPerfil;
    guardarConfig({ perfilActivo: idPerfil });

    ui.btnPerfilGuitarra.setAttribute('aria-pressed', idPerfil === 'guitarra' ? 'true' : 'false');
    ui.btnPerfilPiano.setAttribute('aria-pressed', idPerfil === 'piano' ? 'true' : 'false');

    renderizarDia(fechaVisible());
  }

  function aplicarFechaSimulada() {
    var valor = ui.inputFechaSimulada.value;
    if (!valor) return;
    estado.fechaSimulada = valor;
    renderizarDia(fechaVisible());
  }

  function volverAHoy() {
    estado.fechaSimulada = null;
    ui.inputFechaSimulada.value = '';
    renderizarDia(fechaVisible());
  }

  // Boton contextual segun la fecha QUE SE ESTA VIENDO (no la real):
  // antes del inicio prueba la Semana 1; despues del fin, la Semana 12.
  function probarSemanaPrevia() {
    var visible = fechaVisible();
    var fin = deCadenaLocal('2027-03-14');
    if (diasEntre(fin, visible) > 0) {
      estado.fechaSimulada = '2027-03-08'; // lunes de la Semana 12
    } else {
      estado.fechaSimulada = '2026-12-21'; // lunes de la Semana 1
    }
    renderizarDia(fechaVisible());
  }

  /* ---------- Práctica libre (días de descanso, opcional) ---------- */

  function iniciarPracticaLibre() {
    // Bloque único de 30 minutos, turno "extra" (no cuenta como clase obligatoria).
    estado.turnoActivo = 'tarde';
    estado.dia = estado.dia || obtenerDiaDePlan(fechaVisible());

    var dia = estado.dia;
    if (dia) {
      ui.etapaDia.textContent = dia.etapa;
      renderizarVideo(dia);
    }

    mostrarVista('practica');
    ui.turnoEtiqueta.textContent = 'Práctica libre (opcional)';
    ui.turnoEtiqueta.className = 'estado__turno';
    ui.turnoTitulo.textContent = 'Toca lo que te haga feliz · 30 min';
    ui.listaMicrobloques.innerHTML = '';
    ui.detalleTardeResumen.textContent = 'Práctica libre (sin estructura)';
    ui.detalleTardeTexto.textContent = 'Sin estructura: elige una canción, un acorde o simplemente explora tu instrumento.';

    var bloques = [{ texto: 'Práctica libre', minutos: 30 }];
    prepararTemporizador(bloques, 'extra');
  }

  /* ---------- Cableado de eventos ---------- */

  function conectarEventos() {
    ui.btnPerfilGuitarra.addEventListener('click', function () { activarPerfil('guitarra'); });
    ui.btnPerfilPiano.addEventListener('click', function () { activarPerfil('piano'); });

    ui.btnAplicarFecha.addEventListener('click', aplicarFechaSimulada);
    ui.btnUsarHoy.addEventListener('click', volverAHoy);
    ui.btnProbarSemana1.addEventListener('click', probarSemanaPrevia);

    ui.btnPracticaLibre.addEventListener('click', iniciarPracticaLibre);

    ui.btnTurnoManana.addEventListener('click', function () {
      estado.turnoActivo = 'manana';
      renderizarTurno();
    });
    ui.btnTurnoTarde.addEventListener('click', function () {
      estado.turnoActivo = 'tarde';
      renderizarTurno();
    });

    ui.btnIniciar.addEventListener('click', iniciarTemporizador);
    ui.btnPausar.addEventListener('click', pausarTemporizador);
    ui.btnReiniciar.addEventListener('click', reiniciarTemporizador);

    ui.btnSeguirEstudiando.addEventListener('click', seguirEstudiando);
    ui.btnFinalizarHoy.addEventListener('click', finalizarPorHoy);
  }

  /* ---------- Arranque ---------- */

  function iniciar() {
    cachearDom();
    conectarEventos();

    var config = leerConfig();
    estado.perfilActivo = config.perfilActivo;

    ui.btnPerfilGuitarra.setAttribute('aria-pressed', estado.perfilActivo === 'guitarra' ? 'true' : 'false');
    ui.btnPerfilPiano.setAttribute('aria-pressed', estado.perfilActivo === 'piano' ? 'true' : 'false');

    var fecha = fechaVisible();
    renderizarDia(fecha);
  }

  // Ejecutar cuando el DOM esté listo (scripts al final del body: DOM completo).
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciar);
  } else {
    iniciar();
  }
})();
