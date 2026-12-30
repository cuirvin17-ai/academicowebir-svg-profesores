let gruposAlertas = [];
let datosInasistenciaActual = [];
let datosRendimientoActual = [];
// Criterio de la alerta de bajo rendimiento elegido por el usuario:
// 'tareas' (promedio de tareas) o 'general' (promedio general / nota final)
let criterioRendimientoActual = 'tareas';

// ===== Exportación de tablas de Alertas (texto real, sin capturas) =====
// Devuelve encabezados y filas de la tabla, sin la columna WhatsApp (es un botón)
function datosTablaAlerta(tablaId) {
    const tabla = document.getElementById(tablaId);
    if (!tabla) return null;
    const ths = Array.from(tabla.querySelectorAll('thead th'));
    const cols = ths
        .map((th, i) => ({ i, texto: th.innerText.trim() }))
        .filter(c => !/whatsapp/i.test(c.texto));
    const encabezados = cols.map(c => c.texto);
    const filas = [];
    let mensajeVacio = '';
    Array.from(tabla.querySelectorAll('tbody tr')).forEach(tr => {
        const celdas = Array.from(tr.querySelectorAll('td'));
        if (celdas.length <= 1) {
            // Fila de mensaje ("No hay alertas...", "Seleccione un curso")
            const txt = celdas.map(c => c.innerText.trim()).join(' ').trim();
            if (txt) mensajeVacio = txt;
            return;
        }
        filas.push(cols.map(c => (celdas[c.i] ? celdas[c.i].innerText.trim() : '')));
    });
    return { encabezados, filas, mensajeVacio };
}

function subtituloGrupoAlerta() {
    const select = document.getElementById('alertaGrupoSelect');
    const idx = select ? select.selectedIndex : -1;
    const grupo = idx > 0 ? gruposAlertas[idx - 1] : null;
    if (!grupo) return '';
    let subtitulo = `${grupo.nombre_materia} - ${grupo.curso} (${grupo.paralelo})`;
    if (grupo.especialidad) subtitulo += ` - ${grupo.especialidad}`;
    if (grupo.profesor) subtitulo += ` | Docente: ${grupo.profesor}`;
    return subtitulo;
}

function nombreArchivoAlerta(titulo) {
    const fecha = new Date().toISOString().slice(0, 10);
    const base = titulo.toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    return `${base}_${fecha}`;
}

// PDF con texto real (jsPDF + autoTable): sin capturas, filas completas,
// encabezado repetido en cada página y numeración
function exportarPDFAlertas(tablaId, titulo) {
    const datos = datosTablaAlerta(tablaId);
    if (!datos) return;
    const J = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
    if (!J) { showNotification('Libreria PDF no cargada. Recargue la pagina (Ctrl+F5).', 'danger'); return; }

    const doc = new J({ unit: 'mm', format: 'a4', orientation: 'landscape' });
    if (typeof doc.autoTable !== 'function') { showNotification('Libreria de tablas PDF no cargada. Recargue la pagina (Ctrl+F5).', 'danger'); return; }
    const ancho = doc.internal.pageSize.getWidth();
    const fecha = new Date().toLocaleDateString('es-EC', { day: '2-digit', month: 'long', year: 'numeric' });

    // Encabezado del documento
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.text(titulo, ancho / 2, 14, { align: 'center' });
    const subtitulo = subtituloGrupoAlerta();
    if (subtitulo) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(10);
        doc.text(subtitulo, ancho / 2, 20, { align: 'center' });
    }
    doc.setFontSize(8.5);
    doc.setTextColor(100);
    doc.text(`Generado: ${fecha}`, ancho / 2, subtitulo ? 25 : 20, { align: 'center' });
    doc.setTextColor(0);

    const cuerpo = datos.filas.length > 0
        ? datos.filas
        : [datos.encabezados.map((h, i) => (i === 0 ? (datos.mensajeVacio || 'Sin datos') : ''))];

    doc.autoTable({
        head: [datos.encabezados],
        body: cuerpo,
        startY: 30,
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: 8.5, cellPadding: 2, overflow: 'linebreak', lineColor: [180, 180, 180], lineWidth: 0.1 },
        headStyles: { fillColor: [33, 37, 41], textColor: [255, 255, 255], fontStyle: 'bold', halign: 'left' },
        alternateRowStyles: { fillColor: [245, 246, 248] },
        margin: { top: 30, left: 8, right: 8, bottom: 14 }
    });

    // Numeración de páginas
    const totalPaginas = doc.internal.getNumberOfPages();
    for (let p = 1; p <= totalPaginas; p++) {
        doc.setPage(p);
        doc.setFontSize(8);
        doc.setTextColor(120);
        doc.text(`Página ${p} de ${totalPaginas}`, ancho - 10, doc.internal.pageSize.getHeight() - 6, { align: 'right' });
        doc.setTextColor(0);
    }

    const blob = doc.output('blob');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nombreArchivoAlerta(titulo) + '.pdf';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// Word (.doc) editable con la misma información
