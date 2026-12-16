/**
 * reparar_tareas_migradas.js
 * ---------------------------
 * Repara las notas de los alumnos que quedaron con MAS columnas de tareas de
 * las que tiene su curso. Pasa cuando un alumno cambia de curso: sus notas se
 * migran tal cual y una tarea de mas crea una columna de mas para TODA la
 * clase (por ejemplo: 5 tareas en el curso anterior contra 4 del curso nuevo).
 *
 * En cada caso:
 *  - deja exactamente las tareas que tiene el curso nuevo
 *  - repite en esas tareas el PROMEDIO de clase que tenia el alumno,
 *    asi su promedio no cambia
 *  - conserva todos los comentarios (los de las tareas eliminadas se anexan
 *    a la ultima tarea que queda)
 *  - borra los nombres de tareas "fantasma" (T5, T6...) que haya dejado el
 *    sistema; los nombres personalizados del docente jamas se tocan
 *  - recalcula el promedio guardado del alumno (boletines)
 *
 * Uso:
 *   node reparar_tareas_migradas.js                       # solo revisa, NO cambia nada
 *   node reparar_tareas_migradas.js --aplicar             # aplica los cambios
 *   node reparar_tareas_migradas.js --aplicar --estudiante COYAGO
 *   node reparar_tareas_migradas.js --trimestre 1
 *   DB_URL="mysql://..." node reparar_tareas_migradas.js --aplicar   # produccion
 */
require('dotenv').config();

// En produccion (TiDB) la conexion va con SSL, igual que en render.yaml
if (process.env.DB_URL && !process.env.DB_SSL) process.env.DB_SSL = 'true';

const { getPool } = require('./config/database');
const {
    numeroDeTareas,
    condensarNotasDeTarea,
    limpiarNombresFantasma
} = require('./config/autoAsignacion');

const args = process.argv.slice(2);
const aplicar = args.includes('--aplicar');
const leer = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : null;
};
const filtroEstudiante = leer('--estudiante');
const filtroTrimestre = leer('--trimestre') ? parseInt(leer('--trimestre')) : null;

const esNota = v => v !== null && v !== undefined && !isNaN(parseFloat(v));

