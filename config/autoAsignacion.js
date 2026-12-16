/**
 * Asignacion automatica de alumnos a materias
 * ---------------------------------------------
 * La matricula del alumno (curso + paralelo + especialidad + anio lectivo)
 * define a que materias pertenece. Al matricular, al editar o al sincronizar,
 * el alumno queda asignado a TODAS las materias de su curso/paralelo/especialidad.
 *
 * Reglas de seguridad:
 *  - Nunca se borra un grupo que tenga notas registradas.
 *  - Al cambiar de curso, las notas se MIGRAN al grupo nuevo (no se pierden).
 */

// Une el nombre del grupo como lo usa el resto del sistema
function nombreGrupo(materia, curso, paralelo) {
    const base = `${materia.nombre_materia} - ${curso} ${paralelo}`;
    return base;
}

/**
 * Asigna un estudiante a todas las materias de su curso/paralelo/especialidad.
 * Solo agrega: nunca borra nada. Devuelve el numero de asignaciones creadas.
 */
async function asignarEstudianteAMaterias(db, est) {
    const { estudiante_id, curso, paralelo, especialidad, anio_lectivo, school_id } = est;
    if (!estudiante_id || !curso || !paralelo) return 0;

    const esp = especialidad || '';
    const [materias] = await db.query(
        `SELECT id, nombre_materia FROM materias
         WHERE school_id = ? AND anio_lectivo = ? AND curso = ? AND paralelo = ?
           AND IFNULL(especialidad, '') = IFNULL(?, '')`,
        [school_id, anio_lectivo, curso, paralelo, esp]
    );
    if (materias.length === 0) return 0;

    let creadas = 0;
    for (const m of materias) {
        const [r] = await db.query(
            `INSERT IGNORE INTO grupos (nombre_grupo, materia_id, estudiante_id, school_id, anio_lectivo)
             VALUES (?, ?, ?, ?, ?)`,
            [nombreGrupo(m, curso, paralelo), m.id, estudiante_id, school_id, anio_lectivo]
        );
        creadas += r.affectedRows;
    }
    return creadas;
}

/**
 * Asigna varios alumnos a la vez (una sola sentencia INSERT ... SELECT).
 * Pensado para la importacion masiva desde Excel.
 */
async function asignarLoteAMaterias(db, estudiantesIds) {
    if (!estudiantesIds || estudiantesIds.length === 0) return 0;
    const ph = estudiantesIds.map(() => '?').join(',');
    const [r] = await db.query(
        `INSERT IGNORE INTO grupos (nombre_grupo, materia_id, estudiante_id, school_id, anio_lectivo)
         SELECT CONCAT(m.nombre_materia, ' - ', e.curso, ' ', e.paralelo),
                m.id, e.id, e.school_id, e.anio_lectivo
         FROM estudiantes e
         JOIN materias m
           ON m.school_id = e.school_id
          AND m.anio_lectivo = e.anio_lectivo
          AND m.curso = e.curso
          AND m.paralelo = e.paralelo
          AND IFNULL(m.especialidad, '') = IFNULL(e.especialidad, '')
         WHERE e.id IN (${ph}) AND e.activo = 1
           AND e.curso IS NOT NULL AND e.paralelo IS NOT NULL`,
        estudiantesIds
    );
    return r.affectedRows;
}

/**
 * Sincroniza todos los alumnos de una escuela/ano con sus materias.
 * - agrega las asignaciones que faltan
 * - opcionalmente quita los grupos "huerfanos" (alumno en materia de otro
 *   curso/especialidad) SOLO si no tienen notas registradas
 */
