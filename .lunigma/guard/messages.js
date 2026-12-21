// @ts-check
//
// Lunigma Guard — the words the guard says to a person.
//
// Every block and every question the guard raises is written for the person at the keyboard (often a product manager, not an
// engineer), in their language, and has three parts:
//   1. what the agent tried to do (naming the actual path, command or tool when it is known),
//   2. why it was stopped (or why the person is being asked),
//   3. what the person can do about it.
//
// The language is chosen the way the rest of Lunigma chooses it: LUNIGMA_LANG (`en` or `es`; the IDE sets it from its own
// EN/ES toggle), else `"language"` in ~/.lunigma/config.json, else Spanish. No dependencies beyond Node builtins, like the
// rest of the guard: it ships verbatim into generated projects and runs with nothing installed.
//
// This file only holds words. WHAT is blocked or asked about is decided in policy.js and hardening.js, and no sentence here
// changes a verdict. (tests/guard-messages.test.ts checks that both languages hold the same messages with the same {slots}.)
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** @typedef {'es'|'en'} Lang */

/** The language of the person: LUNIGMA_LANG, then ~/.lunigma/config.json, else Spanish. @returns {Lang} */
export function lang() {
  const env = String(process.env.LUNIGMA_LANG ?? '').trim().toLowerCase()
  if (env === 'es' || env === 'en') return env
  try {
    const cfg = JSON.parse(readFileSync(join(homedir(), '.lunigma', 'config.json'), 'utf8'))
    const l = typeof cfg?.language === 'string' ? cfg.language.trim().toLowerCase() : ''
    if (l === 'es' || l === 'en') return l
  } catch {
    // no config, or unreadable: the default
  }
  return 'es'
}

