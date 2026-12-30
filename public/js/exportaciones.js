/*
 * exportaciones.js — Exportación con TEXTO REAL (sin capturas)
 * Reemplaza html2pdf (imágenes) por:
 *   - PDF:  jsPDF + autoTable (texto seleccionable, encabezado repetido, numeración)
 *   - Word: HTML editable (.doc)
 * Requiere cargar ANTES (o con defer, antes del clic):
 *   jspdf.umd.min.js y jspdf.plugin.autotable.min.js
 */

// Aviso al usuario (usa el sistema de notificaciones de main.js si existe)
function avisarExport(mensaje, tipo) {
    if (typeof showNotification === 'function') showNotification(mensaje, tipo || 'info');
    else alert(mensaje);
}

function escaparHTMLExport(t) {
    return String(t == null ? '' : t)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// "Alertas de Bajo Rendimiento" -> "alertas_de_bajo_rendimiento_2026-12-30"
function nombreArchivoExport(titulo) {
    const fecha = new Date().toISOString().slice(0, 10);
    const base = String(titulo || 'reporte').toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    return `${base}_${fecha}`;
}

function descargarBlobExport(blob, nombre) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ===== Extracción de datos desde una tabla HTML =====

// Clona la tabla, quita botones/enlaces/iconos y reemplaza inputs por su valor
function prepararTablaExport(tabla) {
    const clone = tabla.cloneNode(true);
    clone.querySelectorAll('button, .btn, a[href], i, .fa-comment, .btn-group').forEach(el => el.remove());
    clone.querySelectorAll('input, textarea, select').forEach(el => {
        const span = document.createElement('span');
        if (el.tagName === 'SELECT') {
            span.textContent = el.selectedIndex >= 0 ? el.options[el.selectedIndex].text : '-';
        } else {
            span.textContent = (el.value !== '' && el.value != null) ? el.value : '-';
        }
        el.parentNode.replaceChild(span, el);
    });
    return clone;
}

// Convierte filas <tr> en una grilla rectangular respetando colspan/rowspan.
// Cada celda: { t: texto, cs, tipo:'celda' } | { tipo:'colspan' } (continuación) | null (cubierta por rowspan)
function filasAGrillaExport(trs) {
    const grilla = [];
    const ocupado = [];
    trs.forEach((tr, r) => {
        grilla[r] = [];
        let c = 0;
        Array.from(tr.cells).forEach(cell => {
            while (ocupado[r] && ocupado[r][c]) c++;
            const cs = Math.max(1, parseInt(cell.getAttribute('colspan')) || 1);
            const rs = Math.max(1, parseInt(cell.getAttribute('rowspan')) || 1);
            const texto = String(cell.innerText || cell.textContent || '').replace(/\s+/g, ' ').trim();
            grilla[r][c] = { t: texto, cs: cs, tipo: 'celda' };
            for (let i = 1; i < cs; i++) grilla[r][c + i] = { tipo: 'colspan' };
            for (let j = 0; j < rs; j++) {
                ocupado[r + j] = ocupado[r + j] || [];
                for (let i = 0; i < cs; i++) ocupado[r + j][c + i] = true;
            }
            c += cs;
        });
        for (let i = 0; i < grilla[r].length; i++) {
            if (grilla[r][i] === undefined) grilla[r][i] = null;
        }
    });
    // ancho uniforme en todas las filas
    const ancho = grilla.reduce((m, f) => Math.max(m, f.length), 0);
    grilla.forEach(f => { while (f.length < ancho) f.push(null); });
    return grilla;
}

// Grilla -> filas de celdas para autoTable/Word:
// colspan se fusiona en { content, colSpan }; celdas cubiertas por rowspan quedan como ''
function grillaAFilasExport(grilla) {
    return grilla.map(fila => {
        const salida = [];
        fila.forEach(celda => {
            if (!celda) { salida.push(''); return; }
            if (celda.tipo === 'colspan') {
                const idx = salida.length - 1;
                const prev = idx >= 0 ? salida[idx] : null;
                if (prev && typeof prev === 'object') prev.colSpan = (prev.colSpan || 1) + 1;
                else if (idx >= 0) salida[idx] = { content: String(prev == null ? '' : prev), colSpan: 2 };
                else salida.push('');
                return;
            }
            salida.push(celda.t);
        });
        return salida;
    });
}

// Extrae encabezados, filas y mensaje vacío de una tabla
function datosTablaExport(tabla) {
    const clone = prepararTablaExport(tabla);
    const trs = Array.from(clone.querySelectorAll('tr'));
    if (!trs.length) return null;

    const thead = clone.tHead || clone.querySelector('thead');
    const tfoot = clone.tFoot || clone.querySelector('tfoot');

    let trsHead = [], trsResto = [];
    if (thead) {
        trsHead = Array.from(thead.querySelectorAll('tr'));
        trsResto = trs.filter(tr => !thead.contains(tr));
    } else {
        // Sin <thead>: las filas iniciales donde TODAS las celdas son <th> son encabezado
        let i = 0;
        while (i < trs.length && trs[i].cells.length &&
               Array.from(trs[i].cells).every(c => c.tagName === 'TH')) {
            trsHead.push(trs[i]);
            i++;
        }
        trsResto = trs.slice(i);
    }

    let trsBody = trsResto;
    let trsFoot = [];
    if (tfoot) {
        trsBody = trsResto.filter(tr => !tfoot.contains(tr));
        trsFoot = Array.from(tfoot.querySelectorAll('tr'));
    }

    // Filas-mensaje: una sola celda que abarca todo ("No hay datos...", "Seleccione...")
    const esMensaje = tr => tr.cells.length === 1 &&
        (parseInt(tr.cells[0].getAttribute('colspan')) || 1) > 1;
    let mensaje = '';
    trsBody.filter(esMensaje).forEach(tr => {
        const t = String(tr.cells[0].innerText || '').replace(/\s+/g, ' ').trim();
        if (t) mensaje = t;
    });
    const trsDatos = trsBody.filter(tr => !esMensaje(tr));

    const grillaHead = filasAGrillaExport(trsHead);
    const grillaBody = filasAGrillaExport(trsDatos.concat(trsFoot));

    return {
        encabezados: grillaAFilasExport(grillaHead),
        filas: grillaAFilasExport(grillaBody),
        mensaje,
        columnas: Math.max(grillaHead.length ? grillaHead[0].length : 0,
                           grillaBody.length ? grillaBody[0].length : 0, 1)
    };
}

// Ancho real de una fila de celdas (contando colSpan)
function anchoFilaExport(fila) {
    return fila.reduce((s, c) => s + (c && typeof c === 'object' ? (c.colSpan || 1) : 1), 0);
}

// ===== PDF con texto real =====
// ops: { titulo, subtitulo, nombreArchivo, nota, formato ('a4'|'letter'),
//        orientacion ('landscape'|'portrait'), fuente (pt) }
function exportarPDFTabla(tabla, ops) {
    ops = ops || {};
    if (!tabla) { avisarExport('No hay datos para exportar', 'warning'); return; }
    const datos = datosTablaExport(tabla);
    if (!datos || (!datos.encabezados.length && !datos.filas.length && !datos.mensaje)) {
        avisarExport('No hay datos para exportar', 'warning');
        return;
    }
    const J = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
    if (!J) { avisarExport('Libreria PDF no cargada. Recargue la pagina (Ctrl+F5).', 'danger'); return; }
    const doc = new J({ unit: 'mm', format: ops.formato || 'a4', orientation: ops.orientacion || 'landscape' });
    if (typeof doc.autoTable !== 'function') { avisarExport('Libreria de tablas PDF no cargada. Recargue la pagina (Ctrl+F5).', 'danger'); return; }

    const pw = doc.internal.pageSize.getWidth();
    const ph = doc.internal.pageSize.getHeight();
    const fecha = new Date().toLocaleDateString('es-EC', { day: '2-digit', month: 'long', year: 'numeric' });
    let y = 14;

    if (ops.titulo) {
        doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.setTextColor(0);
        doc.splitTextToSize(ops.titulo, pw - 20).forEach(l => {
            doc.text(l, pw / 2, y, { align: 'center' }); y += 6;
        });
    }
    if (ops.subtitulo) {
        doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(0);
        doc.splitTextToSize(String(ops.subtitulo), pw - 20).forEach(l => {
            doc.text(l, pw / 2, y, { align: 'center' }); y += 4.5;
        });
    }
    doc.setFontSize(8.5); doc.setTextColor(100);
    doc.text('Generado: ' + fecha + (ops.nota ? ' | ' + ops.nota : ''), pw / 2, y, { align: 'center' });
    doc.setTextColor(0);
    y += 5;

    const cuerpo = datos.filas.length > 0
        ? datos.filas
        : [{ content: datos.mensaje || 'Sin datos', colSpan: Math.max(1, datos.columnas) }];

    doc.autoTable({
        head: datos.encabezados.length > 0 ? datos.encabezados : undefined,
        body: cuerpo,
        startY: y,
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: ops.fuente || 8.5, cellPadding: 2, overflow: 'linebreak', lineColor: [180, 180, 180], lineWidth: 0.1 },
        headStyles: { fillColor: [33, 37, 41], textColor: [255, 255, 255], fontStyle: 'bold', halign: 'left' },
        alternateRowStyles: { fillColor: [245, 246, 248] },
        margin: { top: 12, left: 8, right: 8, bottom: 14 }
    });

    // Numeración de páginas
    const totalPaginas = doc.internal.getNumberOfPages();
    for (let p = 1; p <= totalPaginas; p++) {
        doc.setPage(p);
        doc.setFontSize(8); doc.setTextColor(120);
        doc.text(`Página ${p} de ${totalPaginas}`, pw - 10, ph - 6, { align: 'right' });
        doc.setTextColor(0);
    }

    descargarBlobExport(doc.output('blob'),
        (ops.nombreArchivo || nombreArchivoExport(ops.titulo || 'reporte')) + '.pdf');
}

