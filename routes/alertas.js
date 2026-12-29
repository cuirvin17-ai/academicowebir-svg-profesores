const express = require('express');
const router = express.Router();


router.get('/view', (req, res) => {
    const db = req.db;
    res.render('alertas', { user: req.session.user });
});

router.get('/list', async (req, res) => {
    const db = req.db;
    const user = req.session.user;
    try {
        let query = `
            SELECT MIN(g.id) as id, g.nombre_grupo, g.materia_id, m.nombre_materia, m.curso, m.paralelo, m.especialidad, m.docente_id,
                   u.nombre AS profesor,
                   t.nombre AS tutor_nombre, t.telefono AS tutor_telefono,
                   COUNT(g.estudiante_id) as total_estudiantes
            FROM grupos g
            INNER JOIN materias m ON g.materia_id = m.id
            LEFT JOIN usuarios u ON m.docente_id = u.id
            LEFT JOIN tutores t ON m.tutor_id = t.id
            WHERE g.school_id = ?
        `;
        const params = [user.school_id];
        if (user.rol === 'docente') {
            query += ' AND m.docente_id = ?';
            params.push(user.id);
        }
        query += ' GROUP BY g.nombre_grupo, g.materia_id, m.nombre_materia, m.curso, m.paralelo, m.especialidad, m.docente_id, u.nombre, t.nombre, t.telefono ORDER BY m.nombre_materia';
        const [materias] = await db.query(query, params);
        res.json(materias);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.get('/inasistencia/:grupo_id', async (req, res) => {
    const db = req.db;
    const { grupo_id } = req.params;
    const { porcentaje_min, fecha_inicio, fecha_fin } = req.query;
    const umbral = parseFloat(porcentaje_min) || 20;
    try {
        const [grupoInfo] = await db.query(
            'SELECT nombre_grupo, materia_id FROM grupos WHERE id = ? LIMIT 1',
            [grupo_id]
        );
        if (grupoInfo.length === 0) return res.json([]);
        const { nombre_grupo, materia_id } = grupoInfo[0];

        // Filtro opcional por periodo (fechas reales de cada asistencia registrada).
        // Sin fechas = histórico completo (como siempre).
        const fechaRegex = /^\d{4}-\d{2}-\d{2}$/;
        const desde = fechaRegex.test(fecha_inicio || '') ? fecha_inicio : null;
        const hasta = fechaRegex.test(fecha_fin || '') ? fecha_fin : null;
        let filtroFecha = '';
        const paramsFecha = [];
        if (desde) { filtroFecha += ' AND a.fecha >= ?'; paramsFecha.push(desde); }
        if (hasta) { filtroFecha += ' AND a.fecha <= ?'; paramsFecha.push(hasta); }

        const [rows] = await db.query(`
            SELECT g.id as grupo_id, g.nombre_grupo, e.cedula, e.nombres_apellidos, e.discapacidad,
                   e.representante, e.telefono_representante, u.nombre as profesor, m.nombre_materia,
                   t.nombre AS tutor_nombre, t.telefono AS tutor_telefono,
                   COUNT(a.id) as total_clases,
                   SUM(CASE WHEN a.estado = 'presente' OR j.id IS NOT NULL THEN 1 ELSE 0 END) as asistencias,
                   SUM(CASE WHEN a.estado = 'ausente' AND j.id IS NULL THEN 1 ELSE 0 END) as ausencias,
                   ROUND(SUM(CASE WHEN a.estado = 'ausente' AND j.id IS NULL THEN 1 ELSE 0 END) * 100.0 / COUNT(a.id), 1) as pct_ausencia
            FROM grupos g
            INNER JOIN estudiantes e ON g.estudiante_id = e.id AND e.activo = 1
            INNER JOIN asistencias a ON a.grupo_id = g.id
            INNER JOIN materias m ON g.materia_id = m.id
            LEFT JOIN usuarios u ON m.docente_id = u.id
            LEFT JOIN tutores t ON m.tutor_id = t.id
            LEFT JOIN justificaciones j ON j.asistencia_id = a.id
            WHERE g.nombre_grupo = ? AND g.materia_id = ?${filtroFecha}
            GROUP BY g.id, g.nombre_grupo, e.id, e.cedula, e.nombres_apellidos, e.discapacidad,
                     u.nombre, m.nombre_materia, t.nombre, t.telefono
            HAVING pct_ausencia >= ?
            ORDER BY pct_ausencia DESC
        `, [nombre_grupo, materia_id, ...paramsFecha, umbral]);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

async function calcularNotasGrupo(db, nombre_grupo, materia_id, trimestre) {
    // Porcentajes: primero los específicos de esta materia+curso+paralelo+especialidad
    // (los mismos que usa la página de Notas); si no existen, los globales.
    let pctTareas = 70, pctProyecto = 15, pctExamen = 15;
    const [matInfo] = await db.query(
        'SELECT curso, paralelo, especialidad FROM materias WHERE id = ?', [materia_id]
    );
    if (matInfo.length > 0) {
        const m = matInfo[0];
        const [cfg] = await db.query(
            `SELECT promedio_tareas, proyecto, examen FROM configuracion_porcentajes_materia_curso
             WHERE materia_id = ? AND curso = ? AND paralelo = ?
               AND (especialidad = ? OR (especialidad IS NULL AND ? IS NULL))`,
            [materia_id, m.curso, m.paralelo, m.especialidad, m.especialidad]
        );
        if (cfg.length > 0) {
            const a = parseFloat(cfg[0].promedio_tareas), b = parseFloat(cfg[0].proyecto), c = parseFloat(cfg[0].examen);
            if (!isNaN(a)) pctTareas = a;
            if (!isNaN(b)) pctProyecto = b;
            if (!isNaN(c)) pctExamen = c;
        } else {
            const [pcts] = await db.query('SELECT concepto, porcentaje FROM configuracion_porcentajes');
            const pctMap = {};
            pcts.forEach(p => { pctMap[p.concepto] = parseFloat(p.porcentaje); });
            if (!isNaN(pctMap['promedio_tareas'])) pctTareas = pctMap['promedio_tareas'];
            if (!isNaN(pctMap['proyecto'])) pctProyecto = pctMap['proyecto'];
            if (!isNaN(pctMap['examen'])) pctExamen = pctMap['examen'];
        }
    }

    let trimestreVal = parseInt(trimestre) || 0;
    if (!trimestreVal) {
        // Último trimestre con NOTAS REALES (una fila con nota vacía o solo
        // comentario no debe cambiar el trimestre por defecto)
        const [maxT] = await db.query(
            `SELECT MAX(n.trimestre) as max_t FROM notas n
             INNER JOIN grupos g ON n.grupo_id = g.id
             WHERE g.nombre_grupo = ? AND g.materia_id = ? AND n.nota IS NOT NULL`,
            [nombre_grupo, materia_id]
        );
        trimestreVal = maxT.length > 0 && maxT[0].max_t ? maxT[0].max_t : 1;
    }

    // Número de columnas de tareas = MISMO criterio que la página de Notas:
    // max(índice de tarea más alto en la materia + 1, última clave de
    // tareas_nombres de esta materia+curso+paralelo+trimestre). Sin esto el
    // promedio no calzaría con lo que el docente ve en Notas.
    const [maxIdxRow] = await db.query(
        `SELECT MAX(n.indice) AS max_idx FROM notas n
         INNER JOIN grupos g2 ON n.grupo_id = g2.id
         WHERE g2.materia_id = ? AND n.trimestre = ? AND n.tipo = 'tarea'`,
        [materia_id, trimestreVal]
    );
    const totalPorNotas = maxIdxRow.length > 0 && maxIdxRow[0].max_idx !== null
        ? maxIdxRow[0].max_idx + 1 : 0;
    let maxNombreKey = 0;
    if (matInfo.length > 0) {
        const [nomRow] = await db.query(
            `SELECT MAX(indice) AS max_nom FROM tareas_nombres
             WHERE materia_id = ? AND curso = ? AND paralelo = ? AND trimestre = ?`,
            [materia_id, matInfo[0].curso, matInfo[0].paralelo, String(trimestreVal)]
        );
        if (nomRow.length > 0 && nomRow[0].max_nom !== null &&
            nomRow[0].max_nom >= 1 && nomRow[0].max_nom < 50) {
            maxNombreKey = nomRow[0].max_nom;
        }
    }
    const tareasCount = Math.max(totalPorNotas, maxNombreKey);

    const [estudiantes] = await db.query(`
        SELECT g.id as grupo_id, g.nombre_grupo, e.cedula, e.nombres_apellidos, e.discapacidad,
               e.representante, e.telefono_representante, u.nombre as profesor, m.nombre_materia,
               t.nombre AS tutor_nombre, t.telefono AS tutor_telefono
        FROM grupos g
        INNER JOIN estudiantes e ON g.estudiante_id = e.id AND e.activo = 1
        INNER JOIN materias m ON g.materia_id = m.id
        LEFT JOIN usuarios u ON m.docente_id = u.id
        LEFT JOIN tutores t ON m.tutor_id = t.id
        WHERE g.nombre_grupo = ? AND g.materia_id = ?
          AND NOT EXISTS (
              SELECT 1 FROM estudiante_materia_estado eme
              WHERE eme.estudiante_id = e.id AND eme.materia_id = g.materia_id
                AND eme.trimestre = ? AND eme.activo = 0
          )
        ORDER BY e.nombres_apellidos
    `, [nombre_grupo, materia_id, trimestreVal]);

    const grupoIds = estudiantes.map(e => e.grupo_id);
    let todasLasNotas = [];
    if (grupoIds.length > 0) {
        const placeholders = grupoIds.map(() => '?').join(',');
        [todasLasNotas] = await db.query(
            `SELECT grupo_id, nota, tipo, indice FROM notas WHERE grupo_id IN (${placeholders}) AND trimestre = ?`,
            [...grupoIds, trimestreVal]
        );
    }

    const notasPorGrupo = {};
    todasLasNotas.forEach(n => {
        if (!notasPorGrupo[n.grupo_id]) notasPorGrupo[n.grupo_id] = [];
        notasPorGrupo[n.grupo_id].push(n);
    });

    const notasFinales = [];
    const promediosTareas = [];
    const detalleEstudiantes = [];

    // Nota real: ignora celdas vacías o que solo tengan comentario
    const conNota = n => n.nota !== null && n.nota !== undefined && !isNaN(parseFloat(n.nota));

    for (const est of estudiantes) {
        const notas = notasPorGrupo[est.grupo_id] || [];

        // Promedio de tareas: suma de las notas reales ÷ TOTAL de columnas
        // de tareas (igual que la página de Notas; una columna vacía cuenta
        // como no calificada en el denominador, como allí)
        const tareas = notas.filter(n => n.tipo === 'tarea' && conNota(n));
        const promTareas = tareas.length > 0 && tareasCount > 0
            ? tareas.reduce((a, n) => a + parseFloat(n.nota), 0) / tareasCount
            : null;

        // Proyecto/Examen: promedio de las sub-notas EXISTENTES (las vacías NO
        // cuentan como 0); si la nota principal (indice 0) es mayor que el
        // promedio, manda la principal. Misma regla que la página de Notas.
        const notaFinalDe = (tipo) => {
            const mapa = {};
            notas.filter(n => n.tipo === tipo && conNota(n))
                 .forEach(n => { mapa[n.indice || 0] = parseFloat(n.nota); });
            const vals = [0, 1, 2].filter(i => mapa[i] !== undefined).map(i => mapa[i]);
            if (vals.length === 0) return null;
            const prom = vals.reduce((a, b) => a + b, 0) / vals.length;
            const principal = mapa[0];
            return (principal !== undefined && prom < principal) ? principal : prom;
        };
        const proyFinal = notaFinalDe('proyecto');
        const exaFinal = notaFinalDe('examen');

        // Nota final: solo se calcula si TODOS los componentes con porcentaje > 0
        // tienen nota (igual que Notas: si falta algo, muestra '-'), y se
        // renormaliza si algún porcentaje está en 0.
        const componentes = [];
        if (pctTareas > 0) componentes.push({ pct: pctTareas, val: promTareas });
        if (pctProyecto > 0) componentes.push({ pct: pctProyecto, val: proyFinal });
        if (pctExamen > 0) componentes.push({ pct: pctExamen, val: exaFinal });
        let notaFinal = null;
        if (componentes.length > 0 && componentes.every(c => c.val !== null)) {
            const suma = componentes.reduce((s, c) => s + c.val * c.pct / 100, 0);
            const divisor = componentes.reduce((s, c) => s + c.pct, 0);
            if (divisor > 0) notaFinal = (suma * 100) / divisor;
        }

        const tieneNotas = promTareas !== null || proyFinal !== null || exaFinal !== null;

        // A los promedios de clase solo entra quien tiene la nota calculada
        // (los incompletos NO arrastran el promedio hacia abajo)
        if (promTareas !== null) promediosTareas.push(promTareas);
        if (notaFinal !== null) notasFinales.push(notaFinal);

        if (!tieneNotas) continue;

        detalleEstudiantes.push({
            cedula: est.cedula,
            nombres_apellidos: est.nombres_apellidos,
            discapacidad: est.discapacidad,
            nombre_grupo: est.nombre_grupo,
            nombre_materia: est.nombre_materia || '',
            representante: est.representante || '',
            telefono_representante: est.telefono_representante || '',
            profesor: est.profesor || '',
            tutor_nombre: est.tutor_nombre || '',
            tutor_telefono: est.tutor_telefono || '',
            prom_tareas: promTareas !== null ? promTareas.toFixed(2) : '-',
            tiene_tareas: promTareas !== null,
            proyecto_final: proyFinal !== null ? proyFinal.toFixed(2) : '-',
            examen_final: exaFinal !== null ? exaFinal.toFixed(2) : '-',
            nota_final: notaFinal !== null ? notaFinal.toFixed(2) : '-',
            tiene_notas: true
        });
    }

    // Referencia de la clase: PROMEDIO DE TAREAS (solo quien tiene tareas con
    // nota). null = sin datos (se muestra '-', nunca un 0.00 engañoso)
    const promedioClase = promediosTareas.length > 0
        ? promediosTareas.reduce((a, b) => a + b, 0) / promediosTareas.length
        : null;
    // Promedio final de la clase: solo estudiantes con nota final completa
    const promedioFinalClase = notasFinales.length > 0
        ? notasFinales.reduce((a, b) => a + b, 0) / notasFinales.length
        : null;

    return {
        promedioClase,
        promedioFinalClase,
        estudiantes: detalleEstudiantes
    };
}

router.get('/rendimiento/:grupo_id', async (req, res) => {
    const db = req.db;
    const { grupo_id } = req.params;
    const { trimestre } = req.query;
    try {
        const [grupoInfo] = await db.query(
            'SELECT nombre_grupo, materia_id FROM grupos WHERE id = ? LIMIT 1',
            [grupo_id]
        );
        if (grupoInfo.length === 0) return res.json({ promedio_clase: '0.00', estudiantes: [] });
        const { nombre_grupo, materia_id } = grupoInfo[0];
        const result = await calcularNotasGrupo(db, nombre_grupo, materia_id, trimestre);
        res.json({
            promedio_clase: result.promedioClase != null ? result.promedioClase.toFixed(2) : null,
            promedio_clase_final: result.promedioFinalClase != null ? result.promedioFinalClase.toFixed(2) : null,
            referencia: 'promedio_tareas',
            estudiantes: result.estudiantes
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.get('/promedio/:grupo_id', async (req, res) => {
    const db = req.db;
    const { grupo_id } = req.params;
    try {
        const [grupoInfo] = await db.query(
            'SELECT nombre_grupo, materia_id FROM grupos WHERE id = ? LIMIT 1',
            [grupo_id]
        );
        if (grupoInfo.length === 0) return res.json({ promedio_clase: '0.00' });
        const { nombre_grupo, materia_id } = grupoInfo[0];
        const result = await calcularNotasGrupo(db, nombre_grupo, materia_id);
        res.json({ promedio_clase: result.promedioClase != null ? result.promedioClase.toFixed(2) : null });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