/** A command or path on one line, cut to a length a person can read in a prompt. @param {string} text @param {number} [max] */
export function short(text, max = 110) {
  const one = String(text ?? '').replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

/**
 * The part of a command that matters: from the first match of `re` on, cut short. A long line that does `cd x && ... && rm -rf y`
 * is shown starting at the `rm`, not at the `cd`. No match: the start of the line.
 * @param {string} text @param {RegExp|string} re a pattern, or the exact piece of the line to start from @param {number} [max]
 */
export function snippet(text, re, max = 110) {
  const t = String(text ?? '')
  const at = typeof re === 'string' ? t.indexOf(re.trim()) : (re.exec(t)?.index ?? -1)
  let cut = at >= 0 ? t.slice(at) : t
  // Cutting out of the middle of a quoted command (`bash -c "git push ..."`) leaves the closing quote behind: drop it.
  for (const q of ['"', "'"]) if (cut.endsWith(q) && (cut.split(q).length - 1) % 2 === 1) cut = cut.slice(0, -1)
  return short(cut, max)
}

/** The labels of the three parts. */
const LABELS = {
  es: {
    block: ['Qué intentó el agente', 'Por qué se detuvo', 'Qué puedes hacer'],
    ask: ['Qué quiere hacer el agente', 'Por qué te lo pregunto', 'Qué puedes hacer'],
  },
  en: {
    block: ['What the agent tried', 'Why it was stopped', 'What you can do'],
    ask: ['What the agent wants to do', 'Why you are being asked', 'What you can do'],
  },
}

/**
 * The messages: key -> [what was tried, why, what the person can do]. `{slot}` is filled from the call.
 * Written in plain words; a command is shown in `backticks` only so the person can recognise it.
 * @type {Record<Lang, Record<string, [string, string, string]>>}
 */
const CATALOG = {
  es: {
    'rm.danger': [
      'borrar a la fuerza (`rm -rf`) {target}. Comando: `{cmd}`.',
      'borrar así no se puede deshacer: los archivos no pasan por la papelera, y una ruta fuera del proyecto, la carpeta actual completa o tu carpeta personal puede tener trabajo que no existe en ningún otro lado.',
      'Si de verdad quieres borrarlo, hazlo tú desde tu Terminal. Si solo era limpiar el proyecto, pídele al agente que borre una carpeta concreta del proyecto (por ejemplo `node_modules` o `dist`).',
    ],
    'sql.drop': [
      'ejecutar `{drop}`: borrar {what}. Comando: `{cmd}`.',
      'DROP elimina {what} con todos sus datos y no tiene botón de deshacer; solo se recupera si tienes una copia de seguridad.',
      'Confirma que tienes una copia y ejecútalo tú desde la consola de la base de datos, o pídele al agente una alternativa que no borre (por ejemplo renombrar en vez de eliminar).',
    ],
    'push.force.main': [
      'reescribir la historia de la rama principal (main/master) en el servidor con un push forzado, o borrarla. Comando: `{cmd}`.',
      'eso cambia lo que ven todas las personas que trabajan en el proyecto y puede hacer desaparecer el trabajo de otras.',
      'Si de verdad hace falta, hazlo tú desde tu terminal. Si solo querías subir tu trabajo, pídele al agente que lo suba a una rama nueva y abra un pull request.',
    ],
    'push.mirror': [
      'subir con `git push --mirror` a {remote}. Comando: `{cmd}`.',
      '`--mirror` hace que el servidor quede idéntico a tu copia: borra en el servidor todo lo que tú no tengas, y manda todo el repositorio.',
      'Si es lo que quieres (por ejemplo, copiar el repositorio a otro lugar), hazlo tú desde tu terminal. Para un envío normal, pídele al agente un `git push` simple.',
    ],
    'push.delete.main': [
      'borrar la rama principal (main/master) en el servidor{remote}.',
      'sin la rama principal el proyecto queda sin su historia compartida, y para todas las demás personas deja de funcionar.',
      'Si de verdad hace falta, hazlo tú desde la página del servicio (GitHub, por ejemplo) o desde tu terminal.',
    ],
    'push.force.main.verdict': [
      'subir a la rama principal (main/master) {remote} con fuerza, reescribiendo su historia.',
      'un push forzado sobre la rama principal puede hacer desaparecer el trabajo de otras personas.',
      'Si de verdad hace falta, hazlo tú desde tu terminal. Si solo querías subir tu trabajo, pídele al agente que lo suba a una rama nueva y abra un pull request.',
    ],
    'push.delete.remote': [
      'borrar una rama o etiqueta del servidor{remote}{what}.',
      'borrarla en el servidor la quita para todas las personas y es difícil de recuperar si nadie más tiene una copia.',
      'Apruébalo si sabes que esa rama o etiqueta ya no hace falta. Si dudas, recházalo.',
    ],
    'push.force': [
      'subir con fuerza (`--force`) {remote}{what}.',
      'un push forzado reemplaza lo que hay en el servidor con tu versión, y lo que ahí hubiera y tú no tengas se pierde.',
      'Apruébalo si acabas de rehacer tu rama a propósito (por ejemplo después de un rebase). Si no estás seguro, recházalo.',
    ],
    'mkfs': [
      'formatear un disco o partición con `mkfs`. Comando: `{cmd}`.',
      'formatear borra todo lo que hay en ese disco, sin forma de recuperarlo.',
      'Esto no es algo que un proyecto de software necesite. Si de verdad lo necesitas, hazlo tú, con mucho cuidado, desde tu terminal.',
    ],
    'dd.device': [
      'escribir directamente sobre un disco con `dd`. Comando: `{cmd}`.',
      'escribir sobre el disco entero sobrescribe todo lo que había, incluido el sistema, sin forma de recuperarlo.',
      'Esto no es algo que un proyecto de software necesite. Si de verdad lo necesitas, hazlo tú, con mucho cuidado, desde tu terminal.',
    ],
    'forkbomb': [
      'ejecutar un comando que se copia a sí mismo sin parar (una «fork bomb»). Comando: `{cmd}`.',
      'deja la computadora sin recursos hasta que se congela y hay que reiniciarla.',
      'No lo ejecutes. Si el agente lo escribió por error, pídele que lo explique y que lo reemplace.',
    ],
    'rawdisk': [
      'escribir a un dispositivo de disco directo (`/dev/...`). Comando: `{cmd}`.',
      'escribir ahí sobrescribe el disco sin pasar por ningún archivo, y no se puede deshacer.',
      'Esto no es algo que un proyecto de software necesite. Si de verdad lo necesitas, hazlo tú, con mucho cuidado, desde tu terminal.',
    ],
    'secret.read': [
      'leer {file}, un archivo con credenciales (contraseñas, llaves o tokens). Comando: `{cmd}`.',
      'lo que se lea pasaría al chat con el agente (y quedaría guardado ahí), y desde ahí una contraseña puede acabar en lugares donde no debería.',
      'Si el agente necesita saber qué variables existen, pídele que te pregunte solo por sus nombres. Si hace falta usar el valor, ejecútalo tú desde tu terminal; el agente no debe verlo.',
    ],
    'tamper': [
      'cambiar, reemplazar o borrar los archivos de protección de Lunigma (la guarda, los hooks o su configuración). Comando: `{cmd}`.',
      'si el agente toca esos archivos, desactiva la protección en todo lo que haga después, sin que te enteres.',
      'Si de verdad quieres cambiarlos, hazlo tú a mano. Para restaurarlos, vuelve a ejecutar `install.sh` de lunigma-base.',
    ],
    'hook.skip': [
      'hacer un commit saltándose las comprobaciones (`--no-verify`). Comando: `{cmd}`.',
      'esas comprobaciones revisan que no se guarde ninguna contraseña o llave en el historial; saltarlas desactiva esa protección.',
      'Si de verdad hace falta, hazlo tú desde tu propia terminal. Si fallaba la comprobación, pídele al agente que corrija lo que marca.',
    ],
    'hook.path': [
      'cambiar dónde busca git sus comprobaciones (`core.hooksPath`). Comando: `{cmd}`.',
      'cambiarlo apagaría la revisión de contraseñas y llaves que se hace en cada commit.',
      'Si de verdad hace falta, hazlo tú desde tu propia terminal.',
    ],
    'pipe.download': [
      'descargar un programa de internet y ejecutarlo al instante. Comando: `{cmd}`.',
      'lo que se descarga corre sin que nadie lo haya leído antes, con tus mismos permisos.',
      'Apruébalo solo si confías plenamente en esa dirección (por ejemplo, el instalador oficial de una herramienta conocida). Si no, recházalo y pide que se descargue primero a un archivo para revisarlo.',
    ],
    'find.delete': [
      'borrar archivos en masa con `find`. Comando: `{cmd}`.',
      '`find ... -delete` borra todo lo que coincide, y es fácil que coincida con más de lo que se pensaba. No pasan por la papelera.',
      'Pídele al agente que primero te muestre la lista de lo que borraría (el mismo `find` sin `-delete`) y apruébalo después de verla.',
    ],
    'var.command': [
      'ejecutar un comando cuyo nombre está guardado en una variable o se arma al momento. Comando: `{cmd}`.',
      'no se puede saber qué va a hacer realmente hasta que corre, así que Lunigma no puede revisarlo antes.',
      'Pídele al agente que escriba el comando completo, sin variables en el nombre del programa, y vuelve a aprobar.',
    ],
    'git.reset': [
      'descartar todos los cambios sin guardar con `git reset --hard`. Comando: `{cmd}`.',
      'lo que no esté en un commit se pierde, y no hay forma de recuperarlo.',
      'Apruébalo solo si no necesitas nada de lo que está sin guardar. Si dudas, pídele al agente que guarde antes tus cambios (por ejemplo en un commit o con `git stash`).',
    ],
    'git.clean': [
      'borrar los archivos sin seguimiento con `git clean -f`. Comando: `{cmd}`.',
      'esos archivos nunca se guardaron en git, así que una vez borrados no se pueden traer de vuelta.',
      'Pídele al agente que primero muestre qué borraría (`git clean -n`) y apruébalo después de verlo.',
    ],
    'git.checkout.dot': [
      'volver todos los archivos modificados a su última versión guardada. Comando: `{cmd}`.',
      'los cambios que hiciste y no guardaste en un commit se pierden, y no hay forma de recuperarlos.',
      'Apruébalo solo si no necesitas esos cambios. Si dudas, pídele al agente que los guarde antes.',
    ],
    'infra': [
      'crear, cambiar o borrar infraestructura (servidores, bases de datos, servicios en la nube). Comando: `{cmd}`.',
      'la infraestructura siempre es un punto de control: cuesta dinero, afecta la seguridad y puede alcanzar a otros proyectos.',
      'Si es lo que querías, revisa que costo, seguridad y arquitectura estén cubiertos y apruébalo tú, explícitamente, antes de seguir. Si toca infraestructura compartida (no solo este proyecto), no lo apruebes aquí: hazlo tú a mano y valídalo antes con ingeniería.',
    ],
    'shared.write': [
      '{kind} {where}. Comando: `{cmd}`.',
      'parece un cambio en un entorno compartido o desconocido (no solo en tu computadora), y lo que se cambia ahí lo ven otras personas y puede no poder deshacerse.',
      'Apruébalo solo si reconoces el destino y el cambio. Si dudas, recházalo y pídele al agente que lo pruebe primero contra una copia local o de prueba.',
    ],
    'shared.placeholder': [
      'guardar datos de ejemplo (un cliente o cuenta de prueba) en un entorno compartido. Comando: `{cmd}`.',
      'los datos de relleno que se guardan en un entorno compartido se quedan ahí y se mezclan con los reales.',
      'Pídele al agente que use datos reales y confirmados, o que haga la prueba en un entorno local.',
    ],
    'publish': [
      'publicar el paquete con `{tool} publish`. Comando: `{cmd}`.',
      'publicar sube el paquete al registro público y desde ese momento cualquiera puede instalarlo; una versión publicada no se puede reemplazar.',
      'Apruébalo si esta es la versión que querías publicar. Para ensayar sin publicar, pídele `{tool} publish --dry-run`.',
    ],
    'supabase.remote': [
      'ejecutar `supabase {sub}` contra el proyecto real de Supabase. Comando: `{cmd}`.',
      'cambia la estructura de la base de datos real (tablas y columnas) o la reinicia; si apunta al proyecto equivocado o el cambio borra algo, afecta datos reales.',
      'Apruébalo si es el proyecto correcto y ya revisaste el cambio. Para ensayar sin tocar nada, pídele `--dry-run` o que lo haga con `--local`.',
    ],
    'pkg.new': [
      'añadir un paquete nuevo (`{pkg}`) con `{tool}`. Comando: `{cmd}`.',
      'un paquete nuevo trae código de terceros que corre en tu máquina y en el proyecto; los paquetes maliciosos o con nombre parecido existen.',
      'Apruébalo si reconoces el paquete y lo necesitas. Si no, pídele al agente que lo justifique o que use lo que ya está instalado.',
    ],
    'vercel.prod': [
      'publicar en producción con Vercel. Comando: `{cmd}`.',
      'en producción lo ve todo el mundo al instante, no solo tú.',
      'Apruébalo si esta es la versión que querías sacar. Para ver el resultado antes, pídele un despliegue de prueba (el mismo comando sin `--prod`).',
    ],
    'chmod.world': [
      'abrir los permisos de {target} y de todo lo que contiene (`chmod -R {mode}`). Comando: `{cmd}`.',
      'dar permiso a todo el mundo para escribir (o ejecutar) en una carpeta entera es difícil de revertir, porque no queda registro de cómo estaban los permisos antes, y puede dejar al descubierto archivos privados.',
      'Pídele al agente permisos más estrictos (por ejemplo `755` para carpetas y `644` para archivos) y apruébalo si de verdad hace falta abrirlos.',
    ],
    'chmod.root': [
      'cambiar los permisos de {target} y de todo lo que contiene (`chmod -R`). Comando: `{cmd}`.',
      'cambiar permisos de forma recursiva sobre una carpeta tan amplia puede dejar sin funcionar el sistema o tu cuenta, y es difícil de revertir.',
      'Pídele al agente que lo haga solo sobre una carpeta concreta del proyecto.',
    ],
    'kill.all': [
      'terminar a la fuerza {target} (`kill`). Comando: `{cmd}`.',
      'detener el proceso 1, o todos los procesos, cierra tu sesión y todos tus programas sin darles tiempo de guardar nada.',
      'Si lo que querías era detener un programa concreto, pídele al agente que use el número de ese programa (se ve con `ps`).',
    ],
    'env.dump': [
      'mostrar todas las variables de entorno ({cmd}).',
      'ahí suelen estar guardadas contraseñas, llaves y tokens, y todo lo que se muestra pasa al chat con el agente y queda guardado ahí.',
      'Si el agente necesita saber si una variable existe, pídele que revise solo esa (por ejemplo `printenv HOME`); si hace falta ver los valores, míralos tú en tu terminal.',
    ],
    'env.secret': [
      'mostrar el valor de {names} ({cmd}).',
      'el nombre indica que es una contraseña, llave o token, y lo que se muestra pasa al chat con el agente y queda guardado ahí.',
      'Si solo hace falta saber si está definida, pídele al agente que lo compruebe sin mostrar su valor. Si hace falta usar el valor, hazlo tú en tu terminal.',
    ],
    'unsure.quote': [
      'ejecutar un comando con unas comillas que nunca se cierran. Comando: `{cmd}`.',
      'no se puede saber dónde termina un comando y empieza otro, así que Lunigma no puede revisar qué hace.',
      'Pídele al agente que reescriba el comando bien cerrado, y vuelve a aprobar.',
    ],
    'unsure.stdin': [
      'darle a una terminal (`bash`, `sh`...) un programa que viene por una tubería o un archivo. Comando: `{cmd}`.',
      'el programa que se ejecuta no aparece en el comando, así que Lunigma no puede revisarlo antes de que corra.',
      'Pídele al agente que escriba el comando directamente, o que guarde el programa en un archivo que puedas leer primero.',
    ],
    'unsure.option': [
      'ejecutar un comando con una opción que Lunigma no reconoce ({option}). Comando: `{cmd}`.',
      'no se puede saber qué comando se ejecuta en realidad, así que Lunigma no puede revisarlo.',
      'Apruébalo solo si entiendes qué hace. Si dudas, pídele al agente que lo escriba de otra forma, sin esa opción.',
    ],
    'unsure.deep': [
      'ejecutar comandos dentro de comandos dentro de comandos, a más de cinco niveles. Comando: `{cmd}`.',
      'Lunigma no sigue tantos niveles, así que no puede revisar qué se ejecuta al final.',
      'Pídele al agente que lo escriba de forma más directa, y vuelve a aprobar.',
    ],
    'unsure.shellopt': [
      'ejecutar una terminal con una opción que Lunigma no reconoce ({option}). Comando: `{cmd}`.',
      'no se puede saber qué se ejecuta en realidad, así que Lunigma no puede revisarlo.',
      'Apruébalo solo si entiendes qué hace. Si dudas, pídele al agente que lo escriba de otra forma.',
    ],
    'unsure.shellc': [
      'ejecutar una terminal con `-c` sin indicar qué comando correr. Comando: `{cmd}`.',
      'no se puede saber qué se ejecuta, así que Lunigma no puede revisarlo.',
      'Pídele al agente que escriba el comando completo.',
    ],
    'unsure.wrappers': [
      'ejecutar un comando envuelto en más de ocho prefijos (`sudo`, `env`, `nice`...). Comando: `{cmd}`.',
      'Lunigma no sigue tantos niveles, así que no puede revisar qué se ejecuta al final.',
      'Pídele al agente que lo escriba de forma más directa, y vuelve a aprobar.',
    ],
    'hidden.eval': [
      'ejecutar con `eval` un texto que no se puede leer de antemano. Comando: `{cmd}`.',
      '`eval` ejecuta lo que sea que contenga el texto, y Lunigma no puede ver qué es antes de que corra.',
      'Apruébalo solo si sabes qué texto va a ejecutar. Si no, pídele al agente que escriba el comando directamente, sin `eval`.',
    ],
    'hidden.shellc': [
      'ejecutar una terminal (`bash -c` o parecido) con un programa que está guardado en una variable. Comando: `{cmd}`.',
      'no se puede saber qué contiene la variable, así que Lunigma no puede revisar qué se ejecuta.',
      'Pídele al agente que escriba el comando completo, sin variables, y vuelve a aprobar.',
    ],
    'hidden.findrm': [
      'borrar archivos en masa con `find ... -exec rm`. Comando: `{cmd}`.',
      'borra todo lo que coincida, y es fácil que coincida con más de lo que se pensaba. No pasan por la papelera.',
      'Pídele al agente que primero te muestre la lista de lo que borraría (el mismo `find` sin `-exec rm`) y apruébalo después de verla.',
    ],
    'mcp.unreadable': [
      'usar la herramienta externa `{tool}`, cuyo nombre Lunigma no puede leer.',
      'sin entender el nombre no se puede saber qué hace esa herramienta, así que no se puede juzgar si es segura.',
      'Apruébalo solo si reconoces la herramienta y sabes qué va a hacer. Si dudas, recházalo.',
    ],
    'mcp.irreversible': [
      'usar la herramienta externa `{tool}` («{verb}»).',
      'esa herramienta elimina algo fuera de este proyecto (un registro, un archivo, un recurso en un servicio) que no se puede traer de vuelta desde aquí.',
      'Si de verdad hace falta, hazlo tú desde la página del propio servicio o desde tu terminal.',
    ],
    'mcp.sql.unreadable': [
      'usar la herramienta `{tool}` para ejecutar SQL, pero no se pudo leer la instrucción.',
      'no se puede juzgar si el SQL es seguro sin leerlo.',
      'Apruébalo solo si el agente te explicó qué instrucción va a ejecutar. Si dudas, recházalo.',
    ],
    'mcp.sql.irreversible': [
      'usar la herramienta `{tool}` para ejecutar SQL que borra datos o protecciones (`DROP`, `TRUNCATE`, un `DELETE` sin `WHERE`, o apagar la seguridad por filas).',
      'ese SQL borra o deja desprotegidos datos sin forma de deshacerlo desde aquí.',
      'Si de verdad hace falta, ejecútalo tú desde la consola de la base de datos, con una copia de seguridad a mano.',
    ],
    'mcp.sql.write': [
      'usar la herramienta `{tool}` para cambiar datos o la estructura de una base de datos.',
      'un cambio en la base de datos afecta datos reales y puede no poder deshacerse.',
      'Revisa la instrucción que el agente te muestra. Apruébala si es lo que querías; si no, recházala.',
    ],
    'mcp.browser.network': [
      'usar la herramienta `{tool}`, que muestra las peticiones del navegador.',
      'esas peticiones incluyen cookies y tokens de tus sesiones abiertas, y lo que se muestre pasa al chat con el agente y queda guardado ahí.',
      'Apruébalo solo si estás en una página de prueba, sin sesiones con datos reales. Si dudas, recházalo.',
    ],
    'mcp.secrets': [
      'usar la herramienta `{tool}`, que lee secretos (variables de entorno, llaves o tokens).',
      'lo que muestre pasa al chat con el agente y queda guardado ahí.',
      'Apruébalo solo si de verdad hace falta ver ese secreto. Si el agente solo necesita saber que existe, recházalo y pídele que lo compruebe sin mostrar su valor.',
    ],
    'mcp.generic': [
      'usar la herramienta externa `{tool}`, que cambia algo fuera de este proyecto, o de la que Lunigma no puede asegurar que no lo haga.',
      'puede cambiar cosas reales (una base de datos, un despliegue, un repositorio, un mensaje) que otras personas ven o que no se pueden deshacer.',
      'Apruébalo si reconoces la herramienta y es lo que querías. Si dudas, recházalo y pide al agente que te explique qué va a hacer.',
    ],
    'push.cannotsay': [
      'subir cambios con `git push`.',
      'git no pudo decir qué se enviaría (no es un repositorio, la rama es desconocida, el historial es demasiado grande o hubo un error de git), así que Lunigma no puede revisar si se filtraría una contraseña. Por seguridad se detuvo.',
      'Revisa el repositorio y la rama; si todo está bien, sube los cambios tú desde tu terminal.',
    ],
    'push.secrets': [
      'subir cambios con `git push`.',
      'entre lo que se enviaría hay contraseñas o archivos sensibles. Una vez enviados salen de tu computadora y no se pueden recuperar.',
      'Quita el secreto del código (usa una variable de entorno o un gestor de secretos). Si es un archivo que nunca debe subirse (como `.env`), agrégalo a `.gitignore` y sácalo del seguimiento. Si ya estaba en un commit anterior, hay que borrarlo del historial Y cambiar la contraseña: da por hecho que ya no es secreta. Lunigma no deja que los secretos salgan de tu computadora.',
    ],
    'unreadable.call': [
      'ejecutar algo que Lunigma no pudo leer.',
      'la llamada llegó ilegible, y lo que no se puede leer no se puede juzgar, así que se detuvo.',
      'Pídele al agente que lo vuelva a intentar. Si se repite, reinicia la sesión.',
    ],
    'unreadable.bash': [
      'ejecutar un comando sin texto.',
      'la llamada no traía ningún comando que se pueda revisar, así que Lunigma lo detuvo en vez de dejarlo pasar.',
      'Pídele al agente que lo vuelva a intentar. Si se repite, reinicia la sesión.',
    ],
    'commit.cannotsay': [
      'guardar un commit.',
      'git no pudo decir qué hay preparado para el commit, así que Lunigma no puede revisar si se guardaría alguna contraseña. Por seguridad se detuvo.',
      'Revisa que estés dentro de un repositorio de git y vuelve a intentarlo.',
    ],
    'commit.secrets': [
      'guardar un commit que incluye contraseñas o archivos sensibles.',
      'una vez en el historial de git, un secreto queda ahí aunque se borre después, y sale de tu computadora en el siguiente push.',
      'Saca el valor del código (léelo de una variable de entorno o de un gestor de secretos) y quita el archivo del commit (`git restore --staged <archivo>`); luego vuelve a hacer el commit. Si una credencial real ya se pegó en algún lugar, da por hecho que quedó expuesta y cámbiala.',
    ],
    'failclosed': [
      'ejecutar un comando. No se ejecutó nada.',
      'los archivos de protección de Lunigma (junto a este script) están rotos o incompletos ({why}), así que por seguridad no se permite nada.',
      'Restáuralos volviendo a ejecutar `install.sh` de lunigma-base y vuelve a intentar.',
    ],
  },
  en: {
    'rm.danger': [
      'force-delete (`rm -rf`) {target}. Command: `{cmd}`.',
      'a delete like this cannot be undone: the files skip the trash, and a path outside the project, the whole current folder or your home folder may hold work that exists nowhere else.',
      'If you really want it gone, do it yourself from your Terminal. If it was only meant to clean up the project, ask the agent to delete one specific project folder (for example `node_modules` or `dist`).',
    ],
    'sql.drop': [
      'run `{drop}`: delete {what}. Command: `{cmd}`.',
      'DROP removes {what} together with all its data, and there is no undo button; it only comes back if you have a backup.',
      'Make sure you have a backup and run it yourself from the database console, or ask the agent for an alternative that does not delete (for example renaming instead of removing).',
    ],
    'push.force.main': [
      'rewrite the history of the main branch (main/master) on the server with a forced push, or delete it. Command: `{cmd}`.',
      'that changes what everyone working on the project sees, and can make other people\'s work disappear.',
      'If it is really needed, do it yourself from your terminal. If you only wanted to upload your work, ask the agent to push it to a new branch and open a pull request.',
    ],
    'push.mirror': [
      'push with `git push --mirror` to {remote}. Command: `{cmd}`.',
      '`--mirror` makes the server identical to your copy: it deletes on the server everything you do not have, and sends the whole repository.',
      'If that is what you want (for example, copying the repository somewhere else), do it yourself from your terminal. For a normal upload, ask the agent for a plain `git push`.',
    ],
    'push.delete.main': [
      'delete the main branch (main/master) on the server{remote}.',
      'without the main branch the project loses its shared history, and everyone else\'s copy stops working.',
      'If it is really needed, do it yourself from the service\'s page (GitHub, for example) or from your terminal.',
    ],
    'push.force.main.verdict': [
      'force-push to the main branch (main/master) {remote}, rewriting its history.',
      'a forced push onto the main branch can make other people\'s work disappear.',
      'If it is really needed, do it yourself from your terminal. If you only wanted to upload your work, ask the agent to push it to a new branch and open a pull request.',
    ],
    'push.delete.remote': [
      'delete a branch or tag on the server{remote}{what}.',
      'deleting it on the server removes it for everyone, and it is hard to recover if nobody else has a copy.',
      'Approve it if you know that branch or tag is no longer needed. If in doubt, reject it.',
    ],
    'push.force': [
      'force-push (`--force`) {remote}{what}.',
      'a forced push replaces what is on the server with your version, and anything there that you do not have is lost.',
      'Approve it if you just rewrote your branch on purpose (for example after a rebase). If you are not sure, reject it.',
    ],
    'mkfs': [
      'format a disk or partition with `mkfs`. Command: `{cmd}`.',
      'formatting erases everything on that disk, with no way back.',
      'A software project does not need this. If you really do, do it yourself, very carefully, from your terminal.',
    ],
    'dd.device': [
      'write straight onto a disk with `dd`. Command: `{cmd}`.',
      'writing over the whole disk overwrites everything on it, the system included, with no way back.',
      'A software project does not need this. If you really do, do it yourself, very carefully, from your terminal.',
    ],
    'forkbomb': [
      'run a command that copies itself endlessly (a "fork bomb"). Command: `{cmd}`.',
      'it uses up the computer until it freezes and has to be restarted.',
      'Do not run it. If the agent wrote it by mistake, ask it to explain and replace it.',
    ],
    'rawdisk': [
      'write straight to a disk device (`/dev/...`). Command: `{cmd}`.',
      'writing there overwrites the disk without going through any file, and cannot be undone.',
      'A software project does not need this. If you really do, do it yourself, very carefully, from your terminal.',
    ],
    'secret.read': [
      'read {file}, a file that holds credentials (passwords, keys or tokens). Command: `{cmd}`.',
      'whatever is read would go into the chat with the agent (and stay stored there), and from there a password can end up where it should not.',
      'If the agent needs to know which variables exist, ask it to ask you only for their names. If the value has to be used, run it yourself from your terminal; the agent should not see it.',
    ],
    'tamper': [
      'change, replace or delete Lunigma\'s own protection files (the guard, the hooks or their settings). Command: `{cmd}`.',
      'if the agent touches those files, it switches the protection off for everything it does afterwards, without you noticing.',
      'If you really want to change them, do it by hand. To restore them, run `install.sh` from lunigma-base again.',
    ],
    'hook.skip': [
      'make a commit that skips the checks (`--no-verify`). Command: `{cmd}`.',
      'those checks make sure no password or key is saved into the history; skipping them switches that protection off.',
      'If it is really needed, do it yourself from your own terminal. If the check was failing, ask the agent to fix what it flags.',
    ],
    'hook.path': [
      'change where git looks for its checks (`core.hooksPath`). Command: `{cmd}`.',
      'changing it would switch off the password and key scan that runs on every commit.',
      'If it is really needed, do it yourself from your own terminal.',
    ],
    'pipe.download': [
      'download a program from the internet and run it straight away. Command: `{cmd}`.',
      'what is downloaded runs before anybody has read it, with your own permissions.',
      'Approve it only if you fully trust that address (for example the official installer of a well-known tool). Otherwise reject it and ask for the download to be saved to a file first so you can read it.',
    ],
    'find.delete': [
      'delete files in bulk with `find`. Command: `{cmd}`.',
      '`find ... -delete` removes everything it matches, and it is easy for it to match more than intended. The files skip the trash.',
      'Ask the agent to show the list of what it would delete first (the same `find` without `-delete`) and approve after you have seen it.',
    ],
    'var.command': [
      'run a command whose name is held in a variable or built on the fly. Command: `{cmd}`.',
      'what it really does cannot be known until it runs, so Lunigma cannot check it beforehand.',
      'Ask the agent to write the full command, with no variable in the program name, and approve again.',
    ],
    'git.reset': [
      'discard every unsaved change with `git reset --hard`. Command: `{cmd}`.',
      'whatever is not in a commit is lost, with no way to get it back.',
      'Approve it only if you do not need anything that is unsaved. If in doubt, ask the agent to save your changes first (for example in a commit or with `git stash`).',
    ],
    'git.clean': [
      'delete untracked files with `git clean -f`. Command: `{cmd}`.',
      'those files were never saved in git, so once deleted they cannot be brought back.',
      'Ask the agent to show what it would delete first (`git clean -n`) and approve after you have seen it.',
    ],
    'git.checkout.dot': [
      'put every modified file back to its last saved version. Command: `{cmd}`.',
      'the changes you made and did not save in a commit are lost, with no way to get them back.',
      'Approve it only if you do not need those changes. If in doubt, ask the agent to save them first.',
    ],
    'infra': [
      'create, change or delete infrastructure (servers, databases, cloud services). Command: `{cmd}`.',
      'infrastructure is always a gate: it costs money, affects security and can reach other projects.',
      'If this is what you wanted, check that cost, security and architecture are covered and approve it yourself, explicitly, before going on. If it touches shared infrastructure (not only this project), do not approve it here: do it by hand and validate it with engineering first.',
    ],
    'shared.write': [
      '{kind} {where}. Command: `{cmd}`.',
      'it looks like a change in a shared or unknown environment (not only on your computer), and whatever is changed there is seen by other people and may not be undoable.',
      'Approve it only if you recognise the target and the change. If in doubt, reject it and ask the agent to try it first against a local or test copy.',
    ],
    'shared.placeholder': [
      'save sample data (a test customer or account) in a shared environment. Command: `{cmd}`.',
      'filler data saved in a shared environment stays there and mixes with the real data.',
      'Ask the agent to use real, confirmed data, or to run the test in a local environment.',
    ],
    'publish': [
      'publish the package with `{tool} publish`. Command: `{cmd}`.',
      'publishing uploads the package to the public registry, where anyone can install it from then on; a published version cannot be replaced.',
      'Approve it if this is the version you meant to publish. To rehearse without publishing, ask for `{tool} publish --dry-run`.',
    ],
    'supabase.remote': [
      'run `supabase {sub}` against the real Supabase project. Command: `{cmd}`.',
      'it changes the structure of the real database (tables and columns) or resets it; if it targets the wrong project or the change drops something, real data is affected.',
      'Approve it if it is the right project and you reviewed the change. To rehearse without touching anything, ask for `--dry-run` or to run it with `--local`.',
    ],
    'pkg.new': [
      'add a new package (`{pkg}`) with `{tool}`. Command: `{cmd}`.',
      'a new package brings third-party code that runs on your machine and in the project; malicious or look-alike packages exist.',
      'Approve it if you recognize the package and need it. If not, ask the agent to justify it or to use what is already installed.',
    ],
    'vercel.prod': [
      'deploy to production with Vercel. Command: `{cmd}`.',
      'in production everyone sees it right away, not just you.',
      'Approve it if this is the version you meant to release. To see the result first, ask for a preview deployment (the same command without `--prod`).',
    ],
    'chmod.world': [
      'open up the permissions of {target} and everything inside it (`chmod -R {mode}`). Command: `{cmd}`.',
      'giving everybody permission to write (or run) in a whole folder is hard to revert, because nothing records what the permissions were before, and it can expose private files.',
      'Ask the agent for stricter permissions (for example `755` for folders and `644` for files) and approve only if they really have to be opened up.',
    ],
    'chmod.root': [
      'change the permissions of {target} and everything inside it (`chmod -R`). Command: `{cmd}`.',
      'a recursive permission change over a folder this wide can leave the system or your account unusable, and is hard to revert.',
      'Ask the agent to do it only on a specific folder of the project.',
    ],
    'kill.all': [
      'force-quit {target} (`kill`). Command: `{cmd}`.',
      'stopping process 1, or every process, closes your session and all your programs without giving them time to save anything.',
      'If you meant to stop one specific program, ask the agent to use that program\'s number (you can see it with `ps`).',
    ],
    'env.dump': [
      'print every environment variable ({cmd}).',
      'that is where passwords, keys and tokens usually live, and whatever is printed goes into the chat with the agent and stays stored there.',
      'If the agent only needs to know whether a variable exists, ask it to check just that one (for example `printenv HOME`); if you need to see the values, look at them yourself in your terminal.',
    ],
    'env.secret': [
      'print the value of {names} ({cmd}).',
      'the name says it is a password, key or token, and whatever is printed goes into the chat with the agent and stays stored there.',
      'If it only matters whether it is set, ask the agent to check without printing the value. If the value has to be used, do it yourself in your terminal.',
    ],
    'unsure.quote': [
      'run a command with a quote that is never closed. Command: `{cmd}`.',
      'there is no telling where one command ends and the next begins, so Lunigma cannot check what it does.',
      'Ask the agent to rewrite the command properly closed, and approve again.',
    ],
    'unsure.stdin': [
      'hand a shell (`bash`, `sh`...) a program that arrives through a pipe or a file. Command: `{cmd}`.',
      'the program that runs does not appear in the command, so Lunigma cannot check it before it runs.',
      'Ask the agent to write the command directly, or to save the program in a file you can read first.',
    ],
    'unsure.option': [
      'run a command with an option Lunigma does not recognise ({option}). Command: `{cmd}`.',
      'there is no telling which command really runs, so Lunigma cannot check it.',
      'Approve it only if you understand what it does. If in doubt, ask the agent to write it another way, without that option.',
    ],
    'unsure.deep': [
      'run commands inside commands inside commands, more than five levels deep. Command: `{cmd}`.',
      'Lunigma does not follow that many levels, so it cannot check what finally runs.',
      'Ask the agent to write it more directly, and approve again.',
    ],
    'unsure.shellopt': [
      'run a shell with an option Lunigma does not recognise ({option}). Command: `{cmd}`.',
      'there is no telling what really runs, so Lunigma cannot check it.',
      'Approve it only if you understand what it does. If in doubt, ask the agent to write it another way.',
    ],
    'unsure.shellc': [
      'run a shell with `-c` and no command to run. Command: `{cmd}`.',
      'there is no telling what runs, so Lunigma cannot check it.',
      'Ask the agent to write the full command.',
    ],
    'unsure.wrappers': [
      'run a command wrapped in more than eight prefixes (`sudo`, `env`, `nice`...). Command: `{cmd}`.',
      'Lunigma does not follow that many levels, so it cannot check what finally runs.',
      'Ask the agent to write it more directly, and approve again.',
    ],
    'hidden.eval': [
      'run with `eval` a text that cannot be read beforehand. Command: `{cmd}`.',
      '`eval` runs whatever the text holds, and Lunigma cannot see what it is before it runs.',
      'Approve it only if you know what text it will run. Otherwise ask the agent to write the command directly, without `eval`.',
    ],
    'hidden.shellc': [
      'run a shell (`bash -c` or similar) with a program held in a variable. Command: `{cmd}`.',
      'there is no telling what the variable holds, so Lunigma cannot check what runs.',
      'Ask the agent to write the full command, with no variables, and approve again.',
    ],
    'hidden.findrm': [
      'delete files in bulk with `find ... -exec rm`. Command: `{cmd}`.',
      'it removes everything it matches, and it is easy for it to match more than intended. The files skip the trash.',
      'Ask the agent to show the list of what it would delete first (the same `find` without `-exec rm`) and approve after you have seen it.',
    ],
    'mcp.unreadable': [
      'use the external tool `{tool}`, whose name Lunigma cannot read.',
      'without understanding the name there is no telling what the tool does, so it cannot be judged safe.',
      'Approve it only if you recognise the tool and know what it will do. If in doubt, reject it.',
    ],
    'mcp.irreversible': [
      'use the external tool `{tool}` ("{verb}").',
      'that tool removes something outside this project (a record, a file, a resource in a service) that cannot be brought back from here.',
      'If it is really needed, do it yourself from the service\'s own page or from your terminal.',
    ],
    'mcp.sql.unreadable': [
      'use the tool `{tool}` to run SQL, but the statement could not be read.',
      'SQL cannot be judged safe without reading it.',
      'Approve it only if the agent has told you which statement it will run. If in doubt, reject it.',
    ],
    'mcp.sql.irreversible': [
      'use the tool `{tool}` to run SQL that deletes data or protections (`DROP`, `TRUNCATE`, a `DELETE` with no `WHERE`, or turning row level security off).',
      'that SQL deletes or leaves data unprotected with no way to undo it from here.',
      'If it is really needed, run it yourself from the database console, with a backup at hand.',
    ],
    'mcp.sql.write': [
      'use the tool `{tool}` to change data or structure in a database.',
      'a change in the database affects real data and may not be undoable.',
      'Look at the statement the agent shows you. Approve it if it is what you wanted; otherwise reject it.',
    ],
    'mcp.browser.network': [
      'use the tool `{tool}`, which shows the browser\'s requests.',
      'those requests include cookies and tokens from your open sessions, and whatever is shown goes into the chat with the agent and stays stored there.',
      'Approve it only if you are on a test page, with no sessions holding real data. If in doubt, reject it.',
    ],
    'mcp.secrets': [
      'use the tool `{tool}`, which reads secrets (environment variables, keys or tokens).',
      'whatever it shows goes into the chat with the agent and stays stored there.',
      'Approve it only if that secret really has to be seen. If the agent only needs to know it exists, reject it and ask it to check without showing the value.',
    ],
    'mcp.generic': [
      'use the external tool `{tool}`, which changes something outside this project, or which Lunigma cannot be sure does not.',
      'it may change real things (a database, a deployment, a repository, a message) that other people see or that cannot be undone.',
      'Approve it if you recognise the tool and it is what you wanted. If in doubt, reject it and ask the agent to explain what it will do.',
    ],
    'push.cannotsay': [
      'push changes with `git push`.',
      'git could not say what would be sent (not a repository, an unknown branch, a history too large to read, or a git error), so Lunigma cannot check that no password would leak. It is blocked rather than waved through.',
      'Check the repository and the branch; if everything is fine, push yourself from your terminal.',
    ],
    'push.secrets': [
      'push changes with `git push`.',
      'what would be sent includes passwords or sensitive files. Once sent they leave your computer and cannot be taken back.',
      'Remove the secret from the code (load it from an environment variable or a secrets manager). If it is a file that should never be tracked (like `.env`), add it to `.gitignore` and untrack it. If it was already committed, purge it from the history AND rotate the credential: assume it is compromised. Lunigma does not let secrets leave your machine.',
    ],
    'unreadable.call': [
      'run something Lunigma could not read.',
      'the call arrived unreadable, and what cannot be read cannot be judged, so it was stopped.',
      'Ask the agent to try again. If it keeps happening, restart the session.',
    ],
    'unreadable.bash': [
      'run a command with no text.',
      'the call carried no command that can be checked, so Lunigma stopped it instead of letting it through.',
      'Ask the agent to try again. If it keeps happening, restart the session.',
    ],
    'commit.cannotsay': [
      'save a commit.',
      'git could not say what is staged for the commit, so Lunigma cannot check that no password would be saved. It was stopped to be safe.',
      'Check that you are inside a git repository and try again.',
    ],
    'commit.secrets': [
      'save a commit that includes passwords or sensitive files.',
      'once a secret is in the git history it stays there even if it is deleted later, and it leaves your computer on the next push.',
      'Take the value out of the code (read it from an environment variable or a secrets manager) and unstage the file (`git restore --staged <file>`); then commit again. If a real credential was already pasted anywhere, treat it as exposed and rotate it.',
    ],
    'failclosed': [
      'run a command. Nothing was run.',
      'Lunigma Guard failed closed: its protection files (next to this script) are broken or incomplete ({why}), so nothing is allowed.',
      'Restore them by running `install.sh` from lunigma-base again, then try again.',
    ],
  },
}

/** Short pieces used inside messages. */
const FRAGMENTS = {
  es: {
    'autoApproved': 'Aprobado automáticamente (modo autónomo).',
    'detected': 'Detectado: {kind} {where}.',
    'found.secrets': 'Secretos detectados en los cambios que se subirían:',
    'found.files': 'Archivos sensibles que se subirían:',
    'found.commitSecrets': 'Secretos detectados en lo que vas a guardar:',
    'found.commitFiles': 'Archivos sensibles preparados:',
    'nobody': 'Además, esta sesión no puede preguntarle a una persona (cannot ask a human), así que no se ejecutó. Para permitirlo hay que abrir la sesión en modo normal, o ejecutarlo tú en tu terminal.',
    'blockedPrefix': 'Lunigma Guard bloqueó este comando',
    'blockedCommit': 'Lunigma bloqueó este commit',
    'blockedPushPrefix': 'Lunigma Guard bloqueó este push',
    'target.cwd': 'todo el contenido de la carpeta actual (`{t}`)',
    'target.home': 'tu carpeta personal (`{t}`)',
    'target.homeSub': 'la ruta `{t}`, en tu carpeta personal',
    'target.root': 'todo el disco (`{t}`)',
    'target.git': 'la carpeta `.git` del proyecto, que guarda toda su historia (`{t}`)',
    'target.parent': 'una carpeta fuera del proyecto (`{t}`)',
    'target.abs': 'la ruta `{t}`, fuera del proyecto',
    'target.var': 'la ruta que contenga la variable `{t}`, que no se puede saber de antemano',
    'target.none': 'archivos sin indicar cuáles',
    'target.other': '`{t}`',
    'kind.table': 'la tabla',
    'kind.database': 'la base de datos',
    'kind.schema': 'el esquema',
    'push.on': ' en `{remote}`',
    'push.to': 'a `{remote}`',
    'push.toDefault': 'al servidor',
    'push.what': ' (`{what}`)',
    'shared.http': 'enviar un cambio por HTTP (escribir datos)',
    'shared.db': 'cambiar una base de datos',
    'shared.cloud': 'cambiar algo en un servicio en la nube',
    'shared.other': 'ejecutar un comando que cambia algo',
    'shared.at': 'en `{host}` (entorno: {env})',
    'shared.somewhere': 'en un destino que no se pudo identificar (entorno: {env})',
    'kill.one': 'el proceso 1',
    'kill.group': 'todos los procesos de tu usuario',
    'kill.zero': 'todo el grupo de procesos de la terminal',
    'chmod.cwd': 'la carpeta actual',
    'env.local': 'local',
    'env.shared': 'compartido',
    'env.unknown': 'desconocido',
    'secret.generic': 'un archivo de credenciales',
    'secret.keys': 'tus llaves privadas (~/.ssh) o el llavero',
    'infra.context': [
      'Esto crea o cambia infraestructura: la infraestructura es siempre un punto de control.',
      '',
      'Antes de continuar:',
      '  1. Anota el alcance: ¿solo este proyecto o infraestructura compartida?',
      '  2. Si es solo de este proyecto, una persona lo acepta explícitamente.',
      '  3. Si afecta infraestructura COMPARTIDA (no solo este proyecto), DETENTE: una persona',
      '     debe hacerlo a mano y validarlo antes con ingeniería.',
      '',
      'La infraestructura debe seguir AWS Well-Architected: costo, seguridad y arquitectura',
      '(ver .lunigma/checklists/). Confirma solo si el punto de control de infraestructura se cumple.',
    ].join('\n'),
    'shared.context': [
      'Se va a hacer una escritura en un entorno compartido.',
      '',
      'Destino del comando: {servicio/host/ruta}',
      'Entorno: {uat/stg/prod/entorno compartido}',
      'Cliente/tenant afectado: {conocido, o "desconocido"}',
      'Efectos conocidos: {qué podría cambiar}',
      'Origen de los valores: {de dónde salieron; sin secretos}',
      'Plan de reversa/verificación: {cómo lo detectaríamos y lo desharíamos}',
      '',
      '¿Confirmas este comando exacto?',
    ].join('\n'),
    'mcp.context': 'Lunigma pregunta antes de que una herramienta externa (MCP) cambie algo fuera de este proyecto (una base de datos, un despliegue, un repositorio, un mensaje). Dile a la persona, en palabras sencillas, qué va a hacer, y deja que lo confirme.',
    'askContext': 'Lunigma pausó este comando para que la persona decida. Explícale con palabras sencillas lo que arriba se describe, y espera su respuesta antes de insistir.',
  },
  en: {
    'autoApproved': 'Approved automatically (autonomous mode).',
    'detected': 'Detected: {kind} {where}.',
    'found.secrets': 'Detected secrets in the changes to be pushed:',
    'found.files': 'Sensitive files staged to push:',
    'found.commitSecrets': 'Detected secrets in what you are committing:',
    'found.commitFiles': 'Sensitive files staged:',
    'nobody': 'Also, this session cannot ask a human, so it was not run. To allow it, open the session in normal mode, or run it yourself in your terminal.',
    'blockedPrefix': 'Lunigma Guard blocked this command',
    'blockedCommit': 'Lunigma blocked this commit',
    'blockedPushPrefix': 'Lunigma Guard blocked this push',
    'target.cwd': 'everything in the current folder (`{t}`)',
    'target.home': 'your home folder (`{t}`)',
    'target.homeSub': 'the path `{t}`, in your home folder',
    'target.root': 'the whole disk (`{t}`)',
    'target.git': 'the project\'s `.git` folder, which holds its whole history (`{t}`)',
    'target.parent': 'a folder outside the project (`{t}`)',
    'target.abs': 'the path `{t}`, outside the project',
    'target.var': 'whatever path the variable `{t}` holds, which cannot be known beforehand',
    'target.none': 'files, without saying which',
    'target.other': '`{t}`',
    'kind.table': 'the table',
    'kind.database': 'the database',
    'kind.schema': 'the schema',
    'push.on': ' on `{remote}`',
    'push.to': 'to `{remote}`',
    'push.toDefault': 'to the server',
    'push.what': ' (`{what}`)',
    'shared.http': 'send a change over HTTP (write data)',
    'shared.db': 'change a database',
    'shared.cloud': 'change something in a cloud service',
    'shared.other': 'run a command that changes something',
    'shared.at': 'on `{host}` (environment: {env})',
    'shared.somewhere': 'at a target that could not be identified (environment: {env})',
    'kill.one': "process 1",
    'kill.group': "every process of your user",
    'kill.zero': "the terminal's whole process group",
    'chmod.cwd': "the current folder",
    'env.local': 'local',
    'env.shared': 'shared',
    'env.unknown': 'unknown',
    'secret.generic': 'a credentials file',
    'secret.keys': 'your private keys (~/.ssh) or the keychain',
    'infra.context': [
      'This provisions or changes infrastructure — infrastructure is always a gate.',
      '',
      'Before proceeding:',
      '  1. Note the scope: this project only, or shared infrastructure?',
      '  2. If project-scoped, a human accepts it explicitly.',
      '  3. If it affects SHARED infrastructure (not only this project), STOP — a human',
      '     must proceed by hand and validate it with engineering first.',
      '',
      'Infra must follow AWS Well-Architected: cost, security, and architecture',
      '(see .lunigma/checklists/). Confirm only if the infra gate is satisfied.',
    ].join('\n'),
    'shared.context': [
      'About to make a write against a shared environment.',
      '',
      'Command target: {service/host/route}',
      'Environment: {uat/stg/prod/shared fixture}',
      'Tenant/customer scope: {known, or "unknown"}',
      'Known side effects: {what could change}',
      'Source of the values: {where they came from; no secrets}',
      "Rollback/verification plan: {how we'd detect and undo it}",
      '',
      'Confirm this exact command?',
    ].join('\n'),
    'mcp.context': 'Lunigma asks before an MCP tool changes something outside this project (a database, a deployment, a repository, a message). Tell the person what it will do, in plain words, and let them confirm.',
    'askContext': 'Lunigma paused this command for the person to decide. Explain in plain words what is described above, and wait for their answer before insisting.',
  },
}

/** @param {string} template @param {Record<string, string|number>} [vars] */
function fill(template, vars) {
  return template.replace(/\{(\w+)\}/g, (whole, name) => (vars && name in vars ? String(vars[name]) : whole))
}

/**
 * A short piece of text in the person's language, `{slots}` filled.
 * @param {string} key @param {Record<string, string|number>} [vars]
 */
export function frag(key, vars) {
  const l = lang()
  /** @type {Record<string, string>} */
  const mine = FRAGMENTS[l]
  /** @type {Record<string, string>} */
  const other = FRAGMENTS[l === 'es' ? 'en' : 'es']
  // A key that does not exist falls back to the other language, then to the key itself.
  return fill(mine[key] ?? other[key] ?? key, vars)
}

/**
 * A three-part message in the person's language: what the agent tried, why it was stopped (or why the person is asked),
 * what the person can do.
 * @param {'block'|'ask'} kind
 * @param {string} key a key of the catalog
 * @param {Record<string, string|number>} [vars]
 */
export function msg(kind, key, vars) {
  const l = lang()
  const entry = CATALOG[l][key] ?? CATALOG[l === 'es' ? 'en' : 'es'][key]
  if (!entry) return key
  const labels = LABELS[l][kind]
  const v = { ...vars }
  return entry.map((part, i) => `${labels[i]}: ${fill(part, v)}`).join('\n')
}

/** For tests: the keys of each language, and the `{slots}` of each message. */
export const catalogInfo = {
  keys: (/** @type {Lang} */ l) => Object.keys(CATALOG[l]),
  fragmentKeys: (/** @type {Lang} */ l) => Object.keys(FRAGMENTS[l]),
  slots: (/** @type {Lang} */ l, /** @type {string} */ key) => {
    const entry = CATALOG[l][key] ?? FRAGMENTS[l][key]
    const text = Array.isArray(entry) ? entry.join('\n') : String(entry ?? '')
    return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort()
  },
}