// ===== Word editable (.doc) =====
function exportarWordTabla(tabla, ops) {
    ops = ops || {};
    if (!tabla) { avisarExport('No hay datos para exportar', 'warning'); return; }
    const datos = datosTablaExport(tabla);
    if (!datos || (!datos.encabezados.length && !datos.filas.length && !datos.mensaje)) {
        avisarExport('No hay datos para exportar', 'warning');
        return;
    }
    const escapar = escaparHTMLExport;
    const th = c => (c && typeof c === 'object')
        ? `<th colspan="${c.colSpan || 1}">${escapar(c.content)}</th>`
        : `<th>${escapar(c)}</th>`;
    const td = c => (c && typeof c === 'object')
        ? `<td colspan="${c.colSpan || 1}">${escapar(c.content)}</td>`
        : `<td>${escapar(c)}</td>`;

    const encabezado = datos.encabezados.map(f => `<tr>${f.map(th).join('')}</tr>`).join('');
    const filas = (datos.filas.length > 0
        ? datos.filas
        : [[{ content: datos.mensaje || 'Sin datos', colSpan: Math.max(1, datos.columnas) }]])
        .map((f, i) => `<tr style="background:${i % 2 ? '#f5f6f8' : '#ffffff'};">${f.map(td).join('')}</tr>`).join('');

    const subtitulo = ops.subtitulo ? `<p class="sub"><strong>${escapar(ops.subtitulo)}</strong></p>` : '';
    const nota = ops.nota ? `<p class="fecha">${escapar(ops.nota)}</p>` : '';
    const fecha = new Date().toLocaleDateString('es-EC', { day: '2-digit', month: 'long', year: 'numeric' });

    // Anchos de columna FIJOS (en cm) para que la tabla nunca se salga de la
    // página en Word: primera columna más ancha (nombres), el resto repartido.
    // Suma = 27.3cm = A4 horizontal con márgenes de 1.2cm por lado.
    const anchoUtil = ops.anchoUtilCm || 27.3;
    const nCols = Math.max(1, datos.columnas);
    const anchoPrimera = nCols > 1
        ? Math.min(5.5, Math.max(3.4, anchoUtil * 0.17))
        : anchoUtil;
    const anchoResto = nCols > 1 ? (anchoUtil - anchoPrimera) / (nCols - 1) : anchoUtil;
    let colgroup = '';
    if (nCols > 1) {
        const cols = [];
        for (let i = 0; i < nCols; i++) {
            cols.push(`<col style="width:${(i === 0 ? anchoPrimera : anchoResto).toFixed(2)}cm">`);
        }
        colgroup = `<colgroup>${cols.join('')}</colgroup>`;
    }

    const html = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta charset="utf-8">
<meta name="ProgId" content="Word.Document">
<title>${escapar(ops.titulo || 'Reporte')}</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View></w:WordDocument></xml><![endif]-->
<style>
    /* Página horizontal (landscape): @page normal + sección mso, que es la
       que Word desktop realmente aplica en archivos .doc generados por HTML */
    @page { size: 29.7cm 21cm; margin: 1.2cm; }
    @page Section1 { size: 29.7cm 21cm; margin: 1.2cm; mso-page-orientation: landscape; }
    div.Section1 { page: Section1; }
    body { font-family: Arial, Helvetica, sans-serif; color: #212529; }
    h1 { font-size: 16pt; text-align: center; margin: 0 0 4pt; }
    p.sub { text-align: center; font-size: 10pt; margin: 0 0 2pt; }
    p.fecha { text-align: center; font-size: 9pt; color: #666; margin: 0 0 12pt; }
    table { border-collapse: collapse; table-layout: fixed; width: ${anchoUtil}cm; }
    th { background: #212529; color: #ffffff; font-size: 8.5pt; text-align: left; padding: 3pt 4pt; border: 0.5pt solid #9aa0a6; word-wrap: break-word; overflow-wrap: break-word; }
    td { font-size: 8.5pt; padding: 3pt 4pt; border: 0.5pt solid #b8bdc4; word-wrap: break-word; overflow-wrap: break-word; }
</style>
</head>
<body>
<div class="Section1">
    ${ops.titulo ? `<h1>${escapar(ops.titulo)}</h1>` : ''}
    ${subtitulo}
    <p class="fecha">Generado: ${escapar(fecha)}${nota ? ' — ' + escapar(ops.nota) : ''}</p>
    <table>
        ${colgroup}
        <thead>${encabezado}</thead>
        <tbody>${filas}</tbody>
    </table>
</div>
</body>
</html>`;

    descargarBlobExport(new Blob(['\ufeff', html], { type: 'application/msword;charset=utf-8' }),
        (ops.nombreArchivo || nombreArchivoExport(ops.titulo || 'reporte')) + '.doc');
}

// ===== Documentos complejos (informes con secciones, títulos y tablas) =====
// Recorre el DOM y dibuja texto + tablas con jsPDF (sin capturas)

function exportarPDFDocumento(elemento, ops) {
    ops = ops || {};
    if (!elemento) { avisarExport('No hay datos para exportar', 'warning'); return; }
    const J = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
    if (!J) { avisarExport('Libreria PDF no cargada. Recargue la pagina (Ctrl+F5).', 'danger'); return; }
    const doc = new J({ unit: 'mm', format: ops.formato || 'letter', orientation: ops.orientacion || 'landscape' });
    if (typeof doc.autoTable !== 'function') { avisarExport('Libreria de tablas PDF no cargada. Recargue la pagina (Ctrl+F5).', 'danger'); return; }

    const pw = doc.internal.pageSize.getWidth();
    const ph = doc.internal.pageSize.getHeight();
    const mi = 12, md = 12, ms = 12, mb = 12;
    const util = pw - mi - md;
    const PT_A_MM = 0.3528;
    let y = ms;

    const paginar = neces => { if (y + neces > ph - mb) { doc.addPage(); y = ms; } };

    function ponerTexto(txt, o) {
        o = o || {};
        if (!txt) return;
        const pt = o.pt || 10;
        doc.setFont('helvetica', o.negrita ? 'bold' : 'normal');
        doc.setFontSize(pt);
        doc.setTextColor(o.color || 0);
        const lineas = doc.splitTextToSize(String(txt), util);
        const altoLinea = pt * PT_A_MM * 1.35;
        lineas.forEach(l => {
            paginar(altoLinea);
            doc.text(l, o.centrado ? pw / 2 : mi, y + pt * PT_A_MM * 0.85, { align: o.centrado ? 'center' : 'left' });
            y += altoLinea;
        });
        y += o.espacio != null ? o.espacio : 1.5;
    }

    function ponerTabla(el) {
        const datos = datosTablaExport(el);
        if (!datos || (!datos.encabezados.length && !datos.filas.length && !datos.mensaje)) return;
        paginar(18);
        const cuerpo = datos.filas.length > 0
            ? datos.filas
            : [{ content: datos.mensaje || 'Sin datos', colSpan: Math.max(1, datos.columnas) }];
        doc.autoTable({
            head: datos.encabezados.length > 0 ? datos.encabezados : undefined,
            body: cuerpo,
            startY: y,
            theme: 'grid',
            styles: { font: 'helvetica', fontSize: 8, cellPadding: 1.8, overflow: 'linebreak', lineColor: [150, 150, 150], lineWidth: 0.1 },
            headStyles: { fillColor: [235, 238, 242], textColor: [0, 0, 0], fontStyle: 'bold', halign: 'center' },
            alternateRowStyles: { fillColor: [248, 249, 250] },
            margin: { top: ms, left: mi, right: md, bottom: mb }
        });
        const fin = doc.lastAutoTable ? doc.lastAutoTable.finalY : y;
        y = fin + 4;
        if (y > ph - mb) { doc.addPage(); y = ms; }
    }

    function visible(el) {
        for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
            if (window.getComputedStyle(n).display === 'none') return false;
        }
        return true;
    }

    function procesar(nodo) {
        if (nodo.nodeType === 3) {
            const t = String(nodo.textContent || '').replace(/\s+/g, ' ').trim();
            if (t) ponerTexto(t, {});
            return;
        }
        if (nodo.nodeType !== 1) return;
        const tag = nodo.tagName;
        if (['BUTTON', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'IMG'].includes(tag)) return;
        if (!visible(nodo)) return;
        if (tag === 'TABLE') { ponerTabla(nodo); return; }
        if (/^H[1-6]$/.test(tag)) {
            const pt = tag === 'H3' ? 14 : (tag === 'H4' || tag === 'H5') ? 12 : 11;
            ponerTexto(String(nodo.innerText || '').trim(), { negrita: true, centrado: true, pt, espacio: 3 });
            return;
        }
        if (nodo.classList.contains('informe-header')) {
            ponerTexto(String(nodo.innerText || '').trim(), { negrita: true, centrado: true, pt: 12, espacio: 3 });
            return;
        }
        if (nodo.classList.contains('informe-label')) {
            const cl = nodo.cloneNode(true);
            cl.querySelectorAll('button').forEach(b => b.remove());
            ponerTexto(String(cl.innerText || '').trim(), { negrita: true, pt: 10.5, espacio: 2 });
            return;
        }
        if (tag === 'P') {
            const centrado = nodo.classList.contains('text-center') ||
                (nodo.parentElement && nodo.parentElement.classList.contains('text-center'));
            ponerTexto(String(nodo.innerText || '').trim(), { centrado, pt: 10 });
            return;
        }
        if (tag === 'BR') { y += 3; return; }
        // Contenedores genéricos: recorrer hijos en orden
        Array.from(nodo.childNodes).forEach(procesar);
    }

    Array.from(elemento.childNodes).forEach(procesar);

    // Numeración de páginas
    const totalPaginas = doc.internal.getNumberOfPages();
    for (let p = 1; p <= totalPaginas; p++) {
        doc.setPage(p);
        doc.setFontSize(8); doc.setTextColor(120);
        doc.text(`Página ${p} de ${totalPaginas}`, pw - 8, ph - 6, { align: 'right' });
        doc.setTextColor(0);
    }

    descargarBlobExport(doc.output('blob'),
        (ops.nombreArchivo || nombreArchivoExport(ops.titulo || 'documento')) + '.pdf');
}

// Word con el HTML completo del documento (mantiene la maquetación)
function exportarWordDocumento(elemento, ops) {
    ops = ops || {};
    if (!elemento) { avisarExport('No hay datos para exportar', 'warning'); return; }
    // Clonar y quitar lo oculto (Word ignora display:none y mostraría de más)
    const clon = elemento.cloneNode(true);
    clon.querySelectorAll('[style*="display:none"], [style*="display: none"], .d-none, .hidden').forEach(el => el.remove());

    const html = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta charset="utf-8">
<meta name="ProgId" content="Word.Document">
<title>${escaparHTMLExport(ops.titulo || 'Documento')}</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View></w:WordDocument></xml><![endif]-->
<style>
    /* Página horizontal (landscape) confiable en Word desktop */
    @page { size: 29.7cm 21cm; margin: 1.2cm; }
    @page Section1 { size: 29.7cm 21cm; margin: 1.2cm; mso-page-orientation: landscape; }
    div.Section1 { page: Section1; }
    body { font-family: Arial, Helvetica, sans-serif; color: #000000; font-size: 10pt; }
    .text-center { text-align: center; }
    .text-muted { color: #666666; }
    h3 { text-align: center; font-size: 16pt; margin: 0 0 4pt; }
    h4 { text-align: center; font-size: 13pt; margin: 0 0 4pt; }
    .informe-header { text-align: center; font-weight: bold; font-size: 13pt; margin-bottom: 6pt; }
    .informe-label { font-weight: bold; font-size: 10.5pt; margin: 8pt 0 3pt; }
    p { margin: 2pt 0; }
    table { border-collapse: collapse; width: 100%; margin: 4pt 0 8pt; }
    th, td { border: 1px solid #555555; padding: 3pt 5pt; font-size: 9pt; vertical-align: top; word-wrap: break-word; overflow-wrap: break-word; }
    th { background: #e9ecef; font-weight: bold; text-align: center; }
    thead.table-dark th, .table-dark th { background: #212529; color: #ffffff; }
    .table-striped tbody tr:nth-child(odd) { background: #f5f6f8; }
</style>
</head>
<body><div class="Section1">${clon.innerHTML}</div></body>
</html>`;

    descargarBlobExport(new Blob(['\ufeff', html], { type: 'application/msword;charset=utf-8' }),
        (ops.nombreArchivo || nombreArchivoExport(ops.titulo || 'documento')) + '.doc');
}