(async () => {
    const db = getPool();
    const [info] = await db.query('SELECT DATABASE() AS db');
    console.log('Conectado a:', info[0].db);
    console.log('Modo:', aplicar ? 'APLICAR cambios' : 'solo revision (no se cambia nada)');
    if (filtroEstudiante) console.log('Filtro de alumno:', filtroEstudiante);
    if (filtroTrimestre) console.log('Filtro de trimestre:', filtroTrimestre);
    console.log('');

    const [grupos] = await db.query(`
        SELECT g.id AS grupo_id, g.estudiante_id, g.materia_id,
               e.nombres_apellidos, m.nombre_materia, m.curso, m.paralelo
        FROM grupos g
        INNER JOIN estudiantes e ON e.id = g.estudiante_id
        INNER JOIN materias m ON m.id = g.materia_id
        WHERE EXISTS (SELECT 1 FROM notas n WHERE n.grupo_id = g.id AND n.tipo = 'tarea')
        ORDER BY e.nombres_apellidos, m.nombre_materia
    `);

    const trimestres = filtroTrimestre ? [filtroTrimestre] : [1, 2, 3];
    let revisados = 0, casos = 0, corregidos = 0, sinDeterminar = 0;

    for (const g of grupos) {
        if (filtroEstudiante &&
            !String(g.nombres_apellidos || '').toUpperCase().includes(filtroEstudiante.toUpperCase())) {
            continue;
        }

        for (const trim of trimestres) {
            const [filas] = await db.query(
                `SELECT id, indice, nota, comentario FROM notas
                 WHERE grupo_id = ? AND trimestre = ? AND tipo = 'tarea'
                 ORDER BY indice`,
                [g.grupo_id, trim]
            );
            if (filas.length === 0) continue;
            revisados++;

            let maxIdx = -1;
            filas.forEach(f => {
                const i = parseInt(f.indice) || 0;
                if (i > maxIdx) maxIdx = i;
            });
            const columnasActuales = maxIdx + 1;

            // Cuantas tareas tiene realmente el curso (sin contar a este alumno)
            const nTareas = await numeroDeTareas(db, g.materia_id, trim, g.estudiante_id);

            if (nTareas <= 0) {
                console.log(`- ${g.nombres_apellidos} | ${g.nombre_materia} | trimestre ${trim}: ` +
                    `no se pudo determinar cuantas tareas tiene el curso (sin nombres ni notas de otros alumnos). Se omite.`);
                sinDeterminar++;
                continue;
            }

            if (columnasActuales <= nTareas) continue; // todo en orden

            casos++;

            const conNota = filas.filter(f => esNota(f.nota));
            const suma = conNota.reduce((s, f) => s + parseFloat(f.nota), 0);
            const promedio = conNota.length > 0 ? Math.round((suma / columnasActuales) * 100) / 100 : null;

            const [nombres] = await db.query(
                'SELECT indice, nombre FROM tareas_nombres WHERE materia_id = ? AND trimestre = ? ORDER BY indice',
                [g.materia_id, trim]
            );

            console.log('─'.repeat(72));
            console.log(`Alumno    : ${g.nombres_apellidos} (id ${g.estudiante_id})`);
            console.log(`Materia   : ${g.nombre_materia} - ${g.curso} ${g.paralelo} | trimestre ${trim}`);
            console.log(`Tareas ahora : ${columnasActuales}  ->  tareas del curso: ${nTareas}`);
            console.log(`Notas actuales: ` + filas.map(f => `T${(parseInt(f.indice) || 0) + 1}=${esNota(f.nota) ? f.nota : '-'}`).join('  '));
            console.log(`Promedio actual: ${promedio !== null ? promedio.toFixed(2) : 'sin notas'}` +
                `  ->  se repetira en las ${nTareas} tareas del curso`);
            console.log(`Nombres de tareas del curso: ` +
                (nombres.length ? nombres.map(n => `${n.indice}.${n.nombre}`).join(', ') : '(sin nombres guardados)'));
            const comentarios = filas.filter(f => f.comentario && String(f.comentario).trim() !== '');
            if (comentarios.length) {
                console.log(`Comentarios que se conservaran: ${comentarios.length}`);
            }

            if (aplicar) {
                await condensarNotasDeTarea(db, {
                    grupoId: g.grupo_id,
                    trimestre: trim,
                    nTareas,
                    nTareasOrigen: 0,   // usa las columnas que tenia el alumno (max indice + 1)
                    usarPromedio: true
                });
                const borrados = await limpiarNombresFantasma(db, {
                    materiaId: g.materia_id,
                    curso: g.curso,
                    paralelo: g.paralelo,
                    trimestre: trim,
                    nTareas
                });
                try {
                    const { calcularPromedio } = require('./routes/notas');
                    await calcularPromedio(db, g.grupo_id, trim);
                } catch (e) {
                    console.log('  Aviso: no se pudo recalcular el promedio guardado:', e.message);
                }
                corregidos++;
                console.log(`  >> CORREGIDO${borrados ? ` (nombres de tarea fantasma eliminados: ${borrados})` : ''}`);
            }
        }
    }

    console.log('\n' + '═'.repeat(72));
    console.log(`Grupos con notas revisados: ${revisados}`);
    console.log(`Casos con tareas de mas   : ${casos}`);
    if (sinDeterminar) console.log(`Casos que no se pudieron determinar: ${sinDeterminar}`);
    if (!aplicar) {
        console.log('\nNo se hizo ningun cambio. Revisa el plan de arriba y vuelve a ejecutar con --aplicar');
    } else {
        console.log(`Corregidos: ${corregidos}`);
        console.log('Listo. Recarga la pagina de Notas con Ctrl+F5 para ver los cambios.');
    }

    await db.end();
})().catch(err => {
    console.error('ERROR:', err.message);
    process.exit(1);
});