async function sincronizarAsignaciones(db, opciones) {
    const { school_id, anio_lectivo, limpiarHuerfanos = true } = opciones;

    // 1) Agregar las asignaciones faltantes
    const [faltantes] = await db.query(
        `SELECT e.id AS estudiante_id, e.curso, e.paralelo, e.especialidad,
                e.anio_lectivo, e.school_id, m.id AS materia_id, m.nombre_materia
         FROM estudiantes e
         JOIN materias m
           ON m.school_id = e.school_id
          AND m.anio_lectivo = e.anio_lectivo
          AND m.curso = e.curso
          AND m.paralelo = e.paralelo
          AND IFNULL(m.especialidad, '') = IFNULL(e.especialidad, '')
         LEFT JOIN grupos g
           ON g.materia_id = m.id AND g.estudiante_id = e.id
         WHERE e.school_id = ? AND e.anio_lectivo = ? AND e.activo = 1
           AND e.curso IS NOT NULL AND e.paralelo IS NOT NULL
           AND g.id IS NULL`,
        [school_id, anio_lectivo]
    );

    let agregados = 0;
    for (const f of faltantes) {
        const [r] = await db.query(
            `INSERT IGNORE INTO grupos (nombre_grupo, materia_id, estudiante_id, school_id, anio_lectivo)
             VALUES (?, ?, ?, ?, ?)`,
            [nombreGrupo(f, f.curso, f.paralelo), f.materia_id, f.estudiante_id, f.school_id, f.anio_lectivo]
        );
        agregados += r.affectedRows;
    }

    let huerfanosEliminados = 0;
    let huerfanosConservados = 0;
    if (limpiarHuerfanos) {
        // Grupos cuya materia no corresponde al curso/especialidad del alumno
        const [huerfanos] = await db.query(
            `SELECT g.id AS grupo_id, COUNT(n.id) AS notas
             FROM grupos g
             JOIN estudiantes e ON e.id = g.estudiante_id
             JOIN materias m ON m.id = g.materia_id
             LEFT JOIN notas n ON n.grupo_id = g.id
             WHERE e.school_id = ? AND e.anio_lectivo = ? AND m.anio_lectivo = ?
               AND NOT (m.curso = e.curso AND m.paralelo = e.paralelo
                        AND IFNULL(m.especialidad, '') = IFNULL(e.especialidad, ''))
             GROUP BY g.id`,
            [school_id, anio_lectivo, anio_lectivo]
        );
        for (const h of huerfanos) {
            if (h.notas > 0) { huerfanosConservados++; continue; } // no se borra nada con notas
            await db.query('DELETE FROM grupos WHERE id = ?', [h.grupo_id]);
            huerfanosEliminados++;
        }
    }

    return { agregados, huerfanosEliminados, huerfanosConservados };
}

/**
 * Cuantas columnas de tareas tiene una materia en un trimestre.
 * Se basa, por este orden, en:
 *  - los nombres que el docente guardo (se ignoran los por defecto T1, T2...
 *    porque el sistema los crea solo al abrir la tabla)
 *  - las notas que ya tienen los demas alumnos de esa materia
 *  - si no hay nada de lo anterior, en la cantidad de nombres guardados
 * `excluirEstudianteId` evita que las notas del alumno que se esta moviendo
 * cuenten como si fueran una tarea de mas del curso nuevo.
 */
async function numeroDeTareas(db, materiaId, trimestre, excluirEstudianteId) {
    const [nombres] = await db.query(
        'SELECT indice, nombre FROM tareas_nombres WHERE materia_id = ? AND trimestre = ?',
        [materiaId, trimestre]
    );

    let maxNombrePropio = 0;
    for (const n of nombres) {
        const idx = parseInt(n.indice) || 0;
        const nombre = String(n.nombre || '').trim();
        if (nombre && nombre !== `T${idx}` && idx > maxNombrePropio) maxNombrePropio = idx;
    }

    let sql = `SELECT MAX(n.indice) AS maxIdx
               FROM notas n
               INNER JOIN grupos g ON g.id = n.grupo_id
               WHERE g.materia_id = ? AND n.trimestre = ? AND n.tipo = 'tarea'`;
    const params = [materiaId, trimestre];
    if (excluirEstudianteId) {
        sql += ' AND g.estudiante_id <> ?';
        params.push(excluirEstudianteId);
    }
    const [r] = await db.query(sql, params);
    const maxIdx = r[0] ? r[0].maxIdx : null;
    const maxPorNotas = (maxIdx === null || maxIdx === undefined) ? 0 : (parseInt(maxIdx) + 1);

    let total = Math.max(maxNombrePropio, maxPorNotas);
    if (total === 0 && nombres.length > 0) total = nombres.length;
    return total;
}

