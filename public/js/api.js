export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function api(path, { method = 'GET', body, form } = {}) {
  const options = { method, headers: {}, credentials: 'same-origin' };
  if (form) {
    options.body = form;
  } else if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`/api${path}`, options);
  } catch {
    throw new ApiError('Brak połączenia z serwerem', 0);
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401 && !path.startsWith('/auth/')) sessionLost();
  if (!res.ok) throw new ApiError(data?.error || `Błąd ${res.status}`, res.status);
  return data;
}

// Sesja wygasła albo konto zostało zablokowane — przeładowanie pokaże ekran logowania.
let reloading = false;
function sessionLost() {
  if (reloading) return;
  reloading = true;
  location.reload();
}

// Wysyłanie pliku z postępem (fetch nie raportuje postępu wysyłania).
export function uploadWithProgress(path, form, { method = 'POST', onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, `/api${path}`);
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response);
      else if (xhr.status === 401) sessionLost();
      else reject(new ApiError(xhr.response?.error || `Błąd ${xhr.status}`, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('Brak połączenia z serwerem', 0));
    xhr.send(form);
  });
}
