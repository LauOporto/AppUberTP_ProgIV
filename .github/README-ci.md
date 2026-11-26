# Pipeline de integración continua y SAST

Dos workflows de GitHub Actions. Corren en **push a cualquier rama**, en **cada pull request** y a mano
(**Run workflow**, `workflow_dispatch`). CodeQL además corre una vez por semana.

## `workflows/ci.yml`

Los cinco jobs corren en paralelo; el PR queda en verde solo si pasan todos.

| Job | Qué hace | Qué lo hace fallar |
|---|---|---|
| **backend** | `npm ci` en la raíz → `npm run lint --if-present` → `tsc` → Vitest con un servicio `postgres:16` (los tests crean y migran `uber_db_test` solos). | Un error de lint (si el script existe), de tipos o un test en rojo. |
| **frontend** | `npm ci` → `oxlint` → `tsc -b && vite build`. | Un error de lint (los *warnings* no cortan), de tipos o de build. |
| **e2e** | Servicio `postgres:16` con la base `uber_db_e2e_test` → `npm run setup` (migrar y sembrar) → `npx playwright install --with-deps chromium` → `npm run test:e2e`. Playwright levanta su propio backend (:3201) y frontend (:5273). Sube **siempre** el reporte HTML y los traces como artifact `playwright-report` (14 días). | Un test E2E que falla también en el reintento (en CI cada test se reintenta una vez; si pasa en el reintento el reporte lo marca *flaky*). |
| **audit** | `npm audit --audit-level=high` sobre el lockfile de la raíz (backend + frontend). | Cualquier vulnerabilidad **alta o crítica** en dependencias (directas o transitivas). Las moderadas se informan sin cortar. |
| **semgrep** | SAST con la imagen oficial `semgrep/semgrep:1.187.0` y las reglas `p/javascript`, `p/typescript`, `p/owasp-top-ten`, sin telemetría (`--metrics=off`). | Cualquier hallazgo (`--error`). |

### Detalles

- **Monorepo con npm workspaces:** hay un solo `package-lock.json` que cuenta, el de la raíz (los de `backend/` y
  `frontend/` quedaron de antes y `npm ci` en un workspace los ignora). Por eso todos los jobs hacen `npm ci` en la
  raíz y la caché de `setup-node` usa `cache-dependency-path: package-lock.json`.
- **Node 22**, igual que `engines` del proyecto.
- **Secretos:** no hay ninguno real. Las contraseñas de PostgreSQL y los `JWT_*` del workflow son valores falsos de
  ≥32 caracteres que solo existen en CI.
- **Acciones fijadas por SHA** (con la versión en un comentario): un tag como `v4` se puede mover y cambiar el
  código que corre en el pipeline; un SHA no. Es lo que pide la regla `github-actions-mutable-action-tag`.
- **Permisos mínimos:** `contents: read`; el checkout no deja el token guardado (`persist-credentials: false`).
- **Concurrencia:** un push nuevo a la misma rama cancela la corrida anterior.

## `workflows/codeql.yml`

CodeQL (`javascript-typescript`, `build-mode: none`, consultas `security-extended`): análisis de flujo de datos que
sigue la entrada del usuario hasta lugares peligrosos (SQL, comandos, HTML, rutas de archivo). Los resultados se
publican en **Security → Code scanning** del repositorio (gratis en repositorios públicos). Un hallazgo no rompe el
push, pero GitHub lo marca en el PR que lo introduce.

## Semgrep vs. CodeQL

Se usan los dos porque se complementan: Semgrep busca **patrones** conocidos (rápido, también revisa los YAML de
los workflows y los Dockerfile) y CodeQL hace **análisis de flujo** entre funciones y archivos.

Si Semgrep marca un falso positivo, se suprime en la línea con un comentario que explique por qué:

```ts
// nosemgrep: javascript.lang.security.audit.xxx -- el valor viene de una constante, no del usuario
```

## Correr lo mismo localmente

```bash
npm ci
npm run lint --workspace=backend --if-present && npm run build --workspace=backend && npm test --workspace=backend
npm run lint --workspace=frontend && npm run build --workspace=frontend
npm run test:e2e
npm audit --audit-level=high
# Semgrep (Docker, o pip install semgrep en un entorno virtual):
docker run --rm -v "$PWD:/src" semgrep/semgrep:1.187.0 semgrep scan --config p/javascript --config p/typescript --config p/owasp-top-ten --metrics=off --error
```