/**
 * Deja exactamente `nTareas` notas de tarea en un grupo/trimestre.
 *  - Si `usarPromedio` es true, cada casillero recibe el PROMEDIO de clase que
 *    tenia el estudiante, de modo que su promedio no cambia al ajustarse a las
 *    tareas del curso nuevo (nunca se crea una columna de mas).
 *  - Si es false se conservan las notas que ya existian y solo se quitan las
 *    columnas de mas.
 *  - Los comentarios NUNCA se pierden: los de las tareas eliminadas se anexan
 *    a la ultima tarea que queda.
 */
async function condensarNotasDeTarea(db, opciones) {
    const { grupoId, trimestre, nTareas, nTareasOrigen, usarPromedio = true } = opciones;
    if (!nTareas || nTareas <= 0) return 0;

    const [filas] = await db.query(
        `SELECT id, indice, nota, comentario FROM notas
         WHERE grupo_id = ? AND trimestre = ? AND tipo = 'tarea'
         ORDER BY indice`,
        [grupoId, trimestre]
    );
    if (filas.length === 0) return 0;

    const esNota = v => v !== null && v !== undefined && !isNaN(parseFloat(v));
    const conNota = filas.filter(f => esNota(f.nota));

    let maxIdx = -1;
    filas.forEach(f => {
        const i = parseInt(f.indice) || 0;
        if (i > maxIdx) maxIdx = i;
    });

    // Promedio de clase del alumno en el curso anterior (suma / columnas que tenia)
    let promedio = null;
    if (usarPromedio && conNota.length > 0) {
        const columnasOrigen = (nTareasOrigen && nTareasOrigen > 0) ? nTareasOrigen : (maxIdx + 1);
        const suma = conNota.reduce((s, f) => s + parseFloat(f.nota), 0);
        promedio = Math.round((suma / columnasOrigen) * 100) / 100;
    }

    const porIndice = new Map();
    filas.forEach(f => porIndice.set(parseInt(f.indice) || 0, f));

    // Comentario final de cada casillero (conservando los existentes)
    const comentarios = new Map();
    filas.forEach(f => {
        const c = f.comentario ? String(f.comentario).trim() : '';
        if (c) comentarios.set(parseInt(f.indice) || 0, c);
    });

    const comentariosFinales = new Map();
    comentarios.forEach((c, i) => { if (i < nTareas) comentariosFinales.set(i, c); });

    // Los comentarios de las tareas que se eliminan no se pierden:
    // se anexan a la ultima tarea que queda
    const comentariosHuerfanos = [];
    comentarios.forEach((c, i) => { if (i >= nTareas) comentariosHuerfanos.push(c); });
    if (comentariosHuerfanos.length > 0) {
        const ult = nTareas - 1;
        const base = comentariosFinales.get(ult) || '';
        comentariosFinales.set(ult, base ? `${base} | ${comentariosHuerfanos.join(' | ')}` : comentariosHuerfanos.join(' | '));
    }

    let tocadas = 0;
    for (let i = 0; i < nTareas; i++) {
        const fila = porIndice.get(i);
        const comentario = comentariosFinales.has(i) ? comentariosFinales.get(i) : null;
        const valor = (promedio !== null)
            ? promedio
            : (fila && esNota(fila.nota) ? fila.nota : null);

        if (fila) {
            await db.query('UPDATE notas SET nota = ?, comentario = ? WHERE id = ?', [valor, comentario, fila.id]);
            tocadas++;
        } else if (valor !== null || comentario) {
            await db.query(
                `INSERT INTO notas (grupo_id, trimestre, tipo, indice, nota, comentario, fecha_registro)
                 VALUES (?, ?, 'tarea', ?, ?, ?, CURDATE())`,
                [grupoId, trimestre, i, valor, comentario]
            );
            tocadas++;
        }
    }

    // Eliminar las tareas de mas: su promedio ya quedo repartido arriba
    for (const f of filas) {
        if ((parseInt(f.indice) || 0) >= nTareas) {
            await db.query('DELETE FROM notas WHERE id = ?', [f.id]);
            tocadas++;
        }
    }
    return tocadas;
}

