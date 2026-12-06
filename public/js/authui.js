import { api } from './api.js';
import { setMe, store } from './store.js';
import { refresh } from './router.js';
import { esc, openModal, toast } from './ui.js';

export function openAuth(mode = 'login', message = '') {
  const modal = openModal({ title: mode === 'login' ? 'Zaloguj się' : 'Załóż konto', body: '' });

  function render() {
    const isLogin = mode === 'login';
    modal.el.querySelector('.modal-head h2').textContent = isLogin ? 'Zaloguj się' : 'Załóż konto';
    modal.body.innerHTML = `
      ${message ? `<p class="notice">${esc(message)}</p>` : ''}
      <form class="form" novalidate>
        <label class="field"><span>Nazwa użytkownika</span>
          <input name="username" autocomplete="username" required minlength="3" maxlength="30" autofocus>
        </label>
        <label class="field"><span>Hasło</span>
          <input name="password" type="password" autocomplete="${isLogin ? 'current-password' : 'new-password'}" required minlength="6">
        </label>
        ${isLogin ? '' : `<label class="field"><span>Powtórz hasło</span>
          <input name="password2" type="password" autocomplete="new-password" required minlength="6">
        </label>`}
        <p class="form-error" hidden></p>
        <button class="btn btn-primary btn-block">${isLogin ? 'Zaloguj się' : 'Załóż konto'}</button>
      </form>
      <p class="muted small center">Konta powstają tylko z zaproszenia właściciela strony.</p>`;

    const form = modal.body.querySelector('form');
    const error = form.querySelector('.form-error');
    setTimeout(() => form.elements.username.focus(), 30);


    form.onsubmit = async (e) => {
      e.preventDefault();
      const username = form.elements.username.value.trim();
      const password = form.elements.password.value;
      error.hidden = true;
      if (!isLogin && password !== form.elements.password2.value) {
        error.textContent = 'Hasła nie są takie same';
        error.hidden = false;
        return;
      }
      const btn = form.querySelector('button.btn');
      btn.disabled = true;
      try {
        const data = await api(isLogin ? '/auth/login' : '/auth/register', {
          method: 'POST',
          body: { username, password },
        });
        setMe(data);
        modal.close();
        toast(isLogin ? `Witaj ponownie, ${store.user.username}!` : `Konto utworzone. Witaj, ${store.user.username}!`);
        refresh();
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        btn.disabled = false;
      }
    };
  }

  render();
}

export async function logout() {
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  // Strona prywatna: po wylogowaniu zostaje tylko ekran logowania.
  location.replace('/');
}
