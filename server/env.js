// Wczytuje zmienne z pliku .env w katalogu projektu (jeśli istnieje).
// Importowany jako pierwszy, żeby zmienne były dostępne przed resztą modułów.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  process.loadEnvFile(path.join(root, '.env'));
} catch {
  /* brak pliku .env — zostają ustawienia domyślne */
}