/**
 * Mueve todas las notas de un grupo a otro. Si en el destino ya existe una
 * nota para el mismo casillero, se conserva la del curso nuevo (si tiene nota)
 * y los comentarios de ambas se unen: nunca se pierde ninguno.
 */
async function migrarNotasAlGrupo(db, grupoOrigen, grupoDestino) {
    const [origen] = await db.query('SELECT * FROM notas WHERE grupo_id = ?', [grupoOrigen]);
    if (origen.length === 0) return 0;

    const [destino] = await db.query('SELECT * FROM notas WHERE grupo_id = ?', [grupoDestino]);
    const clave = n => `${n.trimestre}|${n.tipo}|${parseInt(n.indice) || 0}`;
    const mapaDestino = new Map(destino.map(d => [clave(d), d]));

    const esNota = v => v !== null && v !== undefined && !isNaN(parseFloat(v));
    let movidas = 0;

    for (const o of origen) {
        const d = mapaDestino.get(clave(o));
        if (!d) {
            await db.query('UPDATE notas SET grupo_id = ? WHERE id = ?', [grupoDestino, o.id]);
            movidas++;
        } else {
            const valor = esNota(d.nota) ? d.nota : (esNota(o.nota) ? o.nota : null);
            const cD = d.comentario ? String(d.comentario).trim() : '';
            const cO = o.comentario ? String(o.comentario).trim() : '';
            const com = (cD && cO && cD !== cO) ? `${cD} | ${cO}` : (cD || cO || null);
            await db.query('UPDATE notas SET nota = ?, comentario = ? WHERE id = ?', [valor, com, d.id]);
            await db.query('DELETE FROM notas WHERE id = ?', [o.id]);
            movidas++;
        }
    }
    return movidas;
}

/**
 * Borra los nombres de tareas que quedaron "fantasma" despues de un cambio
 * de curso: solo los que son los por defecto (T5, T6...) y estan despues de
 * la ultima tarea real del curso. Los nombres personalizados jamas se tocan.
 */
async function limpiarNombresFantasma(db, { materiaId, curso, paralelo, trimestre, nTareas }) {
    if (!nTareas || nTareas <= 0 || !curso || !paralelo) return 0;
    const [r] = await db.query(
        `DELETE FROM tareas_nombres
         WHERE materia_id = ? AND curso = ? AND paralelo = ? AND trimestre = ?
           AND indice > ? AND nombre = CONCAT('T', indice)`,
        [materiaId, curso, paralelo, trimestre, nTareas]
    );
    return r.affectedRows;
}

/**
 * Reasigna un alumno que cambio de curso/paralelo/especialidad.
 * - agrega las materias nuevas
 * - migra las notas al grupo nuevo cuando la misma materia existe en el curso nuevo
 * - elimina el grupo viejo solo si sus notas fueron migradas (o si no tenia notas)
 */
