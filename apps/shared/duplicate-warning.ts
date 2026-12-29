/** Always start with the safe action. Escape is equivalent to returning to the form. */
function confirmDuplicate(reason: string): Promise<boolean> {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-label', 'Kiểm tra dữ liệu trùng');
    dialog.style.cssText = 'margin:auto;width:min(430px,92vw);border:1px solid #cbd5e1;border-radius:14px;padding:24px;background:white;color:#172033;box-shadow:0 12px 64px #0003';
    const heading = document.createElement('strong');
    heading.textContent = 'Kiểm tra dữ liệu trùng';
    const message = document.createElement('p');
    message.style.cssText = 'margin:12px 0 20px;font-size:15px;line-height:1.55';
    message.textContent = reason + ' Bạn có muốn lưu thêm bản ghi này?';
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;justify-content:flex-end;gap:10px';
    for (const [action, label] of [['back', 'Kiểm tra lại'], ['save', 'Vẫn lưu']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.style.cssText = 'padding:9px 16px;border-radius:8px;cursor:pointer;font-weight:600;' +
        (action === 'save' ? 'background:#174b83;color:white' : 'background:#edf2f7;color:#182c42');
      button.onclick = () => dialog.close(action);
      actions.append(button);
    }
    dialog.append(heading, message, actions);
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === 'save');
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}

// Only a warning returned before a write can trigger a second request.
// Keep the serialized payload, actor and requestId unchanged on confirmation.
export async function fetchWithWarning(url: string, init: RequestInit): Promise<Response> {
  if (!['POST', 'PATCH'].includes(init.method ?? '')) return fetch(url, init);
  const headers = new Headers(init.headers);
  headers.set('X-Duplicate-Check', 'warn');
  const response = await fetch(url, { ...init, headers });
  if (response.status !== 409) return response;
  const warning = await response.clone().json().catch(() => null);
  if (warning?.code !== 'DUPLICATE_WARNING') return response;
  if (await confirmDuplicate(warning.message)) return fetch(url, init);
  return Response.json({ success: false, code: 'SAVE_CANCELLED', message: 'Chưa lưu. Bạn có thể kiểm tra lại dữ liệu.' }, { status: 409 });
}
