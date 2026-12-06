import { api } from './api.js';
import { store } from './store.js';
import { esc } from './ui.js';

// Strona prywatna: zanim pokaże się cokolwiek, niezalogowany widzi tylko ten ekran.
// Logowanie, rejestracja z zaproszenia albo ustawienie nowego hasła z linku od admina.

const LOGO = `<svg class="gate-logo" viewBox="0 0 32 32" aria-hidden="true">
  <circle cx="16" cy="16" r="15" class="logo-vinyl"/><circle cx="16" cy="16" r="11.5" class="logo-groove"/>
  <circle cx="16" cy="16" r="8.5" class="logo-groove"/><circle cx="16" cy="16" r="5.2" class="logo-label"/>
  <circle cx="16" cy="16" r="1.3" class="logo-hole"/></svg>`;

function mount(inner) {
  document.body.classList.add('gate-open');
  const el = document.getElementById('gate');
  el.hidden = false;
  el.innerHTML = `<div class="gate-card">${LOGO}<h1 class="gate-title">${esc(store.site.name || 'Muzyka')}</h1>${inner}</div>`;
  return el;
}

// Po udanym wejściu przeładowujemy stronę — aplikacja startuje już jako zalogowany.
const enterApp = (url = '/') => location.replace(url);

function bindForm(el, { submit, check }) {
  const form = el.querySelector('form');
  const error = form.querySelector('.form-error');
  const btn = form.querySelector('button[type="submit"]');
  setTimeout(() => form.querySelector('input')?.focus(), 30);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    const problem = check?.(form);
    if (problem) {
      error.textContent = problem;
      error.hidden = false;
      return;
    }
    btn.disabled = true;
    try {
      await submit(form);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      btn.disabled = false;
    }
  });
}

const passwordFields = `
  <label class="field"><span>Hasło <small class="muted">(min. 8 znaków)</small></span>
    <input name="password" type="password" autocomplete="new-password" minlength="8" required>
  </label>
  <label class="field"><span>Powtórz hasło</span>
    <input name="password2" type="password" autocomplete="new-password" minlength="8" required>
  </label>`;

const checkPasswords = (form) => {
  if (form.elements.password.value.length < 8) return 'Hasło musi mieć co najmniej 8 znaków';
  if (form.elements.password.value !== form.elements.password2.value) return 'Hasła nie są takie same';
  return null;
};

export function showLoginGate() {
  const el = mount(`
    <p class="gate-sub">Prywatna strona. Wejście tylko dla zaproszonych osób.</p>
    <form class="form" novalidate>
      <label class="field"><span>Nazwa użytkownika</span>
        <input name="username" autocomplete="username" required>
      </label>
      <label class="field"><span>Hasło</span>
        <input name="password" type="password" autocomplete="current-password" required>
      </label>
      <p class="form-error" hidden></p>
      <button class="btn btn-primary btn-block btn-lg" type="submit">Zaloguj się</button>
    </form>
    <p class="gate-note">Nie masz konta? Poproś właściciela strony o zaproszenie.</p>`);
  bindForm(el, {
    submit: async (form) => {
      await api('/auth/login', {
        method: 'POST',
        body: { username: form.elements.username.value.trim(), password: form.elements.password.value },
      });
      // Zostajemy pod adresem, który ktoś otworzył (np. link do albumu).
      enterApp(location.pathname + location.search);
    },
  });
}

export async function showInviteGate(token) {
  if (store.user) {
    mount(`<p class="gate-sub">Jesteś już zalogowany jako <b>${esc(store.user.username)}</b>, więc to zaproszenie nie jest Ci potrzebne.</p>
      <a class="btn btn-primary btn-block btn-lg" href="/">Przejdź do strony</a>`);
    return;
  }
  const { valid } = await api(`/auth/invite/${encodeURIComponent(token)}`).catch(() => ({ valid: false }));
  if (!valid) {
    mount(`<p class="gate-sub">To zaproszenie jest nieważne: zostało już wykorzystane, anulowane albo minęło 7 dni.</p>
      <p class="gate-note">Poproś właściciela strony o nowy link.</p>
      <a class="btn btn-ghost btn-block" href="/">Mam już konto, zaloguj mnie</a>`);
    return;
  }
  const el = mount(`
    <p class="gate-sub">Dostałeś zaproszenie. Wybierz nazwę użytkownika i hasło, którymi będziesz się logować.</p>
    <form class="form" novalidate>
      <label class="field"><span>Nazwa użytkownika <small class="muted">(3–30 znaków)</small></span>
        <input name="username" autocomplete="username" minlength="3" maxlength="30" required>
      </label>
      ${passwordFields}
      <p class="form-error" hidden></p>
      <button class="btn btn-primary btn-block btn-lg" type="submit">Załóż konto i wejdź</button>
    </form>
    <p class="gate-note">Link działa tylko raz.</p>`);
  bindForm(el, {
    check: checkPasswords,
    submit: async (form) => {
      await api('/auth/register', {
        method: 'POST',
        body: { invite: token, username: form.elements.username.value.trim(), password: form.elements.password.value },
      });
      enterApp('/');
    },
  });
}

export async function showResetGate(token) {
  const data = await api(`/auth/reset/${encodeURIComponent(token)}`).catch(() => ({ valid: false }));
  if (!data.valid) {
    mount(`<p class="gate-sub">Ten link do zmiany hasła jest nieważny: został już użyty albo minęły 24 godziny.</p>
      <p class="gate-note">Poproś właściciela strony o nowy link.</p>
      <a class="btn btn-ghost btn-block" href="/">Wróć do logowania</a>`);
    return;
  }
  const el = mount(`
    <p class="gate-sub">Ustaw nowe hasło dla konta <b>${esc(data.username)}</b>. Wszystkie inne urządzenia zostaną wylogowane.</p>
    <form class="form" novalidate>
      ${passwordFields}
      <p class="form-error" hidden></p>
      <button class="btn btn-primary btn-block btn-lg" type="submit">Zapisz hasło i wejdź</button>
    </form>`);
  bindForm(el, {
    check: checkPasswords,
    submit: async (form) => {
      await api('/auth/reset', { method: 'POST', body: { token, password: form.elements.password.value } });
      enterApp('/');
    },
  });
}