async function reasignarEstudiante(db, est) {
    const { estudiante_id, school_id, anio_lectivo, curso, paralelo, especialidad } = est;
    if (!curso || !paralelo) return 0;

    const esp = especialidad || '';

    // Materias del curso nuevo para este alumno
    const [nuevasMaterias] = await db.query(
        `SELECT id, nombre_materia FROM materias
         WHERE school_id = ? AND anio_lectivo = ? AND curso = ? AND paralelo = ?
           AND IFNULL(especialidad, '') = IFNULL(?, '')`,
        [school_id, anio_lectivo, curso, paralelo, esp]
    );

    // Grupos actuales del alumno que ya no corresponden a su curso
    const [viejos] = await db.query(
        `SELECT g.id AS grupo_id, g.materia_id, g.nombre_grupo, m.nombre_materia
         FROM grupos g
         JOIN materias m ON m.id = g.materia_id
         WHERE g.estudiante_id = ? AND g.school_id = ? AND g.anio_lectivo = ?
           AND NOT (m.curso = ? AND m.paralelo = ?
                    AND IFNULL(m.especialidad, '') = IFNULL(?, ''))`,
        [estudiante_id, school_id, anio_lectivo, curso, paralelo, esp]
    );

    let notasMigradas = 0;
    for (const v of viejos) {
        // Busca la misma materia (mismo nombre) en el curso nuevo
        const destino = nuevasMaterias.find(m => m.nombre_materia === v.nombre_materia);
        if (!destino) continue; // la materia no existe en el curso nuevo: se deja el grupo intacto

        // Grupo destino (crear si no existe)
        const [existente] = await db.query(
            'SELECT id FROM grupos WHERE materia_id = ? AND estudiante_id = ?',
            [destino.id, estudiante_id]
        );
        let grupoDestinoId;
        if (existente.length > 0) {
            grupoDestinoId = existente[0].id;
        } else {
            const [ins] = await db.query(
                `INSERT INTO grupos (nombre_grupo, materia_id, estudiante_id, school_id, anio_lectivo)
                 VALUES (?, ?, ?, ?, ?)`,
                [`${destino.nombre_materia} - ${curso} ${paralelo}`, destino.id, estudiante_id, school_id, anio_lectivo]
            );
            grupoDestinoId = ins.insertId;
        }

        // Trimestres con notas en el grupo viejo y cuantas tareas tenia el
        // curso anterior en cada uno (se calcula ANTES de mover las notas)
        const [trimsOrigen] = await db.query(
            'SELECT DISTINCT trimestre FROM notas WHERE grupo_id = ?', [v.grupo_id]
        );
        const columnasOrigen = new Map();
        for (const t of trimsOrigen) {
            columnasOrigen.set(t.trimestre, await numeroDeTareas(db, v.materia_id, t.trimestre));
        }

        // Trimestres donde el curso nuevo ya tiene notas de tarea: ahi no se
        // sobrescriben, solo se ajusta la cantidad de columnas
        const [gradosDestino] = await db.query(
            `SELECT DISTINCT trimestre FROM notas
             WHERE grupo_id = ? AND tipo = 'tarea' AND nota IS NOT NULL`,
            [grupoDestinoId]
        );
        const conNotasDestino = new Set(gradosDestino.map(r => r.trimestre));

        // Mover las notas del grupo viejo al nuevo (no se pierde ninguna)
        notasMigradas += await migrarNotasAlGrupo(db, v.grupo_id, grupoDestinoId);

        // Ajustar las tareas a las que tiene el curso nuevo. El promedio de
        // clase del alumno se repite en las tareas que quedan, de modo que no
        // se crea una columna de mas ni cambia su promedio.
        for (const t of trimsOrigen) {
            const nDestino = await numeroDeTareas(db, destino.id, t.trimestre, estudiante_id);
            if (nDestino > 0) {
                await condensarNotasDeTarea(db, {
                    grupoId: grupoDestinoId,
                    trimestre: t.trimestre,
                    nTareas: nDestino,
                    nTareasOrigen: columnasOrigen.get(t.trimestre),
                    usarPromedio: !conNotasDestino.has(t.trimestre)
                });
            }
            await limpiarNombresFantasma(db, {
                materiaId: destino.id, curso, paralelo,
                trimestre: t.trimestre, nTareas: nDestino
            });

            // Recalcular el promedio guardado del alumno en el curso nuevo
            try {
                const { calcularPromedio } = require('../routes/notas');
                await calcularPromedio(db, grupoDestinoId, t.trimestre);
            } catch (e) {
                console.log('No se pudo recalcular el promedio:', e.message);
            }
        }

        await db.query('DELETE FROM grupos WHERE id = ?', [v.grupo_id]);
    }

    const agregados = await asignarEstudianteAMaterias(db, est);
    return { agregados, notasMigradas };
}

module.exports = {
    asignarEstudianteAMaterias,
    asignarLoteAMaterias,
    sincronizarAsignaciones,
    reasignarEstudiante,
    numeroDeTareas,
    condensarNotasDeTarea,
    migrarNotasAlGrupo,
    limpiarNombresFantasma
};