function exportarWordAlertas(tablaId, titulo) {
    const datos = datosTablaAlerta(tablaId);
    if (!datos) return;
    const escapar = t => String(t)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const subtitulo = subtituloGrupoAlerta();
    const fecha = new Date().toLocaleDateString('es-EC', { day: '2-digit', month: 'long', year: 'numeric' });

    const encabezado = datos.encabezados.map(h => `<th>${escapar(h)}</th>`).join('');
    const filas = (datos.filas.length > 0
        ? datos.filas
        : [datos.encabezados.map((h, i) => (i === 0 ? (datos.mensajeVacio || 'Sin datos') : ''))])
        .map((f, i) => {
            const celdas = f.map(c => `<td>${escapar(c)}</td>`).join('');
            return `<tr style="background:${i % 2 ? '#f5f6f8' : '#ffffff'};">${celdas}</tr>`;
        }).join('');

    const html = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta charset="utf-8">
<title>${escapar(titulo)}</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View></w:WordDocument></xml><![endif]-->
<style>
    @page { size: 29.7cm 21cm; margin: 1.2cm; }
    body { font-family: Arial, Helvetica, sans-serif; color: #212529; }
    h1 { font-size: 16pt; text-align: center; margin: 0 0 4pt; }
    p.sub { text-align: center; font-size: 10pt; margin: 0 0 2pt; }
    p.fecha { text-align: center; font-size: 9pt; color: #666; margin: 0 0 12pt; }
    table { border-collapse: collapse; width: 100%; }
    th { background: #212529; color: #ffffff; font-size: 9pt; text-align: left; padding: 4pt 5pt; border: 0.5pt solid #9aa0a6; }
    td { font-size: 9pt; padding: 3pt 5pt; border: 0.5pt solid #b8bdc4; }
</style>
</head>
<body>
    <h1>${escapar(titulo)}</h1>
    ${subtitulo ? `<p class="sub"><strong>${escapar(subtitulo)}</strong></p>` : ''}
    <p class="fecha">Generado: ${escapar(fecha)}</p>
    <table>
        <thead><tr>${encabezado}</tr></thead>
        <tbody>${filas}</tbody>
    </table>
</body>
</html>`;

    const blob = new Blob(['\ufeff', html], { type: 'application/msword;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nombreArchivoAlerta(titulo) + '.doc';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function generarWhatsApp(nombre, representante, telefono, tipo, detalle, profesor, materiaNombre, grupoNombre) {
    if (!telefono) return '';
    const tel = telefono.replace(/[^0-9]/g, '');
    const firma = profesor || 'Sistema Academico';
    const tipoLabel = tipo === 'inasistencia' ? 'inasistencia' : tipo === 'rendimiento' ? 'bajo rendimiento' : 'una observacion';
    const msg = encodeURIComponent(`Estimado/a ${representante || 'Representante'}, le informamos que el estudiante ${nombre} presenta ${tipoLabel}: ${detalle}. Atentamente, ${firma}.`);
    const msgRaw = `Estimado/a ${representante || 'Representante'}, le informamos que el estudiante ${nombre} presenta ${tipoLabel}: ${detalle}. Atentamente, ${firma}.`;
    const onClick = `registrarWhatsApp('${nombre.replace(/'/g, "\\'")}', '${(representante || '').replace(/'/g, "\\'")}', '${telefono}', '${grupoNombre.replace(/'/g, "\\'")}', '${materiaNombre.replace(/'/g, "\\'")}', '${firma.replace(/'/g, "\\'")}', '${tipo}', '${msgRaw.replace(/'/g, "\\'").replace(/\n/g, ' ')}')`;
    return `<a href="https://wa.me/593${tel}?text=${msg}" target="_blank" class="btn btn-sm btn-success" title="Enviar WhatsApp" onclick="${onClick}"><i class="fab fa-whatsapp"></i></a>`;
}

function enviarWhatsAppTutor(tipo) {
    const datos = tipo === 'inasistencia' ? datosInasistenciaActual : datosRendimientoActual;
    if (!datos || datos.length === 0) { showNotification('No hay alertas para enviar al tutor', 'warning'); return; }
    const tutorTel = datos[0].tutor_telefono;
    const tutorNom = datos[0].tutor_nombre;
    if (!tutorTel) { showNotification('Esta materia no tiene tutor asignado', 'warning'); return; }
    const materia = datos[0].nombre_materia || datos[0].nombre_grupo;
    const curso = datos[0].nombre_grupo;
    const profesor = datos[0].profesor || 'Sistema Academico';
    let detalle;
    if (tipo === 'inasistencia') {
        const fi = document.getElementById('fechaInicioInasistencia')?.value || '';
        const ff = document.getElementById('fechaFinInasistencia')?.value || '';
        const fmt = f => f ? f.split('-').reverse().join('/') : '';
        const periodoTxt = (fi || ff)
            ? ` en el periodo ${fi ? fmt(fi) : 'inicio'} al ${ff ? fmt(ff) : 'hoy'}`
            : ' (histórico completo)';
        detalle = datos.map(d => {
            const pct = parseFloat(d.pct_ausencia) || 0;
            return `- ${d.nombres_apellidos}: ${d.ausencias} ausencias de ${d.total_clases} clases (${pct}%)`;
        }).join('%0A');
        const msg = encodeURIComponent(`Estimado/a Tutor ${tutorNom}, le informamos que en la materia ${materia} del curso ${curso} se han detectado ${datos.length} caso(s) de inasistencia${periodoTxt}:%0A${detalle}%0AAtentamente, ${profesor}.`);
        window.open(`https://wa.me/593${tutorTel.replace(/[^0-9]/g, '')}?text=${msg}`, '_blank');
    } else {
        // Detalle según el criterio elegido al generar las alertas
        const campoCrit = criterioRendimientoActual === 'general' ? 'nota_final' : 'prom_tareas';
        const etiquetaCrit = criterioRendimientoActual === 'general' ? 'Promedio General' : 'Promedio de Tareas';
        detalle = datos.map(d => `- ${d.nombres_apellidos}: ${etiquetaCrit} ${d[campoCrit]}`).join('%0A');
        const msg = encodeURIComponent(`Estimado/a Tutor ${tutorNom}, le informamos que en la materia ${materia} del curso ${curso} se han detectado ${datos.length} caso(s) de bajo rendimiento (${etiquetaCrit} menor a ${document.getElementById('umbralRendimiento')?.value || ''}):%0A${detalle}%0AAtentamente, ${profesor}.`);
        window.open(`https://wa.me/593${tutorTel.replace(/[^0-9]/g, '')}?text=${msg}`, '_blank');
    }
    const tablaId = tipo === 'inasistencia' ? 'tablaInasistencia' : 'tablaRendimiento';
    const titulo = tipo === 'inasistencia' ? 'Alertas de Inasistencia' : 'Alertas de Bajo Rendimiento';
    exportarPDFAlertas(tablaId, titulo);
}

async function registrarWhatsApp(estudiante, representante, telefono, grupo, materia, profesor, tipo, mensaje) {
    try {
        await fetch('/api/reportes/whatsapp/registrar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ estudiante, representante, telefono, grupo_nombre: grupo, materia_nombre: materia, profesor, tipo, mensaje })
        });
    } catch (err) {
        console.error('Error al registrar mensaje:', err);
    }
}

async function cargarGruposAlertas() {
    try {
        const response = await fetch('/api/alertas/list');
        gruposAlertas = await response.json();
        // Select oculto con TODOS los grupos (mismo orden que gruposAlertas:
        // exportarPDFAlertas usa selectedIndex para buscar el grupo)
        const select = document.getElementById('alertaGrupoSelect');
        if (select) {
            select.innerHTML = '<option value="">Seleccionar curso...</option>';
            gruposAlertas.forEach(g => {
                const option = document.createElement('option');
                option.value = g.id;
                option.textContent = textoGrupoAlerta(g);
                select.appendChild(option);
            });
        }
        filtrarListaGrupos();
    } catch (err) {
        console.error('Error:', err);
        showNotification('Error al cargar cursos', 'danger');
    }
}

function textoGrupoAlerta(g) {
    return `${g.nombre_materia} - ${g.curso} (${g.paralelo}) - ${g.especialidad || 'Sin especialidad'} [${g.total_estudiantes} students]`;
}

// Buscador dentro del desplegable "Curso / Grupo":
// filtra por materia, curso, paralelo o especialidad mientras se escribe
function filtrarListaGrupos() {
    const cont = document.getElementById('listaGrupos');
    if (!cont) return;
    const q = (document.getElementById('buscarGrupo')?.value || '').trim().toLowerCase();
    const filtrados = gruposAlertas.filter(g =>
        textoGrupoAlerta(g).toLowerCase().includes(q)
    );
    if (filtrados.length === 0) {
        cont.innerHTML = '<div class="dropdown-item-text text-muted small">Sin resultados</div>';
        return;
    }
    cont.innerHTML = filtrados.map(g =>
        `<button type="button" class="dropdown-item text-start small" onclick="seleccionarGrupoAlerta(${g.id})">${textoGrupoAlerta(g)}</button>`
    ).join('');
}

function seleccionarGrupoAlerta(id) {
    const select = document.getElementById('alertaGrupoSelect');
    if (select) select.value = String(id);
    const g = gruposAlertas.find(x => String(x.id) === String(id));
    const span = document.getElementById('textoGrupoSeleccionado');
    const texto = g ? textoGrupoAlerta(g) : 'Seleccionar curso...';
    if (span) span.textContent = texto;
    // El texto completo se ve al pasar el mouse (el botón trunca con "...")
    const btn = document.getElementById('btnBuscarGrupo');
    if (btn) btn.title = texto;
    const buscar = document.getElementById('buscarGrupo');
    if (buscar) buscar.value = '';
    // Cerrar el desplegable (data-bs-auto-close="outside" no cierra al hacer clic dentro)
    if (typeof bootstrap !== 'undefined' && document.getElementById('btnBuscarGrupo')) {
        bootstrap.Dropdown.getOrCreateInstance(document.getElementById('btnBuscarGrupo')).hide();
    }
    cargarAlertas();
}

async function cargarAlertas() {
    const grupoId = document.getElementById('alertaGrupoSelect').value;
    if (!grupoId) {
        const tInas = document.getElementById('tbodyInasistencia');
        if (tInas) tInas.innerHTML = '<tr><td colspan="9" class="text-center text-muted">Seleccione un curso</td></tr>';
        const tRend = document.getElementById('tbodyRendimiento');
        if (tRend) tRend.innerHTML = '<tr><td colspan="10" class="text-center text-muted">Seleccione un curso</td></tr>';
        return;
    }
    const tareas = [cargarInasistencia(grupoId)];
    // El inspector no ve la pestaña de Bajo Rendimiento (no existen sus elementos)
    if (document.getElementById('tbodyRendimiento')) {
        tareas.push(cargarRendimiento(grupoId));
    }
    await Promise.all(tareas);
}

async function cargarInasistencia(grupoId) {
    const umbral = document.getElementById('umbralAusencia').value || 20;
    // Periodo opcional para el % de faltas (vacío = histórico completo)
    const fechaInicio = document.getElementById('fechaInicioInasistencia')?.value || '';
    const fechaFin = document.getElementById('fechaFinInasistencia')?.value || '';
    try {
        const params = new URLSearchParams({ porcentaje_min: umbral });
        if (fechaInicio) params.set('fecha_inicio', fechaInicio);
        if (fechaFin) params.set('fecha_fin', fechaFin);
        const response = await fetch(`/api/alertas/inasistencia/${grupoId}?${params.toString()}`);
        const data = await response.json();
        datosInasistenciaActual = data;
        const tbody = document.getElementById('tbodyInasistencia');
        tbody.innerHTML = '';
        const ref = document.getElementById('referenciaInasistencia');
        if (ref) {
            const fmt = f => f ? f.split('-').reverse().join('/') : '';
            const periodo = (fechaInicio || fechaFin)
                ? `Periodo: <strong>${fechaInicio ? fmt(fechaInicio) : 'inicio'} al ${fechaFin ? fmt(fechaFin) : 'hoy'}</strong>`
                : 'Periodo: <strong>Histórico completo</strong> (sin filtro de fechas)';
            ref.innerHTML = `${periodo} &nbsp;|&nbsp; Evaluados: <strong>${data.length}</strong>`;
        }
        const btnTutor = document.getElementById('btnTutorInasistencia');
        if (btnTutor) btnTutor.style.display = (data.length > 0 && data[0].tutor_telefono) ? '' : 'none';
        if (data.length === 0) {
            tbody.innerHTML = '<tr><td colspan="9" class="text-center text-success">No hay alertas de inasistencia</td></tr>';
            if (btnTutor) btnTutor.style.display = 'none';
            return;
        }
        data.forEach((row, i) => {
            const pct = parseFloat(row.pct_ausencia) || 0;
            let badge = 'bg-warning text-dark';
            if (pct >= 40) badge = 'bg-danger';
            else if (pct >= 30) badge = 'bg-danger';
            const whatsapp = generarWhatsApp(row.nombres_apellidos, row.representante, row.telefono_representante, 'inasistencia', `${row.ausencias} ausencias de ${row.total_clases} clases (${pct}%)`, row.profesor, row.nombre_materia, row.nombre_grupo);
            tbody.innerHTML += `
                <tr>
                    <td>${i + 1}</td>
                    <td>${row.cedula}</td>
                    <td>${nombreEstudiante(row.nombres_apellidos, row.discapacidad)}</td>
                    <td>${row.nombre_materia || row.nombre_grupo}</td>
                    <td>${row.total_clases}</td>
                    <td>${row.ausencias}</td>
                    <td class="fw-bold text-danger">${pct}%</td>
                    <td><span class="badge ${badge}">${pct >= 40 ? 'Crítica' : pct >= 30 ? 'Alta' : 'Media'}</span></td>
                    <td>${whatsapp}</td>
                </tr>
            `;
        });
        showNotification(`${data.length} alertas de inasistencia encontradas`, 'warning');
    } catch (err) {
        console.error('Error:', err);
    }
}

async function cargarRendimiento(grupoId) {
    const umbral = parseFloat(document.getElementById('umbralRendimiento').value) || 0;
    // Criterio elegido: 'tareas' = promedio de tareas, 'general' = promedio general (nota final)
    const selCriterio = document.getElementById('criterioRendimiento');
    const criterio = selCriterio ? selCriterio.value : 'tareas';
    criterioRendimientoActual = criterio;
    const campo = criterio === 'general' ? 'nota_final' : 'prom_tareas';
    const etiqueta = criterio === 'general' ? 'Promedio General' : 'Promedio de Tareas';
    try {
        // Trimestre elegido por el docente (vacío = último con notas reales)
        const trimSel = document.getElementById('trimestreRendimiento');
        const trimParam = trimSel && trimSel.value ? `?trimestre=${encodeURIComponent(trimSel.value)}` : '';
        const response = await fetch(`/api/alertas/rendimiento/${grupoId}${trimParam}`);
        const data = await response.json();
        const tbody = document.getElementById('tbodyRendimiento');
        tbody.innerHTML = '';
        const btnTutor = document.getElementById('btnTutorRendimiento');
        const ref = document.getElementById('referenciaRendimiento');
        if (ref) {
            const pTareas = data.promedio_clase != null ? data.promedio_clase : '-';
            let txt = `Referencia: <strong>Promedio de Tareas</strong> de la clase = <strong>${pTareas}</strong>`;
            if (data.promedio_clase_final !== undefined) {
                const pFinal = data.promedio_clase_final != null ? data.promedio_clase_final : '-';
                txt += ` &nbsp;|&nbsp; Promedio Final de la clase = ${pFinal}`;
            }
            txt += ` &nbsp;|&nbsp; Criterio de alerta: <strong>${etiqueta} &lt; ${umbral}</strong>`;
            ref.innerHTML = txt;
        }
        if (!data.estudiantes || data.estudiantes.length === 0) {
            datosRendimientoActual = [];
            tbody.innerHTML = '<tr><td colspan="10" class="text-center text-success">No hay alertas de bajo rendimiento</td></tr>';
            if (btnTutor) btnTutor.style.display = 'none';
            return;
        }
        // Solo se evalúa a quien tiene valor NUMÉRICO en el campo del criterio
        // (sin datos no hay alerta, y '-'/null no debe tratarse como 0)
        const filtrados = data.estudiantes.filter(e => {
            const v = parseFloat(e[campo]);
            return !isNaN(v) && v < umbral;
        });
        datosRendimientoActual = filtrados;
        if (btnTutor) btnTutor.style.display = (filtrados.length > 0 && filtrados[0].tutor_telefono) ? '' : 'none';
        if (filtrados.length === 0) {
            tbody.innerHTML = '<tr><td colspan="10" class="text-center text-success">No hay alertas de bajo rendimiento</td></tr>';
            if (btnTutor) btnTutor.style.display = 'none';
            return;
        }
        filtrados.forEach((row, i) => {
            const nota = parseFloat(row[campo]) || 0;
            let badge = 'bg-warning text-dark';
            if (nota < 4) badge = 'bg-danger';
            else if (nota < 5) badge = 'bg-danger';
            const whatsapp = generarWhatsApp(row.nombres_apellidos, row.representante, row.telefono_representante, 'bajo rendimiento', `${etiqueta} hasta la fecha: ${row[campo]}`, row.profesor, row.nombre_materia || row.nombre_grupo, row.nombre_grupo);
            tbody.innerHTML += `
                <tr>
                    <td>${i + 1}</td>
                    <td>${row.cedula}</td>
                    <td>${nombreEstudiante(row.nombres_apellidos, row.discapacidad)}</td>
                    <td>${row.nombre_materia || row.nombre_grupo}</td>
                    <td class="${campo === 'prom_tareas' ? 'fw-bold text-danger' : ''}">${row.prom_tareas}</td>
                    <td>${row.proyecto_final}</td>
                    <td>${row.examen_final}</td>
                    <td class="${campo === 'nota_final' ? 'fw-bold text-danger' : ''}">${row.nota_final}</td>
                    <td><span class="badge ${badge}">${nota < 4 ? 'Crítica' : 'Baja'}</span></td>
                    <td>${whatsapp}</td>
                </tr>
            `;
        });
        showNotification(`${filtrados.length} alertas de bajo rendimiento encontradas (${etiqueta})`, 'warning');    } catch (err) {
        console.error('Error:', err);
    }
}

document.addEventListener('DOMContentLoaded', cargarGruposAlertas);
