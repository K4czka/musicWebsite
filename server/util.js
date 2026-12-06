import fs from 'node:fs';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

export function toId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'Nie znaleziono');
  return id;
}

export function cleanText(value, { max = 200, required = false, field = 'Pole' } = {}) {
  const text = String(value ?? '').trim();
  if (required && !text) throw new HttpError(400, `${field} jest wymagane`);
  if (text.length > max) throw new HttpError(400, `${field} może mieć maksymalnie ${max} znaków`);
  return text;
}

// "2026-12-01T18:30:00.000Z" -> "2026-12-01 18:30:00" (UTC, format SQLite datetime())
export function toSqlDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, 'Nieprawidłowa data');
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

// "2026-12-01 18:30:00" -> "2026-12-01T18:30:00Z"
export function fromSqlDateTime(value) {
  return value ? `${value.replace(' ', 'T')}Z` : null;
}

export function isDateOnly(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(value).getTime());
}

export function unlinkQuiet(filePath) {
  if (!filePath) return;
  fs.unlink(filePath, () => {});
}

export function localDateString(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
