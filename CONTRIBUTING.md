# Cómo contribuir a wa-term

Gracias por el interés. Este documento cubre lo mínimo para que un cambio
entre sin fricción. El resto de la guía de desarrollo (arquitectura, mapa de
módulos, cómo añadir una función nueva) está en el `README.md`.

## Antes de abrir un PR

```bash
npm run check   # typecheck + tests
npm run build   # compilación a dist/
```

Ambos tienen que pasar. Si tu cambio toca la interfaz, pruébalo a mano: los
tests no cubren el render de la TUI.

## Ramas

Una rama por cambio, con un nombre que diga qué hace:

```
dev/<tu-usuario-de-github>   # trabajo continuado
fix/descripcion-corta        # corrección puntual
feat/descripcion-corta       # funcionalidad nueva
```

La rama de trabajo personal lleva el usuario de GitHub para que se vea de quién
es sin abrir el historial.

## Convención de commits

Los mensajes van **en español**, con un prefijo en inglés seguido de dos puntos
y un espacio. La primera línea describe el cambio en imperativo y sin punto
final.

```
feat: fase 2 de medios con fotos de una sola vez
fix: limpiar media_path al vaciar la caché de medios
docs: documentar los permisos de la carpeta de datos
test: cubrir el aviso de permisos laxos
chore: actualizar dependencias
```

Prefijos aceptados: `feat:`, `fix:`, `docs:`, `test:`, `chore:`, `refactor:`.

Si el commit necesita explicar **por qué** y no solo qué, añade un cuerpo
separado por una línea en blanco. Los commits del proyecto explican el motivo
siempre que la decisión no sea obvia; es la parte del historial que más se
agradece al leerlo dentro de un año.

## Estilo del código

El proyecto es pequeño y deliberadamente uniforme. Respeta lo que ya hay:

- **ESM** con `"type": "module"`. Los imports relativos llevan la extensión
  `.js` aunque el archivo fuente sea `.ts` (`import { x } from './foo.js'`).
  Es lo que exige Node al ejecutar el `dist/` compilado.
- **Sin `any`.** El `tsconfig` es estricto y `npm run check` lo verifica.
- **Comentarios en español**, y solo donde explican algo que el código no dice
  por sí solo: una decisión, una restricción de una API externa, un caso raro
  que se descubrió a golpes. No comentes lo evidente.
- Los comentarios explicativos que ya existen **no se borran** al refactorizar.
  Si el código cambia y el comentario deja de ser cierto, se actualiza; si era
  una nota de por qué se hizo algo, se conserva y se mueve con el código.

## Datos sensibles

El directorio de datos del usuario (`~/.wa-term/`, o `WA_TERM_HOME`) contiene
credenciales de sesión, historial de mensajes y archivos multimedia. Nada de
eso puede acabar en un commit, en un issue ni en una captura:

- No incluyas el contenido de `auth/`, `cache.db` ni `media/`.
- No pegues credenciales, códigos QR, teléfonos ni JIDs reales.
- Si tu cambio toca esos archivos o sus permisos, verifica que siguen en
  `0700` (directorios) y `0600` (archivos) y añade o ajusta el test
  correspondiente en `tests/perms.test.ts`.

## Atribución

Los contribuyentes se listan en `CONTRIBUTORS.md`. Si es tu primer cambio,
añádete en la misma propuesta.
