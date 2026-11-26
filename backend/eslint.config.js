import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import { defineConfig } from 'eslint/config';

/**
 * Linter del backend (§4.1). Base: las reglas recomendadas de ESLint y de typescript-eslint, sin reglas de estilo
 * (el formato no es lo que se controla acá).
 *
 * Además, la regla de arquitectura hexagonal (§4.2) queda verificada automáticamente con `no-restricted-imports`:
 * el dominio no puede depender de frameworks ni de las capas de afuera; la aplicación tampoco. Si alguien importa
 * `pg` en un caso de uso, `npm run lint` falla.
 */

/** Librerías de infraestructura: solo pueden aparecer en infrastructure/ y presentation/. */
const FRAMEWORKS = ['express', 'pg', 'socket.io', 'jsonwebtoken', 'bcryptjs'];
const frameworkPatterns = FRAMEWORKS.flatMap(name => [name, `${name}/*`]);

const restrictImports = (layer, forbiddenLayers) => [
  'error',
  {
    patterns: [
      {
        group: frameworkPatterns,
        message: `La capa ${layer} no depende de frameworks ni drivers (hexagonal): definí un puerto en domain/ports y el adaptador en infrastructure/.`
      },
      {
        group: forbiddenLayers.map(other => `**/${other}/**`),
        message: `La capa ${layer} no puede importar de capas externas (${forbiddenLayers.join(', ')}): las dependencias apuntan hacia el dominio.`
      }
    ]
  }
];

export default defineConfig(
  { ignores: ['dist/', 'coverage/', 'node_modules/'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: { globals: globals.node }
  },
  {
    // Un parámetro o variable que empieza con "_" se declara a propósito sin usar (p. ej. el `next` que Express
    // necesita ver en la firma de un manejador de errores).
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }]
    }
  },
  {
    files: ['src/domain/**/*.ts'],
    rules: { 'no-restricted-imports': restrictImports('domain', ['application', 'infrastructure', 'presentation']) }
  },
  {
    files: ['src/application/**/*.ts'],
    rules: { 'no-restricted-imports': restrictImports('application', ['infrastructure', 'presentation']) }
  }
);
